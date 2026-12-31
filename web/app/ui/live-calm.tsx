'use client';
// The Calm frame on the engine's live data for one project (useLiveTeams). Until the first read it shows no tasks and
// says it is reading; a failed read says so with the engine's error. It never falls back to sample data.
import { useEffect, useMemo, useState } from 'react';
import { CalmFrame, type ProjectChoice } from './frame';
import { useLiveTeams } from './live-teams';
import { createTeamsClient, type TeamsClient } from './teams-client';

export function LiveCalm({ project, client, pollMs, projects }: {
  project: string; client?: TeamsClient; pollMs?: number; projects?: ProjectChoice;
}) {
  const c = useMemo(() => client ?? createTeamsClient(), [client]);
  const live = useLiveTeams(project, c, { pollMs });
  // The footer names the bundled Pi version when the engine reports one; a failed read leaves it out, never a guess.
  const [piVersion, setPiVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    c.piVersion?.().then((v) => { if (alive) setPiVersion(v); }, () => {});
    return () => { alive = false; };
  }, [c]);
  // Before the first read the main pane explains; afterwards a failed action is a status-bar line.
  const notice = live.status === 'live' && live.error ? `Last action failed: ${live.error}` : null;
  return <CalmFrame notificationsReady={live.status === 'live'} workspace={live.workspace} conversations={live.conversations} changes={live.changes}
    team={live.team} projects={projects} piVersion={piVersion} client={c} routes={live.status === 'live' ? live.routes : undefined} notice={live.status === 'error' ? null : notice}
    empty={live.status === 'error' ? { title: 'The engine can’t be read', detail: live.error ?? undefined, onRetry: live.retry }
      : live.status === 'loading' ? { title: 'Reading the engine…' } : null} />;
}
