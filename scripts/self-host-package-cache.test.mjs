import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageCache } from './self-host-package-cache.mjs';

test('reuses only complete outputs built from matching inputs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'alga-package-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, 'packages/example');
  for (const dir of ['packages/build-tools', 'packages/example/src/lib', 'scripts']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const file of [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'scripts/self-host-package-cache.mjs',
    'packages/build-tools/tsup-preset.ts',
    'packages/example/package.json',
    'packages/example/tsup.config.ts',
  ])
    writeFileSync(join(root, file), '{}');
  const src = join(pkg, 'src/lib/main.ts');
  const output = join(pkg, 'dist/main.js');
  writeFileSync(src, 'v1');
  const build = t.mock.fn(async () => {
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(output, 'compiled');
  });
  const run = () => packageCache(root)(pkg, build);
  assert.equal(await run(), false);
  assert.equal(await run(), true);
  writeFileSync(output, 'unexpected contents');
  assert.equal(await run(), false);
  rmSync(output);
  assert.equal(await run(), false);
  writeFileSync(src, 'v2');
  await assert.rejects(
    packageCache(root)(pkg, async () => {
      throw new Error('failed build');
    }),
  );
  assert.equal(await run(), false);
  writeFileSync(join(root, 'package-lock.json'), '{"changed":true}');
  assert.equal(await run(), false);
  assert.equal(await run(), true);
  assert.equal(build.mock.callCount(), 5);
});
