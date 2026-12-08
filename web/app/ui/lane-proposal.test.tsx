// "Manager, plan the sprint" (TILLER-SPEC amendment (b), 8 Dec): the Manager answers a short line with one mapping card in
// the team channel. Lanes are rows (name, what it covers, repo, model) with their tickets under them, tickets it could not
// place are a group apart with the reason, and nothing is created until you click. Fixture: lane-proposal-fixture.ts.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamChannel } from './channel';
import { request } from '../../lib/runner';
import { proposalLetter } from './lane-proposal-fixture';

vi.mock('../../lib/runner', () => ({ request: vi.fn(() => Promise.resolve({})) }));
const posted = () => vi.mocked(request).mock.calls.filter((c) => c[1] !== undefined);

const team = (status: 'pending' | 'created' | 'changed' = 'pending'): Team => {
  const t = structuredClone(mockSnapshot.teams[0]);
  t.channel = [proposalLetter(t.manager?.id ?? 'manager', status)];
  return t;
};
const card = () => screen.getByRole('article', { name: 'Proposed lanes' });

beforeEach(() => { vi.mocked(request).mockClear(); });

describe('the Manager’s lane proposal', () => {
  it('shows each lane as a row with what it covers, its repo and model, and its tickets under it', () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    const lanes = within(card()).getAllByRole('group', { name: /^Lane / });
    expect(lanes).toHaveLength(2);
    expect(lanes[0]).toHaveAccessibleName('Lane Web');
    expect(lanes[0]).toHaveTextContent('Admin screens and the marketing table');
    expect(lanes[0]).toHaveTextContent('admin-frontend');
    expect(lanes[0]).toHaveTextContent('openai-codex/gpt-5.5');
    const tickets = within(lanes[0]).getAllByRole('listitem');
    expect(tickets.map((t) => t.textContent)).toEqual(['SD-9001Fixture: table empty state', 'SD-9002Fixture: channel subtotal']);
  });

  it('lists the tickets it did not place apart, each with its reason', () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    const apart = within(card()).getByRole('group', { name: 'Not placed' });
    expect(apart).toHaveTextContent('SD-9004');
    expect(apart).toHaveTextContent('Needs the product owner, not a lane.');
  });

  it('creates nothing until you click, then sends the lanes as shown', async () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    expect(posted()).toHaveLength(0);
    await userEvent.click(within(card()).getByRole('button', { name: 'Create these lanes' }));
    expect(posted()).toHaveLength(1);
    const [path, body] = posted()[0];
    expect(path).toBe(`teams/${encodeURIComponent(team().id)}/lane-proposals/lp-1`);
    expect(body).toEqual({ action: 'create', lanes: proposalLetter('m').lanes });
  });

  it('sends your edits and removals with Create', async () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    const web = within(card()).getByRole('group', { name: 'Lane Web' });
    await userEvent.click(within(web).getByRole('button', { name: 'Edit Web' }));
    const model = within(web).getByRole('textbox', { name: 'Model' });
    fireEvent.change(model, { target: { value: 'openai-codex/gpt-5.5-mini' } });
    fireEvent.change(within(web).getByRole('textbox', { name: 'Name' }), { target: { value: 'Frontend' } });
    await userEvent.click(within(card()).getByRole('button', { name: 'Done editing Frontend' }));
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove API' }));
    expect(within(card()).queryByRole('group', { name: 'Lane API' })).toBeNull();
    await userEvent.click(within(card()).getByRole('button', { name: 'Create these lanes' }));
    const [, body] = posted()[0];
    expect(body).toEqual({ action: 'create', lanes: [{ ...proposalLetter('m').lanes![0], name: 'Frontend', model: 'openai-codex/gpt-5.5-mini' }] });
  });

  it('cannot create with every lane removed', async () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove Web' }));
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove API' }));
    expect(within(card()).getByRole('button', { name: 'Create these lanes' })).toBeDisabled();
  });

  it('sends your words back to the Manager with Change the plan', async () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Change the plan' }));
    fireEvent.change(within(card()).getByRole('textbox', { name: 'What should change?' }), { target: { value: 'Put SD-9004 on the API lane.' } });
    await userEvent.click(within(card()).getByRole('button', { name: 'Send to the Manager' }));
    const [path, body] = posted()[0];
    expect(path).toBe(`teams/${encodeURIComponent(team().id)}/lane-proposals/lp-1`);
    expect(body).toEqual({ action: 'change', text: 'Put SD-9004 on the API lane.' });
  });

  it('says why when the engine refuses, and keeps the card', async () => {
    vi.mocked(request).mockImplementationOnce(() => Promise.reject(new Error('The proposal is no longer pending.')));
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Create these lanes' }));
    expect(await within(card()).findByRole('alert')).toHaveTextContent('The proposal is no longer pending.');
    expect(within(card()).getByRole('button', { name: 'Create these lanes' })).toBeEnabled();
  });

  it('offers no actions once the lanes were created or the plan sent back', () => {
    const view = render(<TeamChannel team={team('created')} dispatch={vi.fn()} />);
    expect(card()).toHaveTextContent('Lanes created');
    expect(within(card()).queryByRole('button', { name: 'Create these lanes' })).toBeNull();
    view.rerender(<TeamChannel team={team('changed')} dispatch={vi.fn()} />);
    expect(card()).toHaveTextContent('Sent back to the Manager');
    expect(within(card()).queryByRole('button', { name: 'Change the plan' })).toBeNull();
  });
});
