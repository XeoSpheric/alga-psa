// Production entrypoint for lean images with precompressed webpack assets.
import { createServer } from 'node:http';
import next from 'next';
import { loadPrecompressedAssets } from './precompressedAssets.mjs';

const port = Number(process.argv[2] || 3000);
const hostname = process.argv[3] || '0.0.0.0';
process.env.PORT = String(port);
const serve = await loadPrecompressedAssets(process.env.NEXT_DIST_DIR || '.next');
const app = next({ dev: false, webpack: true, hostname, port });
await app.prepare();
const handle = app.getRequestHandler();
const server = createServer(async (req, res) => {
  try {
    if (serve && req.url.startsWith('/_next/static/') && (await serve(req, res))) return;
    await handle(req, res);
  } catch (err) {
    console.error('Request failed', err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, hostname, () => console.log(`Ready on ${hostname}:${port}`));

function shutdown() {
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await app.close();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
