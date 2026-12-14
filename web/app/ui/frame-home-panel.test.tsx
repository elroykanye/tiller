// Sweep H5: the chats home opened with the side panel showing "Changes: No task is open.", 250px of empty panel.
import { expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

it('opens the chats home without the empty Changes panel, and still opens it when picked from the rail', async () => {
  render(<CalmFrame workspace={sampleWorkspace} />);
  const side = () => screen.getByRole('complementary', { name: 'Side panel' });
  expect(within(side()).queryByRole('heading', { name: 'Changes' })).toBeNull();
  await userEvent.setup().click(within(side()).getByRole('button', { name: 'Changes' }));
  expect(within(side()).getByRole('heading', { name: 'Changes' })).toBeInTheDocument();
});
