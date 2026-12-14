import { fireEvent, render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { WorkspaceSwitcher } from './workspace-switcher';
import { pickDesk } from './test-pick';

it('switches between the three workspaces', () => {
  const change = vi.fn();
  render(<WorkspaceSwitcher value="developer" onChange={change} />);
  pickDesk('Researcher');
  expect(change).toHaveBeenCalledWith('researcher');
});

import { useWorkspacePreference } from './workspace-switcher';
function Example() { const [workspace, choose] = useWorkspacePreference(); return <WorkspaceSwitcher value={workspace} onChange={choose} />; }
it('restores a saved workspace selection', () => {
  localStorage.setItem('tiller.workspace', 'student');
  render(<Example />);
  expect(screen.getByRole('button', { name: 'Workspace: Student' })).toBeInTheDocument();
  pickDesk('Developer');
  expect(localStorage.getItem('tiller.workspace')).toBe('developer');
  localStorage.removeItem('tiller.workspace');
});

// Sweep M1/D6: the switcher was a native select whose list GTK drew white and blue in the system font inside the themed
// app. It is a themed menu like the project chip: a button naming the desk, a list with the desk in force checked.
it('is a themed menu, not a native select, with the desk in force checked', () => {
  render(<WorkspaceSwitcher value="student" onChange={() => {}} />);
  expect(document.querySelector('select')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Workspace: Student' }));
  expect(screen.getByRole('menuitem', { name: 'Student' })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('menuitem', { name: 'Developer' })).not.toHaveAttribute('aria-current');
});
