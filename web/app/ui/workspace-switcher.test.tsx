import { fireEvent, render, screen } from './test-render';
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

// Tour run 2: the switcher was a 40px browser select beside 28px title-bar controls, with a clipped hidden label. It is a
// Mantine select at the theme's one control height, named by its aria-label alone.
it('is a theme select at the one control height, with no hidden label to clip', () => {
  render(<WorkspaceSwitcher value="developer" onChange={() => {}} />);
  const select = screen.getByRole('combobox', { name: 'Workspace' });
  const wrapper = select.closest('[class*="Input-wrapper"]') as HTMLElement | null;
  expect(wrapper?.style.getPropertyValue('--input-height')).toBe('28px');
  expect(document.querySelector('.c-sr')).toBeNull();
});
