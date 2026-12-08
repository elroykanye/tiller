// A lane proposal exactly as the engine contract states it (Manager, 8 Dec, TILLER-SPEC amendment (b)): the Manager's
// team_propose_lanes tool writes a channel entry of this shape. Used by the tests until the engine part lands; every value
// here is fixture data, never shown as a real sprint.
import type { Letter } from '../../lib/teams-api';

export const proposalLetter = (from: string, status: 'pending' | 'created' | 'changed' = 'pending'): Letter => ({
  id: 'lp-1', kind: 'lane_proposal', from, to: 'team', at: '2026-12-08T09:00:00Z', text: '', taskId: null, entryId: null, status,
  lanes: [
    { key: 'web', name: 'Web', summary: 'Admin screens and the marketing table', repo: 'admin-frontend', model: 'openai-codex/gpt-5.5',
      tickets: [{ key: 'SD-9001', title: 'Fixture: table empty state' }, { key: 'SD-9002', title: 'Fixture: channel subtotal' }] },
    { key: 'api', name: 'API', summary: 'Marketing reads and their failures', repo: 'marketing-api', model: 'claude-code-cli/claude-opus',
      tickets: [{ key: 'SD-9003', title: 'Fixture: failed read reason' }] },
  ],
  unplaced: [{ key: 'SD-9004', title: 'Fixture: customer call notes', reason: 'Needs the product owner, not a lane.' }],
});
