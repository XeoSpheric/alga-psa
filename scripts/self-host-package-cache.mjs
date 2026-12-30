// Only for the shared, unbundled tsup preset. Imports stay as imports, so
// neighboring packages' implementation files cannot change these outputs.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

function digest(dir, files) {
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    const bytes = readFileSync(join(dir, file));
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}

function tree(dir) {
  return digest(
    dir,
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1)),
  );
}

export function packageCache(root) {
  const cache = join(root, '.nx/self-host/packages');
  mkdirSync(cache, { recursive: true });
  const common = digest(root, [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'packages/build-tools/tsup-preset.ts',
    'scripts/self-host-package-cache.mjs',
  ]);
  const runtime = [
    process.version,
    process.platform,
    process.arch,
    process.env.NODE_ENV,
    process.env.EDITION,
    process.env.NEXT_PUBLIC_EDITION,
  ];
  return async (cwd, build) => {
    const files = readdirSync(cwd).filter(
      (name) => name === 'package.json' || name === 'tsup.config.ts' || /^tsconfig.*\.json$/.test(name),
    );
    const inputs = JSON.stringify([common, runtime, digest(cwd, files), tree(join(cwd, 'src'))]);
    const stamp = join(cache, basename(cwd));
    const out = join(cwd, 'dist');
    if (existsSync(stamp) && existsSync(out)) {
      const previous = readFileSync(stamp, 'utf8');
      if (previous.startsWith(inputs + '\n') && previous === inputs + '\n' + tree(out)) return true;
    }
    await build();
    writeFileSync(stamp, inputs + '\n' + tree(out));
    return false;
  };
}
