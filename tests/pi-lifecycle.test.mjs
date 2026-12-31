import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('registered Pi lifecycle callbacks execute commands, gate calls, redact results and report a broken registry',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'tiller-hooks-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const registry=join(cwd,'hooks.json');
  process.env.TILLER_HOOK_REGISTRY=registry;
  const {default:register}=await import('../crates/providers/assets/lifecycle.mjs');
  const handlers=new Map();
  register({on:(event,fn)=>handlers.set(event,fn)});
  const invoke=(event,input={})=>handlers.get(event)(input,{cwd});
  const events=['SessionStart','UserPromptSubmit','PreToolUse','PermissionRequest','PostToolUse','PostToolUseFailure','PreCompact','PostCompact','Stop','Notification'];
  const outputs={UserPromptSubmit:{additionalContext:'operator instruction'},PreToolUse:{updatedInput:{limit:3}},PermissionRequest:{decision:'deny',systemMessage:'operator denied'},PreCompact:{decision:'deny'}};
  const hooks=events.map(event=>({event,name:event,enabled:true,kind:'command',body:"printf '%s' '"+JSON.stringify(outputs[event]||{})+"'"}));
  await writeFile(registry,JSON.stringify({hooks}));
  await invoke('session_start');
  assert.equal((await invoke('before_agent_start',{prompt:'hello'})).message.content,'operator instruction');
  const input={limit:20};
  await invoke('tool_call',{toolName:'read',input});
  assert.equal(input.limit,3);
  assert.equal((await invoke('tool_call',{toolName:'mcp__fixture',input:{}})).reason,'operator denied');
  for(const isError of [true,false]){
    const result=await invoke('tool_result',{toolName:'read',isError,content:[],details:{password:'example'}});
    assert.equal(result.details.password,'[redacted]');
  }
  assert.equal((await invoke('session_before_compact')).cancel,true);
  for(const event of ['session_compact','agent_end','session_shutdown'])await invoke(event);
  const records=(await readFile(registry+'.jsonl','utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(new Set(records.filter(r=>r.outcome==='completed').map(r=>r.event)),new Set(events));
  await writeFile(registry,JSON.stringify({hooks:[
    {event:'SessionStart',name:'start-agent',enabled:true,kind:'agent',body:'fixture'},
    {event:'Notification',name:'shutdown-command',enabled:true,kind:'command',body:'printf unsafe'}
  ]}));
  const before=await readFile(registry+'.jsonl','utf8');
  const oldRecovery=process.env.TILLER_NATIVE_RECOVERY_ONLY;
  process.env.TILLER_NATIVE_RECOVERY_ONLY='peer:fixture';
  try { await invoke('session_start'); await invoke('session_shutdown'); }
  finally { if(oldRecovery===undefined)delete process.env.TILLER_NATIVE_RECOVERY_ONLY;else process.env.TILLER_NATIVE_RECOVERY_ONLY=oldRecovery; }
  assert.equal(await readFile(registry+'.jsonl','utf8'),before,'recovery executes neither agent nor command hooks');
  for(const malformed of ['invalid','{"hooks":null}']){
    await writeFile(registry,malformed);
    assert.equal((await invoke('tool_call',{toolName:'write',input:{}})).block,true);
    assert.equal((await invoke('session_before_compact')).cancel,true);
  }
});
