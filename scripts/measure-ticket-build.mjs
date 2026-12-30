// Read the production Next.js manifest. This measures static file sizes, not a network trace.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = resolve(process.argv[2] ?? 'server/.next');
const require = createRequire(import.meta.url);
require(resolve(root, 'server/app/msp/tickets/page_client-reference-manifest.js'));
const manifest = globalThis.__RSC_MANIFEST['/msp/tickets/page'];
const ticket = Object.entries(manifest.clientModules).find(([file]) =>
  file.endsWith('/MspTicketsPageClient.tsx'),
)?.[1];
if (!ticket) throw Error('Missing MspTicketsPageClient reference');
const rootFiles = require(resolve(root, 'build-manifest.json')).rootMainFiles;
function measure(files) {
  const buffers = [...new Set(files)].map((file) => readFileSync(resolve(root, file)));
  return {
    files: buffers.length,
    bytes: buffers.reduce((sum, b) => sum + b.length, 0),
    gzipBytes: buffers.reduce((sum, b) => sum + gzipSync(b).length, 0),
  };
}
console.log(
  JSON.stringify(
    {
      ticketClientJS: measure(ticket.chunks.filter((f) => f.endsWith('.js'))),
      routeAndLayoutJS: measure(
        [...rootFiles, ...Object.values(manifest.clientModules).flatMap((m) => m.chunks)].filter((f) =>
          f.endsWith('.js'),
        ),
      ),
      routeCSS: measure(
        Object.values(manifest.entryCSSFiles)
          .flat()
          .map((entry) => entry.path),
      ),
    },
    null,
    2,
  ),
);
