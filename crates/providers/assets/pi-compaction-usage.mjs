// Pi can route summarization to a model different from the chat model. Keep
// the resolved provider attached to the exact usage object from that call.
import { AsyncLocalStorage } from 'node:async_hooks';

export const compactionProviders = globalThis[Symbol.for('tiller.pi.compaction-providers')] ??= new WeakMap();

export function observeCompactionProvider(AgentSession) {
  const scope = new AsyncLocalStorage();
  const request = AgentSession.prototype._getSummarizationRequestAuth;
  const compact = AgentSession.prototype._runDefaultCompaction;
  AgentSession.prototype._getSummarizationRequestAuth = async function (...args) {
    const result = await request.apply(this, args);
    const current = scope.getStore();
    if (current) {
      current.provider = result?.model?.provider;
      const lease = globalThis[Symbol.for('tiller.native.owner')];
      if (lease?.isTeamSession?.()) {
        if (typeof current.provider !== 'string' || !current.provider) throw Error('Pi did not report the compaction provider.');
        let allowed = false;
        try { allowed = await lease.allowCompaction?.(current.provider) === true; } catch { /* A failed budget check must not start the request. */ }
        if (!allowed) throw Error('Compaction is on hold because the team or provider budget is reached or unavailable. Check Team settings and try again.');
      }
    }
    return result;
  };
  AgentSession.prototype._runDefaultCompaction = function (...args) {
    const current = {};
    return scope.run(current, async () => {
      const result = await compact.apply(this, args);
      if (result?.usage && typeof result.usage === 'object' && typeof current.provider === 'string' && current.provider)
        compactionProviders.set(result.usage, current.provider);
      return result;
    });
  };
}
