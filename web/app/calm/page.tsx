'use client';
// Tiller 0.2 Calm UI, on its own route while it is built. The current page at / keeps every working 0.1.0 surface until
// each one has a home here. /calm?project=<id> reads the engine (LiveCalm); without a project it shows the labelled
// sample, read through the same adapters.
import './calm.css';
import './calm-team.css';
import { useEffect, useState } from 'react';
import { CalmFrame } from './frame';
import { LiveCalm } from './live-calm';
import { sampleChanges, sampleConversations } from './sample-chat';
import { workspaceFromSnapshot } from './teams-adapter';
import { mockSnapshot } from './teams-mock';

const workspace = workspaceFromSnapshot(mockSnapshot, { project: 'pi-workbench', sample: true });
// Sample team data (labelled): the lane models in the mock stand in for Pi's model list.
const sampleModels = [...new Map(mockSnapshot.teams.flatMap((t) => t.lanes).flatMap((l) => ('provider' in l.model ? [l.model] : []))
  .map((m) => [`${m.provider}/${m.id}`, m])).values()];
const sampleTeam = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: sampleModels, pendingEdits: mockSnapshot.pendingEdits ?? [] };

export default function CalmPage() {
  const [project, setProject] = useState<string | null | undefined>(undefined);
  useEffect(() => { setProject(new URLSearchParams(window.location.search).get('project')); }, []);
  if (project === undefined) return null;
  if (project) return <LiveCalm project={project} />;
  return <CalmFrame workspace={workspace} conversations={sampleConversations} changes={sampleChanges} team={sampleTeam} />;
}
