// The labelled sample must not contradict itself: each task's engine totals equal what its verified edits add up to.
import { describe, expect, it } from 'vitest';
import { sampleChanges } from './sample-chat';
import { mockSnapshot } from './teams-mock';

describe('the sample data', () => {
  it('gives every task with engine totals the same totals from its read diffs', () => {
    for (const task of mockSnapshot.teams[0].tasks.filter((t) => t.changes)) {
      const files = sampleChanges[task.id]?.files ?? [];
      if (!files.length) continue;
      expect([files.reduce((n, f) => n + (f.added ?? 0), 0), files.reduce((n, f) => n + (f.removed ?? 0), 0), files.length], task.id)
        .toEqual([task.changes!.added, task.changes!.removed, task.changes!.files]);
    }
    expect(sampleChanges.icon.files).toHaveLength(2);
  });
});
