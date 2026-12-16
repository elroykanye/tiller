import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {installMail,service,watchFolder} from '../crates/providers/assets/native-mail.mjs';

test('an independent review gets its durable receipt after a slow project check',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-review-receipt-'));
  const receipt={chat_id:'reviewer',delivery:'peer:reviewer'};
  const calls=[];
  const server=createServer(socket=>socket.once('data',async data=>{
    calls.push(JSON.parse(data.toString()));
    await delay(8500);
    socket.end(JSON.stringify({result:receipt})+'\n');
  }));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  try{
    const response=await service({dir:join(root,'manager'),epoch:'fixture'},'manager','entry',
      'team_request_review',{taskId:'build'},'request');
    assert.deepEqual(response,receipt);
    assert.equal(calls.length,1);
    assert.equal(calls[0].request,'request');
  }finally{
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('pruned manager pulses do not recreate receipts from Pi history',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-pulse-'));
  const dir=join(root,'session');
  const key='team-job-pulse-12345';
  const entries=[{type:'custom_message',customType:'tiller.delivery',details:{key},id:'delivered'}];
  const handlers=new Map();
  const pi={registerTool(){},registerCommand(){},on(name,handler){handlers.set(name,handler);}};
  const context={isIdle:()=>true,sessionManager:{getSessionId:()=>'session',getEntries:()=>entries,getBranch:()=>entries,
    getLeafId:()=>'delivered',getSessionFile:()=>undefined},ui:{notify:message=>assert.fail(message)}};
  try{
    installMail(pi,{dir,epoch:'fixture'});
    handlers.get('session_start')({},context);
    await delay(50);
    const receipt=join(dir,'mail',key+'.received');
    assert.equal(existsSync(receipt),false);
    await writeFile(join(dir,'mail',key+'.json'),JSON.stringify({version:1,key,target:'session',source:'service',text:'check'}));
    for(let n=0;n<100&&!existsSync(receipt);n++)await delay(10);
    assert.equal(existsSync(receipt),true);
  }finally{
    handlers.get('session_shutdown')?.();
    await rm(root,{recursive:true,force:true});
  }
});

test('a settled continuation returns its final answer to the original assignment',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-'));
  const dir=join(root,'session');
  const handlers=new Map();
  const calls=[];
  const key='peer:3ece610e-62d7-4fee-beea-c05d52efe7cd';
  const branch=[
    {type:'custom_message',customType:'tiller.delivery',details:{key},id:'assigned'},
    {type:'message',message:{role:'assistant',content:[{type:'text',text:'Still checking.'}]}},
    {type:'custom_message',customType:'tiller.lane-continuation',details:{key},id:'continued'},
    {type:'message',message:{role:'assistant',content:[{type:'text',text:'The test passed.'}]},id:'answer'},
  ];
  const context={
    isIdle:()=>false,
    sessionManager:{getSessionId:()=>'session',getEntries:()=>branch,getBranch:()=>branch,
      getLeafId:()=>branch.at(-1).id},
    ui:{notify:message=>assert.fail(message)},
  };
  const pi={
    registerTool(){},registerCommand(){},
    on(name,handler){handlers.set(name,[...(handlers.get(name)??[]),handler]);},
  };
  const server=createServer(socket=>socket.once('data',data=>{
    calls.push(JSON.parse(data.toString()));
    socket.end('{"result":{}}\n');
  }));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  try{
    installMail(pi,{dir,epoch:'fixture'});
    handlers.get('session_start')[0]({},context);
    await handlers.get('agent_settled')[0]({aborted:false},context);
    assert.equal(calls.length,1);
    assert.equal(calls[0].operation,'delivery_settled');
    assert.equal(calls[0].entry,'answer');
    assert.deepEqual(calls[0].args,{key,reply:'The test passed.',delivery_entry:'assigned',aborted:false});
    branch[branch.length-1]={type:'message',message:{role:'assistant',stopReason:'error',content:[]},id:'failure'};
    await handlers.get('agent_settled')[0]({aborted:false},context);
    assert.equal(calls[1].args.reply,'The receiving session ended with a provider error.');
    assert.notEqual(calls[1].request,calls[0].request);
    await handlers.get('agent_settled')[0]({aborted:false},context);
    assert.equal(calls[2].request,calls[1].request);
  }finally{
    handlers.get('session_shutdown')[0]();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('a notification waits for Pi to settle without restricting the active human turn',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-'));
  const dir=join(root,'session');
  const handlers=new Map();
  const sent=[];
  let idle=false;
  const context={
    isIdle:()=>idle,
    sessionManager:{getSessionId:()=>'session',getEntries:()=>[],getBranch:()=>[],
      getLeafId:()=>'entry',getSessionFile:()=>undefined},
    ui:{notify:message=>assert.fail(message)},
  };
  const pi={
    registerTool(){},registerCommand(){},appendEntry(){},
    on(name,handler){handlers.set(name,handler);},
    async sendMessage(message,options){
      sent.push({message,options});
      idle=false;
      handlers.get('before_agent_start')({messageType:'custom'});
    },
  };
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true}}\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  try{
    installMail(pi,{dir,epoch:'fixture'});
    await writeFile(join(dir,'mail','background:fixture.json'),JSON.stringify({
      version:1,key:'background:fixture',target:'session',source:'fixture',text:'Exited',
    }));
    handlers.get('before_agent_start')({messageType:'user'});
    handlers.get('session_start')({},context);
    await delay(50);
    assert.equal(sent.length,0);
    assert.equal(handlers.get('tool_call')({toolName:'background_start'}),undefined);
    idle=true;
    handlers.get('agent_settled')({aborted:false},context);
    for(let i=0;i<100&&!sent.length;i++)await delay(10);
    assert.equal(sent.length,1);
    assert.deepEqual(sent[0].options,{triggerTurn:true});
    assert.equal(handlers.get('tool_call')({toolName:'background_start'}).block,true);
    await writeFile(join(dir,'stop-fixture'),'stop');
    await writeFile(join(dir,'mail','background:next.json'),JSON.stringify({
      version:1,key:'background:next',target:'session',source:'fixture',text:'Next exit',
    }));
    idle=true;
    handlers.get('agent_settled')({aborted:true},context);
    await delay(50);
    assert.equal(sent.length,1);
  }finally{
    handlers.get('session_shutdown')?.();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('a closing headless owner leaves new mail for its successor',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-'));
  const dir=join(root,'session');
  const handlers=new Map();
  let shuttingDown=false;
  let sent=0;
  const context={
    isIdle:()=>true,shutdown:()=>{shuttingDown=true;},
    sessionManager:{getSessionId:()=>'session',getEntries:()=>[],getBranch:()=>[],
      getLeafId:()=>'entry',getSessionFile:()=>undefined},
    ui:{notify:message=>assert.fail(message)},
  };
  const pi={
    registerTool(){},registerCommand(){},appendEntry(){},
    on(name,handler){handlers.set(name,[...(handlers.get(name)??[]),handler]);},
    async sendMessage(){sent++;},
  };
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true}}\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  const prior=process.env.TILLER_NATIVE_SURFACE;
  try {
    process.env.TILLER_NATIVE_SURFACE='headless';
    installMail(pi,{dir,epoch:'fixture'});
    for(const handler of handlers.get('session_start'))await handler({},context);
    for(const handler of handlers.get('agent_settled'))await handler({aborted:false},context);
    assert.equal(shuttingDown,true);
    await writeFile(join(dir,'mail','background:late.json'),JSON.stringify({
      version:1,key:'background:late',target:'session',source:'fixture',text:'A new delivery',
    }));
    await delay(75);
    assert.equal(sent,0);
  } finally {
    for(const handler of handlers.get('session_shutdown')??[])handler();
    if(prior===undefined)delete process.env.TILLER_NATIVE_SURFACE;
    else process.env.TILLER_NATIVE_SURFACE=prior;
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('a folder is still followed when Linux has no file watcher left',async()=>{
  const full=Object.assign(Error('EMFILE: too many open files, watch'),{code:'EMFILE'});
  let looks=0;
  const follow=watchFolder('/fixture',name=>{assert.equal(name,null);looks++;},()=>{throw full;},10);
  await delay(60);
  follow.close();
  assert.ok(looks>=2,`looked ${looks} times`);
  const closed=looks;
  await delay(40);
  assert.equal(looks,closed,'closing stops the timer');
  const missing=Object.assign(Error('no such folder'),{code:'ENOENT'});
  assert.throws(()=>watchFolder('/fixture',()=>{},()=>{throw missing;}),/no such folder/);
});

test('a file watcher that fails later hands over to the timer',async()=>{
  let fail,closes=0,looks=0;
  const start=()=>({on:(_,listener)=>{fail=listener;},close:()=>{closes++;}});
  const follow=watchFolder('/fixture',()=>{looks++;},start,10);
  await delay(30);
  assert.equal(looks,0);
  fail(Error('lost'));
  await delay(50);
  follow.close();
  assert.ok(looks>=2&&closes>=1);
});
