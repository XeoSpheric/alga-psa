// Requires a local test PostgreSQL role with CREATEDB. Each run owns a unique
// disposable database. Never register workers against an existing application.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import pg from 'pg';
import PgBoss from 'pg-boss';
import assert from 'node:assert/strict';

const { outputFiles } = await build({
  entryPoints: ['packages/jobs/src/lib/jobs/runners/pgBossReadyQueueDispatcher.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [
    {
      name: 'console-logger',
      setup(builder) {
        builder.onResolve({ filter: /^@alga-psa\/core\/logger$/ }, () => ({
          path: 'logger',
          namespace: 'bench',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'bench' }, () => ({ contents: 'export default console;' }));
      },
    },
  ],
});
const { PgBossReadyQueueDispatcher } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);
const database = 'bench_poll_' + randomUUID().replaceAll('-', '');
const admin = new pg.Client({ database: 'postgres' });
const queues = Array.from({ length: 100 }, (_, i) => 'inbound_' + i);
const durationMs = 61_000; // Include the fallback polls.
function cpuTime() {
  if (!process.env.BENCHMARK_CPU_STAT) return undefined;
  const usage = readFileSync(process.env.BENCHMARK_CPU_STAT, 'utf8').match(/^usage_usec (\d+)/m);
  return Number(usage[1]) / 1000;
}

async function measure(shared) {
  const boss = new PgBoss({
    database,
    host: process.env.PGHOST,
    user: process.env.PGUSER,
    port: Number(process.env.PGPORT || 5432),
    max: 6,
    supervise: false,
    schedule: false,
  });
  const dispatcher = new PgBossReadyQueueDispatcher(boss);
  process.env.ALGA_SHARED_JOB_POLLING = String(shared);
  const errors = [];
  boss.on('error', (error) => errors.push(error));
  await boss.start();
  try {
    const db = boss.getDb();
    const execute = db.executeSql.bind(db);
    let queries = 0;
    db.executeSql = (...args) => {
      queries++;
      return execute(...args);
    };
    let delivered;
    const done = new Promise((resolve) => {
      delivered = resolve;
    });
    for (const queue of queues) {
      await boss.createQueue(queue);
      await dispatcher.work(queue, {}, async (jobs) => delivered(jobs[0].id));
    }
    await delay(1500);
    queries = 0;
    const startCpu = cpuTime();
    await delay(durationMs);
    const idle = { queries, cpuMs: startCpu === undefined ? undefined : cpuTime() - startCpu };
    const start = performance.now();
    const id = await boss.send(queues[0], { test: true });
    const timeout = delay(5000, null, { ref: false });
    assert.equal(await Promise.race([done, timeout]), id, 'job not delivered within 5s');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ shared, durationMs, ...idle, deliveryMs: performance.now() - start }));
  } finally {
    dispatcher.stop();
    await boss.stop({ graceful: true, wait: true });
  }
}

await admin.connect();
try {
  await admin.query('CREATE DATABASE ' + database);
  try {
    await measure(false);
    await measure(true);
  } finally {
    await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
  }
} finally {
  await admin.end();
}
