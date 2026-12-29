import { afterEach, expect, it } from 'vitest';
import { useLayoutEffect } from 'react';
import { render, screen } from './test-render';
import { ChatDraftProvider, useChatDrafts } from './chat-drafts';

afterEach(() => { localStorage.removeItem('tiller.chat-drafts.v1'); localStorage.removeItem('tiller.chat-drafts.v2'); });

it('preserves early edits alongside the saved draft during hydration', () => {
  localStorage.setItem('tiller.chat-drafts.v2', JSON.stringify({ drafts: { task: 'saved' }, pending: {} }));
  function EarlyEdit() {
    const store = useChatDrafts()!;
    useLayoutEffect(() => { store.setDrafts((drafts) => ({ ...drafts, task: 'early' })); }, []);
    return <output>{store.drafts.task}</output>;
  }
  render(<ChatDraftProvider><EarlyEdit /></ChatDraftProvider>);
  expect(screen.getByText('saved early', { normalizer: (value) => value.replace(/\s+/g, ' ').trim() })).toBeVisible();
  expect(JSON.parse(localStorage.getItem('tiller.chat-drafts.v2')!).drafts.task).toBe('saved\n\nearly');
});
