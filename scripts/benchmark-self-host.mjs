// Run from the repo root. Pass a git revision to measure the same workload on older source.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const revision = process.argv[2];
const dir = mkdtempSync(path.join(tmpdir(), 'alga-bench-'));
const source = {
  name: 'revision',
  setup(builder) {
    if (!revision) return;
    builder.onLoad({ filter: /\.tsx?$/ }, ({ path: file }) => ({
      contents: execFileSync('git', ['show', revision + ':' + path.relative(process.cwd(), file)], {
        encoding: 'utf8',
      }),
      loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
    }));
  },
};
const workload = `
import { formatCurrencyFromMinorUnits, toMinorUnits, isSupportedCurrency } from './packages/core/src/lib/formatters';
import { formatDateValue } from './packages/ui/src/lib/i18n/formatDateValue';
import { createHash } from 'node:crypto';
const locales = ['en-US', 'fr', 'de', 'es', 'nl', 'sv'];
const currencies = ['USD', 'EUR', 'JPY', 'BHD', 'ZAR'];
const hash = createHash('sha256');
const name = process.argv[2];
const rows = 10000;
const start = performance.now();
for (let i=0; i<rows; i++) {
  const locale = locales[i % locales.length];
  const currency = currencies[i % currencies.length];
  if (name === 'table') {
    hash.update(formatDateValue('2026-12-' + String(1+i%28).padStart(2, '0'), locale));
    hash.update(formatCurrencyFromMinorUnits(i*123, locale, currency));
  } else if (name === 'instants') {
    hash.update(formatDateValue(new Date(Date.UTC(2026, 11, 1, 0, i)), locale, {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit',
    }));
  } else {
    if (!isSupportedCurrency(currency)) throw Error(currency);
    hash.update(String(toMinorUnits(i / 10, locale, currency)));
  }
}
console.log(JSON.stringify({name, rows, ms:performance.now()-start, peakRssKiB:process.resourceUsage().maxRSS, digest:hash.digest('hex')}));
`;
const tableWorkload = `
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataTable } from './packages/ui/src/components/DataTable';
import { createTicketColumns } from './packages/tickets/src/lib/ticket-columns';
import { createHash } from 'node:crypto';
const name = process.argv[2];
const tickets = name === 'tickets' || name === 'transform';
const paged = name === 'paged';
const categories = Array.from({ length: 1000 }, (_, i) => ({
  category_id: 'c' + i,
  category_name: 'Category ' + i,
  parent_category: i % 2 ? 'c' + (i - 1) : null,
}));
const makeColumns = () =>
  createTicketColumns({
    categories,
    boards: [],
    showTags: false,
    onTicketClick: () => {},
    t: (_, fallback) => fallback,
    displaySettings: { list: { columnVisibility: { created: true, last_activity: true } } },
  }).filter((c) =>
    ['title', 'status_name', 'priority_name', 'board_name', 'entered_at', 'latest_activity_at'].includes(c.dataIndex),
  );
const columns = Array.from({ length: 10 }, (_, i) => ({ title: 'Column ' + i, dataIndex: 'col' + i }));
const data = Array.from({ length: paged ? 5000 : 100 }, (_, id) =>
  tickets
    ? {
        id: String(id),
        ticket_id: String(id),
        title: 'Ticket <' + id + '>',
        ticket_number: 'T-' + id,
        status_name: 'Open',
        priority_name: 'High',
        board_name: 'Service',
        subcategory_id: 'c' + (801 + id * 2),
        entered_at: new Date(Date.UTC(2026, 6, 5, 15, id)).toISOString(),
        latest_activity_at: new Date(Date.UTC(2026, 6, 7, 18, id)).toISOString(),
      }
    : { id: String(id), ...Object.fromEntries(columns.map((c) => [c.dataIndex, c.title + ' row ' + id])) },
);
const hash = createHash('sha256');
const pageSize = paged ? 25 : 100;
let htmlBytes;
async function measure() {
  const start = performance.now();
  for (let i = 0; i < 5; i++) {
    await Promise.resolve(); // Each render starts with a fresh implicit-zone formatter cache.
    const cols = tickets ? makeColumns() : columns;
    if (name === 'transform') {
      for (const row of data) {
        for (const col of cols) {
          const value = col.render(row[col.dataIndex], row);
          if (!React.isValidElement(value)) throw Error('expected ticket cell');
        }
      }
      continue;
    }
    const html = renderToStaticMarkup(
      React.createElement(DataTable, {
        id: 'inventory',
        data,
        columns: cols,
        pagination: paged,
        pageSize,
        currentPage: paged ? 80 : 1,
        manualSorting: tickets,
      }),
    );
    htmlBytes = Buffer.byteLength(html);
    if (
      (html.match(/<td /g) || []).length !== pageSize * cols.length ||
      !html.includes(tickets ? 'Category 998 → Category 999' : paged ? 'Column 9 row 1999' : 'Column 9 row 99')
    )
      throw Error('incomplete table');
    hash.update(html);
  }
  console.log(
    JSON.stringify({
      name,
      cells: 5 * pageSize * (tickets ? 6 : 10),
      htmlBytes,
      ms: performance.now() - start,
      peakRssKiB: process.resourceUsage().maxRSS,
      digest: htmlBytes ? hash.digest('hex') : undefined,
    }),
  );
}
measure();
`;
try {
  const outfile = path.join(dir, 'bench.cjs');
  await build({
    stdin: { contents: workload, resolveDir: process.cwd() },
    platform: 'node',
    bundle: true,
    outfile,
    alias: { '@alga-psa/core/i18n/countryDateFormat': './packages/core/src/lib/i18n/countryDateFormat.ts' },
    plugins: [source],
  });
  for (const name of ['table', 'billing', 'instants']) {
    for (let trial = 0; trial < 3; trial++) {
      process.stdout.write(execFileSync(process.execPath, [outfile, name], { env: { ...process.env, TZ: 'UTC' } }));
    }
  }
  await build({
    stdin: { contents: tableWorkload, resolveDir: process.cwd() },
    platform: 'node',
    bundle: true,
    outfile,
    jsx: 'automatic',
    packages: 'external',
    alias: {
      '@alga-psa/ui/lib/i18n/formatDateValue': './packages/ui/src/lib/i18n/formatDateValue.ts',
      '@alga-psa/core/i18n/countryDateFormat': './packages/core/src/lib/i18n/countryDateFormat.ts',
      '@alga-psa/ui/lib/dateFnsLocale': './packages/ui/src/lib/dateFnsLocale.ts',
    },
    plugins: [
      {
        name: 'table-fixture',
        setup(builder) {
          // These components belong to columns outside the fixture.
          builder.onResolve({ filter: /^@alga-psa\/(ui|tags)\/components/ }, (args) => ({
            path: args.path,
            namespace: 'unused',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'unused' }, () => ({
            contents: 'module.exports = {};',
          }));
          builder.onResolve(
            { filter: /^(\.\.\/lib\/i18n\/client|@alga-psa\/ui\/lib\/i18n\/client|\.\/Pagination)$/ },
            (args) => ({
              path: args.path,
              namespace: 'fixture',
            }),
          );
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const useTranslation=()=>({t:key=>key}); export default ()=>null;',
          }));
        },
      },
      source,
    ],
  });
  for (const name of ['render', 'paged', 'transform', 'tickets']) {
    for (let trial = 0; trial < 3; trial++) {
      process.stdout.write(
        execFileSync(process.execPath, [outfile, name], {
          env: { ...process.env, NODE_ENV: 'production', TZ: 'UTC', NODE_PATH: path.resolve('node_modules') },
        }),
      );
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
