// What needs you beyond the teams' own questions (rows 4 and 6): PA's team recommendations (GET /api/pa/inbox, each with
// choices; a team is created only on your pick, pa_recommendations.rs inbox/choose) and requests to run a connector tool
// (GET /api/connectors/approvals -> {approvals:[{id,project,owner,kind,request:{nonce,tool,input}}]},
// crates/connectors/src/lib.rs:282-288,399-405; the request is written by crates/providers/assets/mcp-session.mjs:21-24).
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { teamScriptAttention, useAttention } from './attention';
import { mockSnapshot } from './teams-mock';
import type { TeamsClient } from './teams-client';

const rec = { id: 'r1', kind: 'new_team', title: 'Create Docs team?', proposed: 'The docs are stale.', recommendation: 'Approve the proposed team if its settings match your intent.',
  choices: [{ id: 'approve', label: 'Create team' }, { id: 'reject', label: 'Do not create' }], spec: { name: 'Docs team' }, projectId: 'p1', sessionId: 's1', entryId: 'e1' };
const approval = { id: '.tmpAb1', project: 'p1', owner: 'chat-9', kind: 'chat', request: { nonce: 'n-1', tool: 'jira_search', input: { jql: 'project = SD' } } };

const client = (over: Partial<TeamsClient> = {}) => ({
  paInbox: vi.fn(async () => [rec]), paChoose: vi.fn(async () => ({})),
  approvals: vi.fn(async () => [approval]), decideApproval: vi.fn(async () => ({})), ...over,
} as unknown as TeamsClient);
const names = { project: (id: string) => (id === 'p1' ? 'tiller' : null), owner: (id: string) => (id === 'chat-9' ? 'Fix the login' : null) };

describe('what needs you from PA and connectors', () => {
  it('names a connector tool by its server and action', async () => {
    const c = client();
    const approvals = await c.approvals!();
    vi.mocked(c.approvals!).mockResolvedValue(approvals.map((a) => ({ ...a, request: { ...a.request, tool: 'mcp__everything__get_env' } })));
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current.map((a) => a.item.title)).toContain('Run everything · get_env?'));
  });

  it('turns a PA recommendation into a card from PA with the engine’s own choices, answered on its route', async () => {
    const c = client();
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current).toHaveLength(2));
    const pa = result.current.find((a) => a.key === 'pa:r1')!;
    expect(pa).toMatchObject({ who: 'PA', teamName: 'tiller', item: { id: 'r1', title: 'Create Docs team?', proposed: 'The docs are stale.', recommendation: rec.recommendation, choices: rec.choices } });
    await pa.answer('approve');
    expect(c.paChoose).toHaveBeenCalledWith('r1', 'approve');
  });

  it('turns a tool approval into Allow or Deny, sent with the request’s nonce, naming who asks', async () => {
    const c = client();
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current).toHaveLength(2));
    const a = result.current.find((x) => x.key === 'approval:.tmpAb1')!;
    expect(a).toMatchObject({ who: 'Fix the login', teamName: 'tiller', item: { title: 'Run jira_search?', choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] } });
    expect(a.item.proposed).toBe('With {"jql":"project = SD"}');
    await a.answer('deny');
    expect(c.decideApproval).toHaveBeenCalledWith('.tmpAb1', 'n-1', false);
    await a.answer('allow');
    expect(c.decideApproval).toHaveBeenLastCalledWith('.tmpAb1', 'n-1', true);
  });

  it('refreshes immediately when Settings answers a connector request', async () => {
    const c = client();
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current.some((item) => item.key === 'approval:.tmpAb1')).toBe(true));
    vi.mocked(c.approvals!).mockResolvedValue([]);
    window.dispatchEvent(new Event('tiller:connector-approval-changed'));
    await waitFor(() => expect(result.current.some((item) => item.key === 'approval:.tmpAb1')).toBe(false));
  });

  it('does not restore a stale approval after a newer refresh', async () => {
    let finish!: (value: typeof approval[]) => void;
    const approvals = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue([]);
    const c = client({ approvals });
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(finish).toBeDefined());
    act(() => window.dispatchEvent(new Event('tiller:connector-approval-changed')));
    await waitFor(() => expect(approvals).toHaveBeenCalledTimes(2));
    await act(async () => { finish([approval]); });
    expect(result.current.some((item) => item.key === 'approval:.tmpAb1')).toBe(false);
  });

  it('reads nothing while inactive, and nothing from an engine without these routes', async () => {
    const c = client();
    renderHook(() => useAttention(c, false, names));
    expect(c.paInbox).not.toHaveBeenCalled();
    const { result } = renderHook(() => useAttention({ snapshot: vi.fn() } as unknown as TeamsClient, true, names));
    expect(result.current).toEqual([]);
  });

  it('keeps the other list when one route fails', async () => {
    const c = client({ approvals: vi.fn(async () => { throw new Error('unavailable'); }) });
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current.map((a) => a.key)).toEqual(['pa:r1']));
  });
});

// A script run waits on a session approval, not on the connector queue: Pi's owner writes {id, session, entry, epoch, tool,
// call, path:'.', input:{name, arguments}, approval_context:{pin:{executable, sha256, keys}}, patch, requested_ms}
// (crates/providers/assets/native-owner.mjs:189-197), GET /api/v1/projects/{p}/sessions/{s} lists it under `approvals`
// (crates/server/src/native_sessions.rs:208-231, pending :297-324), and POST …/edits/{id} {epoch, approved} answers it.
// Team lanes' approvals already reach Needs you through the snapshot's pendingEdits (teams.rs:244-255); these are the
// solo project chats', read only while a chat is working, since an approval holds its chat busy.
describe('script runs waiting for you', () => {
  const chat = (over = {}) => ({ id: 's1', project_id: 'p1', title: 'Sync tickets', model: 'GPT', busy: true, role: 'Independent', messages: [], ...over });
  const run = { id: 'a1', session: 's1', entry: 'e1', epoch: 'ep1', call: 'c1', tool: 'script_run', path: '.', patch: 'Approve script_run:…', requested_ms: 1,
    input: { name: 'jira', arguments: ['--sprint'] }, approval_context: { pin: { executable: '/usr/bin/jira-cli', sha256: 'ab', keys: ['JIRA_TOKEN'] } } };
  const scripted = (chats: unknown[], approvals: unknown[], runs: unknown[] = []) => ({
    chats: vi.fn(async () => ({ chats, runs })),
    session: vi.fn(async () => ({ approvals })),
    answerEdit: vi.fn(async () => ({})),
  } as unknown as TeamsClient);

  it('shows a working project chat’s script run as Allow or Deny, answered with the approval’s epoch', async () => {
    const c = scripted([chat(), chat({ id: 's2', busy: false }), chat({ id: 's3', project_id: null }), chat({ id: 's4', role: 'Lane' })], [run, { ...run, id: 'a2', tool: 'write' }]);
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current.map((a) => a.key)).toEqual(['script:a1']));
    expect((c.session as ReturnType<typeof vi.fn>).mock.calls).toEqual([['p1', 's1']]);
    const a = result.current[0];
    expect(a).toMatchObject({ who: 'Sync tickets', teamName: 'tiller', item: { title: 'Run script jira?', choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] } });
    expect(a.item.proposed).toBe('Arguments: ["--sprint"] · Runs /usr/bin/jira-cli with keys JIRA_TOKEN · One-time request; expires after 10 minutes.');
    await a.answer('deny');
    expect(c.answerEdit).toHaveBeenCalledWith('p1', 's1', 'a1', { epoch: 'ep1', approved: false });
    await a.answer('allow');
    expect(c.answerEdit).toHaveBeenLastCalledWith('p1', 's1', 'a1', { epoch: 'ep1', approved: true });
  });

  it('finds script approval during an initial run even when chat busy is false', async () => {
    const c = scripted([chat({ busy: false })], [run], [{ id: 'r1', chat_id: 's1', status: 'Running' }]);
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current.map((a) => a.key)).toEqual(['script:a1']));
    expect(c.session).toHaveBeenCalledWith('p1', 's1');
  });

  it('submits only one decision while a script approval is pending', async () => {
    let finish!: () => void;
    const c = scripted([chat()], [run]);
    vi.mocked(c.answerEdit!).mockImplementation(() => new Promise((resolve) => { finish = () => resolve({}); }));
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current).toHaveLength(1));
    let first!: Promise<unknown>;
    act(() => { first = result.current[0].answer('allow'); void result.current[0].answer('allow'); });
    expect(c.answerEdit).toHaveBeenCalledTimes(1);
    expect(result.current[0].pending).toBe(true);
    await act(async () => { finish(); await first; });
  });

  it('keeps a script request available when its decision fails', async () => {
    const c = scripted([chat()], [run]);
    vi.mocked(c.answerEdit!).mockRejectedValueOnce(new Error('Could not save decision')).mockResolvedValue({});
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current).toHaveLength(1));
    await act(async () => { await expect(result.current[0].answer('allow')).rejects.toThrow('Could not save decision'); });
    expect(result.current[0].pending).toBe(false);
    expect(result.current[0].key).toBe('script:a1');
    await act(async () => { await result.current[0].answer('deny'); });
    expect(c.answerEdit).toHaveBeenCalledTimes(2);
  });

  it('keeps a pending request visible when its session cannot be refreshed', async () => {
    const c = scripted([chat()], []);
    vi.mocked(c.session!).mockResolvedValueOnce({ approvals: [run] } as never)
      .mockRejectedValueOnce(new Error('Session unavailable'))
      .mockResolvedValue({ approvals: [] } as never);
    const { result } = renderHook(() => useAttention(c, true, names));
    await waitFor(() => expect(result.current).toHaveLength(1));
    act(() => window.dispatchEvent(new Event('tiller:connector-approval-changed')));
    await waitFor(() => expect(result.current[0]?.item.proposed).toContain('Could not refresh'));
    expect(result.current[0].key).toBe('script:a1');
    act(() => window.dispatchEvent(new Event('tiller:connector-approval-changed')));
    await waitFor(() => expect(result.current).toHaveLength(0));
  });
});


it('offers a team script request as a one-time decision with its exact details', async () => {
  const answer = vi.fn(async () => ({}));
  const edit = { ...mockSnapshot.pendingEdits![0], tool: 'script_run', input: { name: 'jira', arguments: ['search'] }, patch: 'Executable: /usr/bin/jira\nArguments: search' };
  const card = teamScriptAttention(edit, mockSnapshot.teams[0], answer);
  expect(card.item.title).toBe('Run script jira?');
  expect(card.item.proposed).toContain('Arguments: search');
  expect(card.item.choices.map((choice) => choice.label)).toEqual(['Allow once', 'Deny']);
  await card.answer('allow');
  await card.answer('deny');
  expect(answer.mock.calls).toEqual([[edit.id, true], [edit.id, false]]);
});
