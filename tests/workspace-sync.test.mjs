import assert from 'node:assert/strict';
import test from 'node:test';
import { applyWorkspaceFeed, workspaceResponseIsCurrent } from '../web/app/workspace-sync.ts';

test('applies ordered project changes, chat edits, and history splices without mutating the prior state', () => {
  const source = {projects:[{id:'a'},{id:'b'}],runs:[{id:'gone'}],
    chats:[{id:'chat',title:'Before',retry_message:0,messages:['old','replace','keep']}]};
  const feed = {cursor:{epoch:'one',revision:2},changes:[
    {projects:{order:['b','a']},chats:{edit:[{id:'chat',set:{title:'After'},remove:['retry_message'],
      splice:{messages:{offset:1,delete_count:1,items:['changed']}}}]}},
    {runs:{remove:['gone'],create:[{id:'created'}],order:['created']},
      chats:{edit:[{id:'chat',splice:{messages:{offset:3,delete_count:0,items:['latest']}}}]}},
  ]};
  assert.deepEqual(applyWorkspaceFeed(source,feed),{
    projects:[{id:'b'},{id:'a'}],runs:[{id:'created'}],
    chats:[{id:'chat',title:'After',messages:['old','changed','keep','latest']}],
  });
  assert.equal(source.chats[0].retry_message,0);
  assert.equal(source.chats[0].messages.at(-1),'keep');
  assert.strictEqual(applyWorkspaceFeed(source,{cursor:feed.cursor,changes:[]}),source);
});

test('overlapping workspace replies keep the latest displayed revision', () => {
  const initial={epoch:'old',revision:1};
  const latest={epoch:'old',revision:3};
  assert.ok(!workspaceResponseIsCurrent(initial,latest,{epoch:'old',revision:2}));
  assert.ok(workspaceResponseIsCurrent(initial,latest,{epoch:'old',revision:4}));
  assert.ok(!workspaceResponseIsCurrent(initial,latest,{epoch:'new',revision:0}));
  assert.ok(workspaceResponseIsCurrent(latest,latest,{epoch:'new',revision:0}));
});
