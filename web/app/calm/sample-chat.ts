// Sample native conversations for the Calm frame, in the engine's NativeConversation shape (GET
// /api/v1/projects/{p}/sessions/{id}, contract at 7e0e8a5), read through the same adapter live sessions will use.
// Labelled sample data: the frame says so in its status bar.
import type { NativeConversation, NativeEntry } from '../../lib/teams-api';
import type { Conversation } from './conversation';
import { conversationsFromSnapshot } from './teams-adapter';
import { mockSnapshot } from './teams-mock';

const e = (over: Partial<NativeEntry>): NativeEntry => ({ entry: 'x', type: 'message', role: null, text: '', model: null, tool: null, error: null, calls: [], ...over });

const platform: NativeConversation = {
  version: 1, session: 's-platform', revision: 'sample-1',
  entries: [
    e({ entry: 'd1', type: 'custom_message', text: 'Task assigned: Fix session restore (TIL-12).' }),
    e({ entry: 'u1', role: 'user', text: 'After a restart, restore should reopen the tab I had open, not the first one.' }),
    e({ entry: 'a1', role: 'assistant', model: 'gpt-5-codex', text: 'Looking at how restore picks the active tab.',
      calls: [{ name: 'grep', path: 'crates/desktop/src' }, { name: 'read', path: 'crates/desktop/src/session.rs' }] }),
    e({ entry: 'r1', role: 'toolResult', tool: 'grep', error: false, text: '' }),
    e({ entry: 'r2', role: 'toolResult', tool: 'read', error: false, text: '' }),
    e({ entry: 'a2', role: 'assistant', model: 'gpt-5-codex', text: 'restore_after_load picks the first saved tab. I will read the saved active id instead and fall back to the first tab when it is gone.' }),
  ],
};

export const sampleConversations: Record<string, Conversation> = conversationsFromSnapshot(mockSnapshot, { [platform.session]: platform });
