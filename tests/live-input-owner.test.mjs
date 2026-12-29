import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installLiveInputReceipts} from '../crates/providers/assets/live-input.mjs';

test('tagging a tracked prompt preserves its exact Pi operation owner', async () => {
  class Session {
    constructor() {
      this.isIdle = true;
      this._tillerQueuedOwners = new WeakMap();
      this.sessionManager = {getEntries: () => [], getSessionId: () => 'session'};
      this.agent = {
        steer() {}, followUp() {},
        prompt: messages => { this.sent = messages; },
      };
    }
    prompt(text) {
      const message = {role:'user',content:[{type:'text',text}]};
      this.original = message;
      this.owner = {operationId:'operation-a',revision:4};
      this._tillerQueuedOwners.set(message,this.owner);
      return this.agent.prompt([message]);
    }
    _queueSteer() {} _queueFollowUp() {} steer() {} followUp() {} _emit() {}
  }
  installLiveInputReceipts(Session,{epoch:'epoch'});
  const session = new Session();
  const request = '0123456789abcdef0123456789abcdef';
  const attempt = '00000000-0000-4000-8000-000000000001';
  await session.prompt(`\0tiller:turn:${request}:${attempt}:retry input`,{source:'rpc'});
  const tagged = session.sent[0];
  assert.notEqual(tagged,session.original);
  assert.equal(tagged.tillerRequestId,request);
  assert.equal(tagged.tillerAttemptId,attempt);
  assert.equal(session._tillerQueuedOwners.get(tagged),session.owner);
  assert.equal(session._tillerQueuedOwners.get({role:'user'}),undefined);
});
