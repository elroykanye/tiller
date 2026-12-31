// Tiller desktop HTTP contract, v1. Dates are ISO 8601 with offsets, counts are raw tokens.
export type Id = string;
export type Model = { provider: string; id: string };
export type ModelChoice = Model | { strategy: 'opposite_vendor' };
export type Authority = 'manager' | 'ask' | 'never';
export type Rule = 'routine' | 'next' | 'move' | 'cmd' | 'pr' | 'merge' | 'live' | 'msg' | 'product' | 'ticket' | 'secret';
export type Rules = Record<Rule, Authority>;
export type Job = 'hourly' | 'idle' | 'morning' | 'handover';
export type Source = { kind: 'conversation' } | { kind: 'jira'; query: string } | { kind: 'goal'; text: string } | { kind: 'picked'; taskIds: Id[] };
export interface Limits {
  /** No longer a limit (373ee7c: lanes all run at once); the engine still accepts and stores it. */
  slots?: number;
  managerCheckSeconds?: number;
  /** Zero or omitted means no ChatGPT-specific cap. */
  dailyGptTokens?: number;
  /** Zero means no local team cap; provider limits still apply. */
  dailyTokens: number;
  exhaustion: 'pause' | 'smaller';
  smallerModels: Record<string, Model>;
  timezone: string;
}
export interface LaneSpec {
  name: string;
  model: ModelChoice;
  scope: string;
  environment: 'worktree' | 'docker' | 'project';
  dockerImage?: string | null;
  mode: 'ask_edits' | 'allow_edits' | 'plan_first' | 'allow_all';
  /** Zero means no separate lane cap; the team cap still applies. */
  dailyTokens: number;
  deadline: string | null;
  showStatus: boolean;
}
export interface TeamSpec {
  name: string;
  managerModel: Model;
  source: Source;
  jobs: Job[];
  rules: Rules;
  limits: Limits;
  lanes: LaneSpec[];
}
/** builtin marks the engine's own starters; a template a user saved has none. */
export interface Template { id: Id; name: string; builtin?: boolean; spec: TemplateSpec }
/** A team spec whose token budgets may be unset: the engine's starters never carry one (templates.rs), so the user picks it. */
export type TemplateSpec = Omit<TeamSpec, 'limits' | 'lanes'> & {
  limits: Omit<Limits, 'dailyTokens'> & { dailyTokens?: number };
  lanes: (Omit<LaneSpec, 'dailyTokens'> & { dailyTokens?: number })[];
};
export interface Session {
  projectId?: Id; id: Id; model: Model; cwd: string; status: 'starting' | 'idle' | 'working' | 'stopping' | 'stopped' | 'interrupted';
  entryId: Id | null; lastError: string | null;
  /** The Manager only (teams.rs, 699bb00): a wake is queued for it, so it is "starting". */
  wakePending?: boolean;
}
export interface Budget { day: string; used: number; limit: number; estimated: boolean; providerUsage?: { providers: Record<string, number>; unattributed: number } }
export interface Lane extends LaneSpec {
  id: Id; session: Session | null; budget: Budget; taskId: Id | null;
  state: 'idle' | 'queued' | 'running' | 'pausing' | 'paused' | 'needs_you' | 'stopped' | 'interrupted';
  status: string; handover: string | null;
  previousSessions?: Session[];
  queueReason?: 'slot_limit';
  mailSlot?: {key: string; epoch: string} | null;
}
export interface Task {
  id: Id; title: string; sourceRef: string | null; laneId: Id | null;
  state: 'backlog' | 'queued' | 'running' | 'blocked' | 'ready_for_review' | 'complete' | 'stopped';
  progress?: string | null; branch?: string | null; changes?: AppliedEditCounts | null;
  editApproval?: { reason: 'expired'; path: string } | null;
  report?: { outcome: 'complete' | 'ready_for_review' | 'blocked' | 'interrupted' | 'handover'; summary: string; entryId: Id } | null;
  waitingForDecision?: boolean;
  reviews?: { at: string; accepted: boolean; note: string | null; entryId: Id | null;
    sessionId: Id | null; claim: Id | null; commit: string | null; laneId: Id | null }[];
  checkpoint: { entryId: Id; commit: string | null; cwd: string; sessionId?: Id; claim?: Id; model?: Model; summary?: string } | null;
  interruptedClaim?: Id | null; lastReceivedEntryId?: Id | null;
}
export interface InboxItem {
  id: Id; laneId: Id | null; taskId: Id | null; kind: Rule | 'plan' | 'budget' | 'premium_review'; title: string;
  pullActionId?: Id; pullInput?: TeamPullRequest;
  approvedCommand?: { command: string; cwd: string; image: string | null } | null;
  sessionId?: Id; consumedEntryId?: Id | null; expiredAt?: string; expiredReason?: string;
  reviewRecovery?: { reviewer: Id; projectId: Id | null };
  at?: string; proposed: string; tried: string; recommendation: string; choices: { id: Id; label: string }[];
  status: 'pending' | 'answered' | 'expired'; answer: string | null;
}
export interface Letter {
  id: Id; from: Id | 'human' | 'service'; to: Id | 'team'; at: string;
  text: string; taskId: Id | null; entryId: Id | null;
  /** A Pi reply still arriving (GET teams): replaced by the final entry when it settles. */
  streaming?: boolean; sessionId?: Id; sequence?: number;
  /** 'error' marks a service letter the engine wrote for a problem (crates/teams/src/runtime.rs:1205-1212); 'lane_proposal'
   *  is the Manager's team_propose_lanes card (TILLER-SPEC amendment (b), 8 Dec), with the fields below. */
  kind?: 'error' | 'lane_proposal';
  lanes?: ProposedLane[]; unplaced?: UnplacedTicket[]; status?: 'pending' | 'created' | 'changed';
}
export interface ProposedLane { key: string; name: string; summary: string; repo: string; model: string; tickets: { key: string; title: string }[] }
export interface UnplacedTicket { key: string; title: string; reason: string }
export interface Team {
  id: Id; projectId: Id; revision: number; name: string;
  state: 'planning' | 'awaiting_approval' | 'active' | 'paused' | 'stopped';
  managerModel: Model; manager: Session | null; source: Source; jobs: Job[];
  rules: Rules; limits: Limits; budget: Budget; lanes: Lane[];
  capacity?: { occupied: number; limit: number };
  removedLanes?: { id: Id; name: string; session: Session | null; previousSessions?: Session[]; removedAt: string }[];
  plan: { revision: number; text: string; approved: boolean; entryId?: Id; proposedTasks?: Task[] } | null;
  pullActions?: TeamPullAction[];
  tasks: Task[]; inbox: InboxItem[]; channel: Letter[];
  /** The engine parked a failed plan (runtime.rs PlanningFailed, 699bb00): planning waits until retry_plan clears it. */
  planningStopped?: boolean;
}
export type Command =
  | { kind: 'create'; spec: TeamSpec }
  | { kind: 'configure'; changes: Partial<Pick<TeamSpec,'name'|'managerModel'|'source'|'jobs'|'rules'|'limits'>>; expected?: Partial<Pick<TeamSpec,'name'|'managerModel'|'source'|'jobs'|'rules'|'limits'>> }
  | { kind: 'save_template'; name: string }
  | { kind: 'retry_plan' }
  | { kind: 'retry_task'; taskId: Id; checkpointEntryId: Id }
  | { kind: 'retry_task'; taskId: Id; interruptedClaim: Id }
  | { kind: 'reopen_pull'; actionId: Id }
  | { kind: 'approve_plan'; planRevision: number }
  | { kind: 'add_lane'; spec: LaneSpec }
  | { kind: 'edit_lane'; laneId: Id; changes: Partial<LaneSpec>; expected?: Partial<LaneSpec> }
  | { kind: 'remove_lane' | 'pause_lane' | 'resume_lane' | 'handover_lane' | 'stop_lane'; laneId: Id }
  | { kind: 'pause_team' | 'resume_team' | 'handover_team' | 'stop_team' | 'delete_team' }
  | { kind: 'stop_provider'; provider: string }
  | { kind: 'add_task'; title: string; sourceRef: string | null }
  | { kind: 'review_task'; taskId: Id; accepted: boolean; entryId?: Id; note?: string }
  | { kind: 'move_task'; taskId: Id; laneId: Id | null }
  | { kind: 'answer'; itemId: Id; choiceId: string; note?: string }
  | { kind: 'message'; to: Id | 'team'; text: string };
export interface CommandRequest { requestId: Id; teamId: Id | null; revision: number | null; command: Command }
export interface Receipt { requestId: Id; teamId: Id; revision: number; cursor: number }
export type EventKind = 'team' | 'plan' | 'lane' | 'task' | 'session' | 'budget' | 'inbox' | 'channel' | 'template' | 'deleted';
export interface TeamEvent { seq: number; teamId: Id; revision: number; kind: EventKind; entityId: Id; at: string }
export interface Snapshot { cursor: number; teams: Team[]; templates: Template[]; pendingEdits?: EditPrompt[]; pendingOutbound?: OutboundDraft[]; soloTasks?: SoloTask[]; archivedTasks?: ArchivedTask[] }
export interface EventPage { cursor: number; events: TeamEvent[]; reset: boolean }

/** Added/removed sum verified edits during this assignment. Files are distinct paths. */
export interface AppliedEditCounts { added: number; removed: number; files: number }
/** review is the automatic review's verdict when one finished (e.g. "Passed"), else null. */
export interface SoloTask { id: Id; chatId: Id; title: string; status: string; initialGeneration?: Id | null; importedInterruption?: boolean; reviewPending: boolean; review?: string | null }
/** A message to a chat (POST /api/chats/{id}/messages), as the engine's Input takes it. */
export interface ChatMessage { text: string; chat_model: string; run_model: string; /** Left out for a chat with no folder, as the engine's own start route (POST /api/runs) sends it. */ mode?: string; auto: boolean; manual: boolean; request_id: string; recovery_run_id?: string }
/** One solo run read by its id: its own chat's messages and its own patch (GET /api/projects/{id}/runs/{run}/conversation). */
export interface SoloConversation {
  runId: Id; chatId: Id; status: string; reviewPending: boolean; review: { verdict: string; criteria: string } | null;
  recoveryCompleted?: boolean;
  initialRetryEligible?: boolean;
  initialRetryIdentity?: string | null;
  replyRetryEligible?: boolean;
  replyRetryIdentity?: string | null;
  replyRetryNotStarted?: boolean;
  mailRecovery?: MailRecovery | null;
  initialRetryReason?: 'not_started' | 'failed' | 'interrupted' | null;
  activeRecoveryRunId?: string | null;
  unknownRecovery?: { chatId: Id; dispatchId: Id; imported?: boolean } | null;
  patch: string; model: string;
  /** Paths of successful direct edits that have no proposal patch. */
  directEditPaths?: string[];
  /** Confirmed write/edit results from the verified active chat history. */
  chatEditPaths?: string[];
  /** The model recorded on the run, and the one it was handed over from, if any (audit #13). */
  runModel?: string | null; fallbackFrom?: string | null;
  /** The exact model and context share Pi reported on the run's newest context sample; absent when it reported none. */
  modelId?: string | null; contextPercent?: number | null;
  nativeSession?: { projectId: string; sessionId: string } | null;
  /** Whether the chat's current Pi writer is active, independent of the old run's status. */
  chatBusy?: boolean;
  /** Verified native session entries, including the provider stop reason for finished replies. */
  recoveryEntry?: string | null;
  nativeEvents?: { entry?: string | null; role?: string | null; stopReason?: string | null }[] | null;
  /** Approvals for this verified solo Pi session, bound to its writer epoch. */
  nativeApprovals?: NativeEditApproval[] | null;
  /** steps: the turn's steps on the reply that ended it, when the engine sends them (app/ui/steps.tsx readSteps). */
  messages: { speaker: string; text: string; runId: Id | null; steps?: unknown }[];
}
export interface ArchivedTask { teamId: Id; teamName: string; task: Task }
export interface EditPrompt {
  id: Id; teamId: Id; laneId: Id | null; sessionId: Id; projectId: Id;
  entryId: Id; epoch: string; atMs: number; path: string; patch: string;
  tool?: string; input?: Record<string, unknown>;
}
export interface EditAnswer { epoch: string; approved: boolean }
export interface NativeEntry {
  entry: Id; type: string; role: string | null; text: string; model: string | null;
  provider?: string | null; inherited_from?: Id | null; origin?: Id | null;
  origin_entry?: Id | null; delivery_key?: string | null; toolCallId?: Id | null;
  tool: string | null; error: boolean | null; calls: { call?: Id | null; name: string; path: string | null }[];
  /** When Pi wrote the entry; absent until the engine reports it (native_sessions.rs entry rows). */
  at?: string | null;
  verified?: { cwd: string; path: string; sha256: string; patch?: string; changes?: {added:number; removed:number} } | null;
  /** The turn's steps on the reply that ended it (native_sessions.rs, baebe03); read by app/ui/steps.tsx readSteps. */
  steps?: unknown;
}
export interface NativeContext {
  source: 'live' | 'last_settled'; tokens: number | null; window: number | null;
  percent: number | null; model: string | null; at: number | null;
}
export interface NativeOwner {
  surface: string; epoch?: Id; busy?: boolean; pid?: number; heartbeat_ms?: number;
  model?: string; permission?: string; edit_mode?: string; task?: string | null;
  tool?: string | null; active_tools?: { id: Id; name: string }[]; active_tool_count?: number;
}
export interface NativeEditApproval {
  id: Id; session: Id; entry: Id; epoch: Id; call: Id; tool: string;
  path: string; patch: string; requested_ms: number; input: Record<string, unknown>;
  /** A script run's pinned executable and the keys it gets (native-owner.mjs:193-196). */
  approval_context?: { pin?: { executable: string; sha256: string; keys: string[] } } | null;
}
export interface HeldMessage {
  key: Id; source: Id; target: Id; text: string; origin_entry?: Id | null;
  delivery?: Record<string, unknown>;
}
export interface NativeLiveInput {
  id: Id; text: string; epoch: Id; action: 'steer' | 'follow_up'; status: 'queued' | 'interrupted';
}
export type SessionInput = { action: 'send' | 'steer' | 'follow_up'; request_id: Id; text: string };
export interface SessionInputResult { accepted: boolean; request_id?: Id; status?: 'queued' | 'consumed' | 'interrupted' }
export interface SessionStop { epoch: Id }
export interface NativeSessionStatus {
  state: 'idle' | 'starting' | 'working'; owner: NativeOwner | null; context: NativeContext | null;
  stopTurnId?: Id | null;
  unknownRecovery?: { chatId: Id; dispatchId: Id; imported?: boolean } | null;
  approvals: NativeEditApproval[]; held: HeldMessage[];
}
export interface MailRecovery { pendingAdmissions: number; activeAdmissions: number; unknownAdmissions: number; pendingSettlements: number; laterEvidence?: number; unknownDeliveries?: { key: string; source: string | null; nonce?: string | null; canDecide?: boolean }[] }

/** Also accepts 0.1 histories and an empty conversation before the first inspection. */
export interface NativeConversation extends Partial<NativeSessionStatus> {
  version: 1; session: Id; revision: string; entries?: NativeEntry[];
  unresolved?: { entry: Id; call: Id; tool: string; path: string | null }[];
  live_inputs?: NativeLiveInput[];
  mailRecovery?: MailRecovery | null;
}

/** The live 0.2 endpoint always supplies the current status, including on revision polls. */
export type NativeSessionInspection = NativeConversation & NativeSessionStatus;

export interface LocalDockerImage { id: string; repository: string; tag: string }

export interface OutboundDraft {
  id: Id; sessionId: Id; projectId: Id; atMs: number;
  team: { projectId: Id; teamId: Id; laneId: Id | null; taskId: Id | null };
  proposal: { entry: Id; request: Id; tried: string; recommendation: string } | null;
  message: {
    action: 'slack_post' | 'slack_react' | 'gmail_send' | 'gmail_draft' | 'jira_create' | 'jira_attach' | 'jira_comment' | 'confluence_create' | 'confluence_update';
    jira?: { projectKey: string; issueTypeId: string; fields?: Record<string, unknown> };
    target: string; text: string; thread: string; subject: string; files?: { path: string; inline?: boolean }[];
  };
  files: { path: string; filename: string; size: number; sha256: string; inline: boolean }[];
  before: Record<string, unknown> | null;
}

export interface ReleaseBranch {
  repository: string; branch: string; head: string; target: string; target_head: string;
}
export type TeamPullRequest = { entryId: Id; ticket: string } & (
  | { action: 'check'; target: string; for_merge?: boolean }
  | { action: 'merge'; branch: ReleaseBranch; number: number }
  | { action: 'push'; branch: ReleaseBranch }
  | { action: 'open'; branch: ReleaseBranch; title: string; body: string }
);
export interface TeamPullCheck {
  projectId: Id; entryId: Id; verdictPassed: boolean;
  reviewer: { sessionId: Id; entryId: Id; atMs: number; head: string } | null;
  check: ReleaseBranch & { queued: number; behind: number; queue_limit: number;
    ready: boolean; checked_at_ms: number; versions: Record<string,string> };
}

export interface TeamMergeReceipt { number: number; merged: true; head: string; mergeCommit: string }

export interface TeamPullAction {
  id: Id; taskId: Id; entryId: Id; decisionId: Id | null; at: string; sentAt?: string; reopenedAt?: string;
  rule: 'pr' | 'merge'; authority: 'manager' | 'ask'; input: TeamPullRequest;
  status: 'awaiting_approval' | 'denied' | 'ready' | 'dispatching' | 'confirmed' | 'needs_reconciliation' | 'expired';
  result?: Record<string, unknown>;
}

export interface JiraCreateOptionsRequest { site: string; projectKey: string; issueTypeId?: string; startAt?: number }
export type JiraCreateOptionsPage = { site: string; projectKey: string; startAt: number; nextStartAt: number | null; total: number } & (
  | { issueTypeId: null; issueTypes: {id:string; name:string; subtask:boolean | null}[] }
  | { issueTypeId: string; fields: {fieldId:string; name:string; required:boolean; hasDefaultValue:boolean; schema:unknown; allowedValues:unknown}[] }
);
