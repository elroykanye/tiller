import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const preload = resolve(dirname(fileURLToPath(import.meta.url)), '../assets/provider-keys.mjs');
const driver = `
  const {pathToFileURL} = await import('node:url');
  const {readFileSync} = await import('node:fs');
  await import(pathToFileURL(process.argv[1]));
  const {RuntimeCredentials} = await import(pathToFileURL(process.env.WORKBENCH_PI_SDK.replace('index.js', 'core/runtime-credentials.js')));
  const result = await new RuntimeCredentials().read('fixture');
  process.stdout.write(JSON.stringify({result, remaining: readFileSync(0, 'utf8'), marker: process.env.TILLER_PROVIDER_KEYS_STDIN_BYTES ?? null}));
`;

function runWithFrame(t, frame, suffix, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tiller-key-frame-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, 'core'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'core', 'runtime-credentials.js'), 'export class RuntimeCredentials { hasRuntimeApiKey() { return false; } async read() { return null; } async list() { return []; } }');
  const input = Buffer.concat([Buffer.from(frame), Buffer.from(suffix)]);
  const env = {...process.env};
  delete env.TILLER_PROVIDER_KEYS_FD;
  return spawnSync(process.execPath, ['--input-type=module', '-e', driver, preload], {
    input,
    encoding: 'utf8',
    env: {...env, WORKBENCH_PI_SDK: join(root, 'index.js'), TILLER_PROVIDER_KEYS_STDIN_BYTES: String(Buffer.byteLength(frame)), ...overrides},
  });
}

test('reads exactly the key frame, leaving subsequent RPC input untouched', t => {
  const frame = JSON.stringify({fixture: 'synthetic-key'});
  const reply = runWithFrame(t, frame, '{"type":"get_state"}\n');
  assert.equal(reply.status, 0, reply.stderr);
  assert.deepEqual(JSON.parse(reply.stdout), {
    result: {type: 'api_key', key: 'synthetic-key'},
    remaining: '{"type":"get_state"}\n',
    marker: null,
  });
});

test('fails closed on truncated or conflicting frames', t => {
  const truncated = runWithFrame(t, '{}', '', {TILLER_PROVIDER_KEYS_STDIN_BYTES: '3'});
  assert.notEqual(truncated.status, 0);
  assert.match(truncated.stderr, /incomplete provider key frame/);
  const conflicting = runWithFrame(t, '{}', '', {TILLER_PROVIDER_KEYS_FD: '3'});
  assert.notEqual(conflicting.status, 0);
  assert.match(conflicting.stderr, /conflicting provider key transports/);
});
