'use client';
// The Calm frame on the engine's live data for one project (useLiveTeams). Until the first read it shows no tasks and
// says it is reading; a failed read says so with the engine's error. It never falls back to sample data.
import { useMemo } from 'react';
import { CalmFrame, type ProjectChoice } from './frame';
import { useLiveTeams } from './live-teams';
import { createTeamsClient, type TeamsClient } from './teams-client';

export function LiveCalm({ project, client, pollMs, projects }: {
  project: string; client?: TeamsClient; pollMs?: number; projects?: ProjectChoice;
}) {
  const c = useMemo(() => client ?? createTeamsClient(), [client]);
  const live = useLiveTeams(project, c, { pollMs });
  // Before the first read the main pane explains; afterwards a failed action is a status-bar line.
  const notice = live.status === 'live' && live.error ? `Last action failed: ${live.error}` : null;
  return <CalmFrame workspace={live.workspace} conversations={live.conversations} changes={live.changes}
    team={live.team} projects={projects} routes={live.status === 'live' ? live.routes : undefined} notice={live.status === 'error' ? null : notice}
    empty={live.status === 'error' ? { title: 'The engine can’t be read', detail: live.error ?? undefined, onRetry: live.retry }
      : live.status === 'loading' ? { title: 'Reading the engine…' } : null} />;
}
