#!/usr/bin/env node
// Cold builds on a single core: avoid a fresh Nx executor and npm process
// for every tsup invocation. Keep Nx as the authority on dependency order.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packageCache } from './self-host-package-cache.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (command, args, cwd = root) =>
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      NX_DAEMON: 'false',
      NX_TUI: 'false',
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE || join(root, '.nx/self-host/compile'),
    },
  });
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'alga-deps-'));
try {
  const plan = join(temp, 'tasks.json');
  run(join(root, 'node_modules/.bin/nx'), ['build-deps', 'server', '--graph=' + plan]);
  const { tasks, graph } = read(plan);
  const visited = new Set();
  const steps = [];
  const reuse = packageCache(root);
  let reused = 0;
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const { projectRoot, target } = tasks.tasks[id];
    // The production image never runs the dev simulators or the separately
    // built email-service container. Server tests import both.
    if (id === 'server:build') throw new Error('The dependency graph contains a cycle back to server:build');
    if (projectRoot.startsWith('packages/emulators/') || projectRoot === 'services/email-service') return;
    for (const dependency of tasks.dependencies[id]) visit(dependency);
    const config = graph.nodes[target.project].data.targets[target.target];
    if (config.executor === 'nx:noop') return;
    const cwd = resolve(root, projectRoot);
    const { scripts } = read(join(cwd, 'package.json'));
    const { command, script } = config.options;
    const npmBuild =
      (config.executor === 'nx:run-script' && script === 'build') ||
      (config.executor === 'nx:run-commands' && command === 'npm run build');
    const directTsup = config.executor === 'nx:run-commands' && command === 'tsup';
    const simpleBuild = npmBuild && scripts.build === 'tsup' && !scripts.prebuild && !scripts.postbuild;
    if (directTsup || simpleBuild) {
      steps.push(async () => {
        // Only the shared preset sets absWorkingDir per package. Keep all
        // other configs isolated so their relative paths remain correct.
        const configFile = join(cwd, 'tsup.config.ts');
        if (!existsSync(configFile) || !readFileSync(configFile, 'utf8').includes('../build-tools/tsup-preset')) {
          return run(join(root, 'node_modules/.bin/tsup'), ['--silent'], cwd);
        }
        const hit = await reuse(cwd, async () => {
          process.chdir(cwd);
          try {
            const { build } = await import('tsup');
            await build({ silent: true });
          } finally {
            process.chdir(root);
          }
        });
        if (hit) reused++;
      });
    } else if (npmBuild) {
      steps.push(() => run('npm', ['run', 'build'], cwd));
    } else {
      throw new Error('Unrecognized dependency target ' + id + '. Use the default Nx build.');
    }
  }
  visit('server:build-deps');
  if (!steps.length) throw new Error('No production dependency tasks found');
  console.log('Building %d production dependencies serially', steps.length);
  for (const step of steps) await step();
  console.log('Reused %d verified package builds', reused);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
