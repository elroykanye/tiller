import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export function observeCacheWarming(CacheWarmer) {
  const activeRefresh = new AsyncLocalStorage();
  const observed = new WeakSet();
  const lastStatus = new WeakMap();
  const report = event => process.stderr.write('TILLER_PI_CACHE ' + JSON.stringify(event) + '\n');
  function reportStatus(warmer) {
    const status = warmer.status;
    const event = {
      state: status.state, reason: status.reason?.slice(0, 180),
      decision: status.decision?.action, phase: status.decision?.phase,
      next_warm_at: status.state === 'scheduled' ? status.nextWarmAt : undefined,
      extension_override: status.extensionOverride || undefined,
    };
    const key = JSON.stringify(event);
    if (lastStatus.get(warmer) !== key) {
      lastStatus.set(warmer, key);
      report(event);
    }
  }

  // CacheWarmer uses these two adapters only for its own requests and usage.
  // The agent's normal provider calls keep the original runtime and options.
  const start = CacheWarmer.prototype.start;
  CacheWarmer.prototype.start = function (...args) {
    if (!observed.has(this)) {
      observed.add(this);
      const models = this.models;
      const history = this.sessionManager;
      this.models = { streamSimple: (...request) => {
        const refresh = activeRefresh.getStore();
        if (refresh) {
          refresh.phase = refresh.run.phase;
          refresh.id = randomUUID();
          report({refresh: 'started', phase: refresh.phase, refresh_id: refresh.id});
          reportStatus(this);
        }
        return models.streamSimple(...request);
      } };
      this.sessionManager = {
        getBranch: () => history.getBranch(),
        appendUsage: (...item) => {
          const entry = history.appendUsage(...item);
          const refresh = activeRefresh.getStore();
          if (refresh && entry?.kind === 'cache_warm') {
            refresh.recorded = true;
            const {input, output, cacheRead, cacheWrite} = entry.usage;
            report({refresh: 'completed', phase: refresh.phase, refresh_id: refresh.id, usage: {input, output, cacheRead, cacheWrite}});
          }
          return entry;
        },
      };
    }
    const result = start.apply(this, args);
    reportStatus(this);
    return result;
  };

  const refresh = CacheWarmer.prototype.refresh;
  CacheWarmer.prototype.refresh = async function (run) {
    const receipt = {run, recorded:false};
    try {
      if (process.env.TILLER_NATIVE_RECOVERY_ONLY) {
        this.stop('Recovery does not start provider requests');
        return;
      }
      const lease = globalThis[Symbol.for('tiller.native.owner')];
      if (lease?.isTeamSession?.()) {
        let allowed = false;
        try { allowed = await lease.allowCacheWarm?.() === true; } catch { /* No extra provider call when the check fails. */ }
        if (!allowed) { this.stop('Team is paused or its budget check is unavailable'); return; }
      }
      return await activeRefresh.run(receipt, () => refresh.call(this, run));
    } finally {
      if (receipt.id && !receipt.recorded) report({refresh: 'unconfirmed', phase: receipt.phase, refresh_id: receipt.id});
      reportStatus(this);
    }
  };

  for (const name of ['stop', 'onAgentSettled', 'onModeChanged']) {
    const update = CacheWarmer.prototype[name];
    CacheWarmer.prototype[name] = function (...args) {
      const result = update.apply(this, args);
      reportStatus(this);
      return result;
    };
  }
}
