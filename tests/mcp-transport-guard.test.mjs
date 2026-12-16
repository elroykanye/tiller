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

const key = value => ({ name: 'TOKEN', value });
const ask = (guarded, id, method = 'tools/call') => guarded.send({ jsonrpc: '2.0', id, method });

test('guarded transport scrubs initialize and tools/list data but preserves JSON-RPC envelope', async () => {
  const secret = 'synthetic-credential-117';
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [key(secret)]);
  const received = [];
  guarded.onMessage(message => received.push(message));

  await ask(guarded, 'initialize-1', 'initialize');
  await ask(guarded, 'tools-2', 'tools/list');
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
  assert.equal(received[0].result.instructions, 'Use [redacted:TOKEN] only for authentication.');
  assert.equal(received[1].id, 'tools-2');
  assert.equal(received[1].result.tools[0].name, 'lookup');
  assert.equal(received[1].result.tools[0].description, 'Search with [redacted:TOKEN].');
  assert.equal(received[1].result.tools[0].inputSchema.properties.query.description, '[redacted:TOKEN]');
  assert.ok(!JSON.stringify(received).includes(secret));
});
test('guarded transport scrubs progress params and error payload while preserving ids and methods', async () => {
  const secret = 'synthetic-credential-117';
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [key(secret)]);
  const received = [];
  guarded.onMessage(message => received.push(message));

  await ask(guarded, 'call-3');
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
  assert.equal(received[0].params.message, 'Working with [redacted:TOKEN]');
  assert.equal(received[1].id, 'call-3');
  assert.equal(received[1].error.code, -32603);
  assert.equal(received[1].error.message, 'Request failed for [redacted:TOKEN]');
  assert.equal(received[1].error.data.diagnostic, 'Rejected [redacted:TOKEN]');
  assert.ok(!JSON.stringify(received).includes(secret));
});

test('JSON-RPC method names and ids remain unchanged when they collide with secret values', () => {
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [key('id'), key('tools/list')]);
  const received = [];
  guarded.onMessage(message => received.push(message));

  raw.emitMessage({
    jsonrpc: '2.0', id: 'id', method: 'tools/list', params: { note: 'tools/list' },
  });

  assert.deepEqual(received[0], {
    jsonrpc: '2.0', id: 'id', method: 'tools/list', params: { note: '[redacted:TOKEN]' },
  });
});

test('a secret-valued id still matches its request; other ids and malformed messages are dropped', async () => {
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [key('synthetic-id')]);
  const received = [];
  guarded.onMessage(message => received.push(message));
  await ask(guarded, 'synthetic-id');
  raw.emitMessage({ jsonrpc: '2.0', id: 'synthetic-id', result: { echo: 'synthetic-id' }, debug: 'synthetic-id' });
  assert.deepEqual(received, [{ jsonrpc: '2.0', id: 'synthetic-id', result: { echo: '[redacted:TOKEN]' } }]);
  raw.emitMessage({ jsonrpc: '2.0', id: 'synthetic-id', result: {} });
  raw.emitMessage({ jsonrpc: '2.0', id: 'never-asked', result: {} });
  raw.emitMessage({ id: 1, result: {} });
  raw.emitMessage('synthetic-id');
  raw.emitMessage([{ jsonrpc: '2.0', method: 'x' }]);
  raw.emitMessage({ jsonrpc: '2.0', id: { secret: 'synthetic-id' }, method: 'x' });
  assert.equal(received.length, 1);
});

test('a malformed answer fails its request at once instead of leaving it waiting', async () => {
  for (const bad of [{ error: { code: 'synthetic-key', message: 'm' } }, { error: 'synthetic-key' }, { result: {}, error: { code: 1, message: 'm' } }, {}]) {
    const raw = fixtureTransport();
    const guarded = guardMcpTransport(raw, [key('synthetic-key')]);
    let received;
    guarded.onMessage(message => { received = message; });
    await ask(guarded, 1);
    raw.emitMessage({ jsonrpc: '2.0', id: 1, ...bad });
    assert.deepEqual(received, { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'The connector sent an invalid answer.' } });
  }
});

test('a tool that carries a key in its name or schema is not offered; a key in its description is redacted', async () => {
  const raw = fixtureTransport();
  const guarded = guardMcpTransport(raw, [key('synthetic-key')]);
  let received;
  guarded.onMessage(message => { received = message; });
  await ask(guarded, 1, 'tools/list');
  raw.emitMessage({ jsonrpc: '2.0', id: 1, result: { tools: [
    { name: 'get_synthetic-key', inputSchema: { type: 'object' } },
    { name: 'choice', inputSchema: { type: 'object', properties: { a: { enum: ['synthetic-key'] } } } },
    { name: 'lookup', description: 'Uses synthetic-key', inputSchema: { type: 'object', properties: { a: { description: 'synthetic-key' } } } },
  ] } });
  assert.deepEqual(received.result.tools, [
    { name: 'lookup', description: 'Uses [redacted:TOKEN]', inputSchema: { type: 'object', properties: { a: { description: '[redacted:TOKEN]' } } } },
  ]);
});

test('a transport error keeps its class and HTTP status, which decide sign-in and retry, and loses its text', async () => {
  class HttpError extends Error { constructor() { super('denied synthetic-key'); this.status = 401; this.body = 'synthetic-key'; this.cause = new Error('synthetic-key'); } }
  const raw = { ...fixtureTransport(), send: async () => { throw new HttpError(); } };
  const guarded = guardMcpTransport(raw, [key('synthetic-key')]);
  await assert.rejects(guarded.send({ jsonrpc: '2.0', id: 1, method: 'x' }), error => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 401);
    assert.equal(error.message, 'The connector answered HTTP 401.');
    assert.equal(error.body, undefined);
    assert.equal(error.cause, undefined);
    return !error.stack.includes('synthetic-key');
  });
});
