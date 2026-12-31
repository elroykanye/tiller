// UI sweep c5363ff, Board (ISSUES.md B1 to B19): the board asks before it adds a lane or hands every lane over, says
// truthfully why a stopped lane has no handover, keeps answered asks out of Needs you, prints whole numbers readably,
// names providers as people know them, and marks the destructive lane action.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamBoard, type TeamBoardProps } from './board';
import { laneModelText, readableNumbers, providerName } from './team-model';

const team = (): Team => structuredClone(mockSnapshot.teams[0]);
const NOW = Date.parse('2026-12-06T15:30:00+01:00');

function setup(over: Partial<TeamBoardProps> = {}) {
  const props: TeamBoardProps = {
    team: team(), dispatch: vi.fn(), selectedLaneId: null, onSelectLane: vi.fn(), onOpenTask: vi.fn(),
    onNewTeam: vi.fn(), onTeamSettings: vi.fn(), now: NOW, ...over,
  };
  render(<TeamBoard {...props} />);
  return props;
}

describe('B1 Add lane asks for a name first', () => {
  it.each([[false, 'project', 'in this project folder'], [true, 'worktree', 'in its own worktree']] as const)(
    'uses the verified project capability when adding a lane', async (available, environment, description) => {
      const props = setup({ worktreeAvailable: available });
      await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
      const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
      expect(sheet).toHaveTextContent(description);
      await userEvent.click(within(sheet).getByRole('button', { name: 'Add lane' }));
      expect(props.dispatch).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'add_lane', spec: expect.objectContaining({ environment }),
      }));
    });
  it('opens a sheet with the next free name and adds nothing until you confirm', async () => {
    const props = setup();
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    expect(props.dispatch).not.toHaveBeenCalled();
    const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    const name = within(sheet).getByRole('textbox', { name: 'Lane name' }) as HTMLInputElement;
    expect(name.value).toBe('Lane 1');
    await userEvent.clear(name);
    await userEvent.type(name, 'Docs');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add lane' }));
    const cmd = (props.dispatch as ReturnType<typeof vi.fn>).mock.lastCall![0];
    expect(cmd.kind).toBe('add_lane');
    expect(cmd.spec.name).toBe('Docs');
  });
  it('Cancel adds nothing', async () => {
    const props = setup();
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[1]);
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Add a lane' })).getByRole('button', { name: 'Cancel' }));
    expect(props.dispatch).not.toHaveBeenCalled();
  });
  it('keeps the name and shows an error when adding the lane fails', async () => {
    const dispatch = vi.fn().mockRejectedValueOnce(new Error('The team changed. Try again.')).mockResolvedValueOnce(undefined);
    setup({ dispatch });
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    const name = within(sheet).getByRole('textbox', { name: 'Lane name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'New helper');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add lane' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('The team changed. Try again.');
    expect(name).toHaveValue('New helper');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add lane' }));
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: 'Add a lane' })).not.toBeInTheDocument();
  });
  it('does not submit twice while adding a lane', async () => {
    let finish!: () => void;
    const dispatch = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    setup({ dispatch });
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Add lane' }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(within(sheet).getByRole('button', { name: 'Adding…' })).toBeDisabled();
    finish();
  });
  it('keeps an in-flight add from closing or duplicating a reopened form', async () => {
    let finish!: () => void;
    const dispatch = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    setup({ dispatch });
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    let sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add lane' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    expect(within(sheet).getByRole('button', { name: 'Adding…' })).toBeDisabled();
    finish();
    await import('./test-render').then(({ waitFor }) => waitFor(() => expect(within(sheet).getByRole('button', { name: 'Add lane' })).toBeEnabled()));
    expect(screen.getByRole('dialog', { name: 'Add a lane' })).toBeInTheDocument();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it('refuses an empty or taken name', async () => {
    setup();
    await userEvent.click(screen.getAllByRole('button', { name: 'Add lane' })[0]);
    const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
    const name = within(sheet).getByRole('textbox', { name: 'Lane name' });
    await userEvent.clear(name);
    expect(within(sheet).getByRole('button', { name: 'Add lane' })).toBeDisabled();
    await userEvent.type(name, 'Data');
    expect(within(sheet).getByRole('button', { name: 'Add lane' })).toBeDisabled();
    expect(within(sheet).getByText('A lane is already called Data.')).toBeTruthy();
  });
});

describe('B2 Hand over asks first and says what it will do', () => {
  it('confirms, naming the lanes that have work to hand over, and only then hands over', async () => {
    const t = team();
    const props = setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: 'Hand over' }));
    expect(props.dispatch).not.toHaveBeenCalled();
    const working = t.lanes.filter((l) => l.taskId).length;
    const sheet = screen.getByRole('dialog', { name: `Hand over and stop every lane in ${t.name}?` });
    expect(sheet).toHaveTextContent(`${working} lane${working === 1 ? '' : 's'} with work`);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Hand over and stop' }));
    expect(props.dispatch).toHaveBeenLastCalledWith({ kind: 'handover_team' });
  });
  it('a lane stopped with nothing in progress says it had nothing to hand over', () => {
    const t = team();
    const lane = t.lanes[0];
    lane.state = 'stopped'; lane.taskId = null; lane.handover = null;
    t.tasks = t.tasks.filter((x) => x.laneId !== lane.id);
    t.inbox = t.inbox.filter((i) => i.laneId !== lane.id);
    setup({ team: t });
    const col = screen.getByRole('region', { name: `Lane ${lane.name}` });
    expect(col).toHaveTextContent('Stopped. It had nothing in progress to hand over.');
    expect(col).not.toHaveTextContent('wrote no handover');
  });
  it('a lane stopped mid-task keeps its stopped card and does not claim it had nothing in progress', () => {
    const t = team();
    const lane = t.lanes.find((l) => l.taskId)!;
    lane.state = 'stopped'; lane.handover = null;
    t.tasks = t.tasks.map((x) => (x.laneId === lane.id ? { ...x, state: 'stopped' as const } : x));
    setup({ team: t });
    const col = screen.getByRole('region', { name: `Lane ${lane.name}` });
    expect(within(col).getAllByText('Stopped').length).toBeGreaterThan(0);
    expect(col).not.toHaveTextContent('nothing in progress');
  });
});

describe('B4 answered asks are not under Needs you', () => {
  it('folds them into a closed Answered list below, and the visible Needs you list is empty', () => {
    const t = team();
    t.inbox = t.inbox.map((i) => ({ ...i, status: 'answered' as const, answer: i.choices[0].id }));
    setup({ team: t });
    const mgr = screen.getByRole('region', { name: 'Manager' });
    expect(within(mgr).getByText('Nothing needs you.')).toBeTruthy();
    const folded = within(mgr).getByText('Answered (2)').closest('details')!;
    expect(folded.open).toBe(false);
    for (const a of within(mgr).getAllByRole('article', { hidden: true })) expect(folded.contains(a)).toBe(true);
  });
});

describe('B5 whole numbers read with separators', () => {
  it('formats long numbers inside ask text and the answered line', () => {
    expect(readableNumbers('Used 511448 of 500000 tokens.')).toBe('Used 511,448 of 500,000 tokens.');
    expect(readableNumbers('Raise limit to 625000 and resume')).toBe('Raise limit to 625,000 and resume');
    expect(readableNumbers('PR 1234 at 16:00 on 2026-12-14')).toBe('PR 1234 at 16:00 on 2026-12-14');
  });
  it('the board shows them formatted', () => {
    const t = team();
    t.inbox = [{ ...t.inbox[0], kind: 'budget', title: 'Team token budget reached', proposed: 'Used 511448 of 500000 tokens.',
      status: 'answered', choices: [{ id: 'r', label: 'Raise limit to 625000 and resume' }], answer: 'r' }];
    setup({ team: t });
    const mgr = screen.getByRole('region', { name: 'Manager' });
    expect(within(mgr).getByText('Used 511,448 of 500,000 tokens.')).toBeTruthy();
    expect(within(mgr).getByText('Answered: Raise limit to 625,000 and resume')).toBeTruthy();
  });
});

describe('B7 and B17 model and provider names', () => {
  it('a lane shows the model it runs on, and an opposite-vendor lane says which one it got', () => {
    const l = team().lanes[0];
    expect(laneModelText({ ...l, model: { provider: 'openai-codex', id: 'gpt-5-codex' }, session: null })).toBe('gpt-5-codex');
    expect(laneModelText({ ...l, model: { provider: 'openai-codex', id: 'gpt-5-codex' },
      session: { id: 's', cwd: '/', status: 'idle', entryId: null, lastError: null, model: { provider: 'openai-codex', id: 'gpt-5.6-luna' } } })).toBe('gpt-5.6-luna');
    expect(laneModelText({ ...l, model: { strategy: 'opposite_vendor' }, session: null })).toBe('Opposite vendor');
    expect(laneModelText({ ...l, model: { strategy: 'opposite_vendor' },
      session: { id: 's', cwd: '/', status: 'idle', entryId: null, lastError: null, model: { provider: 'claude-code-cli', id: 'fable' } } })).toBe('fable · opposite vendor');
  });
  it('names Pi providers as ChatGPT and Claude, and keeps unknown ids', () => {
    expect(providerName('openai-codex')).toBe('ChatGPT');
    expect(providerName('claude-code-cli')).toBe('Claude');
    expect(providerName('mistral')).toBe('mistral');
  });
  it('the Stop menu uses those names', async () => {
    const t = team();
    t.lanes[0].model = { provider: 'openai-codex', id: 'gpt-5-codex' };
    setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(within(screen.getByRole('menu', { name: 'Stop' })).getByRole('menuitem', { name: /Stop ChatGPT lanes/ })).toBeTruthy();
  });
});

describe('B11 the lane menu marks Remove lane as destructive', () => {
  it('draws Remove lane in the danger style', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Data menu' }));
    expect(screen.getByRole('menuitem', { name: /Remove lane/ }).getAttribute('data-danger')).toBe('true');
    expect(screen.getByRole('menuitem', { name: /Lane settings/ }).getAttribute('data-danger')).toBeNull();
  });
});

describe('B8 and B9 headers and the key', () => {
  it('the Manager column starts with its name, like the lanes, and gives its state on the row below', () => {
    setup();
    const mgr = screen.getByRole('region', { name: 'Manager' });
    const head = mgr.querySelector('.c-lh')!;
    expect(head.textContent).toBe('Manager');
    expect(within(mgr.querySelector('.c-lmeta') as HTMLElement).getByText('working')).toBeTruthy();
  });
  it('the key is labelled as a key, its icons are not buttons, and it closes with a labelled button at its end', async () => {
    const onDismissHint = vi.fn();
    setup({ onDismissHint });
    const key = screen.getByRole('note', { name: 'Key' });
    expect(within(key).queryAllByRole('button').map((b) => b.textContent)).toEqual(['Hide key']);
    expect(key.lastElementChild?.textContent).toBe('Hide key');
    expect(within(key).getByLabelText('Lane buttons: pause, settings, more')).toHaveTextContent(/Lane buttons:\s*pause\s*settings\s*more/);
    await userEvent.click(within(key).getByRole('button', { name: 'Hide key' }));
    expect(onDismissHint).toHaveBeenCalled();
  });
});
