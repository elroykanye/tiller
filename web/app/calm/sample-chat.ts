// Sample native conversations for the Calm frame, in the engine's NativeConversation shape (GET
// /api/v1/projects/{p}/sessions/{id}, contract at 7e0e8a5), read through the same adapter live sessions will use.
// Labelled sample data: the frame says so in its status bar.
import type { NativeConversation, NativeEntry } from '../../lib/teams-api';
import type { TaskChanges } from './changes';
import type { Conversation } from './conversation';
import { changesFromSnapshot, conversationsFromSnapshot } from './teams-adapter';
import { mockSnapshot } from './teams-mock';

const e = (over: Partial<NativeEntry>): NativeEntry => ({ entry: 'x', type: 'message', role: null, text: '', model: null, tool: null, error: null, calls: [], ...over });

const RESTORE_TEST = `diff --git a/tests/restore.test.ts b/tests/restore.test.ts
new file mode 100644
--- /dev/null
+++ b/tests/restore.test.ts
@@ -0,0 +1,7 @@
+import { expect, test } from 'vitest';
+import { restoreAfterLoad } from '../web/lib/restore';
+
+test('reopens the tab that was active, not the first one', () => {
+  const state = restoreAfterLoad({ saved: ['a', 'b'], active: 'b' });
+  expect(state.active).toBe('b');
+});
`;

const platform: NativeConversation = {
  version: 1, session: 's-platform', revision: 'sample-1',
  entries: [
    e({ entry: 'd1', type: 'custom_message', text: 'Task assigned: Fix session restore (TIL-12).' }),
    e({ entry: 'u1', role: 'user', text: 'After a restart, restore should reopen the tab I had open, not the first one.' }),
    e({ entry: 'a1', role: 'assistant', model: 'gpt-5-codex', text: 'Looking at how restore picks the active tab.',
      calls: [{ name: 'grep', path: 'crates/desktop/src' }, { name: 'read', path: 'crates/desktop/src/session.rs' }] }),
    e({ entry: 'r1', role: 'toolResult', tool: 'grep', error: false, text: '' }),
    e({ entry: 'r2', role: 'toolResult', tool: 'read', error: false, text: '' }),
    e({ entry: 'a1b', role: 'assistant', model: 'gpt-5-codex', text: 'First a failing test for the tab restore picks.', calls: [{ name: 'write', path: 'tests/restore.test.ts' }] }),
    e({ entry: 'r3', role: 'toolResult', tool: 'write', error: false, text: '',
      verified: { cwd: '/work/s-platform', path: 'tests/restore.test.ts', sha256: 'sample', patch: RESTORE_TEST } }),
    e({ entry: 'a2', role: 'assistant', model: 'gpt-5-codex', text: 'restore_after_load picks the first saved tab. I will read the saved active id instead and fall back to the first tab when it is gone.' }),
  ],
};

const ICON_RS = `diff --git a/crates/desktop/src/icon.rs b/crates/desktop/src/icon.rs
--- a/crates/desktop/src/icon.rs
+++ b/crates/desktop/src/icon.rs
@@ -12,3 +12,6 @@
 pub fn window_icon(theme: &Theme) -> Icon {
-    theme.icon("tiller").expect("theme icon")
+    theme
+        .icon("tiller")
+        .or_else(|| Icon::from_png(BUNDLED_PNG).ok())
+        .unwrap_or_default()
 }
`;
const BUNDLED_RS = `diff --git a/crates/desktop/src/bundled.rs b/crates/desktop/src/bundled.rs
new file mode 100644
--- /dev/null
+++ b/crates/desktop/src/bundled.rs
@@ -0,0 +1,2 @@
+/// The PNG shipped with the app, used when the theme has no Tiller icon.
+pub const BUNDLED_PNG: &[u8] = include_bytes!("../icons/tiller-256.png");
`;
// The settled pass of the icon task: the session its checkpoint names (task.checkpoint.sessionId).
const iconPass: NativeConversation = {
  version: 1, session: 's-icon', revision: 'sample-1',
  entries: [
    e({ entry: 'v1', role: 'toolResult', tool: 'edit', error: false, verified: { cwd: '/work/s-icon', path: 'crates/desktop/src/icon.rs', sha256: 'sample', patch: ICON_RS } }),
    e({ entry: 'v2', role: 'toolResult', tool: 'write', error: false, verified: { cwd: '/work/s-icon', path: 'crates/desktop/src/bundled.rs', sha256: 'sample', patch: BUNDLED_RS } }),
    e({ entry: 'v-icon', role: 'assistant', model: 'gpt-5-codex', text: 'Falls back to the bundled PNG when the theme has no Tiller icon.' }),
  ],
};
const sessions = { [platform.session]: platform, [iconPass.session]: iconPass };

export const sampleConversations: Record<string, Conversation> = conversationsFromSnapshot(mockSnapshot, sessions);
export const sampleChanges: Record<string, TaskChanges> = changesFromSnapshot(mockSnapshot, sessions);
