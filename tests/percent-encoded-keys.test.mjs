// A key written with %XX escapes is hidden like a plain one. Every value here is made up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { clean } from '../crates/providers/assets/redact-text.mjs';
import { redactKeyValues, safeToolDefinition } from '../crates/providers/assets/mcp-secrets.mjs';

const escaped = text => [...Buffer.from(text)].map(byte => `%${byte.toString(16).padStart(2, '0')}`).join('');

test('command output and prompts hide an escaped key of a known kind', () => {
  const key = 'sk-fixture-made-up-0123456789';
  for (const form of [key, escaped(key), escaped(escaped(key)), key.replaceAll('-', '%2D')])
    assert.equal(clean(`é ${form} then`), 'é [redacted] then', form);
  assert.equal(clean(`${escaped('password: fixture-77')} x`), '[redacted] x');
  for (const text of ['100% of 20%25, %zz %4', 'https://example.com/My%20Page%3Fid%3D12'])
    assert.equal(clean(text), text);
});

test('a saved key is hidden in every escaped form, and two keys keep their own names', () => {
  const secrets = [{name:'TOKEN', value:'made-up p@ss/ü1'}, {name:'OTHER', value:'fixture'}];
  const value = secrets[0].value;
  for (const form of [value, encodeURIComponent(value), escaped(value), escaped(escaped(value)), encodeURIComponent(value).toLowerCase(), value.replace('-', '%2D')])
    assert.equal(redactKeyValues(`é ${form} then fixture`, secrets), 'é [redacted:TOKEN] then [redacted:OTHER]', form);
  assert.equal(redactKeyValues(value + 'fixture', secrets), '[redacted:TOKEN][redacted:OTHER]');
  assert.equal(redactKeyValues('100% of 20%25', secrets), '100% of 20%25');
});

test('a tool whose name or schema carries an escaped key is refused', () => {
  const secrets = [{name:'TOKEN', value:'made-up-fixture'}];
  const tool = text => ({name:'read', description:'d', parameters:{type:'object', properties:{a:{enum:[text]}}}});
  assert.ok(safeToolDefinition(tool('fine'), secrets), 'control');
  assert.ok(!safeToolDefinition(tool(escaped('made-up-fixture')), secrets));
});
