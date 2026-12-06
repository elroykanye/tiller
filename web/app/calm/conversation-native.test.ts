// The Calm conversation read from the engine's native session (GET /api/v1/projects/{p}/sessions/{id}, NativeConversation
// at 7e0e8a5) plus snapshot.pendingEdits for the Apply edit card.
import { describe, expect, it } from 'vitest';
import type { EditPrompt, NativeConversation, NativeEntry } from '../../lib/teams-api';
import type { InboxItem } from '../../lib/teams-api';
import { conversationFromNative, readUntypedSession } from './conversation';

const e = (over: Partial<NativeEntry>): NativeEntry => ({ entry: 'x', type: 'message', role: null, text: '', model: null, tool: null, error: null, calls: [], ...over });
const PATCH = `diff --git a/crates/desktop/src/session.rs b/crates/desktop/src/session.rs
--- a/crates/desktop/src/session.rs
+++ b/crates/desktop/src/session.rs
@@ -46,1 +46,2 @@
-    state.active = saved.first().map(|t| t.id);
+    let wanted = saved_active(&state.project);
+    state.active = saved.iter().find(|t| Some(t.id) == wanted).map(|t| t.id);
`;
const native: NativeConversation = {
  version: 1, session: 's-platform', revision: 'r1',
  entries: [
    e({ entry: 'd1', type: 'custom_message', text: 'Task assigned: Fix session restore' }),
    e({ entry: 'u1', role: 'user', text: 'Restore should reopen the tab I had open.' }),
    e({ entry: 'a1', role: 'assistant', model: 'gpt-5-codex', text: 'Reading the restore path.', calls: [{ name: 'read', path: 'crates/desktop/src/session.rs' }, { name: 'bash', path: null }] }),
    e({ entry: 'r1', role: 'toolResult', tool: 'read', error: false, text: '212 lines' }),
    e({ entry: 'r2', role: 'toolResult', tool: 'bash', error: true, text: 'exit 1' }),
    e({ entry: 'a2', role: 'assistant', model: 'gpt-5-codex', text: 'saved_active() is a stub. I propose this edit.' }),
  ],
};
const prompt = (over: Partial<EditPrompt> = {}): EditPrompt => ({ id: 'ed1', teamId: 'team-sprint', laneId: 'ln-platform', sessionId: 's-platform', projectId: 'pi-workbench', entryId: 'a2', epoch: 'ep1', atMs: 1, path: 'crates/desktop/src/session.rs', patch: PATCH, ...over });

describe('conversationFromNative', () => {
  it('turns user, assistant and Tiller delivery entries into the feed, with tool calls between', () => {
    const c = conversationFromNative(native, []);
    expect(c.entries.map((x) => x.kind === 'tool' ? `tool:${x.tool}:${x.target}` : x.kind === 'you' || x.kind === 'say' ? `${x.kind}:${x.kind === 'say' ? x.by : ''}:${x.text}` : x.kind)).toEqual([
      'say:Tiller:Task assigned: Fix session restore',
      'you::Restore should reopen the tab I had open.',
      'say:gpt-5-codex:Reading the restore path.',
      'tool:Read:crates/desktop/src/session.rs',
      'tool:Run:',
      'say:gpt-5-codex:saved_active() is a stub. I propose this edit.',
    ]);
  });

  it('marks a tool call whose result was an error as failed, and none as running', () => {
    const tools = conversationFromNative(native, []).entries.filter((x) => x.kind === 'tool');
    expect(tools.map((t) => t.kind === 'tool' && [t.tool, !!t.failed, t.running])).toEqual([['Read', false, false], ['Run', true, false]]);
  });

  it('asks about a pending edit for this session right after its entry, keyed by the prompt id', () => {
    const c = conversationFromNative(native, [prompt(), prompt({ id: 'other', sessionId: 's-data' })]);
    const asks = c.entries.filter((x) => x.kind === 'ask-edit');
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ id: 'ed1', answer: null, file: { path: 'crates/desktop/src/session.rs', added: 2, removed: 1 } });
    expect(c.entries.at(-1)?.id).toBe('ed1');
  });

  it('leaves running and context unmeasured, since the native session reports neither', () => {
    expect(conversationFromNative(native, [])).toMatchObject({ running: false, contextPercent: null });
  });
});

describe('the fields the server returns beyond the typed contract (engine request 8)', () => {
  it('reads unresolved tool calls from the raw session, and nothing from a malformed one', () => {
    expect(readUntypedSession({ unresolved: [{ entry: 'a1', call: 'k', tool: 'bash', path: null }, { entry: 'a1' }] }).unresolved)
      .toEqual([{ entry: 'a1', tool: 'bash', path: null }]);
    for (const raw of [null, 'x', {}, { unresolved: 'no' }]) expect(readUntypedSession(raw).unresolved).toEqual([]);
  });

  it('shows an unresolved tool call as running', () => {
    const c = conversationFromNative({ ...native, entries: native.entries!.slice(0, 3) }, [], { unresolved: [{ entry: 'a1', tool: 'bash', path: null }] });
    const tools = c.entries.filter((x) => x.kind === 'tool');
    expect(tools.map((t) => t.kind === 'tool' && [t.tool, t.running])).toEqual([['Read', false], ['Run', true]]);
  });
});

describe('command prompts from the team inbox', () => {
  const item: InboxItem = { id: 'ib-npm', laneId: 'ln-frontend', taskId: 'cal', kind: 'cmd', title: 'Allow npm install ics?', proposed: 'npm install ics@3.8',
    tried: 'none', recommendation: 'Allow once. Small, well-known package.', choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }], status: 'pending', answer: null };

  it('asks about a pending command with the item own choices, and skips answered and non-command items', () => {
    const c = conversationFromNative(native, [], { commands: [item, { ...item, id: 'done', status: 'answered' }, { ...item, id: 'pr', kind: 'pr' }] });
    const asks = c.entries.filter((x) => x.kind === 'ask-command');
    expect(asks).toEqual([{ kind: 'ask-command', id: 'ib-npm', command: 'npm install ics@3.8', why: 'Allow once. Small, well-known package.', answer: null,
      choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] }]);
  });
});
