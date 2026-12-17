// Variables typed for one added MCP server (decided 16 Dec). A secret arrives as null in the config and by name in the
// key handoff; a plain value is in the config itself.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { redactKeyValues, resolveVariables, variableAllowed } from '../crates/providers/assets/mcp-secrets.mjs';
import { prepareServers } from '../crates/providers/assets/mcp-discovery.mjs';
import { sandboxStdio } from '../crates/providers/assets/mcp.mjs';

const table = JSON.parse(await readFile(new URL('./fixtures/mcp-variable-names.json', import.meta.url), 'utf8'));

test('variable names follow the shared table', () => {
  for (const name of table.allowed) assert.equal(variableAllowed(name), true, name);
  for (const name of Object.keys(table.refused)) assert.equal(variableAllowed(name), false, JSON.stringify(name));
});

test('a refused name or an unread secret stops that server', () => {
  assert.throws(() => resolveVariables('one', {variables:{LD_PRELOAD:'x'}}, {}), /variable/i);
  assert.throws(() => resolveVariables('one', {variables:{API_TOKEN:null}}, {}), /variable/i);
  assert.throws(() => resolveVariables('one', {variables:{TOKEN:'x'}, env:{TOKEN:'y'}}, {}), /variable/i);
});

// The app's side of the handoff: one answer to whoever knows the nonce.
const prepare = async (servers, keys) => {
  const base = await mkdtemp(join(tmpdir(), 'tiller-variables-')), root = join(base, 'profile', 'connectors');
  await mkdir(root, {recursive:true});
  const path = join(base, 'keys.sock');
  const socket = createServer(client => client.once('data', () => client.end(JSON.stringify(keys))));
  await new Promise(resolve => socket.listen(path, resolve));
  process.env.TILLER_MCP_KEY_SOCKET = path; process.env.TILLER_MCP_KEY_NONCE = 'fixture';
  try { return {base, ...await prepareServers({sdk:undefined, root, servers, project:undefined, useAccount() {}, sandboxStdio})}; }
  finally { await new Promise(resolve => socket.close(resolve)); }
};

test('the real process gets its own values, and no other server’s value or provider key', async () => {
  const look = 'env | sort';
  const server = (name, variables) => ({name, config:{type:'stdio', command:'/bin/sh', args:['-c', look], variables}});
  const {base, servers, secrets, unavailable} = await prepare(
    [server('one', {TOKEN:null, PORT:'3000', ODD:'a$HOME!'}), server('two', {TOKEN:null, OPENAI_API_KEY:null})],
    {'one/TOKEN':'synthetic-one', 'two/TOKEN':'synthetic-two', 'two/OPENAI_API_KEY':'synthetic-typed-here'});
  try {
    assert.deepEqual(unavailable, []);
    const {resolveConfigValueOrThrow} = await import(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/core/resolve-config-value.js', import.meta.url));
    process.env.OPENAI_API_KEY = 'synthetic-provider-key';
    const seen = Object.fromEntries(servers.map(({name, config}) => {
      // As Pi does: it resolves each value, and Tiller's transport passes nothing else on.
      const env = Object.fromEntries(Object.entries(config.env).map(([key, value]) => [key, resolveConfigValueOrThrow(value, 'fixture')]));
      const {stdout, stderr} = spawnSync(config.command, config.args, {cwd:config.cwd, env, encoding:'utf8'});
      assert.ok(stdout, stderr);
      return [name, stdout];
    }));
    assert.match(seen.one, /^TOKEN=synthetic-one$/m); assert.match(seen.one, /^PORT=3000$/m); assert.match(seen.one, /^ODD=a\$HOME!$/m);
    assert.match(seen.two, /^TOKEN=synthetic-two$/m); assert.match(seen.two, /^OPENAI_API_KEY=synthetic-typed-here$/m);
    assert.ok(!/synthetic-two|OPENAI/.test(seen.one) && !/synthetic-one|synthetic-provider-key|PORT/.test(seen.two));
    const said = redactKeyValues('synthetic-one synthetic-two 3000', secrets);
    assert.equal(said, '[redacted:TOKEN] [redacted:TOKEN] 3000', 'a secret is hidden under its plain name, a plain value is not hidden');
  } finally { delete process.env.OPENAI_API_KEY; await rm(base, {recursive:true, force:true}); }
});

test('a server whose secret could not be read is left out, and the others start', async () => {
  const server = (name, variables) => ({name, config:{type:'stdio', command:'/bin/sh', args:[], variables}});
  const {base, servers, unavailable} = await prepare([server('one', {TOKEN:null}), server('two', {TOKEN:null}), server('three', {PORT:'1'})], {'two/TOKEN':'synthetic-two'});
  await rm(base, {recursive:true, force:true});
  assert.deepEqual(unavailable, ['one']);
  assert.deepEqual(servers.map(({name}) => name), ['two', 'three']);
});
