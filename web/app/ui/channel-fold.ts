// The channel shows a summary (TILLER-SPEC-0.1.0, The Board and the team channel): you and the manager appear in full;
// the manager and the lanes talking among themselves fold into one line you can open.
import type { Letter, Team } from '../../lib/teams-api';

export type ChannelRow = { kind: 'letter'; letter: Letter } | { kind: 'fold'; id: string; letters: Letter[] };

const isLane = (team: Team, id: string) => team.lanes.some((l) => l.id === id || l.session?.id === id) || !!team.removedLanes?.some((l) => l.id === id);

/** Traffic between the manager (or Tiller's own timer) and the lanes: a letter to or from a lane that is not to or from you. */
export function isTeamTraffic(team: Team, letter: Letter): boolean {
  if (letter.from === 'human' || letter.to === 'human') return false;
  return isLane(team, letter.to) || isLane(team, letter.from);
}

/** The channel's rows in order, with each run of manager↔lane letters folded into one row. */
export function channelRows(team: Team): ChannelRow[] {
  const rows: ChannelRow[] = [];
  for (const letter of team.channel) {
    const last = rows[rows.length - 1];
    if (!isTeamTraffic(team, letter)) { rows.push({ kind: 'letter', letter }); continue; }
    if (last?.kind === 'fold') last.letters.push(letter);
    else rows.push({ kind: 'fold', id: `fold:${letter.id}`, letters: [letter] });
  }
  return rows;
}
