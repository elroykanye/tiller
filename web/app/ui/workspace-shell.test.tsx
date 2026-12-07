import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WorkspaceShell } from './workspace-shell';
vi.mock('./student-desk', () => ({ StudentDesk: () => <p>Study tools</p> }));
vi.mock('./research-desk', () => ({ ResearchDesk: () => <p>Research tools</p> }));
it('keeps the developer workspace mounted while switching desks', () => {
  localStorage.removeItem('tiller.workspace');
  render(<WorkspaceShell project="p" developer={<input aria-label="Developer draft" defaultValue="unsaved" />} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'student' } });
  expect(screen.getByText('Study tools')).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'developer' } });
  expect(screen.getByRole('textbox', { name: 'Developer draft' })).toHaveValue('unsaved');
  localStorage.removeItem('tiller.workspace');
});

it('keeps a desk mounted when changing projects', async () => {
  localStorage.removeItem('tiller.workspace');
  const { rerender } = render(<WorkspaceShell project="p1" developer={<p>Developer</p>} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'researcher' } });
  expect(await screen.findByText('Research tools')).toBeVisible();
  rerender(<WorkspaceShell project="p2" developer={<p>Developer</p>} />);
  expect((await screen.findAllByText('Research tools')).length).toBe(2);
  rerender(<WorkspaceShell project="p1" developer={<p>Developer</p>} />);
  expect(screen.getAllByText('Research tools').filter((item) => item.closest('[hidden]') === null)).toHaveLength(1);
  localStorage.removeItem('tiller.workspace');
});
