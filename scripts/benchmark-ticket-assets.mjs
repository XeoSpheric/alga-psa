// Linux only. Serve a local CE production build with PSA initialization disabled.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const port = Number(process.env.BENCHMARK_PORT || 17836);
const base = 'http://127.0.0.1:' + port;
const root = fs.realpathSync(process.argv[2] || process.cwd());
const cwd = root + '/server';
const env = {
  E2E_SKIP_APP_INIT: 'true',
  PATH: process.env.PATH,
  HOME: root,
  NODE_ENV: 'production',
  NODE_OPTIONS: '--max-old-space-size=1280',
  NEXTAUTH_SECRET: 'dev-placeholder-nextauth-secret-32',
  AUTH_SECRET: 'dev-placeholder-nextauth-secret-32',
  NEXTAUTH_URL: base,
  NEXT_TELEMETRY_DISABLED: '1',
  EDITION: 'ce',
  NEXT_PUBLIC_EDITION: 'community',
  USE_PREBUILT: 'true',
  DB_HOST: '127.0.0.1',
  REDIS_HOST: '127.0.0.1',
  ALGA_TICKET_REFERENCE_CACHE: 'true',
};
require(cwd + '/.next/server/app/msp/tickets/page_client-reference-manifest.js');
const client = Object.entries(globalThis.__RSC_MANIFEST['/msp/tickets/page'].clientModules).find(([k]) =>
  k.endsWith('/MspTicketsPageClient.tsx'),
)[1];
const files = client.chunks.filter((f) => f.endsWith('.js'));
const start = performance.now();
const p = spawn(
  process.execPath,
  ['../node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
  { cwd, env },
);
const rss = () => Number(fs.readFileSync('/proc/' + p.pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]);
let ready;
const timer = setTimeout(() => p.kill('SIGKILL'), 60000);
p.stderr.on('data', (b) => process.stderr.write(b));
try {
  await new Promise((res, rej) => {
    p.once('exit', () => rej(Error('server exited')));
    p.stdout.on('data', (b) => {
      process.stderr.write(b);
      if (/Ready in|ready - started/.test(b)) res();
    });
  });
  ready = performance.now() - start;
  await pause(500);
  const idleKiB = rss();
  const get = async (f) => {
    const response = await fetch(base + '/_next/' + f, { redirect: 'manual' });
    if (response.status !== 200) throw Error(f + ' HTTP ' + response.status);
    await response.arrayBuffer();
    return response.headers.get('content-encoding');
  };
  const samples = [];
  for (let i = 0; i < 6; i++) {
    const a = performance.now();
    for (let j = 0; j < files.length; j += 4) await Promise.all(files.slice(j, j + 4).map(get));
    if (i) samples.push(performance.now() - a);
  }
  console.log(
    JSON.stringify({
      readyMs: ready,
      idleKiB,
      files: files.length,
      assetMs: samples.sort((a, b) => a - b)[2],
      rssKiB: rss(),
      encoding: await get(files[0]),
    }),
  );
} finally {
  clearTimeout(timer);
  if (p.exitCode === null && p.signalCode === null) {
    p.kill();
    await once(p, 'exit');
  }
}
