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
const columns = Array.from({length:10}, (_,i) => ({title:'Column '+i, dataIndex:'col'+i}));
const data = Array.from({length:100}, (_,id)=>({id:String(id),...Object.fromEntries(columns.map(c=>[c.dataIndex,c.title+' row '+id]))}));
const start = performance.now();
let htmlBytes;
for (let i=0;i<5;i++) {
  const html = renderToStaticMarkup(React.createElement(DataTable, {id:'inventory', data, columns, pagination:false, pageSize:100}));
  htmlBytes = Buffer.byteLength(html);
  if ((html.match(/<td /g)||[]).length !== 1000 || !html.includes('Column 9 row 99')) throw Error('incomplete table');
}
console.log(JSON.stringify({name:'render',cells:5000,htmlBytes,ms:performance.now()-start,peakRssKiB:process.resourceUsage().maxRSS}));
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
  for (const name of ['table', 'billing']) {
    for (let trial = 0; trial < 3; trial++) {
      process.stdout.write(execFileSync(process.execPath, [outfile, name]));
    }
  }
  await build({
    stdin: { contents: tableWorkload, resolveDir: process.cwd() },
    platform: 'node',
    bundle: true,
    outfile,
    jsx: 'automatic',
    packages: 'external',
    plugins: [
      {
        name: 'table-fixture',
        setup(builder) {
          builder.onResolve({ filter: /^(\.\.\/lib\/i18n\/client|\.\/Pagination)$/ }, (args) => ({
            path: args.path,
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const useTranslation=()=>({t:key=>key}); export default ()=>null;',
          }));
        },
      },
      source,
    ],
  });
  for (let trial = 0; trial < 3; trial++) {
    process.stdout.write(
      execFileSync(process.execPath, [outfile], {
        env: { ...process.env, NODE_ENV: 'production', NODE_PATH: path.resolve('node_modules') },
      }),
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
