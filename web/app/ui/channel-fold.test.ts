import { describe, expect, it } from 'vitest';
import { channelRows, isTeamTraffic } from './channel-fold';
import type { Letter, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';

const team = mockSnapshot.teams[0];
const lane = team.lanes[0].id;
const letter = (id: string, from: string, to: string, text = id): Letter => ({ id, from, to, at: '2026-12-07T10:00:00Z', text, taskId: null, entryId: null });
const withChannel = (channel: Letter[]): Team => ({ ...team, channel });

describe('the channel summary (spec: you and the manager in full, manager↔lane traffic folded)', () => {
  it('shows you and the manager talking to you in full', () => {
    expect(isTeamTraffic(team, letter('a', 'human', 'team'))).toBe(false);
    expect(isTeamTraffic(team, letter('b', 'manager', 'team'))).toBe(false);
    expect(isTeamTraffic(team, letter('c', 'manager', 'human'))).toBe(false);
    expect(isTeamTraffic(team, letter('d', 'human', lane))).toBe(false);
    expect(isTeamTraffic(team, letter('e', lane, 'human'))).toBe(false);
  });

  it('folds the manager and the lanes talking among themselves, and Tiller nudging a lane', () => {
    expect(isTeamTraffic(team, letter('a', 'manager', lane))).toBe(true);
    expect(isTeamTraffic(team, letter('b', lane, 'team'))).toBe(true);
    expect(isTeamTraffic(team, letter('c', lane, 'manager'))).toBe(true);
    expect(isTeamTraffic(team, letter('d', 'service', lane))).toBe(true);
  });

  it('folds each run of team traffic into one row, in order, between the letters shown in full', () => {
    const rows = channelRows(withChannel([
      letter('1', 'human', 'team'), letter('2', 'manager', lane), letter('3', lane, 'manager'),
      letter('4', 'manager', 'team'), letter('5', lane, 'team'),
    ]));
    expect(rows.map((r) => (r.kind === 'letter' ? r.letter.id : r.letters.map((l) => l.id).join('+')))).toEqual(['1', '2+3', '4', '5']);
    expect(rows[1]).toMatchObject({ kind: 'fold', id: 'fold:2' });
  });
});
