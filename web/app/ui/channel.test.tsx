// The team channel (prototype: drawChan, chanSend). Letters come from team.channel; sending submits a message command.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamChannel } from './channel';

const team = (): Team => structuredClone(mockSnapshot.teams[0]);

describe('TeamChannel', () => {
  it('shows each letter with its time in the team time zone, its author and its addressee', () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} />);
    const msgs = screen.getAllByRole('listitem');
    expect(msgs).toHaveLength(2);
    // 15:00+01:00 is 15:00 in Africa/Lagos (UTC+1)
    expect(within(msgs[0]).getByText('15:00')).toBeTruthy();
    expect(within(msgs[0]).getByText('Platform')).toBeTruthy();
    expect(within(msgs[1]).getByText('Tiller')).toBeTruthy();
    expect(within(msgs[1]).getByText('→ Frontend')).toBeTruthy();
    expect(screen.getByText('Team channel')).toBeTruthy();
  });

  it('Enter sends to the team; @Lane sends to that lane only; the field clears', async () => {
    const dispatch = vi.fn();
    render(<TeamChannel team={team()} dispatch={dispatch} />);
    const input = screen.getByRole('textbox', { name: 'Message the team' });
    await userEvent.type(input, 'status please{Enter}');
    expect(dispatch).toHaveBeenLastCalledWith({ kind: 'message', to: 'team', text: 'status please' });
    expect((input as HTMLInputElement).value).toBe('');
    await userEvent.type(input, '@Platform run the tests');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(dispatch).toHaveBeenLastCalledWith({ kind: 'message', to: 'ln-platform', text: 'run the tests' });
  });

  it('suggests @ with the team\'s own first lane, and only the manager when there are no lanes', () => {
    const named = team();
    named.lanes[0].name = 'Builder';
    const { unmount } = render(<TeamChannel team={named} dispatch={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Message the team' })).toHaveAttribute('placeholder', 'Message the manager, or start with @Builder to message a lane directly');
    unmount();
    render(<TeamChannel team={{ ...team(), lanes: [] }} dispatch={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Message the team' })).toHaveAttribute('placeholder', 'Message the manager');
  });

  it('an unknown @name is refused on screen and nothing is sent', async () => {
    const dispatch = vi.fn();
    render(<TeamChannel team={team()} dispatch={dispatch} />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Message the team' }), '@Nobody hi{Enter}');
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('There is no lane called “Nobody”. Lanes: Platform, Data, Frontend, Review.');
  });

  it('an empty message sends nothing; the channel can be hidden and shown', async () => {
    const dispatch = vi.fn();
    render(<TeamChannel team={team()} dispatch={dispatch} />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Message the team' }), '   {Enter}');
    expect(dispatch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Hide the channel' }));
    expect(screen.queryByRole('textbox', { name: 'Message the team' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the channel' }));
    expect(screen.getByRole('textbox', { name: 'Message the team' })).toBeTruthy();
  });

  it('a prefill from a lane menu puts @Lane in the field and focuses it', () => {
    render(<TeamChannel team={team()} dispatch={vi.fn()} prefill={{ text: '@Data ', nonce: 1 }} />);
    const input = screen.getByRole('textbox', { name: 'Message the team' }) as HTMLInputElement;
    expect(input.value).toBe('@Data ');
    expect(document.activeElement).toBe(input);
  });

  // Audit (4a4824d) #9: the channel cleared its draft on dispatch, so a rejected message was lost.
  it('keeps the draft and shows the reason when the message is rejected', async () => {
    const dispatch = vi.fn().mockRejectedValue(new Error('Team changed; reload and retry'));
    render(<TeamChannel team={team()} dispatch={dispatch} />);
    const input = screen.getByRole('textbox', { name: 'Message the team' });
    await userEvent.type(input, 'status please{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Team changed');
    expect((input as HTMLInputElement).value).toBe('status please');
  });
});
