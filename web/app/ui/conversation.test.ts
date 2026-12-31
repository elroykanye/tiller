// The conversation view model is read from the 0.1.0 run API shapes (Chat, Run in app/workspace.tsx), so whichever API
// the engine settles on for chat, only conversationFromRun changes.
import { describe, expect, it } from 'vitest';
import type { Chat, Run } from '../../lib/runner';
import { conversationFromNative, conversationFromRun, parseUnifiedDiff } from './conversation';
import type { EditPrompt, NativeConversation } from '../../lib/teams-api';

const PATCH = `diff --git a/crates/desktop/src/session.rs b/crates/desktop/src/session.rs
index 1111111..2222222 100644
--- a/crates/desktop/src/session.rs
+++ b/crates/desktop/src/session.rs
@@ -44,4 +44,5 @@ pub fn restore_after_load(state: &mut AppState) -> Result<()> {
         state.tabs.open(tab.clone());
     }
-    state.active = saved.first().map(|t| t.id);
+    let wanted = saved_active(&state.project);
+    state.active = saved.iter().find(|t| Some(t.id) == wanted).map(|t| t.id);
     state.mark_restored();
diff --git a/tests/restore.test.ts b/tests/restore.test.ts
new file mode 100644
--- /dev/null
+++ b/tests/restore.test.ts
@@ -0,0 +1,2 @@
+import { test } from 'vitest';
+test('restores the saved tab', () => {});
\\ No newline at end of file
`;

const chat = (over: Partial<Chat> = {}): Chat => ({
  id: 'c1', title: 'Fix session restore', model: 'GPT', busy: false,
  messages: [
    { speaker: 'You', text: 'Restore should reopen the tab I had open.' },
    { speaker: 'GPT', text: 'saved_active() is a stub; I will read the saved id.', run_id: 'r1' },
    { speaker: 'Workbench', text: 'Checks passed.' },
  ],
  ...over,
});
const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1', chat_id: 'c1', goal: 'Fix session restore', model: 'GPT', status: 'Running', events: [], checks: '', before: '', after: '',
  tool_activity: {
    1: { tool: 'read', model: 'GPT', path: 'crates/desktop/src/session.rs', finished_at_ms: 2 },
    0: { tool: 'grep', model: 'GPT', path: 'crates/desktop', finished_at_ms: 1 },
    2: { tool: 'bash', model: 'GPT', path: null, finished_at_ms: null },
  },
  ...over,
});

describe('parseUnifiedDiff', () => {
  it('splits files and numbers old and new lines', () => {
    const files = parseUnifiedDiff(PATCH);
    expect(files.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([
      ['crates/desktop/src/session.rs', 'modified', 2, 1],
      ['tests/restore.test.ts', 'added', 2, 0],
    ]);
    const lines = files[0].lines;
    expect(lines[0]).toEqual({ kind: 'context', old: 44, new: 44, text: '        state.tabs.open(tab.clone());' });
    expect(lines.find((l) => l.kind === 'removed')).toMatchObject({ old: 46, new: null });
    expect(lines.filter((l) => l.kind === 'added').map((l) => l.new)).toEqual([46, 47]);
    expect(lines.at(-1)).toMatchObject({ kind: 'context', old: 47, new: 48 });
  });

  it('ignores the no-newline marker and returns nothing for an empty patch', () => {
    expect(parseUnifiedDiff(PATCH)[1].lines.every((l) => !l.text.startsWith('\\'))).toBe(true);
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('conversationFromRun', () => {
  it('turns your messages and model replies into entries, Tiller notices as Tiller', () => {
    const c = conversationFromRun(chat(), [run()]);
    const talk = c.entries.filter((e) => e.kind === 'you' || e.kind === 'say');
    expect(talk).toEqual([
      { kind: 'you', id: 'm0', text: 'Restore should reopen the tab I had open.' },
      { kind: 'say', id: 'm1', by: 'GPT', text: 'saved_active() is a stub; I will read the saved id.' },
      { kind: 'say', id: 'm2', by: 'Tiller', text: 'Checks passed.' },
    ]);
  });

  it('lists tool activity in order, with an unfinished call still running', () => {
    const tools = conversationFromRun(chat(), [run()]).entries.filter((e) => e.kind === 'tool');
    expect(tools.map((t) => t.kind === 'tool' && [t.tool, t.target, t.running])).toEqual([
      ['Search', 'crates/desktop', false], ['Read', 'crates/desktop/src/session.rs', false], ['Run', '', true],
    ]);
  });

  it('asks about each file of a patch waiting for review, and not otherwise', () => {
    const asking = conversationFromRun(chat(), [run({ patch: PATCH, review_pending: true })]).entries.filter((e) => e.kind === 'ask-edit');
    expect(asking.map((e) => e.kind === 'ask-edit' && [e.file.path, e.answer])).toEqual([
      ['crates/desktop/src/session.rs', null], ['tests/restore.test.ts', null],
    ]);
    expect(conversationFromRun(chat(), [run({ patch: PATCH, review_pending: false })]).entries.some((e) => e.kind === 'ask-edit')).toBe(false);
  });

  it('asks to approve a plan when a Plan run waits for input', () => {
    const c = conversationFromRun(chat(), [run({ mode: 'Plan', plan: '1. Read the saved id\n2. Fall back to the first tab', accepting_input: true, status: 'Paused' })]);
    const ask = c.entries.find((e) => e.kind === 'ask-plan');
    expect(ask).toMatchObject({ kind: 'ask-plan', steps: ['Read the saved id', 'Fall back to the first tab'], answer: null });
  });

  it('reports running from the run status and leaves context unmeasured when the run has none', () => {
    expect(conversationFromRun(chat(), [run()])).toMatchObject({ running: true, contextPercent: null });
    expect(conversationFromRun(chat(), [run()]).initialRunActive).toBe(true);
    expect(conversationFromRun(chat(), [run({ status: 'Done' })]).initialRunActive).toBe(false);
    expect(conversationFromRun(chat(), [run({ status: 'Done' })]).running).toBe(false);
  });

  it('shows an externally owned active Pi chat as running without creating a run', () => {
    expect(conversationFromRun(chat({ busy: true }), []).running).toBe(true);
  });

  it('measures context from the latest usage record', () => {
    const usage = { model: 'gpt-5', provider: 'openai', context_window: 200_000, context_tokens: 48_000, resumed: false, compactions: 0 };
    expect(conversationFromRun(chat(), [run({ context_usage: [usage] })]).contextPercent).toBe(24);
  });
});


it('retains saved Pi work in a native conversation', () => {
  const steps = [{ id: 'c', kind: 'tool', tool: 'bash', status: 'ok', output: 'terminal output' }];
  const native = { version: 1, session: 's', revision: '1', entries: [
    { entry: 'a', type: 'message', role: 'assistant', text: 'Done', model: 'GPT', tool: null, error: false, calls: [], steps },
  ] } as unknown as NativeConversation;
  expect(conversationFromNative(native, []).entries[0]).toMatchObject({ kind: 'say', text: 'Done', steps });
});

it.each([['git_stage', 'Stage files with Git?'], ['git_commit', 'Create a Git commit?']])('maps %s to a one-time action instead of an edit', (tool, title) => {
  const native = { version: 1, session: 's', revision: '1', entries: [] } as unknown as NativeConversation;
  const approval = { id: 'approval', sessionId: 's', tool, path: '.', patch: 'files: src/main.rs' } as EditPrompt;
  expect(conversationFromNative(native, [approval]).entries).toEqual([
    { kind: 'ask-git', id: 'approval', title, details: 'files: src/main.rs', answer: null },
  ]);
});


it('does not duplicate tool cards already folded into a saved native reply', () => {
  const steps = [{ id: 'c', kind: 'tool', tool: 'bash', status: 'ok', output: 'terminal output' }];
  const native = { version: 1, session: 's', revision: '1', entries: [
    { entry: 'call', type: 'message', role: 'assistant', text: '', model: 'GPT', tool: null, error: false, calls: [{ call: 'c', name: 'bash', path: null }] },
    { entry: 'result', type: 'message', role: 'toolResult', text: 'terminal output', model: null, tool: 'bash', toolCallId: 'c', error: false, calls: [] },
    { entry: 'answer', type: 'message', role: 'assistant', text: 'Done', model: 'GPT', tool: null, error: false, calls: [], steps },
  ] } as unknown as NativeConversation;
  const entries = conversationFromNative(native, []).entries;
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ kind: 'say', text: 'Done', steps });
});

it('folds earlier tool rows when a terminal turn was steered before its reply', () => {
  const steps = [{ id: 'c', kind: 'tool', tool: 'bash', status: 'ok', output: 'done' }];
  const native = { version: 1, session: 's', revision: '1', entries: [
    { entry:'u1', type:'message', role:'user', text:'Start', model:null, tool:null, error:false, calls:[] },
    { entry:'call', type:'message', role:'assistant', text:'', model:'GPT', tool:null, error:false, calls:[{call:'c',name:'bash',path:null}] },
    { entry:'result', type:'message', role:'toolResult', text:'done', model:null, tool:'bash', toolCallId:'c', error:false, calls:[] },
    { entry:'u2', type:'message', role:'user', text:'Continue', model:null, tool:null, error:false, calls:[] },
    { entry:'answer', type:'message', role:'assistant', text:'Finished', model:'GPT', tool:null, error:false, calls:[], steps },
  ] } as unknown as NativeConversation;
  const entries=conversationFromNative(native,[]).entries;
  expect(entries.map((entry)=>entry.kind)).toEqual(['you','you','say']);
  expect(entries[2]).toMatchObject({text:'Finished',steps});
});
