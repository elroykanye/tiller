import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { sampleConversations } from './sample-chat';
import { pickDesk } from './test-pick';
vi.mock('./student-desk', () => ({ StudentDesk: ({ project }: { project: string }) => <section aria-label="Study workspace">Study for {project}<input aria-label="Study draft" /></section> }));
vi.mock('./research-desk', () => ({ ResearchDesk: ({ project }: { project: string }) => <section aria-label="Research workspace">Research for {project}</section> }));
afterEach(() => localStorage.removeItem('tiller.workspace'));
const projects = { list: [{ id: 'p', name: 'Project' }], current: 'p', pick: vi.fn(), added: vi.fn() };
it('switches desks in the title bar and keeps the task and desk drafts', async () => {
  localStorage.removeItem('tiller.workspace');
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} projects={projects} />);
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Task draft');
  pickDesk('Student');
  await user.type(await screen.findByRole('textbox', { name: 'Study draft' }), 'Study draft');
  pickDesk('Developer');
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Task draft');
  pickDesk('Student');
  expect(screen.getByRole('textbox', { name: 'Study draft' })).toHaveValue('Study draft');
  expect(localStorage.getItem('tiller.workspace')).toBe('student');
});
it('can switch to the researcher desk from the command menu', async () => {
  localStorage.removeItem('tiller.workspace');
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
  await user.keyboard('{Control>}k{/Control}');
  await user.click(screen.getByRole('option', { name: /Researcher workspace/ }));
  expect(await screen.findByRole('region', { name: 'Research workspace' })).toHaveTextContent('Research for p');
});
it('opens the selected task in Developer when leaving another desk', async () => {
  localStorage.removeItem('tiller.workspace');
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} projects={projects} />);
  pickDesk('Student');
  await screen.findByRole('region', { name: 'Study workspace' });
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  expect(screen.getByRole('button', { name: 'Workspace: Developer' })).toBeInTheDocument();
  expect(screen.getByRole('log', { name: 'Conversation' })).toBeVisible();
});
// The Student and Researcher desks have no developer team: the sidebar drops the team block and its lanes, and the
// status bar drops the lane branch (sweep D4, D5).
it('hides the developer team and the branch on the Student and Researcher desks', async () => {
  localStorage.removeItem('tiller.workspace');
  const { mockSnapshot } = await import('./teams-mock');
  const user = userEvent.setup();
  const withBranch = { ...sampleWorkspace, tasks: sampleWorkspace.tasks.map((t) => (t.id === 'restore' ? { ...t, branch: 'task/restore' } : t)) };
  render(<CalmFrame workspace={withBranch} conversations={sampleConversations} projects={projects}
    team={{ teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [] }} />);
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  expect(screen.getByRole('button', { name: 'Team board' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Branch / })).toBeInTheDocument();
  for (const desk of ['Student', 'Researcher'] as const) {
    pickDesk(desk);
    expect(screen.queryByRole('button', { name: 'Team board' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Branch / })).toBeNull();
  }
  pickDesk('Developer');
  expect(screen.getByRole('button', { name: 'Team board' })).toBeInTheDocument();
});
