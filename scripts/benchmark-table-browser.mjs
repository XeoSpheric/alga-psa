// Production React in headless Chromium. No live tenant or network calls.
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const revision = process.argv[2];
const result = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { DataTable } from './packages/ui/src/components/DataTable';
    const root = createRoot(document.getElementById('root'));
    const columns = Array.from({length:10}, (_,i)=>({title:'Column '+i,dataIndex:'col'+i}));
    const rows = Array.from({length:100}, (_,id)=>({id:String(id),...Object.fromEntries(columns.map(c=>[c.dataIndex,c.title+' row '+id]))}));
    const render = data => {
      const start = performance.now();
      flushSync(() => root.render(<DataTable compact persistPageSize={false} id="inventory" data={data} columns={columns} pagination={false} pageSize={100}/>));
      document.body.getBoundingClientRect();
      return performance.now()-start;
    };
    const median = list => list.sort((a,b)=>a-b)[Math.floor(list.length/2)];
    const mount = render(rows);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const unchanged=[], changed=[];
      for (let i=0;i<15;i++){
        unchanged.push(render(rows));
        const next=rows.slice();
        next[0]={...rows[0],col0:'change '+i};
        changed.push(render(next));
        if (!document.body.textContent.includes('change '+i)) throw Error('Stale cell');
        render(rows);
      }
      if (document.querySelectorAll('td').length!==1000 || !document.body.textContent.includes('Column 9 row 99')) throw Error("Incomplete table " + document.querySelectorAll("td").length);
      window.results={mount,unchanged:median(unchanged),changed:median(changed)};
    }));
  `,
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic',
  minify: true,
  platform: 'browser',
  bundle: true,
  write: false,
  outfile: 'table.js',
  plugins: [
    {
      name: 'fixture',
      setup(builder) {
        builder.onResolve({ filter: /^(\.\.\/lib\/i18n\/client|\.\/Pagination)$/ }, (args) => ({
          path: args.path,
          namespace: 'stub',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const useTranslation=()=>({t:key=>key});export default ()=>null;',
        }));
        if (revision)
          builder.onLoad({ filter: /\/packages\/ui\/src\/.*\.(tsx?|css)$/ }, ({ path: file }) => ({
            contents: execFileSync('git', ['show', revision + ':' + path.relative(process.cwd(), file)], {
              encoding: 'utf8',
            }),
            loader: path.extname(file).slice(1),
          }));
      },
    },
  ],
});
const js = result.outputFiles.find((f) => f.path.endsWith('.js'));
const css = result.outputFiles.find((f) => f.path.endsWith('.css'));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  console.log(JSON.stringify({ browser: browser.version(), scriptGzipBytes: gzipSync(js.contents).length }));
  for (let trial = 0; trial < 5; trial++) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.error(e));
    await page.route('http://table.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
    );
    await page.goto('http://table.test/');
    if (css) await page.addStyleTag({ content: css.text });
    await page.addScriptTag({ content: js.text });
    await page.waitForFunction(() => window.results);
    console.log(JSON.stringify(await page.evaluate(() => window.results)));
    await page.close();
  }
} finally {
  await browser.close();
}
