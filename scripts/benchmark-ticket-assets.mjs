// Linux only. Serve a local CE production build with PSA initialization disabled.
import { execFileSync, spawn } from 'node:child_process';
import { get } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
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
const precompressed = process.env.ALGA_PRECOMPRESSED_ASSETS === 'true';
if (precompressed && !fs.existsSync(cwd + '/.next/alga-static/index.json')) {
  throw Error('Precompress server/.next before benchmarking the helper');
}
const accept = process.env.BENCHMARK_ACCEPT_ENCODING || 'gzip';
const ticks = Number(execFileSync('getconf', ['CLK_TCK']));
const start = performance.now();
const p = spawn(
  process.execPath,
  precompressed
    ? ['src/lib/http/selfHostServer.mjs', String(port), '127.0.0.1']
    : ['../node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
  { cwd, env },
);
const rss = () => Number(fs.readFileSync('/proc/' + p.pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]);
const cpuMs = () => {
  const stat = fs
    .readFileSync('/proc/' + p.pid + '/stat', 'utf8')
    .split(') ')
    .at(-1)
    .split(' ');
  return ((Number(stat[11]) + Number(stat[12])) * 1000) / ticks;
};
const timer = setTimeout(() => p.kill('SIGKILL'), 60000);
p.stderr.on('data', (b) => process.stderr.write(b));
try {
  await new Promise((res, rej) => {
    p.once('exit', () => rej(Error('server exited')));
    p.stdout.on('data', (b) => {
      process.stderr.write(b);
      if (/Ready in|Ready on|ready - started/.test(b)) res();
    });
  });
  // next start prints Ready before loading its config. Exercise Next itself
  // through both entrypoints before sampling memory or timing client chunks.
  const buildId = fs.readFileSync(cwd + '/.next/BUILD_ID', 'utf8').trim();
  const probe = await fetch(base + '/_next/static/' + buildId + '/_buildManifest.js');
  if (!probe.ok) throw Error('Next startup probe failed: ' + probe.status);
  await probe.arrayBuffer();
  const ready = performance.now() - start;
  await pause(500);
  const idleKiB = rss();
  const encodings = new Set();
  const download = async (f) => {
    const request = get(base + '/_next/' + f, { headers: { 'Accept-Encoding': accept } });
    const [response] = await once(request, 'response');
    if (response.statusCode !== 200) throw Error(f + ' HTTP ' + response.statusCode);
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return { f, body: Buffer.concat(chunks), encoding: response.headers['content-encoding'] || 'identity' };
  };
  const batch = async () => {
    const results = [];
    for (let j = 0; j < files.length; j += 4) {
      results.push(...(await Promise.all(files.slice(j, j + 4).map(download))));
    }
    return results;
  };
  const firstStart = performance.now();
  const first = await batch();
  const firstAssetMs = performance.now() - firstStart;
  let bytes = 0;
  for (const { f, body, encoding } of first) {
    bytes += body.length;
    encodings.add(encoding);
    const decoded = encoding === 'br' ? brotliDecompressSync(body) : encoding === 'gzip' ? gunzipSync(body) : body;
    if (!decoded.equals(fs.readFileSync(cwd + '/.next/' + f))) throw Error('Bad asset: ' + f);
  }
  const samples = [];
  const cpuStart = cpuMs();
  for (let i = 0; i < 15; i++) {
    const a = performance.now();
    await batch();
    samples.push(performance.now() - a);
  }
  console.log(
    JSON.stringify({
      readyMs: ready,
      idleKiB,
      files: files.length,
      firstAssetMs,
      assetMs: samples.sort((a, b) => a - b)[7],
      serverCpuMsPerBatch: (cpuMs() - cpuStart) / samples.length,
      bytes,
      precompressed,
      rssKiB: rss(),
      encoding: [...encodings],
    }),
  );
} finally {
  clearTimeout(timer);
  if (p.exitCode === null && p.signalCode === null) {
    p.kill();
    await once(p, 'exit');
  }
}
