import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WorkspaceSwitcher } from './workspace-switcher';
it('switches between the three workspaces', () => {
  const change = vi.fn();
  render(<WorkspaceSwitcher value="developer" onChange={change} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'researcher' } });
  expect(change).toHaveBeenCalledWith('researcher');
});

import { useWorkspacePreference } from './workspace-switcher';
function Example() { const [workspace, choose] = useWorkspacePreference(); return <WorkspaceSwitcher value={workspace} onChange={choose} />; }
it('restores a saved workspace selection', () => {
  localStorage.setItem('tiller.workspace', 'student');
  render(<Example />);
  expect(screen.getByRole('combobox', { name: 'Workspace' })).toHaveValue('student');
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'developer' } });
  expect(localStorage.getItem('tiller.workspace')).toBe('developer');
  localStorage.removeItem('tiller.workspace');
});
