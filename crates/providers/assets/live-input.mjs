import { AsyncLocalStorage } from 'node:async_hooks';

const prefix = '\0tiller:live:';
const resumePrefix = '\0tiller:resume:';
const turnPrefix = '\0tiller:turn:';
const recordType = 'tiller.live-input';
const interruptedType = 'tiller.live-input-interrupted';

export function installLiveInputReceipts(AgentSession, lease) {
  const scope = new AsyncLocalStorage();
  const gates = new WeakMap();
  const tagged = new WeakSet();
  const proto = AgentSession.prototype;
  const attachIdentity = session => {
    if (tagged.has(session.agent)) return;
    for (const operation of ['steer', 'followUp']) {
      const push = session.agent[operation];
      session.agent[operation] = function (message) {
        const pending = scope.getStore();
        if (pending?.session === session && !pending.resume && message.role === 'user') {
          message = {...message, tillerInputId:pending.input.id};
        }
        return push.call(this, message);
      };
    }
    const start = session.agent.prompt;
    session.agent.prompt = function (messages, images) {
      const pending = scope.getStore();
      if (pending?.session === session && (pending.resume || pending.initial)) {
        if (!Array.isArray(messages)) throw Error('Pi did not prepare messages for the tracked instruction.');
        // Pi can batch another user input with this request. Do not attach an
        // initial identity unless the initiating user message is unambiguous.
        if (pending.initial && messages.filter(message=>message.role === 'user').length !== 1)
          return start.call(this,messages,images);
        const index = messages.findLastIndex(message=>message.role === 'user');
        if (index < 0) throw Error('Pi did not prepare a user message for the resumed instruction.');
        const original = messages[index];
        const tagged = pending.initial
          ? {...messages[index],tillerRequestId:pending.input.id,tillerAttemptId:pending.input.attempt}
          : {...messages[index],tillerInputId:pending.input.id};
        // Pi's request-scope patch associates the prepared object with its
        // operation in a WeakMap. Preserve that owner when adding durable
        // request tags; otherwise a successful retry has no terminal receipt.
        const owner = session._tillerQueuedOwners?.get(original);
        if (owner) session._tillerQueuedOwners.set(tagged, owner);
        messages = messages.with(index, tagged);
      }
      return start.call(this,messages,images);
    };
    tagged.add(session.agent);
  };
  const prompt = proto.prompt;
  proto.prompt = function(text, options) {
    if (options?.source === 'rpc' && text.startsWith(turnPrefix)) {
      const payload = text.slice(turnPrefix.length);
      const id = payload.slice(0,32);
      const attempt = payload.slice(33,69);
      const body = payload.slice(70);
      if (!/^[0-9a-f]{32}$/i.test(id) || payload[32] !== ':' || payload[69] !== ':'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attempt)
          || !body || body.includes('\0') || !this.isIdle
          || this.sessionManager.getEntries().some(entry => entry.type === 'message'
            && entry.message?.role === 'user' && entry.message.tillerAttemptId === attempt)) {
        throw Error('This tracked instruction could not be safely started.');
      }
      attachIdentity(this);
      return scope.run({session:this,input:{id,attempt},initial:true},()=>prompt.call(this,body,options));
    }
    if (options?.source !== 'rpc' || !text.startsWith(resumePrefix)) {
      return prompt.call(this,text,options);
    }
    const payload = text.slice(resumePrefix.length);
    const id = payload.slice(0,32);
    const body = payload.slice(33);
    const entries = this.sessionManager.getEntries();
    const receipt = entries.find(entry => entry.type === 'custom' && entry.customType === recordType
      && entry.data?.id === id && entry.data.session === this.sessionManager.getSessionId());
    if (!/^[0-9a-f]{32}$/.test(id) || payload[32] !== ':' || receipt?.data.text !== body || !this.isIdle || options.images?.length
      || entries.some(entry => entry.type === 'message' && entry.message.role === 'user'
        && entry.message.tillerInputId === id)) {
      throw Error('Only a saved instruction that Pi has not consumed can be resumed.');
    }
    attachIdentity(this);
    return scope.run({session:this,input:receipt.data,resume:true},()=>prompt.call(this,body,options));
  };
  for (const [method, queue, action] of [
    ['steer', '_queueSteer', 'steer'],
    ['followUp', '_queueFollowUp', 'follow_up'],
  ]) {
    const enqueue = proto[queue];
    const submit = proto[method];
    // Pi 1.4.0 creates the exact user message in these two queue helpers.
    // The native queue, expansion and message persistence remain in Pi.
    if (typeof enqueue !== 'function') throw Error('Pi live input receipts require the supported queue hooks.');
    proto[queue] = function (text, images) {
      const tracked = scope.getStore();
      if (tracked?.session === this && !tracked.resume) {
        if (this.isIdle) throw Error('The turn already settled. Send again when ready.');
        if (images?.length) throw Error('Send attachments with a new prompt.');
        this.sessionManager.appendCustomEntry(recordType, {
          ...tracked.input, session:this.sessionManager.getSessionId(), epoch:lease.epoch,
        });
      }
      return enqueue.call(this, text, images);
    };
    proto[method] = function (text, images, options) {
      if (options?.source !== 'rpc' || !text.startsWith(prefix)) {
        return submit.call(this, text, images, options);
      }
      const payload = text.slice(prefix.length);
      const id = payload.slice(0,32);
      const body = payload.slice(33);
      if (!/^[0-9a-f]{32}$/.test(id) || payload[32] !== ':' || !body || body.includes('\0') || images?.length) {
        throw Error('Invalid tracked live input.');
      }
      const session = this;
      const run = async () => {
        const prior = session.sessionManager.getEntries().find(entry =>
          entry.type === 'custom' && entry.customType === recordType && entry.data?.id === id
          && entry.data.session === session.sessionManager.getSessionId());
        if (prior) {
          if (prior.data.text !== body || prior.data.action !== action) throw Error('Live input ID already used.');
          return 'queued';
        }
        attachIdentity(session);
        return scope.run({session, input:{id, action, text:body}}, () => submit.call(session,body,images,options));
      };
      const promise = (gates.get(session) ?? Promise.resolve()).then(run);
      gates.set(session,promise.catch(()=>{}));
      return promise;
    };
  }
  const emit = proto._emit;
  proto._emit = function(event) {
    if (event.type === 'agent_settled') {
      const pending = new Set();
      for (const entry of this.sessionManager.getBranch()) {
        if (entry.type === 'custom' && entry.customType === recordType && entry.data?.epoch === lease.epoch) {
          pending.add(entry.data.id);
        }
        if (entry.type === 'message' && entry.message.role === 'user') pending.delete(entry.message.tillerInputId);
        if (entry.type === 'custom' && entry.customType === interruptedType) {
          for (const id of entry.data.ids) pending.delete(id);
        }
      }
      if (pending.size) this.sessionManager.appendCustomEntry(interruptedType,{ids:[...pending]});
    }
    return emit.call(this,event);
  };
}
