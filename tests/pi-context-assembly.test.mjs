import assert from 'node:assert/strict';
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
