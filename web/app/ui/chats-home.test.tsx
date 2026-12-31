// The chats home composer: the folder, model and mode choices and Start chat share one row.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from './test-render';
import { ChatsHome } from './chats-home';

describe('the chats home composer row', () => {
  it('offers review before file edits for a new chat', () => {
    const onMode = vi.fn();
    render(<ChatsHome folder="project" where="folder" onWhere={vi.fn()} text="" onText={vi.fn()}
      models={[]} pick={{ provider: 'openai-codex', id: null }} onPick={vi.fn()}
      mode="allow_all" onMode={onMode} modeAvailable busy={false} error={null} onStart={vi.fn()} chats={[]} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask before edits' }));
    expect(onMode).toHaveBeenCalledWith('ask_edits');
  });
  it('draws the model as the composer chip, so Start chat stays on the row (preview 14 Dec)', () => {
    // Preview 3245ba7: the 280px field-style picker pushed Start chat onto a second line of the 760px composer.
    render(<ChatsHome folder="pi-workbench-int" where="folder" onWhere={vi.fn()} text="" onText={vi.fn()}
      models={[{ provider: 'openai-codex', id: 'gpt-5.6-luna' }]} pick={{ provider: 'openai-codex', id: null }} onPick={vi.fn()}
      mode="allow_all" onMode={vi.fn()} modeAvailable busy={false} error={null} onStart={vi.fn()} chats={[]} onOpen={vi.fn()} />);
    const model = screen.getByRole('button', { name: /^Model:/ });
    expect(model.classList.contains('c-model-chip')).toBe(true);
    expect(model.classList.contains('c-model-pick')).toBe(false);
  });
});

describe('the chats home under the composer', () => {
  const home = (extra: object = {}) => render(<ChatsHome folder="pi-workbench-int" where="folder" onWhere={vi.fn()} text="" onText={vi.fn()}
    models={[]} pick={{ provider: 'openai-codex', id: null }} onPick={vi.fn()} mode="allow_all" onMode={vi.fn()} modeAvailable busy={false}
    error={null} onStart={vi.fn()} onOpen={vi.fn()} chats={[{ id: 't1', title: 'hi', state: 'needs', note: 'Solo · Blocked', project: 'p', lane: null }]} {...extra} />);

  // Sweep H1: "Open project files" lines up with "Run options" as a plain link, not an indented subtle button.
  it('draws Open project files as a link on the Run options line', () => {
    home({ onOpenFiles: vi.fn() });
    const open = screen.getByRole('button', { name: 'Open project files' });
    expect(open).toHaveClass('c-home-link');
    expect(open).not.toHaveClass('mantine-Button-root');
  });

  // Sweep H2: a recent chat is drawn as the sidebar draws a task, the state under the title.
  it('draws each recent chat as a two-line row with its state under the title', () => {
    home();
    const row = screen.getByRole('button', { name: 'hi' });
    expect(row).toHaveClass('c-row2');
    expect(row).toHaveAccessibleDescription('Solo · Blocked');
  });
});
