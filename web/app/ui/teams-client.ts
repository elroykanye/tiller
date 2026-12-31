// The engine routes the Calm UI calls (docs/TEAMS-API.md at 22eac8a). One injectable fetch, so tests never reach a
// live server. Paths are relative: the dev server rewrites /api to the local runner, the desktop build serves it.
import type { Chat, Run } from '../../lib/runner';
import type { LiveReply } from './chat';
import type { ProviderRow } from './provider-keys';
import { readSteps } from './steps';
import type { ChatMessage, CommandRequest, EditAnswer, NativeConversation, Receipt, SessionInput, SessionInputResult, Snapshot, SoloConversation } from '../../lib/teams-api';

export class TeamsHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export interface TeamsClient {
  snapshot(project: string): Promise<Snapshot>;
  /** Whether the project's current Git HEAD can seed an isolated worktree. */
  worktreeCapability?(project: string): Promise<{ available: boolean; nested?: boolean }>;
  session(projectId: string, sessionId: string): Promise<NativeConversation>;
  command(project: string, request: CommandRequest): Promise<Receipt>;
  input(projectId: string, sessionId: string, input: SessionInput): Promise<SessionInputResult>;
  stop(projectId: string, sessionId: string, epoch: string): Promise<unknown>;
  answerEdit(projectId: string, sessionId: string, editId: string, answer: EditAnswer): Promise<unknown>;
  /** The models Pi offers per subscription (the local runner's provider settings; no teams route lists models). */
  models?(): Promise<PiModels>;
  /** Every provider Pi knows, with its name and whether a key is saved (never a key). */
  providers?(): Promise<{ providers: ProviderRow[]; problem: string | null }>;
  /** A solo task: a project run outside any team (engine request 6), on a subscription ("GPT", "Claude") or any other Pi provider with its model id. */
  startRun?(projectId: string, task: string, model: string, permission?: Permission, modelId?: string): Promise<{ runId: string; chatId: string; permission?: Permission | null }>;
  retryInitialRun?(projectId: string, runId: string, expectedRetryIdentity?: string, stopNonce?: string, escalation?: { provider: string; model_id: string; approved: true }): Promise<unknown>;
  /** A solo run's own chat messages and patch, by its run id; an unknown run is an error, never an empty read. */
  soloConversation?(projectId: string, runId: string): Promise<SoloConversation>;
  /** A follow-up to a chat, such as a solo run's own chat. */
  sendChat?(chatId: string, message: ChatMessage): Promise<unknown>;
  /** Cancels a run, such as a solo task (POST /api/runs/{id} with action cancel). */
  cancelRun?(runId: string, guardedSoloStop?: boolean): Promise<unknown>;
  stopChatTurn?(chatId: string, turnId: string): Promise<unknown>;
  stopChatRequest?(chatId: string, requestId: string): Promise<unknown>;
  stopRunTurn?(runId: string, generation: string, turnId: string): Promise<unknown>;
  stopInitialRun?(runId: string, generation: string): Promise<unknown>;
  /** The bundled Pi version (GET /api/settings/pi `version`); null when the engine names none. */
  piVersion?(): Promise<string | null>;
  /** A chat with no folder: a managed Pi chat (POST /api/runs without a project), named by its chat id. */
  startChat?(task: string, model: string, permission?: Permission, modelId?: string): Promise<{ chatId: string; runId: string | null; permission?: Permission | null }>;
  /** The engine's chats and runs (GET /api/state), for the chats that belong to no folder. */
  chats?(): Promise<{ chats: Chat[]; runs: Run[] }>;
  /** Changes a chat's own mode (POST /api/chats/{id} action mode); resolves to the mode the engine reports applied. */
  setChatMode?(chatId: string, mode: Permission): Promise<Permission | null>;
  /** Moves a chat to a model for its next turn (POST /api/chats/{id} action model, crates/server/src/lib.rs:1379-1449); the engine needs Pi's model id. */
  setChatModel?(chatId: string, provider: string, modelId: string): Promise<{ model: string; model_id: string }>;
  /** Names a chat (POST /api/chats/{id} action rename); the engine keeps the name from then on. */
  renameChat?(chatId: string, title: string): Promise<{ title: string }>;
  /** A chat's running turn as the engine reports it (GET /api/chats/{id}/live, crates/server/src/lib.rs:511-530). */
  liveReply?(chatId: string): Promise<LiveReply>;
  /** Stops a chat's running reply, or retries the last one on a model (POST /api/chats/{id}/reply, lib.rs:2207-2250). */
  replyAction?(chatId: string, action: { action: 'stop' } | { action: 'retry'; model: string; expected_retry_identity?: string; stop_nonce?: string; escalation?: { provider: string; model_id: string; approved: true } } | { action: 'continue_without_replay'; expected_dispatch_id: string } | { action: 'acknowledge_imported_interruption'; expected_id: string }): Promise<unknown>;
  /** The PA chat, created on first use (GET /api/pa, crates/server/src/personal_assistant.rs:35-112). */
  pa?(): Promise<{ chatId: string; sessionId: string; state: 'idle' | 'working' }>;
  /** PA's chat id from the saved PA configuration (GET /api/v1/personal-assistant `configuration.sessionId`, the chat id per
   *  personal_assistant.rs get_or_create); null before PA was first opened. Read only: it never creates PA. */
  paChatId?(): Promise<string | null>;
  /** Which teams PA may message (GET /api/v1/personal-assistant `configuration.teams`, personal_assistant.rs:4-17); none when unset. */
  paGrants?(): Promise<PaGrant[]>;
  /** PA's pending team recommendations, each with its choices (GET /api/pa/inbox, pa_recommendations.rs inbox). */
  paInbox?(): Promise<PaInboxItem[]>;
  /** Answers a recommendation (POST /api/pa/inbox/{id} {choiceId}); a team is created only on approve. */
  paChoose?(id: string, choiceId: string): Promise<unknown>;
  /** Requests to run a connector tool, waiting for you (GET /api/connectors/approvals, connectors.rs:385-389). */
  approvals?(): Promise<ConnectorApproval[]>;
  /** Allows or denies one, with the nonce of its request (POST /api/connectors/approvals/{id}, connectors.rs:391-419). */
  decideApproval?(id: string, nonce: string, allow: boolean): Promise<unknown>;
}
export type PaGrant = { projectId: string; teamId: string; canMessage: boolean };
export type PaInboxItem = { id: string; kind: string; title: string; proposed: string; recommendation: string; choices: { id: string; label: string }[]; spec?: unknown; projectId: string; sessionId: string; entryId: string };
/** crates/connectors/src/lib.rs:399-405; request is what the tool asked (crates/providers/assets/mcp-session.mjs:21-24). */
export type ConnectorApproval = { id: string; project: string; owner: string; kind: string; request: { nonce?: string; tool?: string; input?: unknown } };
/** A chat's mode as the engine names it (POST /api/runs and /api/projects/{id}/runs `permission`, echoed back). */
export type Permission = 'allow_all' | 'allow_edits' | 'ask_edits' | 'plan_first';
export type PiModels = { gpt: string[]; claude: string[]; default_gpt: string; default_claude: string; claude_problem?: string;
  /** Pi's own rows, with the model's display name when Pi gives one (crates/providers/src/lib.rs:733-737). */
  available?: { provider: string; id: string; name?: string | null }[] };

/** A stable 32-character lowercase hex ID per human intent (reused on a retry of the same intent). */
export function newRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createTeamsClient(fetcher: typeof fetch = (...a) => fetch(...a)): TeamsClient {
  const e = encodeURIComponent;
  const call = async <T>(path: string, body?: object, bounded = false): Promise<T> => {
    const controller = bounded ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fetchResult = async () => {
      let res: Response;
      try {
        res = await fetcher(path.startsWith('/') ? path : `/api/v1/${path}`, body === undefined ? { cache: 'no-store', signal: controller?.signal }
          : { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller?.signal });
      } catch (problem) {
        if (bounded && body !== undefined) throw new Error('Team request interrupted. The action may still have been applied; check the team board before trying again.');
        throw problem;
      }
      const data = await res.json().catch(() => {
        if (bounded && res.ok) throw new Error(body === undefined ? 'Tiller returned an unreadable team state.' : 'Team request interrupted. The action may still have been applied; check the team board before trying again.');
        return {};
      });
      if (!res.ok) {
        const message = (data as { error?: string }).error;
        if (message) throw new TeamsHttpError(message, res.status);
        if (res.status === 503) throw new Error(body === undefined
          ? 'Tiller’s local service is unavailable. Try again when it reconnects. (HTTP 503)'
          : `Tiller’s local service is unavailable. The action may have been applied; ${path.endsWith('/teams/commands') ? 'check the team board' : 'check whether it finished'} before trying again. (HTTP 503)`);
        throw new TeamsHttpError(`The engine returned HTTP ${res.status}.`, res.status);
      }
      return data as T;
    };
    if (!bounded) return fetchResult();
    try {
      return await Promise.race([fetchResult(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(body === undefined ? 'Tiller did not respond while reading team state.' : 'Team request timed out. The action may still have been applied; check the team board before trying again.')); controller!.abort(); }, 30_000);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  };
  const sess = (p: string, s: string) => `projects/${e(p)}/sessions/${e(s)}`;
  return {
    snapshot: (project) => call(`projects/${e(project)}/teams`, undefined, true),
    worktreeCapability: (project) => call(`/api/projects/${e(project)}/worktree-capability`, undefined, true),
    session: (p, s) => call(sess(p, s), undefined, true),
    command: (project, request) => call(`projects/${e(project)}/teams/commands`, request, true),
    input: (p, s, input) => call(`${sess(p, s)}/input`, input),
    stop: (p, s, epoch) => call(`${sess(p, s)}/stop`, { epoch }),
    answerEdit: (p, s, id, answer) => call(`${sess(p, s)}/edits/${e(id)}`, answer),
    models: () => call('/api/settings/pi/models'),
    providers: () => call('/api/providers'),
    startRun: (p, task, model, permission, modelId) => call(`/api/projects/${e(p)}/runs`, { task, model, ...(permission ? { permission } : {}), ...(modelId ? { model_id: modelId } : {}) }),
    retryInitialRun: (p, run, expected, stopNonce, escalation) => call(`/api/projects/${e(p)}/runs/${e(run)}/retry-initial`, expected ? { expected_retry_identity: expected, ...(stopNonce ? { stop_nonce: stopNonce } : {}), ...(escalation ? { escalation } : {}) } : {}),
    soloConversation: (p, run) => call(`/api/projects/${e(p)}/runs/${e(run)}/conversation`),
    sendChat: (chat, message) => call(`/api/chats/${e(chat)}/messages`, message),
    cancelRun: (run, guardedSoloStop) => call(`/api/runs/${e(run)}`, { action: 'cancel', ...(guardedSoloStop ? { guarded_solo_stop: true } : {}) }),
    stopChatTurn: (chat, turnId) => call(`/api/chats/${e(chat)}/stop-turn`, { turn_id: turnId }),
    stopChatRequest: (chat, requestId) => call(`/api/chats/${e(chat)}/stop-request`, { request_id: requestId }),
    stopRunTurn: (run, generation, turnId) => call(`/api/runs/${e(run)}/stop-turn`, { generation, turn_id: turnId }),
    stopInitialRun: (run, generation) => call(`/api/runs/${e(run)}/stop-initial`, { generation }),
    piVersion: async () => (await call<{ version?: string | null }>('/api/settings/pi')).version ?? null,
    startChat: (task, model, permission, modelId) => call('/api/runs', { task, model, ...(permission ? { permission } : {}), ...(modelId ? { model_id: modelId } : {}) }),
    setChatMode: async (chat, mode) => (await call<{ chat?: { mode?: Permission | null } }>(`/api/chats/${e(chat)}`, { action: 'mode', mode })).chat?.mode ?? null,
    setChatModel: async (chat, provider, modelId) => (await call<{ chat: { model: string; model_id: string } }>(`/api/chats/${e(chat)}`, { action: 'model', provider, model_id: modelId })).chat,
    renameChat: async (chat, title) => (await call<{ chat: { title: string } }>(`/api/chats/${e(chat)}`, { action: 'rename', title })).chat,
    liveReply: async (chat) => {
      const r = await call<{ text?: string | null; activity?: string | null; stopTurnId?: string | null; stopRequestId?: string | null; settledStopRequests?: string[]; stopRun?: LiveReply['stopRun']; streamProblem?: string | null; steps?: unknown }>(`/api/chats/${e(chat)}/live`);
      const steps = readSteps(r.steps);
      return { text: r.text || null, activity: r.activity || null, ...(r.stopTurnId ? { stopTurnId: r.stopTurnId } : {}), ...(r.stopRequestId ? { stopRequestId: r.stopRequestId } : {}), ...(r.settledStopRequests ? { settledStopRequests: r.settledStopRequests } : {}), ...(r.stopRun ? { stopRun: r.stopRun } : {}), ...(r.streamProblem ? { streamProblem: r.streamProblem } : {}), ...(steps ? { steps } : {}) };
    },
    replyAction: (chat, action) => call(`/api/chats/${e(chat)}/reply`, action),
    pa: () => call('/api/pa'),
    paChatId: async () => (await call<{ configuration: { sessionId?: string } | null }>('personal-assistant')).configuration?.sessionId ?? null,
    paGrants: async () => (await call<{ configuration: { teams?: PaGrant[] } | null }>('personal-assistant')).configuration?.teams ?? [],
    paInbox: async () => (await call<{ items?: PaInboxItem[] }>('/api/pa/inbox')).items ?? [],
    paChoose: (id, choiceId) => call(`/api/pa/inbox/${e(id)}`, { choiceId }),
    approvals: async () => (await call<{ approvals?: ConnectorApproval[] }>('/api/connectors/approvals')).approvals ?? [],
    decideApproval: (id, nonce, allow) => call(`/api/connectors/approvals/${e(id)}`, { nonce, allow }),
    chats: async () => { const s = await call<{ chats?: Chat[]; runs?: Run[] }>('/api/state'); return { chats: s.chats ?? [], runs: s.runs ?? [] }; },
  };
}
