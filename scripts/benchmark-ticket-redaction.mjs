// One CPU, no database. Time only the payload projection of authorized list rows.
// Pass a revision to run the same fixture against the older single-row projector.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const revision = process.argv[2];
const dir = mkdtempSync(path.join(tmpdir(), 'alga-redaction-'));
const outfile = path.join(dir, 'project.mjs');
try {
  await build({
    entryPoints: ['packages/tickets/src/lib/ticketReadRedaction.ts'],
    platform: 'node',
    format: 'esm',
    bundle: true,
    outfile,
    alias: {
      '@alga-psa/authorization/recordProjection': './packages/authorization/src/recordProjection.ts',
      '@alga-psa/types': './packages/types/src/lib/assetExtensions.ts',
    },
    plugins: [
      {
        name: 'revision',
        setup(builder) {
          if (!revision) return;
          builder.onLoad({ filter: /\.ts$/ }, ({ path: file }) => ({
            contents: execFileSync('git', ['show', revision + ':' + path.relative(process.cwd(), file)]),
            loader: 'ts',
          }));
        },
      },
    ],
  });
  const projection = await import(pathToFileURL(outfile));
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ticket_id: String(i),
    ticket_number: 'T' + i,
    title: 'Ticket ' + i,
    status_id: 'open',
    assigned_to: 'agent',
    client_id: 'one',
    client_name: 'Customer',
    entered_by_name: 'User',
    contact_name: 'Contact',
    attributes: { key: 'value', department: 'IT' },
    client_tags: [],
    priority_id: 'p1',
    priority_name: 'P1',
    priority_color: '#000',
    assigned_to_name: 'Name',
    latest_activity_at: null,
  }));
  for (const fields of [[], ['attributes.department'], ['client_name', 'assigned_to'], ['users.first_name']]) {
    const samples = [];
    const hash = createHash('sha256');
    for (let trial = 0; trial < 3; trial++) {
      const start = performance.now();
      const redact = projection.createTicketBatchRedactor?.() ?? projection.redactTicketReadPayload;
      const page = rows.map((row) => redact(row, [...fields]));
      samples.push(performance.now() - start);
      hash.update(JSON.stringify(page));
    }
    console.log(JSON.stringify({ fields, ms: samples.sort((a, b) => a - b)[1], digest: hash.digest('hex') }));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
