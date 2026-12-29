import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {installNativeLive} from '../crates/providers/assets/native-live.mjs';

test('live work sends its writer identity before buffered events', {skip:process.platform==='win32',timeout:5000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-live-'));
  const session=join(root,'session');
  await mkdir(session);
  const frames=[];
  const server=createServer(socket=>{
    let buffer=''; socket.setEncoding('utf8');
    socket.on('data',data=>{
      buffer+=data;
      for(;;){const end=buffer.indexOf('\n');if(end<0)break;frames.push(JSON.parse(buffer.slice(0,end)));buffer=buffer.slice(end+1);}
    });
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'live.sock'),resolve));
  const old=process.env.TILLER_NATIVE_SURFACE;
  process.env.TILLER_NATIVE_SURFACE='headless';
  const handlers=new Map();
  const pi={on(name,fn){handlers.set(name,fn);}};
  const waitFor=async count=>{const deadline=Date.now()+2500;while(frames.length<count){if(Date.now()>deadline)throw Error('Live frames did not arrive.');await new Promise(resolve=>setTimeout(resolve,10));}};
  try{
    installNativeLive(pi,{dir:session,epoch:'fixture'});
    handlers.get('agent_start')({},{});
    handlers.get('message_update')({assistantMessageEvent:{type:'text_delta',delta:'hello'}});
    await waitFor(3);
    assert.deepEqual(frames.slice(0,3),[
      {v:1,session:'session',epoch:'fixture'},
      {type:'agent_start'},
      {type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'hello'}},
    ]);
    handlers.get('agent_settled')();
    await waitFor(4);
    assert.equal(frames[3].type,'agent_settled');
  }finally{
    handlers.get('session_shutdown')?.();
    if(old===undefined)delete process.env.TILLER_NATIVE_SURFACE;else process.env.TILLER_NATIVE_SURFACE=old;
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});
