import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {sandboxStdio} from '../assets/mcp.mjs';

test('an interpreter can read its named script without exposing its parent folder', {skip: process.platform !== 'linux'}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-mcp-script-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const script = join(root, 'server.py');
  writeFileSync(script, 'import os\nprint("SCRIPT_OK", os.path.exists("' + join(root, 'neighbor') + '"))\n');
  writeFileSync(join(root, 'neighbor'), 'not mounted');
  const config = sandboxStdio('fixture', {command:'/usr/bin/python3', args:['-u', script]}, join(root, 'state', 'mcp'));
  const result = spawnSync(config.command, config.args, {cwd:config.cwd, encoding:'utf8', timeout:5000});
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'SCRIPT_OK False');
});

test('script mounts reject private paths, aliases, and hard-linked files', {skip: process.platform !== 'linux'}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-mcp-script-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const secrets = join(root, '.secrets');
  mkdirSync(secrets);
  const secret = join(secrets, 'server.py');
  writeFileSync(secret, 'private');
  const alias = join(root, 'alias.py');
  symlinkSync(secret, alias);
  const hardlink = join(root, 'hardlink.py');
  linkSync(secret, hardlink);
  for (const path of [secret, alias, hardlink]) {
    assert.throws(() => sandboxStdio('fixture', {command:'/usr/bin/python3', args:[path]}, join(root, 'state', 'mcp')), /outside credential and private state/);
  }
});

test('a Node server script can start without access to adjacent files', {skip: process.platform !== 'linux'}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-mcp-script-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const script = join(root, 'server.mjs');
  writeFileSync(script, `import {existsSync} from 'node:fs'; console.log('NODE_OK', existsSync(${JSON.stringify(join(root, 'neighbor'))}));`);
  writeFileSync(join(root, 'neighbor'), 'not mounted');
  const config = sandboxStdio('fixture', {command:process.execPath, args:[script]}, join(root, 'state', 'mcp'));
  const result = spawnSync(config.command, config.args, {cwd:config.cwd, encoding:'utf8', timeout:5000});
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'NODE_OK false');
});

test('a local script can import a sibling from an explicitly shared folder', {skip: process.platform !== 'linux'}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-mcp-script-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const code = join(root, 'code');
  mkdirSync(code);
  const script = join(code, 'server.py');
  writeFileSync(script, 'from helper import value\nprint(value)\n');
  writeFileSync(join(code, 'helper.py'), 'value = "SHARED_MODULE_OK"\n');
  const config = sandboxStdio('fixture', {command:'/usr/bin/python3', args:[script]}, join(root, 'state', 'mcp'), [code]);
  const result = spawnSync(config.command, config.args, {cwd:config.cwd, encoding:'utf8', timeout:5000});
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'SHARED_MODULE_OK');
});

test('inline interpreter code does not turn its arguments into file mounts', {skip: process.platform !== 'linux'}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-mcp-script-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const candidate = join(root, 'value.py');
  writeFileSync(candidate, 'not an executable script argument');
  const config = sandboxStdio('fixture', {command:'/usr/bin/python3', args:['-c', 'print(1)', candidate]}, join(root, 'state', 'mcp'));
  assert.ok(!config.args.includes(candidate) || config.args.indexOf(candidate) > config.args.indexOf('--'));
});
