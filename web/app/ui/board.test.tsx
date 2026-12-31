// The team board (prototype: renderBoard, laneCol, card, inboxCard, lane menu, lit lanes). Every control submits an
// engine command; nothing on the board changes state by itself.
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamBoard, type TeamBoardProps } from './board';

const team = (): Team => structuredClone(mockSnapshot.teams[0]);
const NOW = Date.parse('2026-12-06T15:30:00+01:00');

function setup(over: Partial<TeamBoardProps> = {}) {
  const props: TeamBoardProps = {
    team: team(), dispatch: vi.fn(), selectedLaneId: null, onSelectLane: vi.fn(), onOpenTask: vi.fn(),
    onNewTeam: vi.fn(), onTeamSettings: vi.fn(), now: NOW, ...over,
  };
  const r = render(<TeamBoard {...props} />);
  return { ...r, props };
}
const col = (name: string) => screen.getByRole('region', { name: `Lane ${name}` });

describe('TeamBoard header', () => {
  it('shows an interrupted premium review as needing attention and opens its reviewer', async () => {
    const t = team();
    t.inbox = [{ id:'premium-unknown', laneId:null, taskId:'task-1', kind:'premium_review', title:'Premium review',
      proposed:'', tried:'', recommendation:'', choices:[], status:'answered', answer:'model-0',
      reviewRecovery:{reviewer:'reviewer-1',projectId:'project-1'} }];
    const onOpenChat = vi.fn();
    setup({team:t,onOpenChat});
    expect(screen.getByText('Check the interrupted review')).toBeInTheDocument();
    expect(screen.getByText(/has not confirmed the review outcome/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button',{name:'Open reviewer'}));
    expect(onOpenChat).toHaveBeenCalledWith('reviewer-1','Interrupted review','project-1');
    expect(screen.queryByText('Nothing needs you.')).not.toBeInTheDocument();
  });
  it('does not open a reviewer in the wrong project when its project is unavailable', () => {
    const t = team();
    t.inbox = [{ id:'premium-unknown', laneId:null, taskId:'task-1', kind:'premium_review', title:'Premium review',
      proposed:'', tried:'', recommendation:'', choices:[], status:'answered', answer:'model-0',
      reviewRecovery:{reviewer:'reviewer-1',projectId:null} }];
    const onOpenChat = vi.fn();
    setup({team:t,onOpenChat});
    expect(screen.queryByRole('button',{name:'Open reviewer'})).not.toBeInTheDocument();
    expect(screen.getByText(/reviewer project is unavailable/)).toBeInTheDocument();
    expect(onOpenChat).not.toHaveBeenCalled();
  });
  it('shows the scope and separate choices for a premium review', async () => {
    const t = team();
    t.inbox = [{ id:'premium-1', laneId:null, taskId:'task-1', kind:'premium_review',
      title:'Use a premium model to review this task?', proposed:'Project context may be sent and charges may apply.',
      tried:'No independent Go reviewer is available.', recommendation:'Choose or continue without it.',
      choices:[{id:'model-0',label:'Approve claude-code-cli / fixture'},{id:'decline',label:'Continue without premium review'}],
      status:'pending', answer:null }];
    const { props } = setup({ team:t });
    const card = screen.getByRole('article', {name:'Use a premium model to review this task?'});
    expect(within(card).getByText(/charges may apply/)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', {name:'Continue without premium review'}));
    expect(props.dispatch).toHaveBeenLastCalledWith({kind:'answer',itemId:'premium-1',choiceId:'decline'});
  });
  it('explains when the ChatGPT limit holds a lane and links to team settings', async () => {
    const t=team();
    t.limits.dailyGptTokens=100;
    t.budget.providerUsage={providers:{'openai-codex':60,GPT:40,'claude-code-cli':500},unattributed:0};
    t.lanes[0].session!.model={provider:'GPT',id:'gpt'};
    const {props}=setup({team:t});
    expect(within(col(t.lanes[0].name)).getByText(/ChatGPT daily limit reached/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button',{name:'ChatGPT daily limit reached · Change limit'}));
    expect(props.onTeamSettings).toHaveBeenCalled();
  });
  it('names the team, its manager model, who decides and the team budget, and no slot count (spec: all lanes run at once)', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Release sprint');
    expect(screen.getByText('· manager and 4 lanes')).toBeTruthy();
    expect(screen.getByText('Manager · claude-opus')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Who decides · 6 ask you/ })).toBeTruthy();
    expect(screen.queryByText(/slots/)).toBeNull();
    expect(screen.getByText('439k / 2M team budget today')).toBeTruthy();
  });
  it('Pause all pauses the team; a paused team offers Resume all', async () => {
    const { props, rerender } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Pause all' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'pause_team' });
    const t = team(); t.state = 'paused';
    rerender(<TeamBoard {...props} team={t} />);
    await userEvent.click(screen.getByRole('button', { name: 'Resume all' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'resume_team' });
  });
  it('offers Resume all after Stop every lane and waits for stopping lanes', async () => {
    const stopped = team();
    stopped.state = 'stopped';
    stopped.lanes[0].state = 'pausing';
    const {props, rerender} = setup({team: stopped});
    expect(screen.getByRole('button', {name: 'Stopping lanes…'})).toBeDisabled();
    const ready = {...stopped, lanes: stopped.lanes.map(lane => ({...lane, state: 'stopped' as const}))};
    rerender(<TeamBoard {...props} team={ready} />);
    await userEvent.click(screen.getByRole('button', {name: 'Resume all'}));
    expect(props.dispatch).toHaveBeenLastCalledWith({kind: 'resume_team'});
  });
  it('Hand over, Team settings and New team reach their handlers', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Hand over' }));
    await userEvent.click(screen.getByRole('button', { name: 'Hand over and stop' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'handover_team' });
    await userEvent.click(screen.getByRole('button', { name: 'Team settings' }));
    expect(props.onTeamSettings).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'New team' }));
    expect(props.onNewTeam).toHaveBeenCalled();
  });
  it('Stop offers every lane and each provider, each behind a confirmation', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    const menu = screen.getByRole('menu', { name: 'Stop' });
    expect(within(menu).getByRole('menuitem', { name: /Stop openai lanes/ })).toBeTruthy();
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Stop every lane/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop every lane' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'stop_team' });
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Stop anthropic lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop anthropic lanes' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'stop_provider', provider: 'anthropic' });
  });
  it('with no team shows the empty board and New team', async () => {
    const { props } = setup({ team: null });
    expect(screen.getByRole('heading', { name: 'No team yet' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'New team' }));
    expect(props.onNewTeam).toHaveBeenCalled();
  });
});

describe('lanes', () => {
  it('makes the scrollable manager and lane columns keyboard focusable', () => {
    setup();
    expect(screen.getByRole('region', { name: 'Manager' })).toHaveAttribute('tabindex', '0');
    expect(col('Platform')).toHaveAttribute('tabindex', '0');
  });
  it('each lane shows its state word, model, environment, deadline and budget', () => {
    setup();
    const p = col('Platform');
    expect(within(p).getByText('waiting on you')).toBeTruthy();
    expect(within(p).getByText('gpt-5-codex · Git worktree')).toBeTruthy();
    expect(within(p).getByText('Due 16:00 · status line required')).toBeTruthy();
    expect(within(p).getByText('182k / 400k')).toBeTruthy();
    expect(within(p).getByText('Waiting on you: 1 item in Needs you')).toBeTruthy();
    expect(within(col('Data')).getByText('Idle. The manager gives it the next backlog item.')).toBeTruthy();
    expect(within(col('Review')).getByText('claude-opus · opposite vendor · Git worktree')).toBeTruthy();
  });
  it('a passed deadline on a lane with work shows Overdue in the team time zone', () => {
    setup({ now: Date.parse('2026-12-06T16:20:00+01:00') });
    expect(within(col('Platform')).getByText('Overdue since 16:00')).toBeTruthy();
  });
  it('a lane with no daily cap says so instead of drawing a scale', () => {
    const t = team(); t.lanes[1].budget = { ...t.lanes[1].budget, limit: 0 };
    setup({ team: t });
    expect(within(col('Data')).getByText('41k used · no separate lane cap')).toBeTruthy();
  });
  it('pause and resume submit lane commands', async () => {
    const t = team(); t.lanes[3].state = 'paused';
    const { props } = setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: 'Pause Platform' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'pause_lane', laneId: 'ln-platform' });
    await userEvent.click(screen.getByRole('button', { name: 'Resume Review' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'resume_lane', laneId: 'ln-review' });
  });
  it('offers Resume on a lane that failed before a session started', async () => {
    const t = team();
    t.lanes[0].state = 'interrupted'; t.lanes[0].taskId = null; t.lanes[0].session = null; t.lanes[0].mailSlot = null;
    const { props } = setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: `Resume ${t.lanes[0].name}` }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'resume_lane', laneId: t.lanes[0].id });
  });
  it('the name and the settings button select the lane for the lane panel', async () => {
    const { props } = setup({ selectedLaneId: 'ln-data' });
    expect(col('Data').getAttribute('data-selected')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Platform settings' }));
    expect(props.onSelectLane).toHaveBeenLastCalledWith('ln-platform');
  });
  it('cards open their task; a waiting task reads Needs you', async () => {
    const { props } = setup();
    const card = within(col('Frontend')).getByRole('button', { name: /^Calendar export/ });
    expect(card.textContent).toContain('Needs you');
    await userEvent.click(card);
    expect(props.onOpenTask).toHaveBeenLastCalledWith('cal');
  });
  it('dragging a card onto another lane moves the task', () => {
    const { props } = setup();
    const card = within(col('Platform')).getByText('Write restore tests').closest('[draggable="true"]')!;
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: '' };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(col('Data'), { dataTransfer });
    expect(col('Data').getAttribute('data-drop')).toBe('true');
    fireEvent.drop(col('Data'), { dataTransfer });
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'move_task', taskId: 'tests', laneId: 'ln-data' });
  });
  it('the card menu moves a task to a lane or back to the backlog', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Move Write restore tests' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Data' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'move_task', taskId: 'tests', laneId: 'ln-data' });
    await userEvent.click(screen.getByRole('button', { name: 'Move Write restore tests' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Backlog' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'move_task', taskId: 'tests', laneId: null });
  });
  it('the lane menu: message, hand over, stop now after confirmation; remove only when quiet', async () => {
    const onMessageLane = vi.fn();
    const { props } = setup({ onMessageLane });
    await userEvent.click(screen.getByRole('button', { name: 'Platform menu' }));
    expect(screen.getByRole('menuitem', { name: /Remove lane/ }).getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(screen.getByRole('menuitem', { name: /Hand over and stop/ }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'handover_lane', laneId: 'ln-platform' });
    await userEvent.click(screen.getByRole('button', { name: 'Platform menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Stop now/ }));
    expect(screen.getByRole('heading', { name: 'Stop Platform now?' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Stop now' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'stop_lane', laneId: 'ln-platform' });
    await userEvent.click(screen.getByRole('button', { name: 'Data menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Remove lane/ }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'remove_lane', laneId: 'ln-data' });
    await userEvent.click(screen.getByRole('button', { name: 'Data menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Message Data/ }));
    expect(onMessageLane).toHaveBeenLastCalledWith('ln-data');
  });
  it('Add lane submits add_lane with a unique name and the team’s own values', async () => {
    const { props } = setup();
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Add a lane' })).getByRole('button', { name: 'Add lane' }));
    const cmd = (props.dispatch as ReturnType<typeof vi.fn>).mock.lastCall![0];
    expect(cmd.kind).toBe('add_lane');
    expect(cmd.spec.name).toBe('Lane 1');
    expect(cmd.spec.dailyTokens).toBe(0);
  });
});

describe('lit lanes (prototype D1/D2)', () => {
  function Live({ initial }: { initial: Team }) {
    const [t, setT] = useState(initial);
    return (
      <>
        <button type="button" onClick={() => setT((x) => ({ ...x, lanes: x.lanes.map((l) => (l.id === 'ln-data' ? { ...l, state: 'paused' } : l)) }))}>change</button>
        <button type="button" onClick={() => setT((x) => ({ ...x, revision: x.revision + 1 }))}>redraw</button>
        <TeamBoard team={t} dispatch={vi.fn()} selectedLaneId={null} onSelectLane={vi.fn()} onOpenTask={vi.fn()} onNewTeam={vi.fn()} onTeamSettings={vi.fn()} now={NOW} />
      </>
    );
  }
  it('a lane that changed state is lit until you point at it, and stays unlit after', async () => {
    render(<Live initial={team()} />);
    expect(col('Data').getAttribute('data-lit')).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: 'change' }));
    expect(col('Data').getAttribute('data-lit')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'redraw' }));
    expect(col('Data').getAttribute('data-lit')).toBe('true');
    fireEvent.mouseOver(col('Data'));
    expect(col('Data').getAttribute('data-lit')).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: 'redraw' }));
    expect(col('Data').getAttribute('data-lit')).toBe('false');
  });
});

describe('manager column', () => {
  it('lists Needs you with who asks, the rule, what was tried, the recommendation and the exact choices', async () => {
    const { props } = setup();
    const mgr = screen.getByRole('region', { name: 'Manager' });
    expect(within(mgr).getByText('working')).toBeTruthy();
    expect(within(mgr).getByText('claude-opus · reads Jira')).toBeTruthy();
    const items = within(mgr).getAllByRole('article');
    expect(items).toHaveLength(2);
    const npm = items[0];
    expect(within(npm).getByText('Frontend')).toBeTruthy();
    expect(within(npm).getByText('rule: Ask me')).toBeTruthy();
    expect(within(npm).getByText('npm install ics@3.8 (one dependency, no install scripts)')).toBeTruthy();
    expect(within(npm).getByText('What was tried')).toBeTruthy();
    expect(within(npm).getByText('Manager recommends: Allow once. Small, well-known package.')).toBeTruthy();
    await userEvent.click(within(npm).getByRole('button', { name: 'Deny' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'answer', itemId: 'ib-npm', choiceId: 'deny' });
  });
  it('a live write asks for one more confirmation that shows the exact action', async () => {
    const t = team();
    t.inbox = [{ ...t.inbox[0], id: 'ib-live', kind: 'live', title: 'Write to dev?', proposed: 'update 3 documents in sessions',
      choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'No' }] }];
    const { props } = setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(props.dispatch).not.toHaveBeenCalled();
    const sheet = screen.getByRole('dialog', { name: 'Allow once?' });
    expect(within(sheet).getByText('update 3 documents in sessions')).toBeTruthy();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Allow once' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'answer', itemId: 'ib-live', choiceId: 'allow' });
  });
  it('answered items show what was decided; with nothing open it says so', () => {
    const t = team();
    t.inbox = t.inbox.map((i) => ({ ...i, status: 'answered' as const, answer: 'allow' }));
    setup({ team: t });
    const mgr = screen.getByRole('region', { name: 'Manager' });
    expect(within(mgr).getByText('Nothing needs you.')).toBeTruthy();
    expect(within(mgr).getAllByText('Answered: Allow once').length + within(mgr).getAllByText('Answered: Allow').length).toBe(2);
  });
  it('a plan to approve is a card in the team channel with the proposed tasks per lane, and approves that plan revision', async () => {
    const t = team();
    t.state = 'awaiting_approval';
    t.plan = { revision: 3, text: 'Platform takes the docs.', approved: false,
      proposedTasks: [{ id: 'docs', title: 'Install guide for Fedora', sourceRef: null, laneId: 'ln-platform', state: 'backlog', checkpoint: null }] };
    const { props } = setup({ team: t });
    const mgr = screen.getByRole('region', { name: 'Manager' });
    expect(within(mgr).getByText('waiting on you')).toBeTruthy();
    expect(within(mgr).queryByRole('article', { name: 'Approve the plan?' })).toBeNull();
    expect(within(mgr).getByText('The plan to approve is in the team channel.')).toBeTruthy();
    const plan = within(screen.getByRole('region', { name: 'Team channel' })).getByRole('article', { name: 'Approve the plan?' });
    expect(within(plan).getByText('Platform takes the docs.')).toBeTruthy();
    expect(within(plan).getByRole('listitem').textContent).toBe('Platform: Install guide for Fedora');
    await userEvent.click(within(plan).getByRole('button', { name: 'Approve plan' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'approve_plan', planRevision: 3 });
  });
  it('opens the manager\'s or a lane\'s own chat from its name (spec: click the manager or any lane to open its chat)', async () => {
    const onOpenChat = vi.fn();
    const t = team();
    setup({ team: t, onOpenChat });
    await userEvent.click(within(screen.getByRole('region', { name: 'Manager' })).getByRole('button', { name: 'Manager' }));
    expect(onOpenChat).toHaveBeenLastCalledWith(t.manager!.id, `${t.name} · Manager`, t.projectId);
    const withSession = t.lanes.find((l) => l.session)!;
    withSession.session = { ...withSession.session!, projectId: 'lane-project' };
    await userEvent.click(within(col(withSession.name)).getByRole('button', { name: withSession.name }));
    expect(onOpenChat).toHaveBeenLastCalledWith(withSession.session!.id, `${t.name} · ${withSession.name}`, 'lane-project');
  });
  it('a lane with no session yet opens its settings from its name instead', async () => {
    const t = team();
    const lane = t.lanes[0];
    lane.session = null;
    const { props } = setup({ team: t, onOpenChat: vi.fn() });
    await userEvent.click(within(col(lane.name)).getByRole('button', { name: lane.name }));
    expect(props.onSelectLane).toHaveBeenLastCalledWith(lane.id);
  });
  it('backlog items are assigned from a menu listing the lanes, as in the prototype', async () => {
    const { props } = setup();
    expect(screen.queryByRole('combobox', { name: /Assign/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Assign Install guide for Fedora' }));
    const menu = screen.getByRole('menu', { name: 'Assign Install guide for Fedora' });
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(team().lanes.map((l) => l.name));
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Data' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'move_task', taskId: 'docs', laneId: 'ln-data' });
  });
  it('standing jobs are listed by name', () => {
    setup();
    expect(screen.getByText('Check every lane each hour')).toBeTruthy();
    expect(screen.getByText('Write a handover before a stop or compaction')).toBeTruthy();
  });
});

describe('menus are popovers anchored to their button (prototype), not centred sheets', () => {
  it('places the menu under the button that opened it, without dimming the board, and returns focus on Escape', async () => {
    setup();
    const button = screen.getByRole('button', { name: 'Stop' });
    button.getBoundingClientRect = () => ({ top: 100, bottom: 130, left: 400, right: 470, width: 70, height: 30, x: 400, y: 100, toJSON: () => ({}) });
    await userEvent.click(button);
    const menu = screen.getByRole('menu', { name: 'Stop' });
    const pop = menu.closest('[data-anchored]') as HTMLElement;
    expect(pop).toBeTruthy();
    expect(pop.style.position).toBe('fixed');
    expect(pop.style.top).toBe('134px');
    expect(pop.style.left).toBe('400px');
    expect(menu.closest('.c-scrim')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Stop' })).toBeNull();
    expect(button).toHaveFocus();
  });
});

describe('the lane permissions tag on an inbox card', () => {
  it('carries its full text as a hint, so it can be cut short inside the card', () => {
    setup({ pendingEdits: mockSnapshot.pendingEdits ?? [] });
    const tag = screen.getAllByText(/^lane permissions:/)[0];
    expect(tag).toHaveAttribute('data-tip', tag.textContent ?? '');
  });
  it('names the lane’s mode short and in the chat vocabulary, so it fits the card (frame 112)', () => {
    setup({ pendingEdits: mockSnapshot.pendingEdits ?? [] });
    const tag = screen.getAllByText(/^lane permissions:/)[0];
    expect(tag.textContent).toMatch(/^lane permissions: (Full auto|Edit auto|Plan|Ask before edits)$/);
  });
});

describe('an edit waiting on the board', () => {
  it.each([['git_stage', 'Stage files with Git?'], ['git_commit', 'Create a Git commit?']])('shows %s as a one-time Git action', async (tool, title) => {
    const onAnswerEdit = vi.fn();
    const edit = { ...mockSnapshot.pendingEdits![0], tool, path: '.', patch: 'files: src/main.rs' };
    setup({ pendingEdits: [edit], onAnswerEdit });
    const card = screen.getByRole('article', { name: title });
    expect(within(card).getByText('files: src/main.rs')).toBeInTheDocument();
    expect(within(card).queryByText('Allow all edits')).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Allow once' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Reject' }));
    expect(onAnswerEdit.mock.calls).toEqual([[edit.id, 'Allowed'], [edit.id, 'Rejected']]);
  });
  // A lane asking to edit is answered on the card itself, with the same answers the chat card sends (C11, 6 Dec: a card
  // that only said "Answer in the task" let the approval expire and the lane's work died).
  it('offers Allow, Allow for the whole lane (named) and Reject, each sent for that edit', async () => {
    const onAnswerEdit = vi.fn();
    setup({ pendingEdits: mockSnapshot.pendingEdits ?? [], onAnswerEdit });
    const card = screen.getByRole('article', { name: 'Apply edit to crates/desktop/src/session.rs' });
    await userEvent.click(within(card).getByRole('button', { name: 'Allow' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Allow, and let Platform edit without asking' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Reject' }));
    expect(onAnswerEdit.mock.calls).toEqual([
      ['ed-restore', 'Allowed'], ['ed-restore', 'Allowed, and this lane edits without asking'], ['ed-restore', 'Rejected'],
    ]);
  });

  it('keeps a way to open the task and see the change', async () => {
    const onOpenTask = vi.fn();
    setup({ pendingEdits: mockSnapshot.pendingEdits ?? [], onAnswerEdit: vi.fn(), onOpenTask });
    const card = screen.getByRole('article', { name: 'Apply edit to crates/desktop/src/session.rs' });
    await userEvent.click(within(card).getByRole('button', { name: 'Open the task' }));
    expect(onOpenTask).toHaveBeenCalledWith('restore');
  });
});

describe('a stopped lane says what it handed over (audit #8)', () => {
  // Audit (4a4824d) #8: "Show a link to the actual handover entry, or explain that the idle lane stopped without
  // producing one. Assert the entry exists before claiming delivery."
  const stoppedLane = (handover: string | null) => {
    const t = team();
    const lane = t.lanes.find((l) => l.id === 'ln-frontend')!;
    lane.state = 'stopped'; lane.taskId = null; lane.handover = handover;
    t.tasks = t.tasks.filter((x) => x.laneId !== lane.id);
    t.inbox = t.inbox.filter((i) => i.laneId !== lane.id);
    return t;
  };

  it('shows the handover the lane wrote', () => {
    setup({ team: stoppedLane('Calendar export done; ics tests open; next: wire the button.') });
    const lane = screen.getByRole('region', { name: 'Lane Frontend' });
    expect(lane).toHaveTextContent('Calendar export done; ics tests open; next: wire the button.');
    expect(lane).not.toHaveTextContent(/in the channel/);
  });

  it('says plainly why there is no handover when there is none', () => {
    setup({ team: stoppedLane(null) });
    const lane = screen.getByRole('region', { name: 'Lane Frontend' });
    expect(lane).toHaveTextContent('Stopped. It had nothing in progress to hand over.');
    expect(lane).not.toHaveTextContent(/handover is in the channel/);
  });
});

describe('the Manager column while the plan is parked', () => {
  // MGR 7 Dec: the board and the channel agree; the chip says what the Planning stopped banner says.
  it('reads stopped · no plan while the engine has the plan parked', () => {
    const t = team(); t.state = 'planning'; t.plan = null; t.planningStopped = true;
    setup({ team: t });
    const manager = screen.getByRole('region', { name: 'Manager' });
    expect(manager).toHaveTextContent('stopped · no plan');
    expect(manager).not.toHaveTextContent(/^planning/);
  });
});

it('requests a fresh edit approval from the Board without moving the stopped Build task', async () => {
  const t = team();
  t.inbox = [];
  t.tasks = [{
    ...t.tasks[0], id: 'build', title: 'Create elroy.html', laneId: 'ln-platform', state: 'blocked',
    progress: 'Edit approval expired for elroy.html.',
    checkpoint: { entryId: 'expired-turn', commit: null, cwd: '/work/build' },
    editApproval: { reason: 'expired', path: 'elroy.html' },
  }];
  const { props } = setup({ team: t });
  const manager = within(screen.getByRole('region', { name: 'Manager' }));
  expect(manager.getByText('Edit approval expired for elroy.html.')).toBeInTheDocument();
  await userEvent.click(manager.getByRole('button', { name: 'Request fresh edit approval' }));
  expect(props.dispatch).toHaveBeenCalledExactlyOnceWith({
    kind: 'retry_task', taskId: 'build', checkpointEntryId: 'expired-turn',
  });
});

it('shows a script approval as a one-time script decision, not a file edit', async () => {
  const original = mockSnapshot.pendingEdits![0];
  const onAnswerEdit = vi.fn();
  setup({ pendingEdits: [{ ...original, tool: 'script_run', path: '.', input: { name: 'jira', arguments: ['search'] }, patch: 'Executable: /usr/bin/jira\nArguments: search' } as typeof original], onAnswerEdit });
  const card = screen.getByRole('article', { name: 'Run script jira?' });
  expect(within(card).getByText(/Executable: \/usr\/bin\/jira/)).toBeInTheDocument();
  expect(within(card).queryByRole('button', { name: /allow all edits/i })).not.toBeInTheDocument();
  await userEvent.click(within(card).getByRole('button', { name: 'Allow once' }));
  expect(onAnswerEdit).toHaveBeenCalledWith(original.id, 'Allowed');
});
