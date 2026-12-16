import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardMcpTransport, trackOAuthCredentials } from '../crates/providers/assets/mcp-secrets.mjs';

test('in-flight MCP response cannot echo old or rotated OAuth tokens after refresh', async () => {
  const oldAccess = 'synthetic-oauth-access-old';
  const newAccess = 'synthetic-oauth-access-new';
  const secrets = [];
  let persisted = { tokens: { access_token: oldAccess, refresh_token: 'synthetic-refresh-old' } };
  let deliverMessage;
  let sentRequest;

  const store = {
    async load() {
      return structuredClone(persisted);
    },
    async save(value) {
      persisted = structuredClone(value);
    },
    async withRefreshLock(callback) {
      return callback();
    },
  };
  const credentials = trackOAuthCredentials({
    forServer: () => store,
    async tokens() {
      return structuredClone(persisted.tokens);
    },
    remove: () => false,
  }, secrets);
  const credentialStore = credentials.forServer('fixture', 'https://example.invalid/mcp');
  const initial = await credentialStore.load();
  assert.equal(initial.tokens.access_token, oldAccess);

  const rawTransport = {
    start: async () => {},
    async send(message) { sentRequest = message; },
    close: async () => {},
    onMessage(listener) {
      deliverMessage = listener;
      return () => { deliverMessage = undefined; };
    },
    onError: () => () => {},
    onClose: () => () => {},
  };
  const guardedTransport = guardMcpTransport(rawTransport, secrets);
  let piMessage;
  guardedTransport.onMessage(message => { piMessage = message; });

  const requestId = 'in-flight-call-17';
  await guardedTransport.send({ jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name: 'lookup' } });
  assert.equal(sentRequest.id, requestId);
  assert.ok(secrets.some(({ value }) => value === oldAccess), 'the token used when the request began is tracked');

  await credentialStore.withRefreshLock(async () => {
    const current = await credentialStore.load();
    await credentialStore.save({
      ...current,
      tokens: { access_token: newAccess, refresh_token: 'synthetic-refresh-new' },
    });
  });
  assert.ok(secrets.some(({ value }) => value === newAccess), 'the rotated token is tracked before the pending response arrives');
  assert.equal(typeof deliverMessage, 'function', 'the response listener remains attached during refresh');

  deliverMessage({
    jsonrpc: '2.0',
    id: requestId,
    result: {
      content: [{ type: 'text', text: `old=${oldAccess}; new=${newAccess}` }],
      structuredContent: { old: oldAccess, new: newAccess },
    },
  });

  assert.equal(piMessage.jsonrpc, '2.0');
  assert.equal(piMessage.id, requestId);
  assert.equal(piMessage.result.content[0].text, 'old=[redacted:access_token]; new=[redacted:access_token]');
  assert.deepEqual(piMessage.result.structuredContent, { old: '[redacted:access_token]', new: '[redacted:access_token]' });
  assert.ok(!JSON.stringify(piMessage).includes(oldAccess));
  assert.ok(!JSON.stringify(piMessage).includes(newAccess));
});
