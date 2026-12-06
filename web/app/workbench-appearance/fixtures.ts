import type { DecisionSummary, SessionSummary } from './types';

// REVIEW FIXTURE ONLY. This module must never be imported by a production entry point.
export const fixtureNow = '2026-12-03T10:20:00+01:00';

export const fixtureSessions: readonly SessionSummary[] = [
  {
    id: 'ses-ux', name: 'Appearance and workspace UI', state: 'working',
    task: 'Comparing three workspace homes at narrow and desktop widths',
    model: 'GPT', mode: 'Build', cwd: '/home/elroy/Dev/pi-workbench/web/app/workbench-appearance',
    contextPercent: 42, permission: 'Owned folder', lastActivity: '18 sec ago',
    lastActivityAbsolute: '3 Dec 2026, 10:19:42 WAT · 09:19:42 UTC',
  },
  {
    id: 'ses-release', name: 'TILLER-428 exact-head release verdict and rollout evidence', state: 'blocked',
    task: 'Waiting for CI depth 4/6 before a fresh exact-head verdict', model: 'Claude', mode: 'Review',
    cwd: '/home/elroy/Dev/pi-workbench/.worktrees/tiller-428', contextPercent: 71,
    permission: 'Review only', lastActivity: '6 min ago',
    lastActivityAbsolute: '3 Dec 2026, 10:14:00 WAT · 09:14:00 UTC',
  },
  {
    id: 'ses-research', name: 'Offline-first orchestration literature synthesis', state: 'waiting',
    task: 'Needs a decision on including two preprints in the evidence table', model: 'GPT', mode: 'Plan',
    cwd: '/home/elroy/Documents/research/orchestration', contextPercent: 56,
    permission: 'Read and annotate', lastActivity: '11 min ago',
    lastActivityAbsolute: '3 Dec 2026, 10:09:00 WAT · 09:09:00 UTC',
  },
];

export const fixtureDecisions: readonly DecisionSummary[] = [
  {
    id: 'decision-preprints', sessionId: 'ses-research', sessionName: 'Offline-first orchestration literature synthesis',
    title: 'How should the two unreviewed preprints enter the claims table?',
    context: 'Both papers report strong latency gains, but neither has public replication data. This changes the confidence label in the exported report.',
    state: 'pending', recommendedOptionId: 'separate', requestedAt: '11 min ago',
    requestedAtAbsolute: '3 Dec 2026, 10:09:00 WAT · 09:09:00 UTC',
    options: [
      { id: 'separate', label: 'Include separately', description: 'Keep them visible with an unverified evidence label.', preview: 'Claims 7–9 · Unverified · preprint badge · excluded from aggregate finding' },
      { id: 'exclude', label: 'Exclude for now', description: 'Leave them in sources but omit their claims from this draft.', preview: 'Sources retained · claims table unchanged · add follow-up reminder' },
    ],
  },
  {
    id: 'decision-ci', sessionId: 'ses-release', sessionName: 'TILLER-428 exact-head release verdict and rollout evidence',
    title: 'The browser matrix is still running. Continue with packaging?',
    context: 'Linux checks passed. Windows and macOS packaging are queued, so a release verdict would be incomplete.',
    state: 'pending', recommendedOptionId: 'wait', requestedAt: '6 min ago',
    requestedAtAbsolute: '3 Dec 2026, 10:14:00 WAT · 09:14:00 UTC',
    options: [
      { id: 'wait', label: 'Wait for the matrix', description: 'Hold the exact-head verdict until all required jobs finish.', preview: 'Release held · no tag · recheck when CI depth reaches 6/6' },
      { id: 'package', label: 'Build local package only', description: 'Allow a local artifact without publishing or changing the verdict.', preview: 'Local artifact · clearly unapproved · no publish action' },
    ],
  },
];

export const fixtureConversationId = 'conversation-shared-2026-12-03';

