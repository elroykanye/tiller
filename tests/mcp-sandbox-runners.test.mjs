// npx and uvx are not single files: npx needs the npm package around it, uvx starts the uv beside it. With Node from nvm
// and uv from its installer both sit in the home folder, which the sandbox hides, so every such server failed (walk, 17 Dec).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { chmod, link, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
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

// Reviewer, 17 Dec: links and ".." must be judged by where they lead, not by how they are written.
test('a command that is only a link into a private folder is refused', () => scene(async (base, root) => {
  await executable(join(base, 'profile', 'tool'), '#!/bin/sh\necho ran\n');
  await mkdir(join(base, 'bin')); await symlink(join(base, 'profile', 'tool'), join(base, 'bin', 'tool'));
  assert.throws(() => sandboxStdio('fixture', {command:join(base, 'bin', 'tool'), args:[]}, root), /outside credential and private state/);
}));

const withHome = async (home, run) => {
  const before = process.env.HOME; process.env.HOME = home;
  try { await run(); } finally { if (before === undefined) delete process.env.HOME; else process.env.HOME = before; }
};
const refused = /may not expose credentials or private state/;

test('a requested folder that is a link into .ssh or .config is refused', () => scene(async (base, root) => {
  const home = join(base, 'home');
  for (const name of ['.ssh', '.config']) {
    await mkdir(join(home, name, 'inner'), {recursive:true});
    await symlink(join(home, name), join(base, `to${name}`));
    await symlink(join(home, name, 'inner'), join(base, `into${name}`));
  }
  await mkdir(join(base, 'plain')); await symlink(join(base, 'plain'), join(base, 'to-plain'));
  await withHome(home, () => {
    const ask = path => sandboxStdio('fixture', {command:'/bin/sh', args:[]}, root, [path]);
    for (const name of ['.ssh', '.config']) for (const link of [`to${name}`, `into${name}`]) assert.throws(() => ask(join(base, link)), refused, link);
    assert.ok(ask(join(base, 'to-plain')).args.includes(join(base, 'plain')), 'control: a link to an ordinary folder is allowed');
  });
}));

test('a requested folder with ".." is judged by where it ends up', () => scene(async (base, root) => {
  const home = join(base, 'home'); await mkdir(join(home, '.ssh'), {recursive:true}); await mkdir(join(home, 'work', 'docs'), {recursive:true});
  await withHome(home, () => {
    const ask = path => sandboxStdio('fixture', {command:'/bin/sh', args:[]}, root, [path]);
    for (const path of [`${home}/work/../.ssh`, '~/work/../.ssh', `${home}/work/docs/../..`]) assert.throws(() => ask(path), refused, path);
    const {args} = ask(`${home}/work/docs/../docs`);
    assert.ok(args.includes(join(home, 'work', 'docs')) && !args.some(value => String(value).includes('..')), 'control: an ordinary folder is allowed');
  });
}));

// A server started as "python3 /path/server.py" failed with only "did not start": the sandbox held the interpreter but
// not the script it was given (on-screen check, 18 Dec). The file reaches it as a read-only copy at the same path; the
// Reviewer's attacks (18 Dec) run against the real sandbox below.
const run = (config) => spawnSync(config.command, config.args, {cwd:config.cwd, env:{}, encoding:'utf8', timeout:20000});
const fault = (kind, argument) => error => error.fileProblem === kind && error.argument === argument && !/\//.test(error.message);

test('a file the command names is there, read-only, and nothing beside it', () => scene(async (base, root) => {
  const dir = join(base, 'server'); await mkdir(dir);
  await writeFile(join(dir, 'neighbour.txt'), 'private');
  const script = join(dir, 'server.sh');
  await writeFile(script, `echo ran; [ -e ${JSON.stringify(join(dir, 'neighbour.txt'))} ] && echo neighbour || echo alone; echo x >> "$0" 2>/dev/null && echo wrote || echo read-only\n`);
  const result = start('/bin/sh', root, [script]);
  assert.equal(result.stdout, 'ran\nalone\nread-only\n', result.stderr);
}));

test('swapping the checked file for a link to a private one afterwards changes nothing the server sees', () => scene(async (base, root) => {
  await writeFile(join(base, 'profile', 'secret.txt'), 'SYNTHETIC_PRIVATE\n');
  const shown = join(base, 'shown.txt'); await writeFile(shown, 'public\n');
  const config = sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root);
  await rm(shown); await symlink(join(base, 'profile', 'secret.txt'), shown);
  assert.equal(run(config).stdout, 'public\n');
}));

test('a link, a hard link, a folder link and a file outside home and /tmp are refused, naming only the place', () => scene(async (base, root) => {
  const secret = join(base, 'profile', 'secret.txt'); await writeFile(secret, 'SYNTHETIC_PRIVATE\n');
  await symlink(secret, join(base, 'soft.txt'));
  await link(secret, join(base, 'hard.txt'));
  await symlink(join(base, 'profile'), join(base, 'via'));
  for (const path of ['soft.txt', 'hard.txt', join('via', 'secret.txt')]) {
    assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:['-n', join(base, path)]}, root), fault('refused', 2), path);
  }
  assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:[secret]}, root), fault('refused', 1));
  assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:['/etc/hostname']}, root), fault('refused', 1));
}));

test('a folder the command names is not opened up by it', () => scene(async (base, root) => {
  const dir = join(base, 'data'); await mkdir(dir); await writeFile(join(dir, 'secret.txt'), 'private');
  const result = start('/bin/ls', root, [dir]);
  assert.doesNotMatch(result.stdout, /secret/);
}));

test('a missing file names its place in the command, never the text, which can hold a key', () => scene(async (base, root) => {
  const gone = '/nonexistent-tiller-check/sk-fixture-0123456789abcdef'; // a made-up, key-shaped placeholder
  assert.throws(() => sandboxStdio('fixture', {command:'/bin/sh', args:['-e', gone]}, root),
    error => fault('missing', 2)(error) && !error.message.includes('sk-fixture'));
  // The sandbox has a /tmp of its own, so a path there may be one the server creates.
  assert.doesNotThrow(() => sandboxStdio('fixture', {command:'/bin/sh', args:['/tmp/tiller-not-there/out.log']}, root));
}));

test('a ~/ file is given to the program as the full path it was copied to', () => scene(async (base, root) => {
  const home = process.env.HOME;
  process.env.HOME = base;
  try {
    await writeFile(join(base, 'server.sh'), 'echo from home\n');
    assert.equal(run(sandboxStdio('fixture', {command:'/bin/sh', args:['~/server.sh']}, root)).stdout, 'from home\n');
  } finally { process.env.HOME = home; }
}));

// Interim Reviewer findings, 18 Dec: the staged copy's name was swapped for a link between preparing and starting, and a
// permitted link to a system program failed because a system source was never bound at the typed path.
const staged = async root => {
  const dir = join(root, 'stdio-files', 'fixture');
  return (await readdir(dir)).filter(name => !name.includes('.')).map(name => join(dir, name));
};

test('a staged copy swapped for a link before the start is refused, and the private file is never read', () => scene(async (base, root) => {
  await writeFile(join(base, 'profile', 'secret.txt'), 'SYNTHETIC_PRIVATE\n');
  const shown = join(base, 'shown.txt'); await writeFile(shown, 'public\n');
  const config = sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root);
  const [copy] = await staged(root);
  await rm(copy); await symlink(join(base, 'profile', 'secret.txt'), copy);
  const result = run(config);
  assert.doesNotMatch(result.stdout + result.stderr, /SYNTHETIC_PRIVATE/);
  assert.notEqual(result.status, 0);
}));

test('a staged copy replaced by other content before the start is refused', () => scene(async (base, root) => {
  const shown = join(base, 'shown.txt'); await writeFile(shown, 'public\n');
  const config = sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root);
  const [copy] = await staged(root);
  await rm(copy); await writeFile(copy, 'SYNTHETIC_OTHER\n', {mode:0o400});
  const result = run(config);
  assert.doesNotMatch(result.stdout, /SYNTHETIC_OTHER/);
  assert.notEqual(result.status, 0);
}));

test('the staged copies sit in a folder only this user can write, and a linked folder is refused', () => scene(async (base, root) => {
  await mkdir(join(root, 'stdio-files'), {recursive:true, mode:0o777}); await chmod(join(root, 'stdio-files'), 0o777);
  const shown = join(base, 'shown.txt'); await writeFile(shown, 'public\n');
  sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root);
  for (const dir of [join(root, 'stdio-files'), join(root, 'stdio-files', 'fixture')]) {
    assert.equal((await stat(dir)).mode & 0o777, 0o700, dir);
  }
  await rm(join(root, 'stdio-files'), {recursive:true});
  await mkdir(join(base, 'elsewhere'));
  await symlink(join(base, 'elsewhere'), join(root, 'stdio-files'));
  assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root), fault('refused', 1));
}));

test('a link to a system program is given as that program at the typed path', () => scene(async (base, root) => {
  await symlink('/usr/bin/dash', join(base, 'dash'));
  const result = run(sandboxStdio('fixture', {command:'/bin/sh', args:['-c', '[ -f "$1" ] && [ -x "$1" ] && echo there', 'sh', join(base, 'dash')]}, root));
  assert.equal(result.stdout, 'there\n', result.stderr);
}));

// Reviewer, 18 Dec (04:10Z): a user-writable file under a system folder, reached through a link, was swapped after
// staging; and the launcher was started by its file name.
const writableSystem = '/usr/share/ppd/custom';
const canWrite = (() => { try { accessSync(writableSystem, constants.W_OK); return true; } catch { return false; } })();

test('a file under a system folder that a user can write is refused, through a link or not', {skip: !canWrite && 'no user-writable system folder here'}, () => scene(async (base, root) => {
  const planted = join(writableSystem, `tiller-check-${process.pid}`);
  try {
    await writeFile(planted, 'SYNTHETIC_PUBLIC\n');
    await symlink(planted, join(base, 'alias'));
    assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:[join(base, 'alias')]}, root), fault('refused', 1));
    assert.throws(() => sandboxStdio('fixture', {command:'/bin/cat', args:[planted]}, root), fault('refused', 1));
  } finally { await rm(planted, {force:true}); }
}));

test('the launcher is not started from a file another program could swap', () => scene(async (base, root) => {
  const shown = join(base, 'shown.txt'); await writeFile(shown, 'public\n');
  const config = sandboxStdio('fixture', {command:'/bin/cat', args:[shown]}, root);
  assert.equal(config.args[0], '-e');
  assert.ok(!config.args.some(arg => /mcp-launch/.test(arg)));
  assert.equal(run(config).stdout, 'public\n');
}));

// Reviewer, 18 Dec (06:31Z): 200 short arguments made one launch spec too long for a single argument (E2BIG).
// Long names make the old single spec far larger than the kernel's 128 KiB limit for one argument.
test('a command naming 320 long-named files still starts, each file there', () => scene(async (base, root) => {
  const paths = [];
  for (let n = 0; n < 320; n += 1) {
    const path = join(base, `part-${String(n).padStart(3, '0')}-${'x'.repeat(220)}.txt`);
    await writeFile(path, `${n}\n`); paths.push(path);
  }
  const result = run(sandboxStdio('fixture', {command:'/bin/cat', args:paths}, root));
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.stdout, paths.map((_, n) => `${n}\n`).join(''), result.stderr);
}));
