import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactionProviders, observeCompactionProvider } from '../crates/providers/assets/pi-compaction-usage.mjs';

test('compactions retain the resolved provider separately across concurrent calls', async () => {
  class Session {
    async _getSummarizationRequestAuth(model) {
      await new Promise(resolve => setTimeout(resolve, model.delay));
      return {model:{provider:model.provider}};
    }
    async _runDefaultCompaction(model) {
      await this._getSummarizationRequestAuth(model);
      return {usage:{input:1,output:2}};
    }
  }
  observeCompactionProvider(Session);
  const session = new Session();
  const [gpt, claude] = await Promise.all([
    session._runDefaultCompaction({provider:'openai-codex',delay:15}),
    session._runDefaultCompaction({provider:'claude-code-cli',delay:1}),
  ]);
  assert.equal(compactionProviders.get(gpt.usage),'openai-codex');
  assert.equal(compactionProviders.get(claude.usage),'claude-code-cli');
});

test('a team compaction checks the resolved provider before the summary call', async () => {
  const symbol=Symbol.for('tiller.native.owner');
  let requests=0;
  class Session {
    async _getSummarizationRequestAuth(model) { return {model}; }
    async _runDefaultCompaction(model) {
      await this._getSummarizationRequestAuth(model);
      requests++;
      return {usage:{input:1}};
    }
  }
  observeCompactionProvider(Session);
  globalThis[symbol]={isTeamSession:()=>true,allowCompaction:async provider=>provider==='claude-code-cli'};
  try {
    const session=new Session();
    await assert.rejects(session._runDefaultCompaction({provider:'openai-codex'}),/Compaction is on hold/);
    assert.equal(requests,0);
    await session._runDefaultCompaction({provider:'claude-code-cli'});
    assert.equal(requests,1);
    globalThis[symbol].allowCompaction=async()=>{throw Error('offline');};
    await assert.rejects(session._runDefaultCompaction({provider:'claude-code-cli'}),/Compaction is on hold/);
    assert.equal(requests,1);
  } finally { delete globalThis[symbol]; }
});
