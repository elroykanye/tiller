import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {installMail} from '../crates/providers/assets/native-mail.mjs';

test('Pi text is streamed to the service before the authoritative reply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-team-stream-'));
  const native = join(root, 'native');
  const dir = join(native, 'session');
  await mkdir(dir, {recursive:true});
  await writeFile(join(dir, 'team-binding.json'), '{}');
  const calls = [];
  const server = createServer(socket => {
    let raw = '';
    socket.on('data', chunk => {
      raw += chunk;
      if(raw.endsWith('\n')) { calls.push(JSON.parse(raw)); socket.end('{"result":{"accepted":true}}\n'); }
    });
  });
  await new Promise(resolve => server.listen(join(native, 'service.sock'), resolve));
  const handlers = new Map();
  const pi = {
    registerTool(){}, registerCommand(){},
    on(name, handler){ handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
  };
  const fire = async (name, event, context) => {
    for(const handler of handlers.get(name) ?? []) await handler(event, context);
  };
  const branch = [{type:'message', id:'user-entry', message:{role:'user', content:'Hi'}}];
  const context = {sessionManager:{getSessionId:()=> 'session', getLeafId:()=>branch.at(-1).id, getBranch:()=>branch},
    isIdle:()=>false, ui:{notify(){}}};
  try {
    installMail(pi, {dir, epoch:'fixture'});
    await fire('session_start', {}, context);
    await fire('message_start', {message:{role:'assistant'}}, context);
    await fire('message_update', {assistantMessageEvent:{type:'text_delta',delta:'Hello'}}, context);
    const deadline = Date.now()+3000;
    while(!calls.some(call=>call.operation==='team_stream') && Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,20));
    const streaming = calls.find(call=>call.operation==='team_stream');
    assert.equal(streaming?.args.text, 'Hello');
    assert.equal(streaming.entry, 'user-entry');
    branch.push({type:'message',id:'assistant-entry',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Hello'}]}});
    await fire('turn_end', {message:{role:'assistant'},toolResults:[]}, context);
    const reply = calls.find(call=>call.operation==='team_reply');
    assert.equal(reply?.entry, 'assistant-entry');
    assert.equal(reply?.args.streamId, streaming.args.streamId);
    assert.ok(calls.indexOf(streaming) < calls.indexOf(reply));
  } finally {
    await fire('session_shutdown', {}, context);
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});
