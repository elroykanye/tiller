// The sidebar's Project grouping names each group by the project's name, never its engine id or an empty label.
import { expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

it('heads Project groups with the project name and "No folder" (preview 14 Dec)', async () => {
  // Preview 3245ba7: a group was headed 7E0AA639-D6EE-4B56-B9BD-31A36E8B7240 and the no-folder chats had a blank heading.
  const id = '7e0aa639-d6ee-4b56-b9bd-31a36e8b7240';
  const projects = { list: [{ id, name: 'pi-workbench-int' }], current: id, pick: vi.fn(), added: vi.fn() };
  const workspace = { ...sampleWorkspace, project: id, tasks: [
    { id: 'a', title: 'A team task', state: 'running' as const, note: '', project: id, lane: 'Build' },
    { id: 'b', title: 'A loose chat', state: 'done' as const, note: 'Chat · no folder', project: '', lane: null },
  ] };
  const user = userEvent.setup();
  render(<CalmFrame workspace={workspace} projects={projects} />);
  await user.click(within(screen.getByRole('radiogroup', { name: 'Group tasks by' })).getByRole('radio', { name: 'Project' }));
  const nav = screen.getByRole('navigation', { name: 'Tasks' });
  const labels = within(nav).getAllByRole('heading', { level: 2 }).map((h) => h.textContent?.replace(/\s+/g, ' ').trim());
  expect(labels).toEqual(['pi-workbench-int 1', 'No folder 1']);
});

it('keeps project and lane names in their own case, and heads loose chats "Solo chats" (sweep T16)', async () => {
  const id = 'p1';
  const projects = { list: [{ id, name: 'pi-workbench-int' }], current: id, pick: vi.fn(), added: vi.fn() };
  const workspace = { ...sampleWorkspace, project: id, tasks: [
    { id: 'a', title: 'A team task', state: 'running' as const, note: '', project: id, lane: 'Build' },
    { id: 'b', title: 'A loose chat', state: 'done' as const, note: 'Solo', project: id, lane: null },
  ] };
  const user = userEvent.setup();
  render(<CalmFrame workspace={workspace} projects={projects} />);
  const nav = () => screen.getByRole('navigation', { name: 'Tasks' });
  const heads = () => within(nav()).getAllByRole('heading', { level: 2 });
  // Status groups are section labels and keep the small capitals.
  expect(heads().every((h) => !h.hasAttribute('data-name'))).toBe(true);
  await user.click(within(screen.getByRole('radiogroup', { name: 'Group tasks by' })).getByRole('radio', { name: 'Project' }));
  expect(heads().every((h) => h.hasAttribute('data-name'))).toBe(true);
  await user.click(within(screen.getByRole('radiogroup', { name: 'Group tasks by' })).getByRole('radio', { name: 'Lane' }));
  expect(heads().map((h) => h.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Build 1', 'Solo chats 1']);
  expect(heads().every((h) => h.hasAttribute('data-name'))).toBe(true);
});
