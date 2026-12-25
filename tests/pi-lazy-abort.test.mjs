import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lazyStream } from '../crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/api/lazy.js';

const model={api:'fixture',provider:'fixture',id:'fixture'};
const collect=async stream=>{
  const events=[];
  for await(const event of stream)events.push(event);
  return {events,result:await stream.result()};
};

test('a setup rejection is aborted only when it is the exact matching signal reason',async()=>{
  const controller=new AbortController();
  controller.abort();
  const stopped=lazyStream(model,async()=>{throw controller.signal.reason;},undefined,controller.signal);
  const stoppedResult=await collect(stopped);
  assert.equal(stoppedResult.result.stopReason,'aborted');
  assert.equal(stoppedResult.events.at(-1)?.reason,'aborted');
  const unrelated=new DOMException(controller.signal.reason.message,'AbortError');
  const failed=lazyStream(model,async()=>{throw unrelated;},undefined,controller.signal);
  const failedResult=await collect(failed);
  assert.equal(failedResult.result.stopReason,'error');
  assert.equal(failedResult.events.at(-1)?.reason,'error');
  assert.equal(failedResult.result.errorMessage,controller.signal.reason.message);
  const active=new AbortController();
  const ordinary=new Error('ordinary setup failure');
  const normal=await collect(lazyStream(model,async()=>{throw ordinary;},undefined,active.signal));
  assert.equal(normal.result.stopReason,'error');
  assert.equal(normal.events.at(-1)?.reason,'error');
  const forwarding={async *[Symbol.asyncIterator](){throw controller.signal.reason;}};
  const forwardResult=await collect(lazyStream(model,async()=>forwarding,undefined,controller.signal));
  assert.equal(forwardResult.result.stopReason,'error');
  assert.equal(forwardResult.events.at(-1)?.reason,'error');
});
