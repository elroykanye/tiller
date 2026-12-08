// A turn's steps exactly as the engine contract states them (Manager, 8 Dec): GET /api/chats/{id}/live gains "steps", an
// ordered array for the current turn, and a saved chat message carries the same "steps" for its past turn. Used by the
// tests; tool names are Pi's own lowercase ones, as crates/providers/src/live_steps.rs reports them (baebe03), and the
// engine's extra "arguments" field is left out because the screen never shows it. Fixture data, never a real run.
import type { TurnStep } from './steps';

export const STEPS_RUNNING: TurnStep[] = [
  { id: 's1', kind: 'thinking', text: 'The readme has three links. I should check each one', tool: null, summary: null, status: 'ok', output: null, truncated: false, startedAt: '2026-12-08T09:00:00.000Z', endedAt: '2026-12-08T09:00:02.000Z' },
  { id: 's2', kind: 'tool', text: null, tool: 'read', summary: 'README.md', status: 'ok', output: '# Tiller\nSee https://example.org/a\n', truncated: false, startedAt: '2026-12-08T09:00:02.000Z', endedAt: '2026-12-08T09:00:03.000Z' },
  { id: 's3', kind: 'tool', text: null, tool: 'bash', summary: 'npm run check-links', status: 'running', output: 'checking 3 links\n', truncated: false, startedAt: '2026-12-08T09:00:03.000Z', endedAt: null },
];

export const STEPS_DONE: TurnStep[] = [
  STEPS_RUNNING[0], STEPS_RUNNING[1],
  { ...STEPS_RUNNING[2], status: 'error', output: 'line 1\nError: link 2 is broken\n', truncated: true, endedAt: '2026-12-08T09:00:12.000Z' },
];
