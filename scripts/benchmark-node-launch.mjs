// Linux-only. Isolate the overhead of three npm parents from application data.
// PSS apportions shared pages across processes instead of counting them twice.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';

const cwd = mkdtempSync(join(tmpdir(), 'alga-launch-'));
writeFileSync(
  join(cwd, 'package.json'),
  JSON.stringify({ private: true, scripts: { start: 'node worker.cjs' } }),
);
writeFileSync(join(cwd, 'worker.cjs'), "console.log('ready'); setInterval(() => {}, 60000);\n");

function treePss(pid) {
  const stats = readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8');
  const children = readFileSync('/proc/' + pid + '/task/' + pid + '/children', 'utf8');
  const ownKiB = Number(stats.match(/^Pss:\s+(\d+)/m)[1]);
  return children
    .split(' ')
    .filter(Boolean)
    .reduce((sum, child) => sum + treePss(child), ownKiB);
}

async function measure(direct) {
  const start = performance.now();
  const workers = Array.from({ length: 3 }, () =>
    spawn(direct ? process.execPath : 'npm', direct ? ['worker.cjs'] : ['start'], {
      cwd,
      stdio: ['ignore', 'pipe', 'inherit'],
      detached: true,
    }),
  );
  try {
    await Promise.all(
      workers.map(async (worker) => {
        const output = createInterface({ input: worker.stdout });
        for await (const line of output) if (line === 'ready') return;
        throw new Error('Worker did not start');
      }),
    );
    const startupMs = performance.now() - start;
    await delay(2000);
    console.log(
      JSON.stringify({ direct, startupMs, pssKiB: workers.reduce((sum, w) => sum + treePss(w.pid), 0) }),
    );
  } finally {
    await Promise.all(
      workers.map(async (worker) => {
        if (worker.exitCode !== null) return;
        const exit = once(worker, 'exit');
        process.kill(-worker.pid, 'SIGTERM');
        await exit;
      }),
    );
  }
}

try {
  for (let i = 0; i < 3; i++) {
    await measure(false);
    await measure(true);
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
