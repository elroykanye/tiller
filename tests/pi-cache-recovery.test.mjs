import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeCacheWarming } from '../crates/providers/assets/pi-cache.mjs';

test('recovery-only never issues a cache warming request', async () => {
  let requests = 0;
  class Warmer {
    status = { state: 'idle' };
    start() {}
    stop() {}
    onAgentSettled() {}
    onModeChanged() {}
    async refresh() { requests++; }
  }
  observeCacheWarming(Warmer);
  const old = process.env.TILLER_NATIVE_RECOVERY_ONLY;
  process.env.TILLER_NATIVE_RECOVERY_ONLY = 'peer:fixture';
  try { await new Warmer().refresh({phase:'idle'}); assert.equal(requests, 0); }
  finally { if (old === undefined) delete process.env.TILLER_NATIVE_RECOVERY_ONLY; else process.env.TILLER_NATIVE_RECOVERY_ONLY = old; }
});
