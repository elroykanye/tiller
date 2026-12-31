import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rename,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {installMail,service,watchFolder} from '../crates/providers/assets/native-mail.mjs';

test('a failed team usage receipt survives restart and is retried before another model request',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-usage-retry-'));
  const dir=join(root,'session'),calls=[],notices=[];
  const server=createServer(socket=>socket.once('data',data=>{
    const call=JSON.parse(data.toString());calls.push(call);
    if(call.operation==='team_usage' && calls.filter(c=>c.operation==='team_usage').length<=2)
      socket.end('{"error":"temporary failure"}\n');
    else socket.end(JSON.stringify({result:['team_request','team_cache_warm','team_compaction_gate'].includes(call.operation)?{allowed:true}:{receipt:true}})+'\n');
  }));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  const entry={type:'message',id:'reply-1',message:{role:'assistant',usage:{input:1}}};
  const history=[entry];
  let aborted=0;
  const context={isIdle:()=>false,sessionManager:{getSessionId:()=>'session',getLeafId:()=>history.at(-1).id,getBranch:()=>history,getEntries:()=>history},
    model:{provider:'fixture',id:'model'},ui:{notify:message=>notices.push(message)},abort:()=>{aborted++;}};
  const lease={dir,epoch:'fixture',unqueuedUsage:new Set()};
  function start(){
    const handlers=new Map();
    installMail({registerTool(){},registerCommand(){},on(name,handler){handlers.set(name,handler);}},lease);
    handlers.get('session_start')({},context);
    return handlers;
  }
  let handlers;
  try{
    await mkdir(dir);await writeFile(join(dir,'team-binding.json'),'{}');
    handlers=start();
    await handlers.get('turn_end')({message:entry.message,toolResults:[]});
    assert.match(notices[0],/temporary failure/);
    assert.equal(existsSync(join(dir,'usage-pending','cmVwbHktMQ.pending')),true);
    handlers.get('session_shutdown')();
    handlers=start();
    await handlers.get('before_provider_request')({},context);
    assert.equal(aborted,1);
    assert.equal(existsSync(join(dir,'usage-pending','cmVwbHktMQ.pending')),true);
    await handlers.get('before_provider_request')({},context);
    assert.equal(aborted,1);
    assert.deepEqual(calls.map(c=>c.operation),['team_reply','team_usage','team_usage','team_usage','team_request']);
    assert.equal(calls[1].request,calls[2].request);
    assert.equal(calls[1].request,calls[3].request);
    assert.equal(existsSync(join(dir,'usage-pending','cmVwbHktMQ.pending')),false);
    const compacted={type:'compaction',id:'compact-1',usage:{input:3,output:2}};
    history.push(compacted);
    await handlers.get('session_compact')({compactionEntry:compacted},context);
    assert.equal(calls.at(-2).operation,'team_usage');
    assert.equal(calls.at(-2).entry,'compact-1');
    assert.equal(calls.at(-1).operation,'lifecycle_checkpoint');
    history.push({type:'usage',id:'warm-1',kind:'cache_warm',usage:{cacheRead:9}});
    lease.onTeamUsage('warm-1');
    for(let n=0;n<100 && !calls.some(c=>c.operation==='team_usage' && c.entry==='warm-1');n++)await delay(10);
    assert.ok(calls.some(c=>c.operation==='team_usage' && c.entry==='warm-1'));
    assert.equal(await lease.allowCacheWarm(),true);
    assert.equal(calls.at(-1).operation,'team_cache_warm');
    assert.equal(await lease.allowCompaction('openai-codex'),true);
    assert.equal(calls.at(-1).operation,'team_compaction_gate');
    assert.equal(calls.at(-1).args.provider,'openai-codex');
  }finally{
    handlers?.get('session_shutdown')();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('script failures are tool errors and a timeout warns that the remote result is unknown',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-script-result-'));
  const dir=join(root,'session'), tools=new Map();
  const replies=[{timedOut:true,exitCode:null,warning:'The remote outcome is unknown; check it before retrying a write.'},{timedOut:false,exitCode:2},{timedOut:false,exitCode:0}];
  const server=createServer(socket=>socket.once('data',()=>socket.end(JSON.stringify({result:replies.shift()})+'\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  try{
    installMail({registerTool(tool){tools.set(tool.name,tool);},registerCommand(){},on(){}},{dir,epoch:'fixture'});
    const run=tools.get('script_run');
    const context={sessionManager:{getSessionId:()=>'session',getLeafId:()=>'entry'}};
    const timedOut=await run.execute('1',{name:'fixture',arguments:[]},undefined,undefined,context);
    assert.equal(timedOut.isError,true);
    assert.match(timedOut.content[0].text,/remote outcome is unknown/);
    assert.equal((await run.execute('2',{name:'fixture',arguments:[]},undefined,undefined,context)).isError,true);
    assert.notEqual((await run.execute('3',{name:'fixture',arguments:[]},undefined,undefined,context)).isError,true);
  }finally{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});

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
  const priorMcp=process.env.TILLER_ALLOW_MCP;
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
    async sendMessageAccepted(message,options){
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
    process.env.TILLER_ALLOW_MCP='1';
    assert.equal(handlers.get('tool_call')({toolName:'mcp__fixture__look'}).block,true);
    await writeFile(join(dir,'team-binding.json'),'{}');
    assert.equal(handlers.get('tool_call')({toolName:'mcp__fixture__look'}),undefined);
    delete process.env.TILLER_ALLOW_MCP;
    assert.equal(handlers.get('tool_call')({toolName:'mcp__fixture__look'}).block,true);
    await writeFile(join(dir,'stop-fixture'),'stop');
    await writeFile(join(dir,'mail','background:next.json'),JSON.stringify({
      version:1,key:'background:next',target:'session',source:'fixture',text:'Next exit',
    }));
    idle=true;
    handlers.get('agent_settled')({aborted:true},context);
    await delay(50);
    assert.equal(sent.length,1);
  }finally{
    if(priorMcp===undefined) delete process.env.TILLER_ALLOW_MCP; else process.env.TILLER_ALLOW_MCP=priorMcp;
    handlers.get('session_shutdown')?.();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

for(const ordering of ['after-gate','before-gate','finish-before-catch'])test(`headless mail survives stop ordering ${ordering}`,async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-stop-race-'));
  const dir=join(root,'session'), handlers=new Map(), history=[], notices=[];
  const priorSurface=process.env.TILLER_NATIVE_SURFACE;
  process.env.TILLER_NATIVE_SURFACE='headless';
  let stopping=false, rejected=0, delivered=0, firstSocket, shutdown=false;
  let gateReached, retryEntered, releaseRetry;
  const gate=new Promise(resolve=>{gateReached=resolve;});
  const retryStarted=new Promise(resolve=>{retryEntered=resolve;});
  const retryBarrier=new Promise(resolve=>{releaseRetry=resolve;});
  const context={
    isIdle:()=>true,shutdown:()=>{shutdown=true;},
    sessionManager:{getSessionId:()=>'session',getEntries:()=>history,getBranch:()=>history,
      getLeafId:()=>history.at(-1)?.id??'entry',getSessionFile:()=>undefined},
    ui:{notify:message=>notices.push(message)},
  };
  const pi={
    registerTool(){},registerCommand(){},appendEntry(){},
    on(name,handler){handlers.set(name,[...(handlers.get(name)??[]),handler]);},
    async sendMessageAccepted(message){
      if(stopping){rejected++;if(ordering==='finish-before-catch'){stopping=false;process.emit('tiller:operation-stop-finished');}throw new Error('operation_stopping');}
      if(ordering==='finish-before-catch' && rejected){retryEntered();await retryBarrier;}
      delivered++;
      history.push({type:'custom_message',customType:'tiller.delivery',id:'delivery',details:message.details});
    },
  };
  const server=createServer(socket=>socket.once('data',()=>{
    if(!firstSocket){firstSocket=socket;gateReached();}
    else socket.end('{"result":{"allowed":true}}\n');
  }));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  try{
    installMail(pi,{dir,epoch:'fixture'});
    const spool=join(dir,'mail','background:race.json');
    await writeFile(spool,JSON.stringify({version:1,key:'background:race',target:'session',source:'fixture',text:'Ready'}));
    for(const handler of handlers.get('session_start'))handler({},context);
    await gate;
    stopping=true;
    if(ordering==='before-gate'){
      for(const handler of handlers.get('agent_settled'))await handler({aborted:true},context);
      assert.equal(shutdown,false,'an outstanding gate prevents headless shutdown');
      stopping=false;
      process.emit('tiller:operation-stop-finished');
      firstSocket.end('{"result":{"allowed":true}}\n');
    }else{
      firstSocket.end('{"result":{"allowed":true}}\n');
      for(let i=0;i<100&&!rejected;i++)await delay(10);
      assert.ok(rejected,'the stop won after the delivery gate');
      if(ordering!=='finish-before-catch'){
        assert.equal(delivered,0);
        assert.equal(existsSync(spool),true);
        assert.equal(existsSync(join(dir,'mail','background:race.received')),false);
      }
      if(ordering==='finish-before-catch')await retryStarted;
      for(const handler of handlers.get('agent_settled'))await handler({aborted:true},context);
      assert.equal(shutdown,false,'the pending spool prevents headless shutdown');
      stopping=false;
      if(ordering!=='finish-before-catch')process.emit('tiller:operation-stop-finished');
      else releaseRetry();
    }
    for(let i=0;i<100&&!delivered;i++)await delay(10);
    assert.equal(delivered,1);
    for(const handler of handlers.get('agent_settled'))await handler({aborted:false},context);
    assert.equal(existsSync(join(dir,'mail','background:race.received')),true);
    handlers.get('agent_settled').at(-1)({aborted:false},context);
    await delay(50);
    assert.equal(delivered,1,'a persisted delivery is not sent a second time');
    assert.deepEqual(notices,[]);
  }finally{
    for(const handler of handlers.get('session_shutdown')??[])handler();
    firstSocket?.destroy();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
    if(priorSurface===undefined)delete process.env.TILLER_NATIVE_SURFACE;else process.env.TILLER_NATIVE_SURFACE=priorSurface;
  }
});

test('a mail spool survives owner exit after in-memory admission and is not replayed after persistence',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-restart-'));
  const dir=join(root,'session'), history=[],notices=[];
  const priorSurface=process.env.TILLER_NATIVE_SURFACE;
  process.env.TILLER_NATIVE_SURFACE='desktop';
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true}}\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  let handlers;
  const context={isIdle:()=>true,sessionManager:{getSessionId:()=>'session',getEntries:()=>history,getBranch:()=>history,
    getLeafId:()=>history.at(-1)?.id??'entry',getSessionFile:()=>undefined},ui:{notify:message=>notices.push(message)}};
  const start=onAdmission=>{
    handlers=new Map();
    const pi={registerTool(){},registerCommand(){},appendEntry(){},
      on(name,handler){handlers.set(name,[...(handlers.get(name)??[]),handler]);},
      async sendMessageAccepted(message){onAdmission(message);}};
    installMail(pi,{dir,epoch:'fixture'});
    for(const handler of handlers.get('session_start'))handler({},context);
  };
  const stop=()=>{for(const handler of handlers?.get('session_shutdown')??[])handler();};
  try{
    let first=0,second=0,third=0,admitted;
    start(message=>{first++;admitted=message;});
    const spool=join(dir,'mail','background:restart.json');
    const staged=join(dir,'mail','.background-restart.tmp');
    await writeFile(staged,JSON.stringify({version:1,key:'background:restart',target:'session',source:'fixture',text:'Ready'}));
    await rename(staged,spool);
    for(let i=0;i<100&&!first;i++)await delay(10);
    assert.equal(first,1);
    stop();
    assert.equal(existsSync(spool),true);
    assert.equal(existsSync(join(dir,'mail','background:restart.received')),false);
    start(()=>{second++;});
    await delay(100);
    assert.equal(second,0,'an uncertain admission is not sent again');
    assert.deepEqual(notices,['A saved mail delivery needs recovery; it has not been sent again.']);
    const admission=join(dir,'mail','recovery',`admission-${createHash('sha256').update('background:restart').digest('hex')}.json`);
    assert.equal(existsSync(spool),true);
    assert.equal(existsSync(admission),true,'the unresolved admission remains durable');
    assert.equal(existsSync(join(dir,'mail','background:restart.received')),false);
    // Simulate a later exact provider confirmation after the history becomes visible.
    history.push({type:'custom_message',customType:'tiller.delivery',id:'persisted',details:admitted.details});
    process.emit('tiller:mail-settled',{operationId:'fixture-operation',deliveries:[{key:admitted.details.key,nonce:admitted.details.tillerMailNonce}]});
    for(const handler of handlers.get('agent_settled'))await handler({aborted:false},context);
    assert.equal(existsSync(join(dir,'mail','background:restart.received')),true);
    stop();
    start(()=>{third++;});
    await delay(100);
    assert.equal(third,0);
    assert.deepEqual(notices,['A saved mail delivery needs recovery; it has not been sent again.']);
  }finally{
    stop();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
    if(priorSurface===undefined)delete process.env.TILLER_NATIVE_SURFACE;else process.env.TILLER_NATIVE_SURFACE=priorSurface;
  }
});

test('premium review records its provider-owned start before settlement and rejects a different operation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-premium-start-'));
  const dir=join(root,'session'), handlers=new Map(), history=[];
  const key='peer:00000000-0000-4000-8000-000000000004';
  const operation='00000000-0000-4000-8000-000000000003';
  let admitted;
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true}}\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  const pi={registerTool(){},registerCommand(){},appendEntry(){},on(name,handler){handlers.set(name,[...(handlers.get(name)??[]),handler]);},
    async sendMessageAccepted(message){admitted=message;}};
  const context={isIdle:()=>true,sessionManager:{getSessionId:()=>'session',getEntries:()=>history,getBranch:()=>history,
    getLeafId:()=>history.at(-1)?.id??'entry',getSessionFile:()=>undefined},ui:{notify(){}}};
  try{
    installMail(pi,{dir,epoch:'fixture'});
    await writeFile(join(dir,'team-review.json'),JSON.stringify({premiumDecision:'decision',delivery:key}));
    for(const handler of handlers.get('session_start'))handler({},context);
    const staged=join(dir,'mail','.premium.tmp');
    await writeFile(staged,JSON.stringify({version:1,key,target:'session',source:'manager',text:'Review'}));
    await rename(staged,join(dir,'mail',key+'.json'));
    for(let n=0;n<100&&!admitted;n++)await delay(10);
    assert.ok(admitted);
    const item={key,nonce:admitted.details.tillerMailNonce};
    process.emit('tiller:mail-started',{operationId:operation,deliveries:[item]});
    const path=join(dir,'mail','recovery',`started-${createHash('sha256').update(key).digest('hex')}.json`);
    assert.ok(existsSync(path));
    assert.throws(()=>process.emit('tiller:mail-started',{operationId:'00000000-0000-4000-8000-000000000005',deliveries:[item]}),/identity changed/);
  }finally{
    for(const handler of handlers.get('session_shutdown')??[])handler();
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
    async sendMessageAccepted(){sent++;},
  };
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true}}\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  const prior=process.env.TILLER_NATIVE_SURFACE;
  try {
    process.env.TILLER_NATIVE_SURFACE='headless';
    installMail(pi,{dir,epoch:'fixture'});
    for(const handler of handlers.get('session_start'))await handler({},context);
    for(const handler of handlers.get('agent_settled'))await handler({aborted:false},context);
    for(let i=0;i<100&&!shuttingDown;i++)await delay(10);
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
