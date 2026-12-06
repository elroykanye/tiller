'use client';
// The Calm frame on the engine's live data for one project (useLiveTeams). Until the first read it shows no tasks and
// says it is reading; a failed read says so with the engine's error. It never falls back to sample data.
import { useMemo } from 'react';
import { CalmFrame } from './frame';
import { useLiveTeams } from './live-teams';
import { createTeamsClient, type TeamsClient } from './teams-client';

export function LiveCalm({ project, client, pollMs }: { project: string; client?: TeamsClient; pollMs?: number }) {
  const c = useMemo(() => client ?? createTeamsClient(), [client]);
  const live = useLiveTeams(project, c, { pollMs });
  const notice = live.status === 'error' ? `The engine could not be read: ${live.error}`
    : live.status === 'loading' ? 'Reading the engine…' : live.error ? `Last action failed: ${live.error}` : null;
  return <CalmFrame workspace={live.workspace} conversations={live.conversations} changes={live.changes}
    routes={live.status === 'live' ? live.routes : undefined} notice={notice} />;
}
