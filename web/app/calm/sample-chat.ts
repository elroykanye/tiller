// Sample conversations for the Calm frame, written in the 0.1.0 run API shapes (Chat and Run in app/workspace.tsx) and
// read through conversationFromRun, exactly as live runs will be. Labelled sample data: the frame says so in its status bar.
import type { Chat, Run } from '../workspace';
import { conversationFromRun, type Conversation } from './conversation';

const RESTORE_PATCH = `diff --git a/crates/desktop/src/session.rs b/crates/desktop/src/session.rs
--- a/crates/desktop/src/session.rs
+++ b/crates/desktop/src/session.rs
@@ -44,4 +44,5 @@ pub fn restore_after_load(state: &mut AppState) -> Result<()> {
         state.tabs.open(tab.clone());
     }
-    state.active = saved.first().map(|t| t.id);
+    let wanted = saved_active(&state.project);
+    state.active = saved.iter().find(|t| Some(t.id) == wanted).map(|t| t.id);
     state.mark_restored();
`;

const restoreChat: Chat = {
  id: 'c-restore', title: 'Fix session restore', model: 'GPT', busy: true,
  messages: [
    { speaker: 'You', text: 'After a restart, restore should reopen the tab I had open, not the first one.' },
    { speaker: 'GPT', text: 'restore_after_load picks the first saved tab. I will read the saved active id instead and fall back to the first tab when it is gone.', run_id: 'r-restore' },
  ],
};

const restoreRun: Run = {
  id: 'r-restore', chat_id: 'c-restore', goal: 'Fix session restore', model: 'GPT', status: 'Running',
  events: [], checks: '', before: '', after: '',
  tool_activity: {
    0: { tool: 'grep', model: 'GPT', path: 'crates/desktop/src', finished_at_ms: 1 },
    1: { tool: 'read', model: 'GPT', path: 'crates/desktop/src/session.rs', finished_at_ms: 2 },
  },
  patch: RESTORE_PATCH, review_pending: true,
};

export const sampleConversations: Record<string, Conversation> = {
  restore: conversationFromRun(restoreChat, [restoreRun]),
};
