import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { loadPrecompressedAssets } from '../server/src/lib/http/precompressedAssets.mjs';

const js = 'chunks/app/[id]/page-0123456789abcdef.js';
const css = 'css/1234567890abcdef.css';
const url = '/_next/static/' + js;
const source = 'const x = 1;'.repeat(500);
const br = brotliCompressSync(source);
const gzip = gzipSync(source);

async function fixture(t, compressed = br) {
  const dist = await mkdtemp(join(tmpdir(), 'next-assets-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  const dir = join(dist, 'alga-static');
  await mkdir(dir);
  await writeFile(join(dist, 'BUILD_ID'), 'current\n');
  const assets = [js, css].map((name) => ({ name, br: compressed.length, gzip: gzip.length }));
  await writeFile(join(dir, 'index.json'), JSON.stringify({ buildId: 'current', assets }));
  await writeFile(join(dir, '0.br'), compressed);
  await writeFile(join(dir, '0.gzip'), gzip);
  await writeFile(join(dir, '1.gzip'), gzip);
  const serve = await loadPrecompressedAssets(dist);
  const server = createServer(async (req, res) => {
    if (!(await serve(req, res))) res.writeHead(418).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  async function get(path = url, encoding = 'gzip, deflate, br', headers = {}, method = 'GET') {
    const req = request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path,
      method,
      headers: { 'accept-encoding': encoding, ...headers },
    });
    req.end();
    const [res] = await once(req, 'response');
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
  }
  return { get, dir, dist };
}

test('serves immutable JS with client quality preferences and a Brotli tie-break', async (t) => {
  const { get } = await fixture(t);
  const result = await get(url.replace('[id]', '%5Bid%5D') + '?v=1');
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-encoding'], 'br');
  assert.equal(result.headers.vary, 'Accept-Encoding');
  assert.match(result.headers['content-type'], /javascript/);
  assert.match(result.headers['cache-control'], /immutable/);
  assert.deepEqual(result.body, br);
  for (const accept of ['gzip', 'gzip, br;q=0.5', 'br;q=0, *;q=1']) {
    assert.deepEqual((await get(url, accept)).body, gzip);
  }
});

test('HEAD and conditional requests preserve representation metadata', async (t) => {
  const { get } = await fixture(t);
  const head = await get('/_next/static/' + css, 'gzip', {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.match(head.headers['content-type'], /text\/css/);
  assert.equal(Number(head.headers['content-length']), gzip.length);
  assert.equal(head.body.length, 0);
  const etag = (await get()).headers.etag;
  for (const tag of ['*', '"old", ' + etag, etag.slice(2)]) {
    const result = await get(url, 'br', { 'if-none-match': tag });
    assert.equal(result.status, 304);
    assert.equal(result.headers.etag, etag);
    assert.equal(result.body.length, 0);
  }
});

test('passes other URLs, methods, ranges and unsupported encodings to Next', async (t) => {
  const { get } = await fixture(t);
  for (const path of [
    '/api/tickets',
    '/msp/tickets',
    url + '.map',
    '/_next/static/../BUILD_ID',
    '/_next/static/0.br',
  ]) {
    assert.equal((await get(path)).status, 418);
  }
  assert.equal((await get(url, 'gzip', {}, 'POST')).status, 418);
  assert.equal((await get(url, 'gzip', { range: 'bytes=0-2' })).status, 418);
  for (const accept of ['', 'identity', 'gzip;q=0, br;q=0', 'identity, br;q=0.1']) {
    assert.equal((await get(url, accept)).status, 418);
  }
});

test('missing or truncated files fall through and failed reads are retried', async (t) => {
  const { get, dir } = await fixture(t);
  const path = '/_next/static/' + css;
  assert.equal((await get(path)).status, 418);
  await writeFile(join(dir, '1.br'), br.subarray(1));
  assert.equal((await get(path)).status, 418);
  await writeFile(join(dir, '1.br'), br);
  const responses = await Promise.all([get(path), get(path)]);
  for (const result of responses) assert.deepEqual(result.body, br);
  await rm(join(dir, '1.br'));
  assert.deepEqual((await get(path)).body, br);
});

test('disables serving for stale or broken build metadata', async (t) => {
  const { dist, dir } = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  await writeFile(join(dist, 'BUILD_ID'), 'other');
  assert.equal(await loadPrecompressedAssets(dist), null);
  await writeFile(join(dir, 'index.json'), '{');
  assert.equal(await loadPrecompressedAssets(dist), null);
});

test('evicts older entries when compressed bodies exceed the shared 4 MiB budget', async (t) => {
  const large = Buffer.alloc(2 * 1024 * 1024 + 1);
  const { get, dir } = await fixture(t, large);
  await writeFile(join(dir, '1.br'), large);
  assert.equal((await get()).status, 200);
  await rm(join(dir, '0.br'));
  assert.equal((await get()).status, 200);
  assert.equal((await get('/_next/static/' + css)).status, 200);
  assert.equal((await get()).status, 418);
});
