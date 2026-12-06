'use client';
// Tiller 0.2 Calm UI, on its own route while it is built. The current page at / keeps every working 0.1.0 surface until
// each one has a home here. Data: the engine contract's Snapshot (mock until the engine serves it), through one adapter.
import './calm.css';
import { CalmFrame } from './frame';
import { sampleChanges, sampleConversations } from './sample-chat';
import { workspaceFromSnapshot } from './teams-adapter';
import { mockSnapshot } from './teams-mock';

const workspace = workspaceFromSnapshot(mockSnapshot, { project: 'pi-workbench', sample: true });

export default function CalmPage() {
  return <CalmFrame workspace={workspace} conversations={sampleConversations} changes={sampleChanges} />;
}
