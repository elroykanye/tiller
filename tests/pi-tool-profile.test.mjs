import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

test('managed terminal and desktop tool-call policy rereads the private allowlist and fails closed on corruption',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tiller-policy-'));
  const key=Symbol.for('tiller.native.owner');
  let activity={};
  globalThis[key]={dir,setActivity(event){activity=event;}};
  process.env.WORKBENCH_PI_SDK=fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url));
  t.after(async()=>{delete globalThis[key];await rm(dir,{recursive:true,force:true});});
  const hooks=[];
  const lifecycle=new Map();
  const {default:install,sessionUsage}=await import('../crates/providers/assets/native-owner.mjs');
  const entry=(id,output)=>({id,message:{role:'assistant',usage:{input:4,output,cacheRead:2,cacheWrite:1}}});
  const entries=[entry('parent',50),entry('child',8)];
  assert.deepEqual(sessionUsage(entries,'parent'),{input:4,output:8,cached:2,cacheWrite:1,replies:1,total:15});
  assert.equal(sessionUsage(entries,'missing'),null);
  install({registerCommand(){},registerTool(){},on(name,handler){if(name==='tool_call')hooks.push(handler);else lifecycle.set(name,handler);}});
  const ctx={getContextUsage:()=>null};
  lifecycle.get('tool_execution_start')({toolCallId:'a',toolName:'read'},ctx);
  lifecycle.get('tool_execution_start')({toolCallId:'b',toolName:'read'},ctx);
  assert.deepEqual(activity.active_tools,[{id:'a',name:'read'},{id:'b',name:'read'}]);
  lifecycle.get('tool_execution_end')({toolCallId:'a'},ctx);
  assert.deepEqual(activity.active_tools,[{id:'b',name:'read'}]);
  const gate=hooks[0];
  assert.equal(gate({toolName:'read'}),undefined);
  const transcript=[
    {role:'system',content:'Keep the project instructions.',toolsAdded:['read','write','bash','read_memory'].map(name=>({name}))},
    {role:'user',content:'Read the evidence.'},
    {role:'system',content:'',toolsRemoved:[{name:'write'},{name:'read'}]},
  ];
  const project=()=>lifecycle.get('context_with_system')?.({messages:transcript});
  assert.equal(project(),undefined);
  const path=join(dir,'allowed-tools.json');
  await writeFile(path,JSON.stringify(['read']));
  const offered=project().messages;
  assert.deepEqual(offered[0].toolsAdded,[{name:'read'}]);
  assert.deepEqual(offered[2].toolsRemoved,[{name:'read'}]);
  assert.equal(offered[0].content,transcript[0].content);
  assert.equal(offered[1],transcript[1]);
  assert.equal(transcript[0].toolsAdded.length,4);
  assert.equal(gate({toolName:'read'}),undefined);
  assert.equal(gate({toolName:'write'}).block,true);
  await writeFile(path,JSON.stringify(['team_status','read']));
  await writeFile(join(dir,'team-binding.json'),'{}');
  const previousMcp = process.env.TILLER_ALLOW_MCP;
  delete process.env.TILLER_ALLOW_MCP;
  assert.equal(gate({toolName:'mcp__fixture__look'}).block,true);
  process.env.TILLER_ALLOW_MCP='1';
  assert.equal(gate({toolName:'mcp__fixture__look'}),undefined);
  if(previousMcp===undefined) delete process.env.TILLER_ALLOW_MCP; else process.env.TILLER_ALLOW_MCP=previousMcp;
  const scripts=[{role:'system',toolsAdded:[{name:'script_list'},{name:'script_run'},{name:'bash'}]}];
  assert.deepEqual(lifecycle.get('context_with_system')({messages:scripts}).messages[0].toolsAdded,
    [{name:'script_list'},{name:'script_run'}]);
  assert.equal(gate({toolName:'script_run'}),undefined);
  await writeFile(path,'{');
  assert.equal(gate({toolName:'read'}).block,true);
  assert.deepEqual(project().messages[0].toolsAdded,[]);
});

test('an assignment requires edit approval even in a direct-edit owner',async t=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-assignment-'));
  const dir=join(root,'session');
  const cwd=process.cwd();
  const previous=process.env.TILLER_NATIVE_EDIT_MODE;
  const key=Symbol.for('tiller.native.owner');
  const server=createServer(socket=>socket.once('data',()=>socket.end('{"result":{"allowed":true,"review_required":true}}\n')));
  t.after(async()=>{
    process.chdir(cwd);
    if(previous===undefined)delete process.env.TILLER_NATIVE_EDIT_MODE;else process.env.TILLER_NATIVE_EDIT_MODE=previous;
    delete globalThis[key];
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const project=join(root,'project');
  await mkdir(project);
  process.chdir(project);
  process.env.TILLER_NATIVE_EDIT_MODE='direct';
  globalThis[key]={dir,epoch:'fixture'};
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  const {default:install}=await import('../crates/providers/assets/native-owner.mjs');
  const hooks=[];
  const entries=[];
  install({registerCommand(){},registerTool(){},appendEntry(type,data){entries.push({type,data});},
    on(name,handler){if(name==='tool_call')hooks.push(handler);}});
  const result=await hooks.at(-1)({toolName:'write',toolCallId:'fixture',input:{path:'index.html',content:'Hello'}},
    {signal:AbortSignal.abort(),sessionManager:{getSessionId:()=>'fixture',getLeafId:()=>'entry'}});
  assert.equal(result.block,true);
  assert.equal(result.reason,'Edit approval was interrupted. The file was left unchanged.');
  assert.equal(entries.length,1);
  assert.equal(entries[0].type,'tiller.permission-denied');
  assert.equal(entries[0].data.reason,'interrupted');
  assert.equal(entries[0].data.path,'index.html');
  assert.deepEqual(await readdir(project),[]);

  const approvals=join(dir,'approvals');
  const gate=hooks.at(-1);
  const answer=async ({approved,changed,stale=false})=>{
    const ctl=new AbortController();
    const operation=gate({toolName:'write',toolCallId:'next-write',input:{path:'index.html',content:'Approved bytes'}},
      {signal:ctl.signal,sessionManager:{getSessionId:()=>'fixture',getLeafId:()=>'entry'}});
    try{
      let pending;
      for(let attempt=0;attempt<100&&!pending;attempt++){
        pending=(await readdir(approvals)).find(name=>name.endsWith('.pending.json'));
        if(!pending)await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.ok(pending,'the native worker published an approval');
      const payload=JSON.parse(await readFile(join(approvals,pending),'utf8'));
      if(changed)await writeFile(join(project,'index.html'),'newer bytes');
      const file=join(approvals,payload.id+'.answer.json');
      await writeFile(file+'.tmp',JSON.stringify({approved,session:payload.session,entry:payload.entry,epoch:stale?'prior-writer':payload.epoch,at:Date.now()}));
      await rename(file+'.tmp',file);
      const outcome=await operation;
      return {outcome,decision:payload.id};
    }finally{ctl.abort();}
  };

  await writeFile(join(project,'index.html'),'original bytes');
  const deny=await answer({approved:false});
  assert.deepEqual(deny.outcome,{block:true,reason:'Edit was denied. The file was left unchanged.'});
  assert.deepEqual(entries.at(-1).data,{tool:'write',call:'next-write',decision:deny.decision,reason:'denied',path:'index.html'});
  assert.equal(await readFile(join(project,'index.html'),'utf8'),'original bytes');

  const stale=await answer({approved:true,stale:true});
  assert.equal(stale.outcome.block,true);
  assert.equal(await readFile(join(project,'index.html'),'utf8'),'original bytes');

  const changed=await answer({approved:true,changed:true});
  assert.equal(changed.outcome.reason,'The file changed during review. Request approval again.');
  assert.equal(await readFile(join(project,'index.html'),'utf8'),'newer bytes');
  assert.deepEqual(entries.at(-1).data,{tool:'write',call:'next-write',decision:changed.decision,reason:'changed',path:'index.html'});

});

test('a missing authorization service blocks the call without recording a user denial', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-auth-unavailable-'));
  const dir = join(root, 'session');
  const key = Symbol.for('tiller.native.owner');
  const previous = globalThis[key];
  globalThis[key] = {dir, epoch:'fixture'};
  t.after(async () => { if (previous) globalThis[key] = previous; else delete globalThis[key]; await rm(root, {recursive:true, force:true}); });
  const {default:install} = await import('../crates/providers/assets/native-owner.mjs');
  const hooks = [], entries = [];
  install({registerCommand(){}, registerTool(){}, appendEntry(type,data){entries.push({type,data});}, on(name,handler){if(name==='tool_call') hooks.push(handler);}});
  const result = await hooks.at(-1)({toolName:'bash',toolCallId:'fixture',input:{command:'true'}},
    {sessionManager:{getSessionId:()=>'fixture',getLeafId:()=>'entry'}});
  assert.equal(result.block, true);
  assert.match(result.reason, /Retry when the Tiller service is available/);
  assert.equal(entries.at(-1).type, 'tiller.authorization-unavailable');
});
