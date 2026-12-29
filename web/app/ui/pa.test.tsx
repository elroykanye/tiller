// PA (TILLER-SPEC-0.1.0 section 3, row 4): your main chat over all teams, with oversight of every team. The engine has
// no PA session yet, so the chat and its team recommendations are shown disabled with the reason; the oversight is
// what every team's own snapshot reports, across every project, never a figure Tiller makes up.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import { renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Snapshot, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { PaScreen, usePaChat, usePaOverview, type PaChat, type PaOverview } from './pa';
import type { TeamsClient } from './teams-client';
import { modelButton, modelGroups, pickModel } from './test-pick';

const team = (over: Partial<Team> = {}): Team => ({ ...structuredClone(mockSnapshot.teams[0]), ...over });

const paChat = (over: Partial<PaChat> = {}): PaChat => ({ status: 'live', error: null, messages: [], busy: false, grants: [], send: async () => ({}), ...over });

const overview = (rows: PaOverview['rows'], extra: Partial<PaOverview> = {}): PaOverview =>
  ({ status: 'live', rows, failed: [], reload: () => {}, ...extra });

describe('the PA screen', () => {
  it('lists every team of every project with what its snapshot reports', () => {
    const a = team({ id: 't1', name: 'Release', budget: { day: '2026-12-07', used: 120000, limit: 1000000, estimated: false } });
    const b = team({ id: 't2', name: 'Docs', budget: { day: '2026-12-07', used: 0, limit: 0, estimated: false }, inbox: [] });
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: a }, { projectId: 'p2', projectName: 'site', team: b }])} onOpenTeam={() => {}} />);
    const list = screen.getByRole('list', { name: 'Every team' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Release');
    expect(rows[0]).toHaveTextContent('tiller');
    expect(rows[0]).toHaveTextContent('120k / 1M team budget today');
    expect(rows[1]).toHaveTextContent('Docs');
    expect(rows[1]).toHaveTextContent('site');
    expect(rows[1]).toHaveTextContent('no overall team cap');
  });

  it('counts each team’s lanes at work and the decisions waiting for you', () => {
    const t = team({ id: 't1', name: 'Release' });
    const working = t.lanes.filter((l) => l.state === 'running').length;
    const waiting = t.inbox.filter((i) => i.status === 'pending').length;
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: t }])} onOpenTeam={() => {}} />);
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent(`${working} of ${t.lanes.length} lanes working`);
    expect(row).toHaveTextContent(waiting === 1 ? '1 decision for you' : `${waiting} decisions for you`);
  });

  it('opens a team’s board from its row', async () => {
    const onOpenTeam = vi.fn();
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: team({ id: 't1', name: 'Release' }) }])} onOpenTeam={onOpenTeam} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open the Release board' }));
    expect(onOpenTeam).toHaveBeenCalledWith('p1', 't1');
  });

  it('offers a switch for a team in another project, since its board opens only from there', async () => {
    const onSwitch = vi.fn();
    render(<PaScreen overview={overview([{ projectId: 'p2', projectName: 'site', team: team({ id: 't2', name: 'Docs' }) }])} currentProject="p1" onOpenTeam={() => {}} onSwitchProject={onSwitch} />);
    expect(screen.queryByRole('button', { name: 'Open the Docs board' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to site for Docs' }));
    expect(onSwitch).toHaveBeenCalledWith('p2');
  });

  it('names a project it could not read instead of leaving its teams out silently', () => {
    render(<PaScreen overview={overview([], { failed: [{ projectId: 'p3', projectName: 'infra', error: 'HTTP 500' }] })} onOpenTeam={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('infra could not be read: HTTP 500');
  });

  it('says there are no teams yet when no project has one', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} />);
    expect(screen.getByText('No teams yet.')).toBeInTheDocument();
  });

  it('without a PA route in the engine, shows the chat disabled with that reason', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} />);
    const box = screen.getByRole('textbox', { name: 'Message PA' });
    expect(box).toBeDisabled();
    // The whole box is greyed with the reason inside it, so it never reads as a live chat whose Send is broken (frame 120).
    const shell = box.closest('.c-pa-box')!;
    expect(shell).toHaveAttribute('data-disabled', 'true');
    expect(box).toHaveAccessibleDescription('This engine has no PA route, so PA cannot be messaged here.');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('with the PA chat live, shows its messages and sends what you type', async () => {
    const send = vi.fn(async () => ({}));
    const user = userEvent.setup();
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ send, messages: [{ speaker: 'You', text: 'Status?' }, { speaker: 'PA', text: 'Two teams are working.' }] })} />);
    const log = screen.getByRole('log', { name: 'PA conversation' });
    expect(within(log).getAllByRole('article').map((a) => a.textContent)).toEqual(['YouStatus?', 'PATwo teams are working.']);
    const box = screen.getByRole('textbox', { name: 'Message PA' });
    expect(box).toBeEnabled();
    expect(box.closest('.c-pa-box')).not.toHaveAttribute('data-disabled');
    await user.type(box, 'Pause the docs team{Enter}');
    expect(send).toHaveBeenCalledWith('Pause the docs team');
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('shows saved terminal work in the PA conversation', async () => {
    const steps = [{id:'c',kind:'tool',tool:'bash',summary:'pwd',status:'ok',output:'terminal output'}];
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ messages: [{ speaker: 'GPT', text: 'Done', steps }] as PaChat['messages'] })} />);
    const log = screen.getByRole('log', { name: 'PA conversation' });
    await userEvent.click(within(log).getByRole('button', { name: '1 tool' }));
    expect(within(log).getByText('pwd')).toBeInTheDocument();
  });

  // The engine records a reply under the model it ran on ("openai-codex", "GPT"); in PA's conversation the one answering
  // is PA (Manager, 8 Dec). Your own rows stay "You" and Tiller's service lines stay "Tiller".
  it('names PA’s replies "PA", never the model or provider they ran on', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ messages: [
      { speaker: 'You', text: 'Status?' }, { speaker: 'openai-codex', text: 'Two teams are working.' },
      { speaker: 'GPT', text: 'One is parked.' }, { speaker: 'Tiller', text: 'PA was restarted.' }] })} />);
    const log = screen.getByRole('log', { name: 'PA conversation' });
    expect([...log.querySelectorAll('article > b')].map((b) => b.textContent)).toEqual(['You', 'PA', 'PA', 'Tiller']);
    expect(log).not.toHaveTextContent('openai-codex');
  });

  // One chat style across the app (sweep P1): your rows are the right-hand bubble of a task's Conversation, PA's replies
  // are plain text with their name kept for screen readers only, and a Tiller service line keeps its visible name.
  it('draws your rows as bubbles and PA’s replies as plain text, like a task’s Conversation', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ messages: [
      { speaker: 'You', text: 'Status?' }, { speaker: 'PA', text: 'Two teams are working.' }, { speaker: 'Tiller', text: 'PA was restarted.' }] })} />);
    const rows = [...screen.getByRole('log', { name: 'PA conversation' }).querySelectorAll('article')];
    expect(rows.map((r) => r.classList.contains('c-pa-you'))).toEqual([true, false, false]);
    expect(rows.map((r) => r.querySelector('b')!.classList.contains('c-sr'))).toEqual([true, true, false]);
  });

  // PA answers in Markdown like every chat (8 Dec sweep: a fenced command showed its ``` marks in the panel).
  it('shows a fenced command as a code block, without the fence marks', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ messages: [
      { speaker: 'PA', text: 'Run this:\n\n```bash\ngit for-each-ref refs/heads/\n```\n\nOne line per lane.' }] })} />);
    const log = screen.getByRole('log', { name: 'PA conversation' });
    expect(log.querySelector('pre code')).toHaveTextContent('git for-each-ref refs/heads/');
    expect(log).not.toHaveTextContent('```');
  });

  it('keeps the draft and shows the engine’s reason when a message is refused', async () => {
    const user = userEvent.setup();
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ send: async () => { throw new Error('The PA is busy.'); } })} />);
    const box = screen.getByRole('textbox', { name: 'Message PA' });
    await user.type(box, 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The PA is busy.');
    expect(box).toHaveValue('Hello');
  });

  it('shows the engine’s reason when the PA chat cannot be opened', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ status: 'failed', error: 'The PA needs the bundled Pi runtime.' })} />);
    expect(screen.getByRole('textbox', { name: 'Message PA' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Message PA' })).toHaveAccessibleDescription('The PA needs the bundled Pi runtime.');
  });

  it('names the teams PA may message, from the engine’s grants, and only those', () => {
    const rows = [{ projectId: 'p1', projectName: 'tiller', team: team({ id: 't1', name: 'Release' }) }, { projectId: 'p1', projectName: 'tiller', team: team({ id: 't2', name: 'Docs' }) }];
    render(<PaScreen overview={overview(rows)} onOpenTeam={() => {}} chat={paChat({ grants: [{ projectId: 'p1', teamId: 't1', canMessage: true }, { projectId: 'p1', teamId: 't2', canMessage: false }, { projectId: 'p9', teamId: 'gone', canMessage: true }] })} />);
    const list = screen.getByRole('list', { name: 'Teams PA may message' });
    expect(within(list).getAllByRole('listitem').map((r) => r.textContent)).toEqual(['Release · tiller', 'Team gone · project p9']);
  });

  it('says PA may message no manager when the engine grants none', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat({ grants: [] })} />);
    expect(screen.getByRole('region', { name: 'Teams PA may message' })).toHaveTextContent('PA may not message any team’s manager. You grant it team by team.');
  });

  it('lists PA’s team recommendations as cards you answer, and says when there are none', async () => {
    const answer = vi.fn(async () => ({}));
    const item = { id: 'r1', title: 'Create Docs team?', proposed: 'The docs are stale.', tried: '', recommendation: 'Approve the proposed team if its settings match your intent.', choices: [{ id: 'approve', label: 'Create team' }, { id: 'reject', label: 'Do not create' }] };
    const { rerender } = render(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat()} recommendations={[{ key: 'pa:r1', item, who: 'PA', teamName: 'tiller', answer }]} />);
    const section = screen.getByRole('region', { name: 'Team recommendations' });
    await userEvent.click(within(section).getByRole('button', { name: 'Create team' }));
    expect(answer).toHaveBeenCalledWith('approve');
    rerender(<PaScreen overview={overview([])} onOpenTeam={() => {}} chat={paChat()} recommendations={[]} />);
    expect(screen.getByRole('region', { name: 'Team recommendations' })).toHaveTextContent('No team recommendations right now. PA creates a team only when you approve it.');
  });
});

describe('the PA chat', () => {
  const chats = (messages: { speaker: string; text: string; steps?: unknown }[]) => ({ chats: [{ id: 'pa-1', title: 'PA', model: 'GPT', busy: false, messages }], runs: [] });
  it('opens PA through the engine, reads its chat and grants, and sends on the chat’s own model', async () => {
    const client = {
      pa: vi.fn(async () => ({ chatId: 'pa-1', sessionId: 'pa-1', state: 'idle' })),
      chats: vi.fn(async () => chats([{ speaker: 'PA', text: 'Hi' }])),
      paGrants: vi.fn(async () => [{ projectId: 'p1', teamId: 't1', canMessage: true }]),
      sendChat: vi.fn(async () => ({})),
    } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaChat(client, true));
    await waitFor(() => expect(result.current?.status).toBe('live'));
    expect(result.current?.messages).toEqual([{ speaker: 'PA', text: 'Hi' }]);
    expect(result.current?.grants).toEqual([{ projectId: 'p1', teamId: 't1', canMessage: true }]);
    await result.current!.send('Status?');
    expect(client.sendChat).toHaveBeenCalledWith('pa-1', expect.objectContaining({ text: 'Status?', chat_model: 'GPT', run_model: 'GPT', auto: false, manual: false }));
  });

  it('keeps saved native steps when reading PA from the engine', async () => {
    const steps = [{ id: 'c', kind: 'tool', tool: 'bash', status: 'ok', output: 'saved output' }];
    const client = {
      pa: vi.fn(async () => ({ chatId: 'pa-1', sessionId: 'pa-1', state: 'idle' })),
      chats: vi.fn(async () => chats([{ speaker: 'GPT', text: 'Done', steps }])),
      sendChat: vi.fn(async () => ({})),
    } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaChat(client, true));
    await waitFor(() => expect(result.current?.messages[0]).toMatchObject({ text: 'Done', steps }));
  });

  it('reports the engine’s reason when PA cannot be opened, and is absent without a PA route', async () => {
    const client = { pa: vi.fn(async () => { throw new Error('The PA needs the bundled Pi runtime.'); }), chats: vi.fn(), sendChat: vi.fn(), paGrants: vi.fn(async () => []) } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaChat(client, true));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'failed', error: 'The PA needs the bundled Pi runtime.' }));
    expect(renderHook(() => usePaChat({ snapshot: vi.fn() } as unknown as TeamsClient, true)).result.current).toBeUndefined();
  });
});

describe('PA’s model (Manager: PA starts on no invented default; same picker as other chats)', () => {
  const catalog = { gpt: ['gpt-5.1', 'gpt-5.2'], claude: ['sonnet'], default_gpt: 'gpt-5.1', default_claude: 'sonnet',
    available: [{ provider: 'openai-codex', id: 'gpt-5.2', name: 'GPT-5.2' }] };
  const paClient = (chat: Record<string, unknown>) => ({
    pa: vi.fn(async () => ({ chatId: 'pa-1', sessionId: 'pa-1', state: 'idle' })),
    chats: vi.fn(async () => ({ chats: [{ id: 'pa-1', title: 'PA', busy: false, messages: [], ...chat }], runs: [] })),
    paGrants: vi.fn(async () => []), sendChat: vi.fn(async () => ({})), models: vi.fn(async () => catalog),
    setChatModel: vi.fn(async () => ({ model: 'GPT', model_id: 'gpt-5.2' })),
  } as unknown as TeamsClient);

  it('shows the model PA’s chat is on, from the engine, labelled with Pi’s names', async () => {
    const c = paClient({ model: 'GPT', model_id: 'gpt-5.2' });
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(c, true)} />;
    render(<Screen />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName('Model: ChatGPT · GPT-5.2'));
    expect(modelGroups()).toEqual([['ChatGPT', ['Pi default', 'gpt-5.1', 'GPT-5.2']], ['Claude', ['Pi default', 'sonnet']]]);
  });

  // The engine names a chat started on Pi's default by its provider (create_chat: "openai-codex"), not "GPT"; PA showed
  // "No models" although Pi listed them (native PA walk, 8 Dec).
  it('shows the model when the engine names PA’s chat by Pi’s provider', async () => {
    const c = paClient({ model: 'openai-codex', model_id: 'gpt-5.2' });
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(c, true)} />;
    render(<Screen />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName('Model: ChatGPT · GPT-5.2'));
  });

  // PA uses the composer every chat has (Elroy, 8 Dec: "its message box is bigger than sidebar"): the model as a chip that
  // may shrink inside the panel, and the round arrow send, not a field-width select and a grey Send button.
  it('composes like every chat: the model as a chip and the round arrow send', async () => {
    const c = paClient({ model: 'GPT', model_id: 'gpt-5.2' });
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(c, true)} />;
    render(<Screen />);
    const pick = await screen.findByRole('button', { name: /^Model:/ });
    expect(pick).toHaveClass('c-chip', 'c-model-chip');
    expect(pick).not.toHaveClass('c-field');
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toHaveClass('c-send');
    expect(send).toHaveAttribute('type', 'submit');
    expect(send.textContent).toBe('');
  });

  it('moves PA to the chosen model through the chat route, with Pi’s own default id for a provider default', async () => {
    const c = paClient({ model: 'Claude', model_id: null });
    const user = userEvent.setup();
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(c, true)} />;
    render(<Screen />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName('Model: Claude · Pi default'));
    pickModel('GPT-5.2', 'ChatGPT');
    expect(c.setChatModel).toHaveBeenCalledWith('pa-1', 'GPT', 'gpt-5.2');
    await waitFor(() => expect(modelButton()).toBeEnabled());
    pickModel('Pi default', 'ChatGPT');
    expect(c.setChatModel).toHaveBeenLastCalledWith('pa-1', 'GPT', 'gpt-5.1');
  });

  it('runs PA on any provider Pi offers: shown by name, chosen by exact model, retried there', async () => {
    const c = paClient({ model: 'openrouter', model_id: 'vendor/large' });
    Object.assign(c, {
      models: vi.fn(async () => ({ ...catalog, available: [...catalog.available, { provider: 'openrouter', id: 'vendor/large', name: 'Large' }, { provider: 'openrouter', id: 'vendor/small' }] })),
      providers: vi.fn(async () => ({ providers: [{ id: 'openrouter', name: 'OpenRouter', acceptsKey: true, models: 2, available: 2, keyed: true }], problem: null })),
      setChatModel: vi.fn(async () => ({ model: 'openrouter', model_id: 'vendor/small' })), replyAction: vi.fn(async () => ({})),
    });
    let pa: ReturnType<typeof usePaChat>;
    const Screen = () => { pa = usePaChat(c, true); return <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={pa} />; };
    render(<Screen />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName('Model: OpenRouter · Large'));
    pickModel('vendor/small', 'OpenRouter');
    expect(c.setChatModel).toHaveBeenCalledWith('pa-1', 'openrouter', 'vendor/small');
    await pa!.retry!();
    expect(c.replyAction).toHaveBeenLastCalledWith('pa-1', { action: 'retry', model: 'openrouter' });
  });

  it('shows the engine’s reason when the model cannot be changed', async () => {
    const c = paClient({ model: 'GPT', model_id: 'gpt-5.1' });
    (c.setChatModel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Restore this chat before changing its model.'));
    const user = userEvent.setup();
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(c, true)} />;
    render(<Screen />);
    await screen.findByRole('button', { name: /^Model:/ });
    pickModel('sonnet', 'Claude');
    expect(await screen.findByRole('alert')).toHaveTextContent('Restore this chat before changing its model.');
  });
});

describe('PA while it replies (Elroy, 7 Dec: a sign of life instead of a wall)', () => {
  // The model is named by the chip under the row, so the row carries only the activity and the wait and stays one line
  // in the side panel (Elroy, 8 Dec: "Thinking · Pi default (claude-code-cli)" wrapped at 254 px).
  it('shows the agent row from Send until PA’s first reply, with the engine’s activity, the model on the chip only', async () => {
    let sent = false; let replied = false;
    const client = {
      pa: vi.fn(async () => ({ chatId: 'pa-1', sessionId: 'pa-1', state: 'idle' })),
      chats: vi.fn(async () => ({ runs: [], chats: [{ id: 'pa-1', title: 'PA', model: 'GPT', model_id: 'gpt-5.2', busy: sent && !replied,
        messages: [...(sent ? [{ speaker: 'You', text: 'Status?' }] : []), ...(replied ? [{ speaker: 'GPT', text: 'Two teams are working.' }] : [])] }] })),
      paGrants: vi.fn(async () => []),
      sendChat: vi.fn(async () => { sent = true; return {}; }),
      models: vi.fn(async () => ({ gpt: ['gpt-5.2'], claude: [], default_gpt: 'gpt-5.2', default_claude: '', available: [{ provider: 'openai-codex', id: 'gpt-5.2', name: 'GPT-5.2' }] })),
      setChatModel: vi.fn(),
      liveReply: vi.fn(async () => ({ text: null, activity: 'Reading team status' })),
    } as unknown as TeamsClient;
    const user = userEvent.setup();
    const Screen = () => <PaScreen overview={overview([])} onOpenTeam={() => {}} chat={usePaChat(client, true)} />;
    render(<Screen />);
    const box = await screen.findByRole('textbox', { name: 'Message PA' });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, 'Status?{Enter}');
    const row = await screen.findByRole('status', { name: 'Agent working' });
    await waitFor(() => expect(row).toHaveTextContent('Reading team status'));
    expect(row).not.toHaveTextContent('GPT-5.2');
    expect(modelButton()).toHaveAccessibleName('Model: ChatGPT · GPT-5.2');
    expect(row.querySelector('.c-typing')).not.toBeNull();
    replied = true;
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Agent working' })).toBeNull(), { timeout: 4000 });
    expect(screen.getByRole('log', { name: 'PA conversation' })).toHaveTextContent('Two teams are working.');
  });
});

describe('reading every project for PA', () => {
  const snap = (teams: Team[]): Snapshot => ({ ...structuredClone(mockSnapshot), teams });
  it('reads each project’s team snapshot and keeps the project with each team', async () => {
    const snapshot = vi.fn(async (p: string) => (p === 'p1' ? snap([team({ id: 'a', name: 'A' })]) : snap([team({ id: 'b', name: 'B' })])));
    const client = { snapshot } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaOverview(client, [{ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' }], true));
    await waitFor(() => expect(result.current.status).toBe('live'));
    expect(result.current.rows.map((r) => [r.projectName, r.team.name])).toEqual([['one', 'A'], ['two', 'B']]);
    expect(snapshot).toHaveBeenCalledTimes(2);
  });

  it('lists a project whose read failed, with the engine’s error', async () => {
    const client = { snapshot: vi.fn(async (p: string) => { if (p === 'p2') throw new Error('HTTP 500'); return snap([team({ id: 'a', name: 'A' })]); }) } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaOverview(client, [{ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' }], true));
    await waitFor(() => expect(result.current.status).toBe('live'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.failed).toEqual([{ projectId: 'p2', projectName: 'two', error: 'HTTP 500' }]);
  });

  it('reads nothing while PA is not open', () => {
    const snapshot = vi.fn();
    renderHook(() => usePaOverview({ snapshot } as unknown as TeamsClient, [{ id: 'p1', name: 'one' }], false));
    expect(snapshot).not.toHaveBeenCalled();
  });
});
