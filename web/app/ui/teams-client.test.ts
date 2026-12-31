// The engine routes the Calm UI calls (docs/TEAMS-API.md at 22eac8a), through one injectable fetch.
import { describe, expect, it, vi } from 'vitest';
import { createTeamsClient, newRequestId } from './teams-client';

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
const setup = (body: unknown = {}) => { const f = vi.fn((_u: string, _i?: RequestInit) => ok(body)); return { f, c: createTeamsClient(f as unknown as typeof fetch) }; };
const sent = (f: ReturnType<typeof vi.fn>, n = 0) => ({ url: f.mock.calls[n][0], method: f.mock.calls[n][1]?.method ?? 'GET', body: f.mock.calls[n][1]?.body ? JSON.parse(f.mock.calls[n][1].body) : undefined });

describe('the teams client', () => {
  it('stops waiting for a stalled team command and reports an uncertain outcome', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => {}));
      const client = createTeamsClient(fetcher as unknown as typeof fetch);
      const pending = client.command('p', { requestId: 'r', teamId: null, revision: null, command: { kind: 'stop_team' } });
      const result = expect(pending).rejects.toThrow('The action may still have been applied');
      await vi.advanceTimersByTimeAsync(30_000);
      await result;
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('reports an interrupted command as an uncertain outcome', async () => {
    const client = createTeamsClient((() => Promise.reject(new Error('connection lost'))) as unknown as typeof fetch);
    await expect(client.command('p', { requestId: 'r', teamId: null, revision: null, command: { kind: 'stop_team' } }))
      .rejects.toThrow('Team request interrupted. The action may still have been applied');
  });
  it('reads the snapshot and a session from their routes, with ids escaped', async () => {
    const { f, c } = setup({ cursor: 1, teams: [], templates: [] });
    await c.snapshot('pi workbench');
    await c.session('p1', 's/1');
    expect(sent(f, 0)).toMatchObject({ url: '/api/v1/projects/pi%20workbench/teams', method: 'GET' });
    expect(sent(f, 1)).toMatchObject({ url: '/api/v1/projects/p1/sessions/s%2F1', method: 'GET' });
  });

  it('posts a command, a session input, a stop with the writer epoch, and an edit answer', async () => {
    const { f, c } = setup();
    await c.command('p1', { requestId: 'r1', teamId: 't1', revision: 7, command: { kind: 'review_task', taskId: 'icon', accepted: true, entryId: 'v9' } });
    await c.input('p1', 's1', { action: 'steer', request_id: 'r2', text: 'go' });
    await c.stop('p1', 's1', 'ep3');
    await c.answerEdit('p1', 's1', 'ed1', { epoch: 'ep1', approved: false });
    expect(sent(f, 0)).toEqual({ url: '/api/v1/projects/p1/teams/commands', method: 'POST', body: { requestId: 'r1', teamId: 't1', revision: 7, command: { kind: 'review_task', taskId: 'icon', accepted: true, entryId: 'v9' } } });
    expect(sent(f, 1)).toEqual({ url: '/api/v1/projects/p1/sessions/s1/input', method: 'POST', body: { action: 'steer', request_id: 'r2', text: 'go' } });
    expect(sent(f, 2)).toEqual({ url: '/api/v1/projects/p1/sessions/s1/stop', method: 'POST', body: { epoch: 'ep3' } });
    expect(sent(f, 3)).toEqual({ url: '/api/v1/projects/p1/sessions/s1/edits/ed1', method: 'POST', body: { epoch: 'ep1', approved: false } });
  });

  it('starts a solo project run with the task and the subscription model', async () => {
    const { f, c } = setup({ runId: 'r1', chatId: 'c1' });
    expect(await c.startRun!('p 1', 'Write the notes', 'Claude')).toEqual({ runId: 'r1', chatId: 'c1' });
    expect(sent(f, 0)).toEqual({ url: '/api/projects/p%201/runs', method: 'POST', body: { task: 'Write the notes', model: 'Claude' } });
  });

  it('starts a chat with no folder through the engine start route, with no project (edb3415)', async () => {
    const { f, c } = setup({ chatId: 'c7', runId: null });
    expect(await c.startChat!('Explain photosynthesis', 'GPT')).toEqual({ chatId: 'c7', runId: null });
    expect(sent(f, 0)).toEqual({ url: '/api/runs', method: 'POST', body: { task: 'Explain photosynthesis', model: 'GPT' } });
  });

  it('sends Pi\'s model id as model_id on either start route, with its family as model (lib.rs:638-659)', async () => {
    const a = setup({ runId: 'r1', chatId: 'c1' });
    await a.c.startRun!('p1', 'Plan it', 'Claude', undefined, 'sonnet');
    expect(sent(a.f, 0).body).toEqual({ task: 'Plan it', model: 'Claude', model_id: 'sonnet' });
    const b = setup({ chatId: 'c7', runId: null });
    await b.c.startChat!('Explain', 'GPT', 'allow_all', 'gpt-5-codex');
    expect(sent(b.f, 0).body).toEqual({ task: 'Explain', model: 'GPT', permission: 'allow_all', model_id: 'gpt-5-codex' });
  });

  it('asks the engine for the chat mode on either start route, and returns the mode it applied', async () => {
    const a = setup({ runId: 'r1', chatId: 'c1', permission: 'plan_first' });
    expect(await a.c.startRun!('p1', 'Plan it', 'GPT', 'plan_first')).toEqual({ runId: 'r1', chatId: 'c1', permission: 'plan_first' });
    expect(sent(a.f, 0).body).toEqual({ task: 'Plan it', model: 'GPT', permission: 'plan_first' });
    const b = setup({ chatId: 'c7', runId: null, permission: 'allow_edits' });
    await b.c.startChat!('Explain', 'Claude', 'allow_edits');
    expect(sent(b.f, 0).body).toEqual({ task: 'Explain', model: 'Claude', permission: 'allow_edits' });
  });

  it('changes an open chat’s mode through the chat route and returns the mode the engine applied', async () => {
    const { f, c } = setup({ chat: { title: 'x', pinned: false, archived: false, mode: 'plan_first' } });
    expect(await c.setChatMode!('c 1', 'plan_first')).toBe('plan_first');
    expect(sent(f, 0)).toEqual({ url: '/api/chats/c%201', method: 'POST', body: { action: 'mode', mode: 'plan_first' } });
  });

  it('reads the engine chats and runs from its state', async () => {
    const { f, c } = setup({ chats: [{ id: 'c7' }], runs: [], projects: [] });
    expect(await c.chats!()).toEqual({ chats: [{ id: 'c7' }], runs: [] });
    expect(sent(f, 0)).toEqual({ url: '/api/state', method: 'GET', body: undefined });
  });

  it('fails with the server error string, or the status when there is none', async () => {
    const bad = (status: number, body: unknown) => createTeamsClient((() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch);
    await expect(bad(409, { error: 'stale revision' }).snapshot('p')).rejects.toThrow('stale revision');
    await expect(bad(503, {}).snapshot('p')).rejects.toThrow('local service is unavailable');
    await expect(bad(503, { error: 'Specific service error' }).snapshot('p')).rejects.toThrow('Specific service error');
    await expect(bad(503, {}).command('p', { requestId: 'abc', teamId: null, revision: null, command: { kind: 'stop_team' } }))
      .rejects.toThrow('may have been applied; check the team board');
  });

  it('makes 32-character lowercase hex request ids, fresh each time', () => {
    const a = newRequestId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newRequestId()).not.toBe(a);
  });
});

describe('solo run routes (audit #6)', () => {
  it('reads a solo run conversation by project and run id, and posts a follow-up to its chat', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const client = createTeamsClient(async (url, init) => { calls.push([String(url), init]); return new Response('{}', { status: 200 }); });
    await client.soloConversation!('p 1', 'r/2');
    await client.sendChat!('c1', { text: 'more', chat_model: 'GPT', run_model: 'GPT', mode: 'Build', auto: true, manual: false, request_id: 'a'.repeat(32) });
    expect(calls[0][0]).toBe('/api/projects/p%201/runs/r%2F2/conversation');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[1][0]).toBe('/api/chats/c1/messages');
    expect(JSON.parse(String(calls[1][1]?.body))).toMatchObject({ text: 'more', request_id: 'a'.repeat(32) });
    await client.cancelRun!('r1');
    expect(calls[2][0]).toBe('/api/runs/r1');
    expect(JSON.parse(String(calls[2][1]?.body))).toEqual({ action: 'cancel' });
    await client.cancelRun!('r2', true);
    expect(calls[3][0]).toBe('/api/runs/r2');
    expect(JSON.parse(String(calls[3][1]?.body))).toEqual({ action: 'cancel', guarded_solo_stop: true });
    await client.stopChatTurn!('c1', 'turn-a');
    expect(calls[4][0]).toBe('/api/chats/c1/stop-turn');
    expect(JSON.parse(String(calls[4][1]?.body))).toEqual({ turn_id: 'turn-a' });
    await client.stopRunTurn!('r2', 'generation-a', 'operation-a');
    expect(calls[5][0]).toBe('/api/runs/r2/stop-turn');
    expect(JSON.parse(String(calls[5][1]?.body))).toEqual({ generation: 'generation-a', turn_id: 'operation-a' });
  });
});

describe('the Pi version (sidebar footer)', () => {
  it('reads the bundled Pi version from the Pi settings route, null when the engine names none', async () => {
    const urls: string[] = [];
    let body = '{"version":"0.74.0","settings":{}}';
    const client = createTeamsClient(async (url) => { urls.push(String(url)); return new Response(body, { status: 200 }); });
    expect(await client.piVersion!()).toBe('0.74.0');
    expect(urls[0]).toBe('/api/settings/pi');
    body = '{"version":null}';
    expect(await client.piVersion!()).toBeNull();
  });
});

// PA and approvals (rows 4 and 6). Shapes from the handlers: GET /api/pa -> {chatId,sessionId,state}
// (crates/server/src/personal_assistant.rs:110-112); GET /api/v1/personal-assistant -> {configuration:{sessionId,teams:
// [{projectId,teamId,canMessage}]}|null} (personal_assistant.rs:4-17,29-33); GET /api/pa/inbox -> {items} and POST
// /api/pa/inbox/{id} {choiceId} (pa_recommendations.rs inbox/choose); GET /api/connectors/approvals -> {approvals} and
// POST /api/connectors/approvals/{id} {nonce,allow} (crates/server/src/connectors.rs:385-419).
describe('PA and approval routes', () => {
  it('opens the PA chat and reads which teams PA may message', async () => {
    const { f, c } = setup({ chatId: 'c1', sessionId: 'c1', state: 'idle' });
    expect(await c.pa!()).toEqual({ chatId: 'c1', sessionId: 'c1', state: 'idle' });
    expect(sent(f)).toMatchObject({ url: '/api/pa', method: 'GET' });
    const g = setup({ configuration: { sessionId: 'c1', teams: [{ projectId: 'p1', teamId: 't1', canMessage: true }] } });
    expect(await g.c.paGrants!()).toEqual([{ projectId: 'p1', teamId: 't1', canMessage: true }]);
    expect(sent(g.f)).toMatchObject({ url: '/api/v1/personal-assistant', method: 'GET' });
    expect(await setup({ configuration: null }).c.paGrants!()).toEqual([]);
    // PA's chat id from the saved configuration, read only: GET /api/pa would create PA.
    const h = setup({ configuration: { sessionId: 'c1', teams: [] } });
    expect(await h.c.paChatId!()).toBe('c1');
    expect(sent(h.f)).toMatchObject({ url: '/api/v1/personal-assistant', method: 'GET' });
    expect(await setup({ configuration: null }).c.paChatId!()).toBeNull();
  });

  it('moves a chat to a model through the chat route (lib.rs:1379-1449)', async () => {
    const { f, c } = setup({ chat: { model: 'GPT', model_id: 'gpt-5.1' }, applies: 'next_turn', pending: false });
    expect(await c.setChatModel!('pa 1', 'GPT', 'gpt-5.1')).toEqual({ model: 'GPT', model_id: 'gpt-5.1' });
    expect(sent(f)).toEqual({ url: '/api/chats/pa%201', method: 'POST', body: { action: 'model', provider: 'GPT', model_id: 'gpt-5.1' } });
  });

  it('reads a chat’s live report (GET /api/chats/{id}/live, lib.rs:511-530), with an empty text or activity as none', async () => {
    const { f, c } = setup({ text: '', retry: null, steering: true, activity: 'Reading README.md', pending: null });
    expect(await c.liveReply!('c 7')).toEqual({ text: null, activity: 'Reading README.md' });
    expect(sent(f)).toMatchObject({ url: '/api/chats/c%207/live' });
  });

  it('reads the turn’s steps from the live report, in order, and leaves them out when the engine sends none', async () => {
    const steps = [{ id: 's1', kind: 'tool', text: null, tool: 'Bash', summary: 'npm test', status: 'running', output: 'ok', truncated: false, startedAt: '2026-12-08T09:00:00Z', endedAt: null }];
    expect(await setup({ text: '', activity: null, steps }).c.liveReply!('c7')).toEqual({ text: null, activity: null, steps });
    expect(await setup({ text: '', activity: null, steps: [{ id: 's2', kind: 'shell' }, ...steps] }).c.liveReply!('c7')).toEqual({ text: null, activity: null, steps });
    expect(await setup({ text: 'Hi', activity: null }).c.liveReply!('c7')).toEqual({ text: 'Hi', activity: null });
  });

  it('passes a live-stream problem through to the chat', async () => {
    const report = await setup({ text: '', activity: null, steps: [], streamProblem: 'The stream is incomplete.' }).c.liveReply!('c7');
    expect(report).toEqual({ text: null, activity: null, steps: [], streamProblem: 'The stream is incomplete.' });
  });

  it('stops or retries a chat’s reply (POST /api/chats/{id}/reply, lib.rs:2207-2250)', async () => {
    const { f, c } = setup({});
    await c.replyAction!('c7', { action: 'retry', model: 'GPT' });
    expect(sent(f)).toEqual({ url: '/api/chats/c7/reply', method: 'POST', body: { action: 'retry', model: 'GPT' } });
  });

  it('reads PA recommendations and answers one with its choice id', async () => {
    const { f, c } = setup({ items: [{ id: 'r1' }] });
    expect(await c.paInbox!()).toEqual([{ id: 'r1' }]);
    await c.paChoose!('r/1', 'approve');
    expect(sent(f, 0)).toMatchObject({ url: '/api/pa/inbox', method: 'GET' });
    expect(sent(f, 1)).toEqual({ url: '/api/pa/inbox/r%2F1', method: 'POST', body: { choiceId: 'approve' } });
  });

  it('reads connector approvals and decides one with its nonce', async () => {
    const { f, c } = setup({ approvals: [{ id: '.tmpA' }] });
    expect(await c.approvals!()).toEqual([{ id: '.tmpA' }]);
    await c.decideApproval!('.tmpA', 'n1', false);
    expect(sent(f, 0)).toMatchObject({ url: '/api/connectors/approvals', method: 'GET' });
    expect(sent(f, 1)).toEqual({ url: '/api/connectors/approvals/.tmpA', method: 'POST', body: { nonce: 'n1', allow: false } });
  });
});

it('reads worktree availability for the selected project', async () => {
  const { f, c } = setup({ available: false });
  expect(await c.worktreeCapability!('project with spaces')).toEqual({ available: false });
  expect(f).toHaveBeenCalledWith('/api/projects/project%20with%20spaces/worktree-capability', expect.objectContaining({ cache: 'no-store' }));
});
