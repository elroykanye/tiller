import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackOAuthCredentials } from '../crates/providers/assets/mcp-secrets.mjs';

test('OAuth tracking observes async load and records rotated values before async save under refresh lock', async () => {
  const observed = [];
  const initial = {
    tokens: {
      access_token: 'synthetic-access-old',
      refresh_token: 'synthetic-refresh-old',
      id_token: 'synthetic-id-old',
    },
    clientInformation: { client_secret: 'synthetic-client-secret' },
    codeVerifier: 'synthetic-code-verifier',
    oauthState: 'synthetic-oauth-state',
  };
  const rotated = {
    ...initial,
    tokens: {
      access_token: 'synthetic-access-new',
      refresh_token: 'synthetic-refresh-new',
      id_token: 'synthetic-id-new',
    },
  };
  let persisted = structuredClone(initial);
  let refreshLockHeld = false;
  let saveStarted = false;

  const store = {
    async load() {
      return structuredClone(persisted);
    },
    async save(value) {
      saveStarted = true;
      for (const token of [
        'synthetic-access-new',
        'synthetic-refresh-new',
        'synthetic-id-new',
      ]) {
        assert.ok(observed.some(({ value }) => value === token), `${token} is tracked before persistence`);
      }
      assert.ok(refreshLockHeld, 'rotated credentials are saved while the refresh lock is held');
      await Promise.resolve();
      persisted = structuredClone(value);
    },
    async withRefreshLock(fn) {
      refreshLockHeld = true;
      try {
        return await fn();
      } finally {
        refreshLockHeld = false;
      }
    },
  };
  const credentials = {
    forServer: () => store,
    async tokens() {
      return structuredClone(persisted.tokens);
    },
    remove: () => false,
  };
  const tracked = trackOAuthCredentials(credentials, observed);
  const serverStore = tracked.forServer('fixture', 'https://example.invalid/mcp');

  await serverStore.load();
  for (const token of [
    'synthetic-access-old',
    'synthetic-refresh-old',
    'synthetic-id-old',
    'synthetic-client-secret',
    'synthetic-code-verifier',
    'synthetic-oauth-state',
  ]) {
    assert.ok(observed.some(({ value }) => value === token), `${token} is tracked after async load`);
  }

  await serverStore.withRefreshLock(async () => {
    const current = await serverStore.load();
    await serverStore.save({ ...current, tokens: rotated.tokens });
  });
  assert.equal(saveStarted, true);
  assert.equal(persisted.tokens.access_token, 'synthetic-access-new');
  assert.equal(persisted.tokens.refresh_token, 'synthetic-refresh-new');
  assert.equal(persisted.tokens.id_token, 'synthetic-id-new');

  await tracked.tokens('fixture', 'https://example.invalid/mcp');
  for (const token of ['synthetic-access-new', 'synthetic-refresh-new', 'synthetic-id-new']) {
    assert.ok(observed.some(({ value }) => value === token), `${token} is tracked by the current tokens accessor`);
  }
});
