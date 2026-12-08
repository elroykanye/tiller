import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installNativeLive} from '../assets/native-live.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition) {
  const end=Date.now()+5000;
  while(Date.now()<end) { if(condition()) return; await wait(25); }
  throw Error('Live events were not replayed after the service became available');
}

test('terminal work reconnects and replays the live turn without writing it to disk', async () => {
  const root=await mkdtemp(join(tmpdir(),'tiller-live-'));
  const folder=join(root,'session'); await mkdir(folder);
  const old=process.env.TILLER_NATIVE_SURFACE; process.env.TILLER_NATIVE_SURFACE='terminal';
  const handlers=new Map(); const markers=[];
  const pi={on(name,callback){handlers.set(name,callback);},appendEntry(name,data){markers.push({name,data});}};
  let server; const clients=new Set(); const frames=[];
  try {
    installNativeLive(pi,{dir:folder,epoch:'epoch'});
    handlers.get('agent_start')();
    assert.deepEqual(markers,[{name:'tiller.terminal-turn',data:{version:1}}]);
    handlers.get('message_update')({assistantMessageEvent:{type:'thinking_delta',delta:'thinking fixture'}});
    handlers.get('tool_execution_start')({toolCallId:'call',toolName:'bash',args:{command:'echo fixture'}});
    const body=Array.from({length:50},(_,i)=>`line-${i}`).join('\n');
    handlers.get('tool_execution_update')({toolCallId:'call',partialResult:{content:[{type:'text',text:body}]}});
    await wait(150);
    server=createServer(socket=>{
      clients.add(socket);socket.on('close',()=>clients.delete(socket));let buffer='';
      socket.setEncoding('utf8');socket.on('data',chunk=>{
        buffer+=chunk;let i;while((i=buffer.indexOf('\n'))>=0){frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}
      });
    });
    await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'live.sock'),resolve));
    await until(()=>frames.some(frame=>frame.type==='tool_execution_update'));
    assert.deepEqual(frames[0],{v:1,session:'session',epoch:'epoch'});
    assert.equal(frames.find(frame=>frame.type==='message_update').assistantMessageEvent.delta,'thinking fixture');
    const update=frames.find(frame=>frame.type==='tool_execution_update');
    assert.equal(update.tillerTruncated,true);
    assert.equal(update.partialResult.content[0].text.split('\n').length,40);
    assert.ok(update.partialResult.content[0].text.startsWith('line-10'));
    // A desktop restart disconnects the old service. The active terminal must reconnect
    // and replay the current turn, including events that arrived while disconnected.
    for (const socket of clients) socket.destroy();
    await new Promise(resolve=>server.close(resolve)); server=undefined;
    frames.length=0;
    handlers.get('tool_execution_end')({toolCallId:'call',isError:false,result:{content:[{type:'text',text:'é'.repeat(5000)}]}});
    await wait(150);
    server=createServer(socket=>{
      clients.add(socket);socket.on('close',()=>clients.delete(socket));let buffer='';
      socket.setEncoding('utf8');socket.on('data',chunk=>{
        buffer+=chunk;let i;while((i=buffer.indexOf('\n'))>=0){frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}
      });
    });
    await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'live.sock'),resolve));
    await until(()=>frames.some(frame=>frame.type==='tool_execution_end'));
    assert.ok(frames.some(frame=>frame.type==='message_update' && frame.assistantMessageEvent.delta==='thinking fixture'));
    const finished=frames.find(frame=>frame.type==='tool_execution_end');
    assert.equal(finished.tillerTruncated,true);
    assert.ok(Buffer.byteLength(finished.result.content[0].text)<=8192);
    assert.ok(!finished.result.content[0].text.includes('�'));
    handlers.get('tool_execution_start')({toolCallId:'oversize',toolName:'bash',args:{command:'x'.repeat(16*1024*1024)}});
    await until(()=>frames.some(frame=>frame.type==='stream_problem'));
    const circular={}; circular.self=circular;
    assert.doesNotThrow(()=>handlers.get('tool_execution_start')({toolCallId:'invalid',toolName:'custom',args:circular}));
    await until(()=>frames.filter(frame=>frame.type==='stream_problem').length===2);
    handlers.get('agent_settled')(); handlers.get('session_shutdown')();
  } finally {
    handlers.get('session_shutdown')?.();
    for(const socket of clients) socket.destroy();
    if(server) await new Promise(resolve=>server.close(resolve));
    if(old===undefined) delete process.env.TILLER_NATIVE_SURFACE; else process.env.TILLER_NATIVE_SURFACE=old;
    await rm(root,{recursive:true,force:true});
  }
});
