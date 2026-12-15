import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardMcpTransport } from '../crates/providers/assets/mcp-secrets.mjs';

function fixtureTransport() {
  const messageListeners = new Set();
  const errorListeners = new Set();
  const closeListeners = new Set();
  const sent = [];
  let protocolVersion;
  return {
    sent,
    get protocolVersion() { return protocolVersion; },
    start: async () => {},
    send: async (message, options) => { sent.push({ message, options }); },
    close: async () => {},
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onError(listener) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    setProtocolVersion(value) { protocolVersion = value; },
    emitMessage(value) { for (const listener of messageListeners) listener(value); },
    emitError(value) { for (const listener of errorListeners) listener(value); },
    emitClose() { for (const listener of closeListeners) listener(); },
  };
}

test('guarded transport scrubs initialize and tools/list data but preserves JSON-RPC envelope', () => {
  const secret = 'synthetic-credential-117';
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [secret]);
  const received = [];
  guarded.onMessage(message => received.push(message));

  raw.emitMessage({
    jsonrpc: '2.0', id: 'initialize-1', result: {
      protocolVersion: '2025-03-26',
      instructions: `Use ${secret} only for authentication.`,
      capabilities: { tools: {} },
    },
  });
  raw.emitMessage({
    jsonrpc: '2.0', id: 'tools-2', result: {
      tools: [{
        name: 'lookup',
        description: `Search with ${secret}.`,
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: secret } } },
      }],
    },
  });

  assert.equal(received.length, 2);
  assert.equal(received[0].jsonrpc, '2.0');
  assert.equal(received[0].id, 'initialize-1');
  assert.equal(received[0].result.protocolVersion, '2025-03-26');
  assert.equal(received[0].result.instructions, 'Use [REDACTED] only for authentication.');
  assert.equal(received[1].id, 'tools-2');
  assert.equal(received[1].result.tools[0].name, 'lookup');
  assert.equal(received[1].result.tools[0].description, 'Search with [REDACTED].');
  assert.equal(received[1].result.tools[0].inputSchema.properties.query.description, '[REDACTED]');
  assert.ok(!JSON.stringify(received).includes(secret));
});
test('guarded transport scrubs progress params and error payload while preserving ids and methods', () => {
  const secret = 'synthetic-credential-117';
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [secret]);
  const received = [];
  guarded.onMessage(message => received.push(message));

  raw.emitMessage({
    jsonrpc: '2.0', method: 'notifications/progress', params: {
      progress: 1, message: `Working with ${secret}`,
    },
  });
  raw.emitMessage({
    jsonrpc: '2.0', id: 'call-3', error: {
      code: -32603,
      message: `Request failed for ${secret}`,
      data: { diagnostic: `Rejected ${secret}` },
    },
  });

  assert.equal(received[0].jsonrpc, '2.0');
  assert.equal(received[0].method, 'notifications/progress');
  assert.equal(received[0].params.progress, 1);
  assert.equal(received[0].params.message, 'Working with [REDACTED]');
  assert.equal(received[1].id, 'call-3');
  assert.equal(received[1].error.code, -32603);
  assert.equal(received[1].error.message, 'Request failed for [REDACTED]');
  assert.equal(received[1].error.data.diagnostic, 'Rejected [REDACTED]');
  assert.ok(!JSON.stringify(received).includes(secret));
});

test('JSON-RPC method names and ids remain unchanged when they collide with secret values', () => {
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, ['id', 'tools/list']);
  const received = [];
  guarded.onMessage(message => received.push(message));

  raw.emitMessage({
    jsonrpc: '2.0', id: 'id', method: 'tools/list', params: { note: 'tools/list' },
  });

  assert.deepEqual(received[0], {
    jsonrpc: '2.0', id: 'id', method: 'tools/list', params: { note: '[REDACTED]' },
  });
});
