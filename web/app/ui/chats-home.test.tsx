// The chats home composer: the folder, model and mode choices and Start chat share one row.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from './test-render';
import { ChatsHome } from './chats-home';

describe('the chats home composer row', () => {
  it('draws the model as the composer chip, so Start chat stays on the row (preview 14 Dec)', () => {
    // Preview 3245ba7: the 280px field-style picker pushed Start chat onto a second line of the 760px composer.
    render(<ChatsHome folder="pi-workbench-int" where="folder" onWhere={vi.fn()} text="" onText={vi.fn()}
      models={[{ provider: 'openai-codex', id: 'gpt-5.6-luna' }]} pick={{ provider: 'openai-codex', id: null }} onPick={vi.fn()}
      mode="allow_all" onMode={vi.fn()} modeAvailable busy={false} error={null} onStart={vi.fn()} chats={[]} onOpen={vi.fn()} />);
    const model = screen.getByLabelText('Model');
    expect(model.classList.contains('c-model-chip')).toBe(true);
    expect(model.classList.contains('c-model-pick')).toBe(false);
  });
});
