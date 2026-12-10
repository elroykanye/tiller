// A model that writes a tool call as text instead of calling the tool (live team of 10 Dec, a haiku Manager: its letter
// ended in `<invoke_tool name="team_status">` and nothing ran). The channel must not show the raw markup as if it were
// prose, and must not hide that the call was attempted: it says, in words, which call was written and that it did not run.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from './test-render';
import type { Letter, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamChannel } from './channel';

vi.mock('../../lib/runner', () => ({ request: vi.fn(() => Promise.reject(new Error('no engine in this test'))) }));

// Verbatim from the team store of that run (teams-v1.sqlite3, the letter at 13:04:54Z).
const LIVE = 'The Review lane reports PASS, but its task still shows `running` in the last status I read. I\'ll check the current state before reporting.\n\n\n<invoke_tool name="team_status">\n</invoke>';

const withLetter = (text: string, streaming = false): Team => {
  const t = structuredClone(mockSnapshot.teams[0]);
  const letter: Letter = { id: 'm', from: 'manager', to: 'team', at: '2026-12-10T14:04:54+01:00', text, taskId: null, entryId: null, ...(streaming ? { streaming } : {}) };
  t.channel = [letter];
  return t;
};

describe('a tool call written as text in the team channel', () => {
  it('shows the prose and says the written call did not run, without the raw markup', () => {
    const { container } = render(<TeamChannel team={withLetter(LIVE)} dispatch={vi.fn()} />);
    const row = container.querySelector('.c-msgs')!;
    expect(row.textContent).not.toContain('<invoke');
    expect(row.textContent).not.toContain('</invoke>');
    expect(row.textContent).toContain('I\'ll check the current state before reporting.');
    expect(screen.getByText('Wrote a team_status call as text. It did not run.')).toBeTruthy();
  });

  it('handles the other spellings models use, and a block still arriving', () => {
    const text = 'Checking.\n<function_calls>\n<invoke name="team_assign">\n<parameter name="lane">Build</parameter>\n</invoke>\n</function_calls>';
    const { container, unmount } = render(<TeamChannel team={withLetter(text)} dispatch={vi.fn()} />);
    expect(container.querySelector('.c-msgs')!.textContent).not.toMatch(/<\/?(function_calls|invoke|parameter)/);
    expect(screen.getByText('Wrote a team_assign call as text. It did not run.')).toBeTruthy();
    unmount();

    // Prose after a written call is the model still talking: it stays.
    const middle = render(<TeamChannel team={withLetter('Checking.\n<invoke_tool name="team_status">\n</invoke>\nThen I will report back.')} dispatch={vi.fn()} />);
    expect(middle.container.querySelector('.c-msgs')!.textContent).toContain('Then I will report back.');
    expect(middle.container.querySelector('.c-msgs')!.textContent).not.toContain('<invoke');
    middle.unmount();

    const partial = render(<TeamChannel team={withLetter('Checking.\n<invoke_tool name="team_sta', true)} dispatch={vi.fn()} />);
    expect(partial.container.querySelector('.c-msgs')!.textContent).not.toContain('<invoke');
    expect(partial.container.querySelector('.c-msgs')!.textContent).toContain('Checking.');
  });

  it('keeps a fenced tool example as code while suppressing a stray tool fragment', () => {
    const text = '```xml\n<invoke name="team_status">\n</invoke>\n```';
    const t = withLetter(text);
    t.channel.push({ ...t.channel[0], id: 'stray', text: '="" \n' });
    const { container } = render(<TeamChannel team={t} dispatch={vi.fn()} />);
    const sample = container.querySelector('pre > code');
    expect(sample).toHaveTextContent('<invoke name="team_status">');
    expect(sample).toHaveTextContent('</invoke>');
    expect(screen.queryByText('=""')).toBeNull();
    expect(screen.queryByText(/did not run/)).toBeNull();
  });

  it('hides the bare placeholder recorded in a managed reply while preserving a human example', () => {
    const t = withLetter('_call_placeholder');
    const { rerender } = render(<TeamChannel team={t} dispatch={vi.fn()} />);
    expect(screen.queryByText('_call_placeholder')).toBeNull();
    const human = { ...t.channel[0], id: 'human', from: 'human' };
    rerender(<TeamChannel team={{ ...t, channel: [human] }} dispatch={vi.fn()} />);
    expect(screen.getByText('_call_placeholder')).toBeVisible();
  });

  it('keeps the prose on both sides of a tool placeholder with stray break tags', () => {
    const text = 'Plan approved.\n\n\n<br>\n\n\n<tool_call>\n'
      + '\n<br>\n\n'.repeat(587)
      + "\nI'll check the lanes with a clean status call.\n\n```xml\n<tool_call>\n<br>\n```";
    const { container } = render(<TeamChannel team={withLetter(text)} dispatch={vi.fn()} />);
    expect(screen.getByText('Plan approved.')).toBeVisible();
    expect(screen.getByText("I'll check the lanes with a clean status call.")).toBeVisible();
    expect(screen.getByText('Wrote a tool call as text. It did not run.')).toBeVisible();
    const shown = container.querySelector('.c-msgs')!.textContent!;
    expect(shown.match(/<br>/g)).toHaveLength(1);
    expect(shown.match(/<tool_call>/g)).toHaveLength(1);
    expect(container.querySelector('pre > code')).toHaveTextContent('<tool_call>');
  });

  it('leaves a letter that only mentions markup in prose alone', () => {
    const text = 'Use `<invoke>` tags only in the fixture file; nothing else changed.';
    const { container } = render(<TeamChannel team={withLetter(text)} dispatch={vi.fn()} />);
    expect(container.querySelector('.c-msgs')!.textContent).toContain('Use <invoke> tags only in the fixture file');
    expect(screen.getByText('<invoke>', { selector: 'code' })).toBeVisible();
    expect(screen.queryByText(/did not run/)).toBeNull();
  });
});
