// The live data source for the app: the snapshot and each task's session from the engine, and the frame routes posting
// to the engine (send, steer, queue, stop, review, answers). Read with a fake client, never a live server.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from './test-render';
import type { ChatMessage, CommandRequest, EditAnswer, NativeConversation, SessionInput, Snapshot, SoloConversation } from '../../lib/teams-api';
import { useLiveTeams } from './live-teams';
import { mockSnapshot } from './teams-mock';
import { TeamsHttpError, type TeamsClient } from './teams-client';
import { MODELS_CHANGED } from './run-model';

const team = mockSnapshot.teams[0];
const iconCk = team.tasks.find((t) => t.id === 'icon')!.checkpoint!.sessionId!;
const sessions: Record<string, NativeConversation> = {
  's-platform': { version: 1, session: 's-platform', revision: 'r', state: 'working', owner: { surface: 'desktop', epoch: 'ep7' }, context: null, approvals: [], held: [], entries: [] },
  [iconCk]: { version: 1, session: iconCk, revision: 'r', entries: [{ entry: 'w', type: 'message', role: 'toolResult', text: '', model: null, tool: 'edit', error: false, calls: [],
    verified: { cwd: '/w', path: 'src/icon.rs', sha256: 'h', patch: '@@ -1,1 +1,1 @@\n-a\n+b\n' } }] },
};
const fake = (snap: Snapshot = mockSnapshot) => {
  const c = {
    snapshot: vi.fn(async () => snap),
    session: vi.fn(async (_p: string, s: string) => sessions[s] ?? { version: 1, session: s, revision: 'r', entries: [] }),
    command: vi.fn(async (_p: string, _r: CommandRequest) => ({ requestId: 'x', teamId: team.id, revision: 8, cursor: 2 })),
    input: vi.fn(async (_p: string, _s: string, _i: SessionInput) => ({ accepted: true })),
    stop: vi.fn(async (_p: string, _s: string, _e: string) => ({})),
    answerEdit: vi.fn(async (_p: string, _s: string, _id: string, _a: EditAnswer) => ({})),
    startRun: vi.fn(async (_p: string, _t: string, _m: 'GPT' | 'Claude', mode?: string) => ({ runId: 'r9', chatId: 'c9', ...(mode ? { permission: mode } : {}) })),
    startChat: vi.fn(async (_t: string, _m: 'GPT' | 'Claude', mode?: string) => ({ chatId: 'c7', runId: null as string | null, ...(mode ? { permission: mode } : {}) })),
    sendChat: vi.fn(async (_c: string, _m: ChatMessage) => ({})),
    setChatMode: vi.fn(async (_c: string, mode: string) => mode),
    chats: vi.fn(async () => ({ runs: [], chats: [
      { id: 'c7', project_id: null, title: 'Explain photosynthesis', model: 'GPT' as const, busy: true, mode: 'allow_edits', messages: [{ speaker: 'You', text: 'Explain photosynthesis' }] },
      { id: 'c8', project_id: 'pi-workbench', title: 'A project chat', model: 'GPT' as const, busy: false, messages: [] },
      { id: 'c9x', project_id: null, title: 'Archived', model: 'GPT' as const, busy: false, messages: [], archived: true },
    ] as never })),
  };
  return c as typeof c & TeamsClient;
};
const live = async (c = fake()) => {
  const h = renderHook(() => useLiveTeams('pi-workbench', c, { pollMs: 0 }));
  await waitFor(() => expect(h.result.current.status).toBe('live'));
  return h;
};

describe('chats with no folder (managed Pi chats, edb3415)', () => {
  it('uses the imported-recovery decision without pretending the previous process settled', async () => {
    const c = fake();
    c.chats = vi.fn(async () => ({ runs: [], chats: [{ id: 'c7', project_id: null, title: 'Imported', model: 'GPT', busy: false, messages: [], imported_interruption: 'import-token' }] as never }));
    c.replyAction = vi.fn(async () => ({}));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations['chat:c7']?.unknownRecovery).toEqual({ chatId: 'c7', dispatchId: 'import-token', imported: true }));
    await act(async () => { await result.current.routes.onContinueUnknown!('chat:c7', { chatId: 'c7', dispatchId: 'import-token', imported: true }); });
    expect(c.replyAction).toHaveBeenCalledWith('c7', { action: 'acknowledge_imported_interruption', expected_id: 'import-token' });
  });
  it('uses the exact chat and attempt for unknown-outcome recovery', async () => {
    const c = fake();
    c.chats = vi.fn(async () => ({ runs: [], chats: [{ id: 'c7', project_id: null, title: 'Explain', model: 'GPT', busy: false, messages: [], pending_attempt: { dispatch_id: 'attempt-a', local_cleanup_verified: true } }] as never }));
    c.replyAction = vi.fn(async () => ({}));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations['chat:c7']?.unknownRecovery?.dispatchId).toBe('attempt-a'));
    await act(async () => { await expect(result.current.routes.onContinueUnknown!('chat:c7', { chatId: 'other', dispatchId: 'attempt-a' })).rejects.toThrow('changed'); });
    expect(c.replyAction).not.toHaveBeenCalled();
    await act(async () => { await result.current.routes.onContinueUnknown!('chat:c7', { chatId: 'c7', dispatchId: 'attempt-a' }); });
    expect(c.replyAction).toHaveBeenCalledWith('c7', { action: 'continue_without_replay', expected_dispatch_id: 'attempt-a' });
  });
  it('lists each folderless, unarchived chat as a teamless chat with its own conversation', async () => {
    const { result } = await live();
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    const t = result.current.workspace.tasks.find((x) => x.id === 'chat:c7')!;
    expect(t).toMatchObject({ title: 'Explain photosynthesis', lane: null, state: 'running', note: 'Chat · no folder · working' });
    expect(result.current.workspace.tasks.some((x) => x.id === 'chat:c8' || x.id === 'chat:c9x')).toBe(false);
    expect(result.current.conversations['chat:c7'].entries[0]).toMatchObject({ kind: 'you', text: 'Explain photosynthesis' });
  });

  // Manager, 7 Dec: PA has one way in, its side panel. The engine names PA's chat in its saved PA configuration
  // (personal_assistant.rs Config.session_id = the chat id); the list hides that chat whatever its title, and reading it
  // never creates PA (GET /api/pa would).
  it('leaves out the chat the engine keeps as PA’s, by its id and not its title', async () => {
    const c = { ...fake(), paChatId: vi.fn(async () => 'c7'), pa: vi.fn() };
    const { result } = await live(c as never);
    await waitFor(() => expect(c.paChatId).toHaveBeenCalled());
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(false));
    expect(c.pa).not.toHaveBeenCalled();
  });

  it('keeps a chat that is only titled PA', async () => {
    const c = { ...fake(), paChatId: vi.fn(async () => null) };
    c.chats = vi.fn(async () => ({ runs: [], chats: [{ id: 'c5', project_id: null, title: 'PA', model: 'GPT' as const, busy: false, messages: [] }] as never }));
    const { result } = await live(c as never);
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c5')).toBe(true));
  });

  it('starts one through the folderless route and names it by its task id, and a follow-up goes to its chat', async () => {
    const c = fake();
    const { result } = await live(c);
    let id: unknown;
    await act(async () => { id = await result.current.routes.onStartChat('Explain photosynthesis', 'GPT'); });
    expect(c.startChat).toHaveBeenCalledWith('Explain photosynthesis', 'GPT', undefined);
    expect(id).toBe('chat:c7');
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    await act(() => result.current.routes.onSend!('chat:c7', 'and in C4 plants?'));
    expect(c.sendChat).toHaveBeenCalledWith('c7', expect.objectContaining({ text: 'and in C4 plants?', chat_model: 'GPT', run_model: 'GPT', auto: false, manual: false }));
    expect(c.sendChat.mock.calls[0][1]).not.toHaveProperty('mode');
    expect(c.input).not.toHaveBeenCalled();
  });

  it('stops a folderless reply through its current writer and keeps the same chat for follow-ups', async () => {
    const c = { ...fake(), cancelRun: vi.fn(async () => ({})) };
    c.session.mockImplementation(async (_p, session) => ({
      version: 1, session, revision: 'r', state: 'working', entries: [],
      owner: { surface: 'desktop', epoch: 'chat-epoch' },
    }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations['chat:c7']?.running).toBe(true));

    await act(() => result.current.routes.onStop!('chat:c7'));
    expect(c.session).toHaveBeenCalledWith('no-project', 'c7');
    expect(c.stop).toHaveBeenCalledWith('no-project', 'c7', 'chat-epoch');
    expect(c.cancelRun).not.toHaveBeenCalled();
    await act(() => result.current.routes.onSend!('chat:c7', 'keep going from the partial'));
    expect(c.sendChat).toHaveBeenCalledWith('c7', expect.objectContaining({ text: 'keep going from the partial' }));
  });
});

describe('useLiveTeams', () => {
  it('retries a chat on the provider it runs on, whichever that is', async () => {
    for (const model of ['openrouter', 'openai-codex']) {
      const c = fake();
      c.chats = vi.fn(async () => ({ runs: [], chats: [{ id: 'c7', project_id: null, title: 'Explain', model, model_id: 'vendor/large', busy: false, messages: [] }] as never }));
      c.replyAction = vi.fn(async () => ({}));
      const { result } = await live(c);
      const id = await waitFor(() => { const t = result.current.workspace.tasks.find((x) => x.title === 'Explain'); expect(t).toBeDefined(); return t!.id; });
      await act(async () => { await result.current.routes.onRetry(id); });
      expect(c.replyAction).toHaveBeenLastCalledWith('c7', { action: 'retry', model });
    }
  });

  it('reads the snapshot and each task session, into the frame view models', async () => {
    const c = fake();
    const { result } = await live(c);
    expect(c.snapshot).toHaveBeenCalledWith('pi-workbench');
    expect(c.session).toHaveBeenCalledWith('pi-workbench', 's-platform');
    expect(result.current.workspace.sample).toBe(false);
    expect(result.current.conversations.restore.running).toBe(true);
    expect(result.current.changes.icon.files.map((f) => f.path)).toEqual(['src/icon.rs']);
  });

  it('sends while idle, steers while the session works, and queues a follow-up, each with a fresh request id', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onSend!('restore', 'use the saved id'));
    await act(() => result.current.routes.onQueue!('restore', 'then the tests'));
    expect(c.input.mock.calls.map((x) => [x[0], x[1], x[2].action, x[2].text])).toEqual([
      ['pi-workbench', 's-platform', 'steer', 'use the saved id'], ['pi-workbench', 's-platform', 'follow_up', 'then the tests'],
    ]);
    const ids = c.input.mock.calls.map((x) => x[2].request_id);
    expect(ids[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('stops with the observed writer epoch', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onStop!('restore'));
    expect(c.stop).toHaveBeenCalledWith('pi-workbench', 's-platform', 'ep7');
  });

  it('reviews a task with the team revision and the checkpoint entry', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onReview!('icon', false, 'v-icon'));
    expect(c.command).toHaveBeenCalledWith('pi-workbench', expect.objectContaining({ teamId: team.id, revision: team.revision,
      command: { kind: 'review_task', taskId: 'icon', accepted: false, entryId: 'v-icon' } }));
  });

  it('answers an inbox command with the chosen choice id, and an edit with its epoch', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onAnswer!('cal', 'ib-npm', 'Deny'));
    expect(c.command).toHaveBeenLastCalledWith('pi-workbench', expect.objectContaining({ command: { kind: 'answer', itemId: 'ib-npm', choiceId: 'deny' } }));
    await act(() => result.current.routes.onAnswer!('restore', 'ed-restore', 'Rejected'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 's-platform', 'ed-restore', { epoch: expect.any(String), approved: false });
  });

  it('allows all edits for a lane by approving the edit and setting the lane to Allow edits', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onAnswer!('restore', 'ed-restore', 'Allowed, and this lane edits without asking'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 's-platform', 'ed-restore', expect.objectContaining({ approved: true }));
    expect(c.command).toHaveBeenLastCalledWith('pi-workbench', expect.objectContaining({ command: { kind: 'edit_lane', laneId: 'ln-platform', changes: { mode: 'allow_edits' } } }));
  });

  it('answers an edit from the board by its id, with its epoch, and Allow all edits sets the lane to allow edits', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onAnswerEdit('ed-restore', 'Allowed'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 's-platform', 'ed-restore', { epoch: 'ep-1', approved: true });
    await act(() => result.current.routes.onAnswerEdit('ed-restore', 'Rejected'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 's-platform', 'ed-restore', { epoch: 'ep-1', approved: false });
    await act(() => result.current.routes.onAnswerEdit('ed-restore', 'Allowed, and this lane edits without asking'));
    expect(c.command).toHaveBeenLastCalledWith('pi-workbench', expect.objectContaining({ command: { kind: 'edit_lane', laneId: 'ln-platform', changes: { mode: 'allow_edits' } } }));
  });

  it('never changes a lane edit mode when answering a script request', async () => {
    const snapshot = structuredClone(mockSnapshot);
    snapshot.pendingEdits![0].tool = 'script_run';
    snapshot.pendingEdits![0].input = { name: 'jira', arguments: ['search'] };
    const c = fake(snapshot);
    const { result } = await live(c);
    await act(async () => { await result.current.routes.onAnswerEdit('ed-restore', 'Allowed, and this lane edits without asking'); });
    expect(c.answerEdit).toHaveBeenCalledWith('pi-workbench', 's-platform', 'ed-restore', expect.objectContaining({ approved: true }));
    expect(c.command).not.toHaveBeenCalled();
  });

  // Audit: "report each outcome if the mode change fails after the edit was approved."
  it('reports both outcomes when the edit was allowed but the lane change failed', async () => {
    const c = fake();
    c.command.mockRejectedValueOnce(new Error('Lane is busy'));
    const { result } = await live(c);
    await act(async () => { await Promise.resolve(result.current.routes.onAnswerEdit('ed-restore', 'Allowed, and this lane edits without asking')).catch(() => {}); });
    expect(c.answerEdit).toHaveBeenCalledWith('pi-workbench', 's-platform', 'ed-restore', expect.objectContaining({ approved: true }));
    expect(result.current.error).toBe('The edit was allowed, but Platform still asks before edits: Lane is busy');
  });

  it('starts a solo task through the project run route and reads the snapshot again', async () => {
    const c = fake();
    const { result } = await live(c);
    const reads = c.snapshot.mock.calls.length;
    let id: unknown;
    await act(async () => { id = await result.current.routes.onStartTask('Write the notes', 'GPT'); });
    expect(id).toBe('r9');
    expect(c.startRun).toHaveBeenCalledWith('pi-workbench', 'Write the notes', 'GPT', undefined);
    await waitFor(() => expect(c.snapshot.mock.calls.length).toBeGreaterThan(reads));
  });

  it('reports a failed read as an error, with the server message', async () => {
    const c = fake();
    c.snapshot.mockRejectedValueOnce(new Error('engine not running'));
    const { result } = renderHook(() => useLiveTeams('pi-workbench', c, { pollMs: 0 }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('engine not running');
  });
});

describe('team commands in order (board handoff caller duty)', () => {
  it('sends the settings save one command at a time, each with the revision from the previous receipt', async () => {
    const c = fake();
    const order: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((r) => { release = r; });
    c.command.mockImplementation(async (_p: string, r: CommandRequest) => {
      order.push(`${r.command.kind}@${r.revision}`);
      if (order.length === 1) await first;
      return { requestId: r.requestId, teamId: team.id, revision: (r.revision ?? 0) + 1, cursor: 1 };
    });
    const { result } = await live(c);
    const send = result.current.routes.onTeamCommand;
    let all!: Promise<unknown>;
    act(() => {
      all = Promise.all([
        send(team.id, { kind: 'configure', changes: { name: 'Sprint' } }),
        send(team.id, { kind: 'remove_lane', laneId: 'ln-data' }),
        send(team.id, { kind: 'add_lane', spec: team.lanes[0] }),
        send(team.id, { kind: 'edit_lane', laneId: 'ln-platform', changes: { scope: 'crates' } }),
      ]);
    });
    await waitFor(() => expect(order).toEqual([`configure@${team.revision}`]));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([`configure@${team.revision}`]);
    release();
    await act(async () => { await all; });
    expect(order).toEqual([`configure@${team.revision}`, `remove_lane@${team.revision + 1}`, `add_lane@${team.revision + 2}`, `edit_lane@${team.revision + 3}`]);
  });

  it('creates a team with no team id and no revision', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(() => result.current.routes.onTeamCommand(null, { kind: 'create', spec: { ...team, lanes: [] } as never }));
    expect(c.command).toHaveBeenLastCalledWith('pi-workbench', expect.objectContaining({ teamId: null, revision: null }));
  });

  // The engine binds only these provider names (teams.rs platform()); 'openai' was refused with "Provider openai is
  // unavailable in the bundled subscription runtime" and the manager never started.
  it('offers the models Pi lists, under the provider names the engine binds', async () => {
    const c = fake();
    c.models = vi.fn(async () => ({ gpt: ['gpt-5-codex'], claude: ['claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-opus' }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.models).toEqual([{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'claude-code-cli', id: 'claude-opus' }]));
  });

  it('offers every provider Pi has models for, by its own name, and reads them again when a key changes', async () => {
    const c = fake();
    const subscriptions = { gpt: ['gpt-5-codex'], claude: [], default_gpt: 'gpt-5-codex', default_claude: '' };
    const rows = [{ provider: 'openai-codex', id: 'gpt-5-codex', name: 'GPT-5 Codex' }];
    c.models = vi.fn(async () => ({ ...subscriptions, available: rows }));
    c.providers = vi.fn(async () => ({ providers: [{ id: 'openrouter', name: 'OpenRouter', acceptsKey: true, models: 2, available: 1, keyed: true }], problem: null }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.models).toEqual([{ provider: 'openai-codex', id: 'gpt-5-codex' }]));
    expect(c.providers).not.toHaveBeenCalled();
    vi.mocked(c.models).mockImplementation(async () => ({ ...subscriptions, available: [...rows, { provider: 'openrouter', id: 'vendor/large', name: 'Large' }] }));
    act(() => { window.dispatchEvent(new Event(MODELS_CHANGED)); });
    await waitFor(() => expect(result.current.models).toEqual([{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'openrouter', id: 'vendor/large' }]));
    await waitFor(() => expect(result.current.team?.modelNames).toMatchObject({ 'openrouter/': 'OpenRouter', 'openrouter/vendor/large': 'Large' }));
  });
});

describe('Stop while the team keeps moving (6 Dec: Stop every lane never reached a running team)', () => {
  // Runtime events bump the team revision while lanes work, so the revision the UI last read is often stale. The
  // engine refuses a stale revision ("Team changed; reload and retry"); a stop must still land.
  const moving = (c: ReturnType<typeof fake>, bumps: number) => {
    let current = team.revision;
    c.snapshot.mockImplementation(async () => ({ ...mockSnapshot, teams: [{ ...team, revision: current }] }));
    let left = bumps;
    c.command.mockImplementation(async (_p: string, r: CommandRequest) => {
      if (left > 0) { left--; current += 3; throw new Error('Team changed; reload and retry'); }
      if (r.revision !== current) throw new Error('Team changed; reload and retry');
      return { requestId: r.requestId, teamId: team.id, revision: current + 1, cursor: 1 };
    });
  };

  it('retries a guarded settings change after an unrelated runtime revision', async () => {
    const c=fake();
    moving(c,1);
    const {result}=await live(c);
    await act(async()=>{await result.current.routes.onTeamCommand(team.id,{kind:'configure',changes:{name:'New name'},expected:{name:team.name}});});
    expect(c.command).toHaveBeenCalledTimes(2);
    expect(c.command.mock.calls[1][1].revision).toBe(team.revision+3);
  });

  it('does not retry a guarded settings change if that setting changed elsewhere', async () => {
    const c=fake();
    const {result}=await live(c);
    c.snapshot.mockResolvedValue({...mockSnapshot,teams:[{...team,revision:team.revision+1,name:'Someone else'}]});
    c.command.mockRejectedValueOnce(new Error('Team changed; reload and retry'));
    await act(async()=>{await Promise.resolve(result.current.routes.onTeamCommand(team.id,{kind:'configure',changes:{name:'New name'},expected:{name:team.name}})).catch(()=>{});});
    expect(c.command).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe('Team changed; reload and retry');
  });

  it('re-reads the team and sends Stop every lane again with the current revision and a new request id', async () => {
    const c = fake();
    moving(c, 2);
    const { result } = await live(c);
    await act(async () => { await result.current.routes.onTeamCommand(team.id, { kind: 'stop_team' }); });
    const calls = c.command.mock.calls.map(([, r]) => r);
    expect(calls).toHaveLength(3);
    expect(calls.map((r) => r.command.kind)).toEqual(['stop_team', 'stop_team', 'stop_team']);
    expect(new Set(calls.map((r) => r.requestId)).size).toBe(3);
    expect(calls[2].revision).toBe(team.revision + 6);
    expect(result.current.error).toBeNull();
  });

  it('does the same for a lane stop and a pause', async () => {
    for (const cmd of [{ kind: 'stop_lane', laneId: 'ln-platform' }, { kind: 'pause_team' }] as const) {
      const c = fake();
      moving(c, 1);
      const { result } = await live(c);
      await act(async () => { await result.current.routes.onTeamCommand(team.id, cmd); });
      expect(c.command).toHaveBeenCalledTimes(2);
    }
  });

  it('does not resend an ordinary change made against a team that moved: it says so and keeps saying so', async () => {
    const c = fake();
    moving(c, 1);
    const { result } = await live(c);
    await act(async () => { await Promise.resolve(result.current.routes.onTeamCommand(team.id, { kind: 'edit_lane', laneId: 'ln-platform', changes: { scope: 'x' } })).catch(() => {}); });
    expect(c.command).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe('Team changed; reload and retry');
    // A later successful read does not wipe the failed action from the status line.
    const reads = c.snapshot.mock.calls.length;
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(c.snapshot.mock.calls.length).toBeGreaterThan(reads));
    expect(result.current.error).toBe('Team changed; reload and retry');
  });
});

describe('approving a plan while the team revision moves', () => {
  const pending = () => ({ ...team, state: 'awaiting_approval' as const,
    plan: { revision: 7, text: 'Create the page', approved: false, proposedTasks: [] } });

  it('retries when the reviewed plan and team settings are unchanged', async () => {
    const original = pending();
    const c = fake({ ...mockSnapshot, teams: [original] });
    const { result } = await live(c);
    c.snapshot.mockResolvedValue({ ...mockSnapshot, teams: [{ ...original, revision: original.revision + 1 }] });
    c.command.mockRejectedValueOnce(new Error('Team changed; reload and retry'));
    await act(async () => { await result.current.routes.onTeamCommand(original.id, { kind: 'approve_plan', planRevision: 7 }); });
    expect(c.command).toHaveBeenCalledTimes(2);
    expect(c.command.mock.calls[1][1].revision).toBe(original.revision + 1);
  });

  it('does not retry when the proposed plan changed', async () => {
    const original = pending();
    const c = fake({ ...mockSnapshot, teams: [original] });
    const { result } = await live(c);
    c.snapshot.mockResolvedValue({ ...mockSnapshot, teams: [{ ...original, revision: original.revision + 1, plan: { ...original.plan, text: 'Changed plan' } }] });
    c.command.mockRejectedValueOnce(new Error('Team changed; reload and retry'));
    await act(async () => { await Promise.resolve(result.current.routes.onTeamCommand(original.id, { kind: 'approve_plan', planRevision: 7 })).catch(() => {}); });
    expect(c.command).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe('Team changed; reload and retry');
  });
});

describe('requesting a new plan while the team revision moves', () => {
  const stopped = () => ({ ...team, state: 'planning' as const, planningStopped: true, plan: null });
  it('retries if the same planning request is still stopped', async () => {
    const original = stopped();
    const c = fake({ ...mockSnapshot, teams: [original] });
    const { result } = await live(c);
    c.snapshot.mockResolvedValue({ ...mockSnapshot, teams: [{ ...original, revision: original.revision + 1 }] });
    c.command.mockRejectedValueOnce(new Error('Team changed; reload and retry'));
    await act(async () => { await result.current.routes.onTeamCommand(original.id, { kind: 'retry_plan' }); });
    expect(c.command).toHaveBeenCalledTimes(2);
  });

  it('does not discard a plan that arrived during the retry', async () => {
    const original = stopped();
    const c = fake({ ...mockSnapshot, teams: [original] });
    const { result } = await live(c);
    c.snapshot.mockResolvedValue({ ...mockSnapshot, teams: [{ ...original, revision: original.revision + 1,
      state: 'awaiting_approval', planningStopped: false, plan: { revision: 1, text: 'New plan', approved: false } }] });
    c.command.mockRejectedValueOnce(new Error('Team changed; reload and retry'));
    await act(async () => { await Promise.resolve(result.current.routes.onTeamCommand(original.id, { kind: 'retry_plan' })).catch(() => {}); });
    expect(c.command).toHaveBeenCalledTimes(1);
  });
});

describe('polling the board (audit #7)', () => {
  // Audit (4a4824d): "Publish the board independently, isolate session errors, deduplicate in-flight reads, and use
  // revision-aware updates. Exercise one failing and one slow session."
  it('one failing session read does not freeze the board, and that task keeps what was last read', async () => {
    const c = fake();
    const { result } = await live(c);
    expect(result.current.changes.icon.files.map((f) => f.path)).toEqual(['src/icon.rs']);
    const moved = { ...mockSnapshot, teams: [{ ...team, name: 'Moved on' }, ...mockSnapshot.teams.slice(1)] };
    c.snapshot.mockImplementation(async () => moved);
    c.session.mockImplementation(async (_p: string, s: string) => { if (s === iconCk) throw new Error('session gone'); return sessions[s]; });
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.team?.teams[0].name).toBe('Moved on'));
    expect(result.current.status).toBe('live');
    expect(result.current.conversations.restore.running).toBe(true);
    expect(result.current.changes.icon.files.map((f) => f.path)).toEqual(['src/icon.rs']);
  });

  it('a slow session read does not hold back the board', async () => {
    const c = fake();
    const { result } = await live(c);
    const moved = { ...mockSnapshot, teams: [{ ...team, name: 'Moved on' }, ...mockSnapshot.teams.slice(1)] };
    c.snapshot.mockImplementation(async () => moved);
    c.session.mockImplementation((_p: string, s: string) => (s === iconCk ? new Promise<NativeConversation>(() => {}) : Promise.resolve(sessions[s])));
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.team?.teams[0].name).toBe('Moved on'));
  });

  it('an older read that returns last never replaces a newer one', async () => {
    const c = fake();
    const { result } = await live(c);
    const named = (name: string) => ({ ...mockSnapshot, teams: [{ ...team, name }, ...mockSnapshot.teams.slice(1)] });
    let first!: (s: Snapshot) => void; let second!: (s: Snapshot) => void;
    c.snapshot.mockImplementationOnce(() => new Promise<Snapshot>((r) => { first = r; }))
      .mockImplementationOnce(() => new Promise<Snapshot>((r) => { second = r; }));
    act(() => { result.current.retry(); result.current.retry(); });
    await act(async () => { second(named('Newer')); });
    await waitFor(() => expect(result.current.team?.teams[0].name).toBe('Newer'));
    await act(async () => { first(named('Older')); });
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.team?.teams[0].name).toBe('Newer');
  });

  it('a poll tick does not start a second read while one is still out', async () => {
    const c = fake();
    c.snapshot.mockImplementation(() => new Promise<Snapshot>(() => {}));
    renderHook(() => useLiveTeams('pi-workbench', c, { pollMs: 5 }));
    await new Promise((r) => setTimeout(r, 60));
    expect(c.snapshot).toHaveBeenCalledTimes(1);
  });
});

describe('a retried send keeps its request id (audit #9)', () => {
  // Audit (4a4824d) #9: "Preserve a stable request ID when retrying the same intent."
  it('sends the same text again with the same request id after a failure, and a new one after success', async () => {
    const c = fake();
    const { result } = await live(c);
    c.input.mockRejectedValueOnce(new Error('busy'));
    await act(async () => { await Promise.resolve(result.current.routes.onSend!('restore', 'same words')).catch(() => {}); });
    await act(() => result.current.routes.onSend!('restore', 'same words'));
    await act(() => result.current.routes.onSend!('restore', 'same words'));
    const ids = c.input.mock.calls.map((x) => x[2].request_id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });
});

describe('a session read that throws (Manager on 493929f)', () => {
  it('leaves the board published, keeps that session last read, and says it could not be read', async () => {
    const c = fake();
    const { result } = await live(c);
    const moved = { ...mockSnapshot, teams: [{ ...team, name: 'Moved on' }, ...mockSnapshot.teams.slice(1)] };
    c.snapshot.mockImplementation(async () => moved);
    c.session.mockImplementation(async (_p: string, s: string) => { if (s === iconCk) throw new Error('session gone'); return sessions[s]; });
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.conversations.icon?.readError).toBe('session gone'));
    expect(result.current.team?.teams[0].name).toBe('Moved on');
    expect(result.current.changes.icon.files.map((f) => f.path)).toEqual(['src/icon.rs']);
    expect(result.current.conversations.restore.readError ?? null).toBeNull();
    c.session.mockImplementation(async (_p: string, s: string) => sessions[s]);
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.conversations.icon?.readError ?? null).toBeNull());
  });
});

describe('solo tasks in the live source (audit #6)', () => {
  const soloSnap = { ...mockSnapshot, soloTasks: [
    { id: 'r1', chatId: 'c1', title: 'First', status: 'Running', reviewPending: false },
    { id: 'r2', chatId: 'c2', title: 'Second', status: 'Completed', reviewPending: false },
  ] };
  const reads: Record<string, SoloConversation> = Object.fromEntries(['r1', 'r2'].map((id, i) => [id, {
    runId: id, chatId: `c${i + 1}`, status: 'Running', reviewPending: false, review: null, model: i ? 'Claude' : 'GPT',
    patch: `diff --git a/f${i}.txt b/f${i}.txt\n--- a/f${i}.txt\n+++ b/f${i}.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n`,
    messages: [{ speaker: 'You', text: `ask ${id}`, runId: id }],
  }]));
  const soloFake = () => {
    const c = fake(soloSnap);
    return Object.assign(c, {
      soloConversation: vi.fn(async (_p: string, run: string) => reads[run]),
      sendChat: vi.fn(async (_chat: string, _body: ChatMessage) => ({})),
      cancelRun: vi.fn(async (_run: string) => ({})),
    });
  };

  it('answers only the approval bound to the solo session and epoch', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r1' ? {
      ...reads[run], nativeSession: { projectId: 'pi-workbench', sessionId: 'session-1' },
      nativeApprovals: [{ id: 'approval-1', session: 'session-1', entry: 'entry', epoch: 'epoch-1', call: 'call', tool: 'write',
        path: 'new.txt', patch: '--- new.txt\n+++ new.txt\n@@ -0,0 +1,1 @@\n+hello\n', requested_ms: 1, input: {} }],
    } : reads[run]);
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1?.entries.some((entry) => entry.kind === 'ask-edit')).toBe(true));
    await act(() => result.current.routes.onAnswer!('r1', 'approval-1', 'Rejected'));
    expect(c.answerEdit).toHaveBeenCalledWith('pi-workbench', 'session-1', 'approval-1', { epoch: 'epoch-1', approved: false });
  });

  it('answers a solo command with the exact one-time choice', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r1' ? {
      ...reads[run], nativeSession: { projectId: 'pi-workbench', sessionId: 'session-1' },
      nativeApprovals: [{ id: 'command-1', session: 'session-1', entry: 'entry', epoch: 'epoch-1', call: 'call', tool: 'bash',
        path: '.', patch: 'Approve bash:\nprintf ok\nThe project is read-only for this command.', requested_ms: 1, input: { command: 'printf ok' } }],
    } : reads[run]);
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1?.entries.some((entry) => entry.kind === 'ask-command')).toBe(true));
    expect(result.current.conversations.r1?.entries.find((entry) => entry.kind === 'ask-command')).toMatchObject({ command: 'printf ok', why: 'The project is read-only for this command.' });
    await act(() => result.current.routes.onAnswer!('r1', 'command-1', 'Deny'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 'session-1', 'command-1', { epoch: 'epoch-1', approved: false });
    await act(() => result.current.routes.onAnswer!('r1', 'command-1', 'Allow once'));
    expect(c.answerEdit).toHaveBeenLastCalledWith('pi-workbench', 'session-1', 'command-1', { epoch: 'epoch-1', approved: true });
    await act(async () => { await expect(result.current.routes.onAnswer!('r1', 'command-1', 'Always allowed')).rejects.toThrow('Choose Allow or Reject'); });
  });

  it('sends the captured recovery identity for a solo chat and surfaces a rejected decision', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', unknownRecovery: { chatId: 'c2', dispatchId: 'attempt-a' } } : reads[run]);
    const replyAction = vi.fn(async () => { throw new Error('Recovery changed'); });
    Object.assign(c, { replyAction });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.unknownRecovery?.dispatchId).toBe('attempt-a'));
    await act(async () => { await expect(result.current.routes.onContinueUnknown!('r2', { chatId: 'c2', dispatchId: 'attempt-a' })).rejects.toThrow('Recovery changed'); });
    expect(replyAction).toHaveBeenCalledWith('c2', { action: 'continue_without_replay', expected_dispatch_id: 'attempt-a' });
    expect(result.current.error).toBe('Recovery changed');
  });

  it('coalesces repeated clicks while a solo retry is being claimed', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true }
      : reads[run]);
    let complete!: (value: object) => void;
    const retryInitialRun = vi.fn(() => new Promise<object>(resolve => { complete = resolve; }));
    Object.assign(c, { retryInitialRun });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryEligible).toBe(true));
    let first!: Promise<unknown>; let second!: Promise<unknown>;
    act(() => {
      first = Promise.resolve(result.current.routes.onRetry!('r2'));
      second = Promise.resolve(result.current.routes.onRetry!('r2'));
    });
    expect(retryInitialRun).toHaveBeenCalledTimes(1);
    await act(async () => { complete({}); await Promise.all([first, second]); });
    expect(result.current.error).toBeNull();
  });

  it('sends an approved model only for the captured stopped reply', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', replyRetryEligible: true, replyRetryIdentity: 'reply:original' }
      : reads[run]);
    const replyAction = vi.fn(async () => ({}));
    Object.assign(c, {replyAction, models: vi.fn(async () => ({gpt:['fixture-premium'],claude:[],default_gpt:'fixture-premium',default_claude:'',
      available:[{provider:'openai-codex',id:'fixture-premium'}]}))});
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.replyRetryIdentity).toBe('reply:original'));
    await waitFor(() => expect(result.current.models).toContainEqual({provider:'openai-codex',id:'fixture-premium'}));
    await act(async () => { await expect(result.current.routes.onRetryWithModel!('r2','reply:stale',{provider:'openai-codex',id:'fixture-premium'})).rejects.toThrow('changed'); });
    expect(replyAction).not.toHaveBeenCalled();
    await act(async () => { await result.current.routes.onRetryWithModel!('r2','reply:original',{provider:'openai-codex',id:'fixture-premium'}); });
    expect(replyAction).toHaveBeenCalledOnce();
    expect(replyAction).toHaveBeenCalledWith('c2',expect.objectContaining({action:'retry',expected_retry_identity:'reply:original',
      escalation:{provider:'openai-codex',model_id:'fixture-premium',approved:true}}));
    await act(async () => { await expect(result.current.routes.onRetryWithModel!('r2','reply:original',{provider:'openai-codex',id:'fixture-premium'})).rejects.toThrow('already started'); });
    expect(replyAction).toHaveBeenCalledOnce();
  });

  it('binds an approved model to the exact failed initial run', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true, initialRetryIdentity: 'initial:original' }
      : reads[run]);
    const retryInitialRun = vi.fn(async () => ({}));
    Object.assign(c, {retryInitialRun, models: vi.fn(async () => ({gpt:['fixture-premium'],claude:[],default_gpt:'fixture-premium',default_claude:'',
      available:[{provider:'openai-codex',id:'fixture-premium'}]}))});
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryIdentity).toBe('initial:original'));
    await waitFor(() => expect(result.current.models).toContainEqual({provider:'openai-codex',id:'fixture-premium'}));
    await act(async () => { await result.current.routes.onRetryWithModel!('r2','initial:original',{provider:'openai-codex',id:'fixture-premium'}); });
    expect(retryInitialRun).toHaveBeenCalledWith('pi-workbench','r2','initial:original',expect.any(String),
      {provider:'openai-codex',model_id:'fixture-premium',approved:true});
    expect(retryInitialRun).toHaveBeenCalledOnce();
  });

  it('stops an approved model retry locally while its model change is pending', async () => {
    let finishModel!: (value: { model: string; model_id: string }) => void;
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})),
      setChatModel: vi.fn(() => new Promise<{ model: string; model_id: string }>((resolve) => { finishModel = resolve; })),
      replyAction: vi.fn(async () => ({})),
      models: vi.fn(async () => ({ gpt: ['fixture-premium'], claude: [], default_gpt: 'fixture-premium', default_claude: '',
        available: [{ provider: 'openai-codex', id: 'fixture-premium' }] })) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', replyRetryEligible: true, replyRetryIdentity: 'reply:original' }
      : reads[run]);
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.replyRetryIdentity).toBe('reply:original'));
    await waitFor(() => expect(result.current.models).toContainEqual({ provider: 'openai-codex', id: 'fixture-premium' }));
    let changing!: Promise<unknown>;
    act(() => { changing = Promise.resolve(result.current.routes.onChatModel!('r2', { provider: 'claude-code-cli', id: 'sonnet' })); });
    await waitFor(() => expect(c.setChatModel).toHaveBeenCalled());
    let retrying!: Promise<unknown>;
    act(() => { retrying = Promise.resolve(result.current.routes.onRetryWithModel!('r2', 'reply:original', { provider: 'openai-codex', id: 'fixture-premium' })).catch((error) => error); });
    await act(async () => { await result.current.routes.onStop!('r2'); });
    await act(async () => { finishModel({ model: 'Claude', model_id: 'sonnet' }); await changing; });
    expect(await retrying).toEqual(expect.objectContaining({ message: 'Stopped before sending.' }));
    expect(c.replyAction).not.toHaveBeenCalled();
    expect(c.stopChatRequest).not.toHaveBeenCalled();
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it.each(['initial', 'reply'] as const)('ignores a stale %s retry click after acceptance but permits a new identity', async (kind) => {
    const c = soloFake();
    let identity: string | null = `${kind}:first`;
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? {
      ...reads[run], status: 'Blocked',
      initialRetryEligible: kind === 'initial' && identity !== null,
      initialRetryIdentity: kind === 'initial' ? identity : null,
      replyRetryEligible: kind === 'reply' && identity !== null,
      replyRetryIdentity: kind === 'reply' ? identity : null,
    } : reads[run]);
    const retryInitialRun = vi.fn(async (_project: string, _run: string, _identity?: string, _nonce?: string) => { identity = null; return {}; });
    const replyAction = vi.fn(async (_chat: string, _action: { stop_nonce?: string }) => { identity = null; return {}; });
    Object.assign(c, { retryInitialRun, replyAction, liveReply: vi.fn(async () => {
      const nonce = kind === 'initial' ? retryInitialRun.mock.calls[0]?.[3] : (replyAction.mock.calls[0]?.[1] as { stop_nonce?: string } | undefined)?.stop_nonce;
      return { text: null, activity: null, settledStopRequests: [`retry:${kind}:first:${nonce}`] };
    }) });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.[kind === 'initial' ? 'initialRetryEligible' : 'replyRetryEligible']).toBe(true));
    await act(async () => { await result.current.routes.onRetry!('r2', `${kind}:first`); });
    await act(async () => { await result.current.routes.onRetry!('r2', `${kind}:first`); });
    expect(kind === 'initial' ? retryInitialRun : replyAction).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    identity = `${kind}:second`;
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.conversations.r2?.[kind === 'initial' ? 'initialRetryIdentity' : 'replyRetryIdentity']).toBe(`${kind}:second`));
    await act(async () => { await result.current.routes.onRetry!('r2', `${kind}:second`); });
    expect(kind === 'initial' ? retryInitialRun : replyAction).toHaveBeenCalledTimes(2);
  });

  it('keeps a real solo retry failure visible after repeated clicks', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true }
      : reads[run]);
    let reject!: (error: Error) => void;
    const retryInitialRun = vi.fn(() => new Promise<object>((_, fail) => { reject = fail; }));
    Object.assign(c, { retryInitialRun });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryEligible).toBe(true));
    let first!: Promise<unknown>; let second!: Promise<unknown>;
    act(() => {
      first = Promise.resolve(result.current.routes.onRetry!('r2'));
      second = Promise.resolve(result.current.routes.onRetry!('r2'));
    });
    expect(retryInitialRun).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error('Retry could not start')); await Promise.allSettled([first, second]); });
    expect(result.current.error).toContain('Retry could not start');
    retryInitialRun.mockResolvedValueOnce({});
    await act(async () => { await result.current.routes.onRetry!('r2'); });
    expect(retryInitialRun).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
  });

  it('allows retries for different tasks at the same time', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => ({ ...reads[run], status: 'Blocked', initialRetryEligible: true }));
    const completions: Array<(value: object) => void> = [];
    const retryInitialRun = vi.fn(() => new Promise<object>(resolve => { completions.push(resolve); }));
    Object.assign(c, { retryInitialRun });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1?.initialRetryEligible && result.current.conversations.r2?.initialRetryEligible).toBe(true));
    let first!: Promise<unknown>; let second!: Promise<unknown>;
    act(() => {
      first = Promise.resolve(result.current.routes.onRetry!('r1'));
      second = Promise.resolve(result.current.routes.onRetry!('r2'));
    });
    expect(retryInitialRun).toHaveBeenCalledTimes(2);
    await act(async () => { completions.forEach(resolve => resolve({})); await Promise.all([first, second]); });
  });

  it('retries the verified stopped follow-up rather than the original solo run', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', replyRetryEligible: true, initialRetryEligible: true }
      : reads[run]);
    const retryInitialRun = vi.fn(async () => ({}));
    const replyAction = vi.fn(async () => ({}));
    Object.assign(c, { retryInitialRun, replyAction });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.replyRetryEligible).toBe(true));
    await act(async () => { await result.current.routes.onRetry!('r2'); });
    expect(replyAction).toHaveBeenCalledWith('c2', { action: 'retry', model: 'Claude' });
    expect(retryInitialRun).not.toHaveBeenCalled();
  });

  it('binds Stop during retry startup to the new attempt', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', replyRetryEligible: true, replyRetryIdentity: 'reply:old' }
      : reads[run]);
    const replyAction = vi.fn(async (_chat: string, _action: { stop_nonce?: string }) => ({}));
    Object.assign(c, { replyAction });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.replyRetryEligible).toBe(true));
    await act(async () => { await result.current.routes.onRetry!('r2', 'reply:old'); });
    const sent = replyAction.mock.calls[0][1] as { stop_nonce: string };
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', `retry:reply:old:${sent.stop_nonce}`);
    expect(sent.stop_nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('binds Stop during an initial-run retry to its new request', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true, initialRetryIdentity: 'initial:run:generation:0' }
      : reads[run]);
    const retryInitialRun = vi.fn(async (_project: string, _run: string, _identity?: string, _nonce?: string) => ({}));
    Object.assign(c, { retryInitialRun });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryEligible).toBe(true));
    await act(async () => { await result.current.routes.onRetry!('r2', 'initial:run:generation:0'); });
    const nonce = retryInitialRun.mock.calls[0][3];
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', `retry:initial:run:generation:0:${nonce}`);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('does not treat an already-requested initial retry as accepting its new nonce', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'existing-turn', stopRequestId: 'existing-request' })) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true, initialRetryIdentity: 'initial:run:generation:0' }
      : reads[run]);
    Object.assign(c, { retryInitialRun: vi.fn(async () => ({ accepted: true, alreadyRequested: true })) });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryEligible).toBe(true));
    await act(async () => { await result.current.routes.onRetry!('r2', 'initial:run:generation:0'); });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatRequest).not.toHaveBeenCalled();
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'existing-turn');
  });

  it('reads each solo run by its own id into its own conversation and changes', async () => {
    const c = soloFake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    expect(c.soloConversation).toHaveBeenCalledWith('pi-workbench', 'r1');
    expect(c.soloConversation).toHaveBeenCalledWith('pi-workbench', 'r2');
    expect(result.current.conversations.r1.entries.map((e) => (e as { text: string }).text)).toEqual(['ask r1']);
    expect(result.current.changes.r2.files.map((f) => f.path)).toEqual(['f1.txt']);
  });

  it('sends a follow-up to the solo run own chat with its model and a request id', async () => {
    const c = soloFake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(() => result.current.routes.onSend!('r2', 'and the tests'));
    expect(c.sendChat).toHaveBeenCalledWith('c2', expect.objectContaining({ text: 'and the tests', chat_model: 'Claude', run_model: 'Claude', mode: 'Build', recovery_run_id: 'r2' }));
    expect(c.sendChat.mock.calls[0][1].request_id).toMatch(/^[0-9a-f]{32}$/);
    expect(c.input).not.toHaveBeenCalled();
  });

  it('binds an early stop to the exact submitted solo reply', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(() => result.current.routes.onSend!('r2', 'slow followup'));
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', requestId);
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it('retains the request identity while the send is still being accepted', async () => {
    let finishSend!: () => void;
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})) };
    c.sendChat.mockImplementation(() => new Promise((resolve) => { finishSend = () => resolve({}); }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    let sending!: Promise<unknown>;
    act(() => { sending = Promise.resolve(result.current.routes.onSend!('r2', 'slow followup')); });
    await waitFor(() => expect(c.sendChat).toHaveBeenCalled());
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', requestId);
    await act(async () => { finishSend(); await sending; });
  });

  it('keeps a pending dispatch bound to its request, then stops a later observed turn', async () => {
    let finishSend!: () => void;
    let finishOldRead!: (value: { text: null; activity: null; stopTurnId: string }) => void;
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn() };
    c.sendChat.mockImplementation(() => new Promise((resolve) => { finishSend = () => resolve({}); }));
    c.liveReply.mockImplementationOnce(() => new Promise((resolve) => { finishOldRead = resolve; }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    let sending!: Promise<unknown>;
    act(() => { sending = Promise.resolve(result.current.routes.onSend!('r2', 'first')); });
    await waitFor(() => expect(c.sendChat).toHaveBeenCalled());
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    c.liveReply.mockResolvedValue({ text: null, activity: null, stopTurnId: 'matching-turn', stopRequestId: requestId });
    let oldRead!: Promise<unknown>;
    act(() => { oldRead = Promise.resolve(result.current.routes.live!('r2')); });
    await act(async () => { await result.current.routes.onStop!('r2'); });
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', requestId);
    await act(async () => { finishSend(); await sending; });
    await act(async () => { await result.current.routes.live!('r2'); });
    await act(async () => { finishOldRead({ text: null, activity: null, stopTurnId: 'old-turn' }); await oldRead; });
    await act(async () => { await result.current.routes.onStop!('r2'); });
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'matching-turn');
    expect(c.stopChatRequest).toHaveBeenCalledTimes(1);
  });

  it('releases an unsent request after a definite missing-model failure', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'current-turn' })) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? { ...reads[run], model: '' } : reads[run]);
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await expect(result.current.routes.onSend!('r2', 'not dispatched')).rejects.toThrow('not been read'); });
    expect(c.sendChat).not.toHaveBeenCalled();
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'current-turn');
    expect(c.stopChatRequest).not.toHaveBeenCalled();
  });

  it('keeps request-bound Stop after an ambiguous send failure', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'other-turn' })) };
    c.sendChat.mockRejectedValue(new Error('connection lost'));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await expect(result.current.routes.onSend!('r2', 'uncertain')).rejects.toThrow('connection lost'); });
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', requestId);
    expect(c.stopChatTurn).not.toHaveBeenCalled();
  });

  it.each(['active', 'settled'] as const)('resolves a lost response with exact %s evidence', async (evidence) => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})), liveReply: vi.fn() };
    c.sendChat.mockRejectedValue(new Error('connection lost'));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await expect(result.current.routes.onSend!('r2', 'uncertain')).rejects.toThrow('connection lost'); });
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    c.liveReply.mockResolvedValue(evidence === 'active'
      ? { text: null, activity: null, stopTurnId: 'matched-turn', stopRequestId: requestId }
      : { text: null, activity: null, stopTurnId: 'later-turn', stopRequestId: 'later-request', settledStopRequests: [requestId] });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatRequest).not.toHaveBeenCalled();
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', evidence === 'active' ? 'matched-turn' : 'later-turn');
  });

  it('does not replace an unresolved retry nonce with a second retry', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})) };
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2'
      ? { ...reads[run], status: 'Blocked', initialRetryEligible: true, initialRetryIdentity: 'initial:run:generation:0' }
      : reads[run]);
    const retryInitialRun = vi.fn(async (_project: string, _run: string, _identity?: string, _nonce?: string) => { throw new Error('connection lost'); });
    Object.assign(c, { retryInitialRun });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.initialRetryEligible).toBe(true));
    await act(async () => { await expect(result.current.routes.onRetry!('r2', 'initial:run:generation:0')).rejects.toThrow('connection lost'); });
    const nonce = retryInitialRun.mock.calls[0][3];
    await act(async () => { await expect(result.current.routes.onRetry!('r2', 'initial:run:generation:0')).rejects.toThrow('still being resolved'); });
    await act(async () => { await result.current.routes.onStop!('r2'); });
    expect(retryInitialRun).toHaveBeenCalledTimes(1);
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', `retry:initial:run:generation:0:${nonce}`);
  });

  it('does not hand off to an uncorrelated observed run turn', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopRunTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopRun: { runId: 'r2', generation: 'next-generation', turnId: 'next-turn' } })) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.onSend!('r2', 'first'); });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopRunTurn).not.toHaveBeenCalled();
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', c.sendChat.mock.calls[0][1].request_id);
  });

  it('does not hand off to an unrelated chat turn', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'other-turn', stopRequestId: 'other-request' })) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.onSend!('r2', 'first'); });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatRequest).toHaveBeenCalledWith('c2', c.sendChat.mock.calls[0][1].request_id);
    expect(c.stopChatTurn).not.toHaveBeenCalled();
  });

  it('uses a later observed turn only after the exact accepted request settled', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})), liveReply: vi.fn() };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.onSend!('r2', 'first'); });
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    c.liveReply.mockResolvedValue({ text: null, activity: null, stopTurnId: 'later-turn', stopRequestId: 'later-request', settledStopRequests: [requestId] });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'later-turn');
    expect(c.stopChatRequest).not.toHaveBeenCalled();
  });

  it('releases a request after an explicit conflict response', async () => {
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})), stopChatTurn: vi.fn(async () => ({})),
      liveReply: vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'current-turn' })) };
    c.sendChat.mockRejectedValue(new TeamsHttpError('Conflict', 409));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await expect(result.current.routes.onSend!('r2', 'refused')).rejects.toThrow('Conflict'); });
    await act(async () => { await result.current.routes.live!('r2'); await result.current.routes.onStop!('r2'); });
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'current-turn');
    expect(c.stopChatRequest).not.toHaveBeenCalled();
  });

  it('stops locally while waiting for a model change and never dispatches that message', async () => {
    let finishModel!: (value: { model: string; model_id: string }) => void;
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})),
      setChatModel: vi.fn(() => new Promise<{ model: string; model_id: string }>((resolve) => { finishModel = resolve; })) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    let changing!: Promise<unknown>;
    act(() => { changing = Promise.resolve(result.current.routes.onChatModel!('r2', { provider: 'claude-code-cli', id: 'sonnet' })); });
    await waitFor(() => expect(c.setChatModel).toHaveBeenCalled());
    let sending!: Promise<unknown>;
    act(() => { sending = Promise.resolve(result.current.routes.onSend!('r2', 'cancel before dispatch')).catch((error) => error); });
    await act(async () => { await result.current.routes.onStopSending!('r2'); });
    await act(async () => { finishModel({ model: 'Claude', model_id: 'sonnet' }); await changing; });
    expect(await sending).toEqual(expect.objectContaining({ message: 'Stopped before sending.' }));
    expect(c.sendChat).not.toHaveBeenCalled();
    expect(c.stopChatRequest).not.toHaveBeenCalled();
  });

  it('stops locally while checking a previous settlement before a new send', async () => {
    let finishRead!: (value: { text: null; activity: null; settledStopRequests: string[] }) => void;
    const c = { ...soloFake(), stopChatRequest: vi.fn(async () => ({})),
      liveReply: vi.fn(() => new Promise<{ text: null; activity: null; settledStopRequests: string[] }>((resolve) => { finishRead = resolve; })) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.onSend!('r2', 'first'); });
    const requestId = c.sendChat.mock.calls[0][1].request_id;
    let sending!: Promise<unknown>;
    act(() => { sending = Promise.resolve(result.current.routes.onSend!('r2', 'second')).catch((error) => error); });
    await waitFor(() => expect(c.liveReply).toHaveBeenCalled());
    await act(async () => { await result.current.routes.onStopSending!('r2'); });
    await act(async () => { finishRead({ text: null, activity: null, settledStopRequests: [requestId] }); });
    expect(await sending).toEqual(expect.objectContaining({ message: 'Stopped before sending.' }));
    expect(c.sendChat).toHaveBeenCalledTimes(1);
    expect(c.stopChatRequest).not.toHaveBeenCalled();
  });

  it('stops a solo task by cancelling its own run, not a lane session', async () => {
    const c = soloFake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1).toBeDefined());
    await act(() => result.current.routes.onStop!('r1'));
    expect(c.cancelRun).toHaveBeenCalledWith('r1', true);
    expect(c.stop).not.toHaveBeenCalled();
  });

  it('binds initial Stop to the saved run generation', async () => {
    const c = { ...soloFake(), stopInitialRun: vi.fn(async () => ({})) };
    c.snapshot.mockResolvedValue({ ...soloSnap, soloTasks: soloSnap.soloTasks.map((task) =>
      task.id === 'r1' ? { ...task, initialGeneration: 'generation-a' } : task) });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1).toBeDefined());
    await act(() => result.current.routes.onStop!('r1'));
    expect(c.stopInitialRun).toHaveBeenCalledWith('r1', 'generation-a');
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it('asks the server to decide how to stop a solo follow-up', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? {
      ...reads[run], status: 'Completed', chatBusy: true, nativeSession: { projectId: 'pi-workbench', sessionId: 'solo-native' },
    } : reads[run]);
    c.session.mockImplementation(async (_p, session) => ({
      version: 1, session, revision: 'r', state: 'working', entries: [],
      owner: { surface: 'desktop', epoch: 'solo-epoch' },
    }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.running).toBe(true));
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.cancelRun).toHaveBeenCalledWith('r2', true);
    expect(c.stop).not.toHaveBeenCalled();
  });

  it.each(['Queued', 'Checking', 'Delivering', 'Blocked', 'Paused', 'Ready to apply', 'Cancelled'])('asks the server to stop work when the original solo run is %s', async (status) => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? {
      ...reads[run], status, chatBusy: true, nativeSession: { projectId: 'pi-workbench', sessionId: 'solo-native' },
    } : reads[run]);
    c.session.mockImplementation(async (_p, session) => ({
      version: 1, session, revision: 'r', state: 'working', entries: [], owner: { surface: 'desktop', epoch: 'solo-epoch' },
    }));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.running).toBe(true));
    await act(() => result.current.routes.onStop!('r2'));
    expect(c.cancelRun).toHaveBeenCalledWith('r2', true);
    expect(c.stop).not.toHaveBeenCalled();
  });

  it('requests stop only for the observed chat turn while the older run is running', async () => {
    const c = soloFake();
    c.liveReply = vi.fn(async () => ({ text: 'partial', activity: null, stopTurnId: 'turn-a' }));
    c.stopChatTurn = vi.fn(async () => ({}));
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? {
      ...reads[run], status: 'Running', chatBusy: true,
    } : reads[run]);
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.running).toBe(true));
    await act(async () => { await result.current.routes.live('r2'); });
    await act(async () => { await result.current.routes.onStop('r2'); });
    expect(c.stopChatTurn).toHaveBeenCalledWith('c2', 'turn-a');
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it('requests stop for the observed initial run generation and never falls back on refusal', async () => {
    const c = soloFake();
    c.liveReply = vi.fn(async () => ({ text: 'partial', activity: null,
      stopRun: { runId: 'r2', generation: 'generation-a', turnId: 'operation-a' } }));
    c.stopRunTurn = vi.fn(async () => { throw new Error('The run changed. No stop was sent.'); });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.live('r2'); });
    let failure: unknown;
    await act(async () => { try { await result.current.routes.onStop('r2'); } catch (error) { failure = error; } });
    expect(failure).toEqual(expect.objectContaining({ message: expect.stringContaining('No stop was sent') }));
    expect(c.stopRunTurn).toHaveBeenCalledWith('r2', 'generation-a', 'operation-a');
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it('does not fall back to cancelling a run when the observed turn is stale', async () => {
    const c = soloFake();
    c.liveReply = vi.fn(async () => ({ text: null, activity: null, stopTurnId: 'old-turn' }));
    c.stopChatTurn = vi.fn(async () => { throw new Error('The reply changed. No stop was sent.'); });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    await act(async () => { await result.current.routes.live('r2'); });
    let failure: unknown;
    await act(async () => { try { await result.current.routes.onStop('r2'); } catch (error) { failure = error; } });
    expect(failure).toEqual(expect.objectContaining({ message: expect.stringContaining('No stop was sent') }));
    expect(c.cancelRun).not.toHaveBeenCalled();
  });

  it('shows an honest stop failure rather than claiming a separate reply stopped', async () => {
    const c = soloFake();
    c.soloConversation.mockImplementation(async (_p, run) => run === 'r2' ? {
      ...reads[run], status: 'Blocked', chatBusy: true, nativeSession: { projectId: 'pi-workbench', sessionId: 'solo-native' },
    } : reads[run]);
    c.cancelRun.mockRejectedValue(new Error('No work was stopped. The active reply cannot be stopped safely yet.'));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2?.running).toBe(true));
    let failure: unknown;
    await act(async () => { try { await result.current.routes.onStop!('r2'); } catch (error) { failure = error; } });
    expect(failure).toEqual(expect.objectContaining({ message: expect.stringContaining('No work was stopped') }));
    expect(c.cancelRun).toHaveBeenCalledWith('r2', true);
    expect(c.stop).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.error).toContain('No work was stopped'));
  });

  it('does not stop a newer solo reply when a stale stalled turn is retried', async () => {
    const c = soloFake();
    c.replyAction = vi.fn(async () => ({}));
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r2).toBeDefined());
    let failure: unknown;
    await act(async () => { try { await result.current.routes.onRetry!('r2'); } catch (error) { failure = error; } });
    expect(failure).toEqual(expect.objectContaining({ message: expect.stringContaining('does not have a confirmed outcome') }));
    expect(c.replyAction).not.toHaveBeenCalled();
  });

  it('keeps a solo run last read and says so when its read fails', async () => {
    const c = soloFake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations.r1).toBeDefined());
    c.soloConversation.mockImplementation(async (_p: string, run: string) => { if (run === 'r1') throw new Error('run gone'); return reads[run]; });
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.conversations.r1.readError).toBe('run gone'));
    expect(result.current.conversations.r1.entries.map((e) => (e as { text: string }).text)).toEqual(['ask r1']);
  });
});

describe('the chat mode on start', () => {
  it('says the engine takes a mode, and starts either kind of chat in the mode chosen', async () => {
    const c = fake();
    const { result } = await live(c);
    expect(result.current.routes.chatModes).toBe(true);
    await act(async () => { await result.current.routes.onStartTask('Plan it', 'GPT', 'plan_first'); });
    expect(c.startRun).toHaveBeenCalledWith('pi-workbench', 'Plan it', 'GPT', 'plan_first');
    await act(async () => { await result.current.routes.onStartChat('Explain', 'Claude', 'allow_edits'); });
    expect(c.startChat).toHaveBeenCalledWith('Explain', 'Claude', 'allow_edits');
  });

  it('reports a chat the engine started in another mode than the one asked, never claiming the asked one', async () => {
    const c = fake();
    c.startRun.mockImplementationOnce(async () => ({ runId: 'r9', chatId: 'c9', permission: 'allow_all' }));
    const { result } = await live(c);
    let err: unknown;
    await act(async () => { try { await result.current.routes.onStartTask('Plan it', 'GPT', 'plan_first'); } catch (e) { err = e; } });
    expect(String(err)).toContain('The engine started the chat in Full auto, not Plan.');
  });
});

describe('the mode of an open chat', () => {
  it('shows a folderless chat in the mode the engine reports for it', async () => {
    const c = fake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.conversations['chat:c7']?.policy).toEqual({ mode: 'allow_edits', lane: 'this chat', chatId: 'c7' }));
  });

  it('changes it through the chat route, and refuses an engine that applied another mode', async () => {
    const c = fake();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    await act(async () => { await result.current.routes.onChatMode('chat:c7', 'plan_first'); });
    expect(c.setChatMode).toHaveBeenCalledWith('c7', 'plan_first');
    c.setChatMode.mockImplementationOnce(async () => 'allow_all');
    let err: unknown;
    await act(async () => { try { await result.current.routes.onChatMode('chat:c7', 'plan_first'); } catch (e) { err = e; } });
    expect(String(err)).toContain('The engine kept the chat in Full auto, not Plan.');
  });
});

describe('Pi\'s model list (Manager on 1239b0e: never a fixed list)', () => {
  it('keeps the engine\'s reason when the model list cannot be read', async () => {
    const c = Object.assign(fake(), { models: vi.fn(async () => { throw new Error('Pi did not report any available models.'); }) });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.team?.modelsProblem).toBe('Pi did not report any available models.'));
    expect(result.current.team?.models).toEqual([]);
  });

  it('asks Pi again after a failed read, so a slow start does not leave the composer without models (preview 14 Dec)', async () => {
    // Preview 3245ba7: the first read timed out during start-up and the composer said "No models" until a restart,
    // while Settings in the same window listed GPT and Claude.
    let calls = 0;
    const models = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('Pi RPC request timed out.');
      return { gpt: ['gpt-5.6-luna'], claude: [], default_gpt: 'gpt-5.6-luna', default_claude: '' };
    });
    const c = Object.assign(fake(), { models });
    const { result } = renderHook(() => useLiveTeams('pi-workbench', c, { pollMs: 0, modelRetryMs: 5 }));
    await waitFor(() => expect(result.current.team?.models).toEqual([{ provider: 'openai-codex', id: 'gpt-5.6-luna' }]));
    expect(result.current.team?.modelsProblem).toBeNull();
    expect(models).toHaveBeenCalledTimes(2);
  });

  it('keeps Pi\'s own model names apart from the models, so team commands still carry only provider and id', async () => {
    // GET /api/settings/pi/models `available` rows are {provider,id,name,…} (crates/providers/src/lib.rs:733-737).
    const c = Object.assign(fake(), { models: vi.fn(async () => ({ gpt: ['gpt-5.1'], claude: ['sonnet'], default_gpt: 'gpt-5.1', default_claude: 'sonnet',
      available: [{ provider: 'openai-codex', id: 'gpt-5.1', name: 'GPT-5.1' }, { provider: 'claude-code-cli', id: 'sonnet', name: null }] })) });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.team?.models).toEqual([{ provider: 'openai-codex', id: 'gpt-5.1' }, { provider: 'claude-code-cli', id: 'sonnet' }]));
    expect(result.current.team?.modelNames).toEqual({ 'openai-codex/gpt-5.1': 'GPT-5.1' });
  });

  it('passes Pi\'s model id to the start route with its family', async () => {
    const c = fake();
    const { result } = await live(c);
    await act(async () => { await result.current.routes.onStartTask('Write it', 'Claude', undefined, 'sonnet'); });
    expect(c.startRun).toHaveBeenCalledWith('pi-workbench', 'Write it', 'Claude', undefined, 'sonnet');
  });
});

describe('a chat’s running turn (Elroy, 7 Dec: a sign of life while waiting)', () => {
  const withLive = () => Object.assign(fake(), {
    liveReply: vi.fn(async () => ({ text: null, activity: 'Reading README.md' })),
    replyAction: vi.fn(async () => ({})),
  });
  it('reads the engine’s live report for a chat by its chat id, and nothing for a team lane', async () => {
    const c = withLive();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    expect(await result.current.routes.live('chat:c7')).toEqual({ text: null, activity: 'Reading README.md' });
    expect(c.liveReply).toHaveBeenCalledWith('c7');
    expect(await result.current.routes.live('no-such-task')).toBeNull();
  });
  it('retries a stalled reply: stops the running one, then retries it on the chat’s own model', async () => {
    const c = withLive();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    await act(() => result.current.routes.onRetry('chat:c7'));
    expect(c.replyAction.mock.calls).toEqual([['c7', { action: 'stop' }], ['c7', { action: 'retry', model: 'GPT' }]]);
  });
});

// Elroy, 18 Dec: "You can't change the model inside a chat that has already started. You can't rename a chat yet."
describe('changing an open chat’s model and name', () => {
  const withModels = () => Object.assign(fake(), {
    models: vi.fn(async () => ({ gpt: ['gpt-5.6-luna'], claude: [], default_gpt: 'gpt-5.6-luna', default_claude: '' })),
    setChatModel: vi.fn(async (_c: string, provider: string, id: string) => ({ model: provider, model_id: id })),
    renameChat: vi.fn(async (_c: string, title: string) => ({ title })),
  });

  it('reports the chat’s own model and moves it, sending Pi’s exact id for its default', async () => {
    const c = withModels();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'openai-codex', id: null }));
    await waitFor(() => expect(result.current.team?.models.length).toBeGreaterThan(0));
    await act(async () => { await result.current.routes.onChatModel('chat:c7', { provider: 'openai-codex', id: null }); });
    expect(c.setChatModel).toHaveBeenLastCalledWith('c7', 'GPT', 'gpt-5.6-luna');
    await act(async () => { await result.current.routes.onChatModel('chat:c7', { provider: 'zai', id: 'glm-5' }); });
    expect(c.setChatModel).toHaveBeenLastCalledWith('c7', 'zai', 'glm-5');
    expect(result.current.routes.chatPick('no-such-task')).toBeNull();
  });

  it('renames the chat through the engine', async () => {
    const c = withModels();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.workspace.tasks.some((t) => t.id === 'chat:c7')).toBe(true));
    await act(async () => { await result.current.routes.onRenameChat('chat:c7', 'Plants and light'); });
    expect(c.renameChat).toHaveBeenCalledWith('c7', 'Plants and light');
  });

  it('sends a project task’s next message with its chat’s current model, so a change is not undone', async () => {
    // A message naming another provider moves the chat back to that provider's default (lib.rs send_chat).
    const soloSnap = { ...mockSnapshot, soloTasks: [{ id: 'r2', chatId: 'c2', title: 'Second', status: 'Completed', reviewPending: false }] };
    const c = Object.assign(fake(soloSnap), {
      soloConversation: vi.fn(async () => ({ runId: 'r2', chatId: 'c2', status: 'Completed', reviewPending: false, review: null, model: 'Claude', patch: '', messages: [] } as never)),
      sendChat: vi.fn(async (_chat: string, _body: ChatMessage) => ({})),
      chats: vi.fn(async () => ({ runs: [], chats: [{ id: 'c2', project_id: 'pi-workbench', title: 'Second', model: 'zai', model_id: 'glm-5', busy: false, messages: [] }] as never })),
    });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.routes.chatPick('r2')).toEqual({ provider: 'zai', id: 'glm-5' }));
    await act(() => result.current.routes.onSend!('r2', 'go on'));
    expect(c.sendChat).toHaveBeenCalledWith('c2', expect.objectContaining({ chat_model: 'zai', run_model: 'zai' }));
  });

  // Reviewer, 18 Dec: a read begun before the change, or a failed one after it, must not bring the old model back for
  // the next message, which would move the chat back to it on the engine.
  it('keeps a saved change over a read that began before it, and over a failed read after it', async () => {
    const c = withModels();
    type Read = { runs: unknown[]; chats: Array<Record<string, unknown>> };
    const base = (await c.chats()) as unknown as Read;
    const old: Read = { ...base, chats: base.chats.map((chat) => ({ ...chat })) };
    const { result } = await live(c);
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'openai-codex', id: null }));
    let release: (value: never) => void = () => {};
    c.chats.mockImplementationOnce(() => new Promise<never>((resolve) => { release = resolve; }));
    let renamed: Promise<unknown> = Promise.resolve();
    act(() => { renamed = Promise.resolve(result.current.routes.onRenameChat('chat:c7', 'Plants')).catch(() => {}); });
    await waitFor(() => expect(c.chats).toHaveBeenCalledTimes(3));
    await act(async () => { await result.current.routes.onChatModel('chat:c7', { provider: 'claude-code-cli', id: 'sonnet' }); });
    await act(async () => { release(old as never); await renamed; });
    expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'claude-code-cli', id: 'sonnet' });
    c.chats.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { await result.current.routes.onSend!('chat:c7', 'go on'); });
    expect(c.sendChat).toHaveBeenLastCalledWith('c7', expect.objectContaining({ chat_model: 'Claude', run_model: 'Claude' }));
    // A read begun after the change is the engine's word again.
    c.chats.mockResolvedValueOnce({ ...old, chats: old.chats.map((chat) => chat.id === 'c7' ? { ...chat, model: 'GPT', model_id: 'gpt-5.6-luna' } : chat) } as never);
    await act(async () => { await result.current.routes.onRenameChat('chat:c7', 'Plants again'); });
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'openai-codex', id: 'gpt-5.6-luna' }));
  });

  it('a send or retry made while a model change is saving waits for it and uses the new model (Reviewer, 18 Dec)', async () => {
    const c = withModels();
    const replyAction = vi.fn(async () => ({}));
    Object.assign(c, { replyAction });
    const { result } = await live(c);
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'openai-codex', id: null }));
    let answer: (value: { model: string; model_id: string }) => void = () => {};
    c.setChatModel.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    let change: Promise<unknown> = Promise.resolve(), sent: Promise<unknown> = Promise.resolve(), retried: Promise<unknown> = Promise.resolve();
    act(() => { change = Promise.resolve(result.current.routes.onChatModel('chat:c7', { provider: 'claude-code-cli', id: 'sonnet' })); });
    act(() => { sent = Promise.resolve(result.current.routes.onSend!('chat:c7', 'go on')); });
    act(() => { retried = Promise.resolve(result.current.routes.onRetry!('chat:c7')); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    // Sent now, it would run on the old provider and the engine would move the chat back.
    expect(c.sendChat).not.toHaveBeenCalled();
    expect(replyAction).not.toHaveBeenCalled();
    await act(async () => { answer({ model: 'Claude', model_id: 'sonnet' }); await change; await sent; await retried; });
    expect(c.sendChat).toHaveBeenLastCalledWith('c7', expect.objectContaining({ chat_model: 'Claude', run_model: 'Claude' }));
    expect(replyAction).toHaveBeenLastCalledWith('c7', { action: 'retry', model: 'Claude' });
  });

  it('sends two quick changes in order, so the later one is what the chat keeps (Reviewer, 18 Dec)', async () => {
    const c = withModels();
    const { result } = await live(c);
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'openai-codex', id: null }));
    // The fake engine keeps the last change it finished, as the real one does.
    const base = (await c.chats()) as unknown as { runs: unknown[]; chats: Array<Record<string, unknown>> };
    c.chats.mockImplementation(async () => {
      const last = c.setChatModel.mock.calls.at(-1);
      return { ...base, chats: base.chats.map((chat) => chat.id === 'c7' && last ? { ...chat, model: last[1], model_id: last[2] } : chat) } as never;
    });
    let answer: (value: { model: string; model_id: string }) => void = () => {};
    c.setChatModel.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    let first: Promise<unknown> = Promise.resolve(), second: Promise<unknown> = Promise.resolve();
    act(() => { first = Promise.resolve(result.current.routes.onChatModel('chat:c7', { provider: 'claude-code-cli', id: 'sonnet' })); });
    act(() => { second = Promise.resolve(result.current.routes.onChatModel('chat:c7', { provider: 'claude-code-cli', id: 'haiku' })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    // The later change waits for the earlier answer; sent together, the engine could finish them in either order.
    expect(c.setChatModel).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ model: 'Claude', model_id: 'sonnet' }); await first; await second; });
    expect(c.setChatModel).toHaveBeenCalledTimes(2);
    expect(c.setChatModel).toHaveBeenLastCalledWith('c7', 'Claude', 'haiku');
    await waitFor(() => expect(result.current.routes.chatPick('chat:c7')).toEqual({ provider: 'claude-code-cli', id: 'haiku' }));
  });
});
