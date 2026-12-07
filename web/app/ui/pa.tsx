'use client';
// PA (TILLER-SPEC-0.1.0 section 3, row 4): your main chat over all teams. It steers the managers, keeps oversight of
// every team and recommends new teams, which are created only on your approval. The engine runs no PA session yet, so
// the chat and the recommendations are shown disabled with the reason. The oversight is real now: it is what each
// team's own snapshot reports, read across every project (GET v1/projects/{id}/teams), never a figure made up here.
import { useCallback, useEffect, useState } from 'react';
import { Button, Title } from '@mantine/core';
import type { Team } from '../../lib/teams-api';
import { budgetText, teamManagerState } from './team-model';
import type { TeamsClient } from './teams-client';

export type PaRow = { projectId: string; projectName: string; team: Team };
export type PaOverview = {
  status: 'loading' | 'live';
  rows: PaRow[];
  /** Projects whose teams could not be read, with the engine's error: named, never dropped silently. */
  failed: { projectId: string; projectName: string; error: string }[];
  reload: () => void;
};

const REFRESH_MS = 10_000;

/** Reads every project's team snapshot while PA is open, and again every ten seconds. */
export function usePaOverview(client: TeamsClient, projects: { id: string; name: string }[], active: boolean): PaOverview {
  const [state, setState] = useState<Omit<PaOverview, 'reload'>>({ status: 'loading', rows: [], failed: [] });
  const key = projects.map((p) => `${p.id}\u0000${p.name}`).join('\u0001');
  const read = useCallback(async () => {
    const list = key ? key.split('\u0001').map((s) => { const [id, name] = s.split('\u0000'); return { id, name }; }) : [];
    const reads = await Promise.allSettled(list.map((p) => client.snapshot(p.id)));
    const rows: PaRow[] = [];
    const failed: PaOverview['failed'] = [];
    reads.forEach((r, i) => {
      const p = list[i];
      if (r.status === 'fulfilled') for (const team of r.value.teams) rows.push({ projectId: p.id, projectName: p.name, team });
      else failed.push({ projectId: p.id, projectName: p.name, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
    });
    return { status: 'live' as const, rows, failed };
  }, [client, key]);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const go = () => { void read().then((s) => { if (alive) setState(s); }); };
    go();
    const timer = setInterval(go, REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [active, read, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}

const MANAGER_WORD: Record<ReturnType<typeof teamManagerState>, string> = {
  running: 'Manager working', waiting: 'Manager waits for you', planning: 'Manager planning', paused: 'Paused', stopped: 'Stopped',
};
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function PaScreen({ overview, onOpenTeam, currentProject, onSwitchProject }: {
  overview: PaOverview;
  /** Opens a team of the open project on its board. */
  onOpenTeam: (projectId: string, teamId: string) => void;
  /** The open project: a team in another one is reached by switching to its project, since boards open per project. */
  currentProject?: string | null;
  onSwitchProject?: (projectId: string) => void;
}) {
  return (
    <div className="c-pa">
      <Title order={1} className="c-home-title">PA</Title>
      <p className="c-meta">Your main chat over every team.</p>
      {/* Greyed as a whole with the reason inside, so it never reads as a live chat whose Send is broken (frame 120). */}
      <div className="c-cbox c-home-box c-pa-box" data-disabled="true">
        <textarea aria-label="Message PA" rows={2} disabled aria-describedby="c-pa-why" placeholder="PA is not running yet." />
        <div className="c-crow">
          <p id="c-pa-why" className="c-meta c-pa-why">PA needs its own session in the engine, which is not there yet. Until then this page shows what every team reports.</p>
          <Button variant="default" type="button" disabled aria-describedby="c-pa-why">Send</Button>
        </div>
      </div>
      <section className="c-home-recent" aria-labelledby="c-pa-teams-h">
        <h2 id="c-pa-teams-h" className="c-home-h">Every team</h2>
        {overview.failed.length > 0 && (
          <div role="alert" className="c-meta">
            {overview.failed.map((f) => <p key={f.projectId}>{f.projectName} could not be read: {f.error}</p>)}
          </div>
        )}
        {overview.status === 'loading' ? <p className="c-meta">Reading every project…</p>
          : overview.rows.length === 0 ? <p className="c-meta">No teams yet.</p> : (
            <ul className="c-home-list c-pa-list" aria-label="Every team">
              {overview.rows.map(({ projectId, projectName, team }) => {
                const working = team.lanes.filter((l) => l.state === 'running').length;
                const waiting = team.inbox.filter((i) => i.status === 'pending').length;
                return (
                  <li key={`${projectId}:${team.id}`} className="c-pa-row">
                    <div className="c-pa-name"><b>{team.name}</b> <span className="c-meta">· {projectName}</span></div>
                    <div className="c-meta">
                      {MANAGER_WORD[teamManagerState(team)]} · {working} of {team.lanes.length} lanes working
                      {' · '}{budgetText(team.budget, 'team budget today')}
                      {waiting > 0 && <> · <b>{counted(waiting, 'decision', 'decisions')} for you</b></>}
                    </div>
                    {currentProject && projectId !== currentProject
                      ? onSwitchProject && <Button variant="default" size="compact-sm" type="button" aria-label={`Switch to ${projectName} for ${team.name}`} onClick={() => onSwitchProject(projectId)}>Switch project</Button>
                      : <Button variant="default" size="compact-sm" type="button" aria-label={`Open the ${team.name} board`} onClick={() => onOpenTeam(projectId, team.id)}>Open board</Button>}
                  </li>
                );
              })}
            </ul>
          )}
      </section>
      <section className="c-home-recent" aria-labelledby="c-pa-rec-h">
        <h2 id="c-pa-rec-h" className="c-home-h">Team recommendations</h2>
        <p className="c-meta">PA recommends a new team here and creates it only when you approve. This starts once PA runs in the engine.</p>
      </section>
    </div>
  );
}
