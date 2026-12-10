import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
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
  const path=join(dir,'allowed-tools.json');
  await writeFile(path,JSON.stringify(['read']));
  assert.equal(gate({toolName:'read'}),undefined);
  assert.equal(gate({toolName:'write'}).block,true);
  await writeFile(path,'{');
  assert.equal(gate({toolName:'read'}).block,true);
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
});
