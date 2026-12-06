// The Changes view model: the verified edits of a task's native session (TEAMS-API.md request 4), one row per file.
import { describe, expect, it } from 'vitest';
import type { NativeConversation, NativeEntry } from '../../lib/teams-api';
import { changesFromNative } from './changes';

const e = (over: Partial<NativeEntry>): NativeEntry => ({ entry: 'x', type: 'message', role: null, text: '', model: null, tool: null, error: null, calls: [], ...over });
const session = (entries: NativeEntry[]): NativeConversation => ({ version: 1, session: 's1', revision: 'r', entries });
const v = (path: string, patch?: string, changes?: { added: number; removed: number }) => ({ cwd: '/w', path, sha256: 'abc', patch, changes });

const NEW_TEST = `diff --git a/tests/restore.test.ts b/tests/restore.test.ts
new file mode 100644
--- /dev/null
+++ b/tests/restore.test.ts
@@ -0,0 +1,2 @@
+import { test } from 'vitest';
+test('restores the saved tab', () => {});
`;

describe('changesFromNative', () => {
  it('lists each verified file once, in first-edit order, with its status and counts summed over its edits', () => {
    const c = changesFromNative(session([
      e({ entry: 'a1', role: 'assistant', text: 'reading' }),
      e({ entry: 'r1', role: 'toolResult', tool: 'write', verified: v('tests/restore.test.ts', NEW_TEST) }),
      e({ entry: 'r2', role: 'toolResult', tool: 'edit', verified: v('src/a.rs', '@@ -3,1 +3,2 @@\n-old\n+new\n+more\n') }),
      e({ entry: 'r3', role: 'toolResult', tool: 'edit', verified: v('src/a.rs', '@@ -9,1 +10,1 @@\n-x\n+y\n') }),
    ]));
    expect(c.files.map((f) => [f.path, f.status, f.added, f.removed, f.edits.length])).toEqual([
      ['tests/restore.test.ts', 'added', 2, 0, 1],
      ['src/a.rs', 'modified', 3, 2, 2],
    ]);
  });

  it('reads a patch without a diff header as hunks of the verified path', () => {
    const [f] = changesFromNative(session([e({ entry: 'r1', verified: v('src/a.rs', '@@ -3,1 +3,1 @@\n-old\n+new\n') })])).files;
    expect(f.edits[0].lines.map((l) => [l.kind, l.old, l.new])).toEqual([['removed', 3, null], ['added', null, 3]]);
  });

  it('counts an edit whose patch was not captured from its verified counts, and marks it uncaptured', () => {
    const [f] = changesFromNative(session([e({ entry: 'r1', verified: v('big.json', undefined, { added: 900, removed: 12 }) })])).files;
    expect(f).toMatchObject({ path: 'big.json', added: 900, removed: 12, uncaptured: 1, edits: [] });
  });

  it('leaves the counts unmeasured when neither a patch nor counts were captured', () => {
    const [f] = changesFromNative(session([e({ entry: 'r1', verified: v('blob.bin') })])).files;
    expect(f).toMatchObject({ added: null, removed: null, uncaptured: 1 });
  });

  it('returns no files for a session without verified edits, or without entries', () => {
    expect(changesFromNative(session([e({ entry: 'a1', role: 'assistant', text: 'hi' })])).files).toEqual([]);
    expect(changesFromNative({ version: 1, session: 's', revision: 'r' }).files).toEqual([]);
  });
});
