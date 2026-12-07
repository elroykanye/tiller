// Preview (prototype panel-preview): the task's dev server in the side panel. The engine does not start a dev server per
// worktree yet, so you enter the address of one you run; only this computer's own addresses are shown, never a remote page.
// Sending a clicked element to the chat needs the engine too, so it is shown disabled with the reason.
import { describe, expect, it } from 'vitest';
import { render, screen } from './test-render';
import userEvent from '@testing-library/user-event';
import { PreviewPanel } from './preview-panel';

describe('the Preview panel', () => {
  it('asks for a local address and says why the engine does not start the server itself', () => {
    render(<PreviewPanel />);
    expect(screen.getByRole('textbox', { name: 'Preview address' })).toHaveAccessibleDescription(/does not start a dev server for each worktree yet/);
    expect(screen.queryByLabelText(/^Preview of /)).toBeNull();
  });

  it('shows a page on this computer in a sandboxed frame', async () => {
    const user = userEvent.setup();
    render(<PreviewPanel />);
    await user.type(screen.getByRole('textbox', { name: 'Preview address' }), 'localhost:3000/bookings{Enter}');
    const frame = screen.getByLabelText('Preview of http://localhost:3000/bookings');
    expect(frame).toHaveAttribute('src', 'http://localhost:3000/bookings');
    expect(frame).toHaveAttribute('sandbox');
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-top-navigation/);
  });

  it('refuses an address that is not on this computer, and says so', async () => {
    const user = userEvent.setup();
    render(<PreviewPanel />);
    await user.type(screen.getByRole('textbox', { name: 'Preview address' }), 'https://example.com{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Preview shows pages on this computer only, such as localhost:3000.');
    expect(screen.queryByLabelText(/^Preview of /)).toBeNull();
  });

  it('shows sending an element to the chat disabled with the reason', () => {
    render(<PreviewPanel />);
    const pick = screen.getByRole('button', { name: 'Send an element to the chat' });
    expect(pick).toBeDisabled();
    expect(pick).toHaveAccessibleDescription(/engine cannot read the page/);
  });
});
