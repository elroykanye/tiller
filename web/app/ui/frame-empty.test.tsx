// An open project with no tasks opens on the chats home (spec row 1), never a blank main pane.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

describe('an open project with no tasks', () => {
  it('shows the chats home with its composer and says there are no chats yet', () => {
    render(<CalmFrame workspace={{ ...sampleWorkspace, sample: false, tasks: [] }} />);
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { name: 'What do you want to do?' })).toBeInTheDocument();
    expect(within(main).getByRole('textbox', { name: 'Start a chat' })).toBeEnabled();
    expect(within(main).getByRole('region', { name: 'Recent chats' })).toHaveTextContent('No chats yet.');
  });
});
