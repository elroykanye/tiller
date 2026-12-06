import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { captureAssembly } from '../crates/providers/assets/assembly.mjs';
import { convertToLlm } from '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js';

test('records Pi system, tool and history inputs without copying opaque provider fields', () => {
  const request = captureAssembly([
    {role:'system',content:'System instruction',sections:{project:'Project section'},
      toolsAdded:[{name:'read',description:'Read a project file',parameters:{type:'object'}}]},
    {role:'user',content:'Previous question'},
    {role:'assistant',content:[{type:'thinking',thinking:'private-signature-body',thinkingSignature:'opaque-provider-value'},
      {type:'toolCall',name:'read',arguments:{path:'README.md'}}],deferred:{id:'opaque-ticket'}},
    {role:'toolResult',toolName:'read',content:[{type:'text',text:'File contents'},{type:'image',data:'opaque-media',mimeType:'image/png'}]},
  ]);
  const serialized = JSON.stringify(request);
  for (const text of ['System instruction','Project section','Read a project file','Previous question','README.md','File contents','image/png'])
    assert.ok(serialized.includes(text), text);
  for (const text of ['private-signature-body','opaque-provider-value','opaque-ticket','opaque-media'])
    assert.ok(!serialized.includes(text), text);
  assert.equal(request.omitted_messages, 0);
});

test('keeps leading instructions and recent conversation within a byte budget', () => {
  const middle = Array.from({length:100}, (_, index)=>({role:'user',content:`${index}: ${'œ'.repeat(3000)}`}));
  const request = captureAssembly([
    {role:'system',content:'Instructions '+ '🚲'.repeat(20000)},
    ...middle,
    {role:'user',content:'Latest message'},
  ]);
  assert.equal(request.messages[0].role, 'system');
  assert.equal(request.messages[0].truncated, true);
  assert.match(request.messages.at(-1).text, /Latest message/);
  assert.ok(request.omitted_messages > 0);
  assert.ok(request.messages.reduce((total, entry)=>total+Buffer.byteLength(entry.text),0) <= 48*1024);
  assert.ok(!request.messages[0].text.endsWith('�'));
});

test('shows the history Pi materializes from compaction and branches', () => {
  const messages = convertToLlm([
    {role:'system',content:'Instructions',timestamp:1},
    {role:'compactionSummary',summary:'Earlier work compacted by Pi',timestamp:2},
    {role:'branchSummary',summary:'Branch background retained',timestamp:3},
    {role:'bashExecution',command:'internal command',output:'excluded result',excludeFromContext:true,timestamp:4},
  ]);
  const captured = captureAssembly(messages);
  assert.equal(captured.messages.length,3);
  assert.match(captured.messages[1].text,/Earlier work compacted by Pi/);
  assert.match(captured.messages[2].text,/Branch background retained/);
  assert.doesNotMatch(JSON.stringify(captured), /excluded result/);
});

test('a saved exact model cannot silently fall back to a similar ID', () => {
  const contextExtension = new URL('../crates/providers/assets/context.ts', import.meta.url).href;
  for (const [resolved, status] of [['gpt-selected', 0], ['gpt-selected-other', 78]]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import extension from ${JSON.stringify(contextExtension)};
      const handlers = new Map();
      await extension({on: (event, handler) => handlers.set(event, handler)});
      handlers.get('before_provider_request')({}, {model: {
        id: ${JSON.stringify(resolved)}, provider: 'openai-codex'
      }});
    `], {env: {TILLER_SELECTED_MODEL: 'gpt-selected', TILLER_SELECTED_PROVIDER: 'openai-codex'}, encoding:'utf8'});
    assert.equal(child.status, status, child.stderr);
    if (status) assert.match(child.stderr, /TILLER_MODEL_UNAVAILABLE/);
  }
});

test('request inspector records declared tools and attempted calls, including failures', () => {
  const contextExtension = new URL('../crates/providers/assets/context.ts', import.meta.url).href;
  const sdk = new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module','-e',String.raw`
    import extension from ${JSON.stringify(contextExtension)};
    const handlers = new Map();
    await extension({on:(name, handler) => handlers.set(name, handler),getActiveTools:()=>['active_only']});
    globalThis[Symbol.for('tiller.pi.runtime.resources')] = {
      getAgentsFiles:()=>({agentsFiles:[{path:'/fixture/AGENTS.md',content:'Use the approved test fixture.'},{path:'/reference-only.md',content:'A path mention is insufficient.'}]}),
      getSkills:()=>({skills:[{name:'notes',filePath:'/fixture/skills/notes/SKILL.md'},{name:'reference-only',filePath:'/fixture/skills/ref/SKILL.md'}]}),
    };
    handlers.get('input')({}, {sessionManager:{getBranch:()=>[]}});
    handlers.get('agent_start')();
    handlers.get('message_end')({message:{role:'assistant',content:[
      {type:'toolCall',id:'one',name:'read',arguments:{}},
      {type:'toolCall',id:'two',name:'denied_call',arguments:{}}]}});
    handlers.get('message_end')({message:{role:'toolResult',toolCallId:'two',toolName:'denied_call',isError:true,content:[]}});
    handlers.get('tool_result')({toolName:'read',isError:false,input:{path:'notes.md'}});
    handlers.get('context_with_system')({messages:[
      {role:'system',content:'Instructions',timestamp:1,toolsAdded:[{name:'old_tool'},{name:'read'}],sections:{
        project_context:'<project_instructions path="/fixture/AGENTS.md">\nUse the approved test fixture.\n</project_instructions>',
        skills:'<available_skills><skill><name>notes</name><location>/fixture/skills/notes/SKILL.md</location></skill></available_skills>',
        addendum:'Example only: <project_instructions path="/fixture/AGENTS.md">\nIllustrative example text.\n</project_instructions> <available_skills><skill><location>/fixture/skills/ref/SKILL.md</location></skill></available_skills>',
      }},
      {role:'system',content:'Tool update. File references /reference-only.md and /fixture/skills/ref/SKILL.md.',toolsRemoved:[{name:'old_tool'}],toolsAdded:[{name:'search'}]},
      {role:'user',content:'Find the note.'},
    ]}, {model:{id:'fixture-model',provider:'fixture'}});
  `], {env:{...process.env,TILLER_CAPTURE_ASSEMBLY:'1',TILLER_PI_INVENTORY:'0',TILLER_SELECTED_MODEL:'',WORKBENCH_PI_SDK:decodeURIComponent(sdk.pathname)},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  const matching = child.stderr.split('\n').find(line=>line.startsWith('TILLER_PI_ASSEMBLY '));
  assert.ok(matching,child.stderr);
  const {observations} = JSON.parse(matching.slice('TILLER_PI_ASSEMBLY '.length));
  assert.deepEqual(observations.active_tools,['active_only']);
  assert.deepEqual(observations.declared_tools,['read','search']);
  assert.deepEqual(observations.called_tools,['read','denied_call']);
  assert.deepEqual(observations.failed_tools,['denied_call']);
  assert.deepEqual(observations.completed_tools,['read']);
  assert.deepEqual(observations.rule_paths,['/fixture/AGENTS.md']);
  assert.deepEqual(observations.advertised_skills,['notes']);
  assert.equal(observations.rule_text?.[0]?.text,'Use the approved test fixture.');
  assert.match(observations.rule_text[0].digest,/^[0-9a-f]{64}$/);
});
