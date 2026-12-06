// The Conversation tab of the Calm frame shows the selected task's chat; a task without one keeps its note, and answers
// stay with their task when you switch away and back.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { sampleConversations } from './sample-chat';

const task = (title: RegExp) => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: title });

describe('the Conversation tab', () => {
  it('shows the task conversation with its waiting edit, and the note for a task without one', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
    await user.click(task(/Fix session restore/));
    const feed = screen.getByRole('log', { name: 'Conversation' });
    expect(within(feed).getByRole('group', { name: /Edit crates\/desktop\/src\/session.rs/ })).toHaveAttribute('data-asking', 'true');
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    await user.click(task(/Bundle PNG icon/));
    expect(screen.queryByRole('log', { name: 'Conversation' })).not.toBeInTheDocument();
  });

  it('keeps an answer and a sent message with the task across a switch', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
    await user.click(task(/Fix session restore/));
    await user.click(screen.getByRole('button', { name: 'Allow ↵' }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'then the tests{Alt>}{Enter}{/Alt}');
    await user.click(task(/Bundle PNG icon/));
    await user.click(task(/Fix session restore/));
    const feed = screen.getByRole('log', { name: 'Conversation' });
    expect(within(feed).getByRole('group', { name: /Edit crates/ })).toHaveTextContent('Allowed');
    expect(within(feed).getByText('then the tests')).toBeInTheDocument();
    expect(within(feed).getByText('queued')).toBeInTheDocument();
  });
});
