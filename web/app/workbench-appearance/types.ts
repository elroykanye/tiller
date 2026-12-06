import type { ReactNode,ComponentType } from 'react';

export type WorkspaceKind = string;
export type AppearanceMode = 'dark' | 'light' | 'system';
export type Density = 'compact' | 'comfortable' | 'roomy';
export type DecisionState = 'pending' | 'answered' | 'stale';
export type SessionState = 'working' | 'blocked' | 'waiting' | 'idle' | 'failed';

export type WorkspacePanelProps={manager:boolean;project:string;name:string;files:string[];session:string;provider:string;onReply:()=>void};
export type WorkspaceDefinition = {
  layout:'development'|'study'|'research'|'custom';
  homeTitle:string;
  chatHeading:string;
  searchLabel:string;
  panel?:ComponentType<WorkspacePanelProps>;
  composerActions:readonly (readonly [string,string])[];
  kind: WorkspaceKind;
  label: string;
  description: string;
  homeLabel: string;
  agentPresets: readonly string[];
  destinations: readonly string[];
  shortcuts: readonly { label: string; prompt: string }[];
};

export type WorkspaceSelection = {
  workspace: WorkspaceKind;
  conversationId: string;
  projectId?: string;
};

export type AppearanceCallbacks = {
  onWorkspaceChange?: (selection: WorkspaceSelection) => void;
  onOpenSession?: (sessionId: string) => void;
  onMessageSession?: (sessionId: string) => void;
  onStopSession?: (sessionId: string) => void;
  onStopAll?: () => void;
  onAnswerDecision?: (decisionId: string, optionId: string) => void;
  onOpenDecisionSource?: (sessionId: string) => void;
  onOpenCommandPalette?: () => void;
  onRestoreLayout?: (workspace: WorkspaceKind) => void;
  onLayoutChange?: (workspace: WorkspaceKind, layout: Record<string, number>) => void;
};

export type WorkbenchSlots = {
  projectNavigation?: ReactNode;
  sessionNavigation?: ReactNode;
  tabs?: ReactNode;
  primary?: ReactNode;
  inspector?: ReactNode;
  terminal?: ReactNode;
  status?: ReactNode;
};

export type SessionSummary = {
  id: string;
  name: string;
  state: SessionState;
  task: string;
  model: string;
  mode: string;
  cwd: string;
  contextPercent: number;
  permission: string;
  lastActivity: string;
  lastActivityAbsolute: string;
};

export type DecisionSummary = {
  id: string;
  sessionId: string;
  sessionName: string;
  title: string;
  context: string;
  state: DecisionState;
  recommendedOptionId: string;
  requestedAt: string;
  requestedAtAbsolute: string;
  options: readonly {
    id: string;
    label: string;
    description: string;
    preview: string;
  }[];
};

