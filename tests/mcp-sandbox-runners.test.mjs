// npx and uvx are not single files: npx needs the npm package around it, uvx starts the uv beside it. With Node from nvm
// and uv from its installer both sit in the home folder, which the sandbox hides, so every such server failed (walk, 17 Dec).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sandboxStdio } from '../crates/providers/assets/mcp.mjs';

const scene = async run => {
  const base = await mkdtemp(join(tmpdir(), 'tiller-runners-'));
  try { await mkdir(join(base, 'profile', 'connectors'), {recursive:true}); await run(base, join(base, 'profile', 'connectors')); }
  finally { await rm(base, {recursive:true, force:true}); }
};
const start = (command, root, args = []) => {
  const config = sandboxStdio('fixture', {command, args}, root);
  const {status, stdout, stderr} = spawnSync(config.command, config.args, {cwd:config.cwd, env:{}, encoding:'utf8', timeout:20000});
  return {status, stdout, stderr};
};
const executable = async (path, text) => { await writeFile(path, text); await chmod(path, 0o755); };

test('a command from an npm package starts with its whole package, and sees nothing beside it', () => scene(async (base, root) => {
  const modules = join(base, 'node', 'lib', 'node_modules');
  for (const [name, dir] of [['runner', join(modules, 'runner')], ['scoped', join(modules, '@scope', 'runner')]]) {
    await mkdir(join(dir, 'bin'), {recursive:true}); await mkdir(join(dir, 'lib'));
    await writeFile(join(dir, 'package.json'), '{}');
    await writeFile(join(dir, 'lib', 'part.js'), 'module.exports = "whole package";');
    await writeFile(join(modules, 'neighbour.txt'), 'private');
    await executable(join(dir, 'bin', 'cli.js'), `#!/usr/bin/env node
console.log(require('../lib/part.js'), require('fs').existsSync(${JSON.stringify(join(modules, 'neighbour.txt'))}));`);
    await mkdir(join(base, 'bin'), {recursive:true});
    await symlink(join(dir, 'bin', 'cli.js'), join(base, 'bin', name));
    const result = start(join(base, 'bin', name), root);
    assert.equal(result.stdout, 'whole package false\n', result.stderr);
  }
}));

test('uvx starts with the uv beside it, and another program gets no neighbour', () => scene(async (base, root) => {
  const bin = join(base, 'bin'); await mkdir(bin);
  const look = `#!/bin/sh\nif [ -x "${bin}/uv" ]; then "${bin}/uv"; else echo none; fi\n`;
  await executable(join(bin, 'uv'), '#!/bin/sh\necho uv ran\n');
  await executable(join(bin, 'uvx'), look); await executable(join(bin, 'other'), look);
  assert.equal(start(join(bin, 'uvx'), root).stdout, 'uv ran\n');
  assert.equal(start(join(bin, 'other'), root).stdout, 'none\n');
}));

test('a package inside a private folder is still refused', () => scene(async (base, root) => {
  const dir = join(root, 'node_modules', 'runner'); await mkdir(dir, {recursive:true});
  await executable(join(dir, 'cli.js'), '#!/usr/bin/env node\n');
  assert.throws(() => sandboxStdio('fixture', {command:join(dir, 'cli.js'), args:[]}, root), /outside credential and private state/);
}));
