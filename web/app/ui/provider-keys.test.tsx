// Settings · Accounts · Other providers, against the engine's routes (crates/server/src/provider_keys.rs):
// GET /api/providers -> {providers:[{id,name,acceptsKey,models,available,keyed}],problem}; PUT/DELETE /api/providers/{id}/key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ProviderKeys, type ProviderRow } from './provider-keys';
import { MODELS_CHANGED } from './run-model';

const row = (id: string, name: string, over: Partial<ProviderRow> = {}): ProviderRow => ({ id, name, acceptsKey: true, models: 12, available: 0, keyed: false, ...over });
let providers: ProviderRow[]; let problem: string | null; let refuse: string | null;
let calls: { url: string; method: string; body?: unknown }[];
beforeEach(() => {
  providers = [row('openrouter', 'OpenRouter', { models: 401 }), row('google', 'Google'), row('azure', 'Azure', { keyed: true }),
    row('groq', 'Groq', { available: 7 }), row('openai-codex', 'OpenAI Codex (legacy)', { acceptsKey: false })];
  problem = null; refuse = null; calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (method !== 'GET' && refuse) return new Response(JSON.stringify({ error: refuse }), { status: 409 });
    const id = /providers\/([^/]+)\/key/.exec(url)?.[1];
    if (id) providers = providers.map((p) => (p.id === id ? { ...p, keyed: method === 'PUT', available: method === 'PUT' ? p.models : 0 } : p));
    return new Response(JSON.stringify(id ? { id } : { providers, problem }));
  }));
});
afterEach(() => vi.unstubAllGlobals());
const names = async () => within(await screen.findByRole('list', { name: 'Providers' })).getAllByRole('listitem').map((li) => li.querySelector('b')?.textContent);

describe('Other providers', () => {
  it('lists Pi’s key providers, the set-up ones first, and says plainly what each state is', async () => {
    render(<ProviderKeys />);
    expect(await names()).toEqual(['Azure', 'Groq', 'Gemini (Google)', 'OpenRouter']);
    const list = screen.getByRole('list', { name: 'Providers' });
    expect(list).toHaveTextContent('Key saved, but Pi offers no models with it. This provider may need more than a key.');
    expect(list).toHaveTextContent('Already set up in Pi · 7 models');
    expect(screen.getByRole('region', { name: 'Other providers' })).toHaveTextContent('Routing, subagent profiles and the reviewer of a solo run use only ChatGPT or Claude.');
  });

  it('saves a key write-only, shows its models, and tells open model choices to read again', async () => {
    const changed = vi.fn(); window.addEventListener(MODELS_CHANGED, changed);
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    const field = screen.getByLabelText('OpenRouter API key', { selector: 'input' });
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveFocus();
    await user.type(field, ' fixture-key ');
    changed.mockClear(); // opening the page read once; from here only the save counts
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Key saved · 401 models')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ url: '/api/providers/openrouter/key', method: 'PUT', body: { value: 'fixture-key' } });
    expect(screen.queryByLabelText('OpenRouter API key', { selector: 'input' })).toBeNull();
    expect(document.body.innerHTML).not.toContain('fixture-key');
    expect(changed).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Remove OpenRouter key' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add OpenRouter key' })).toBeInTheDocument());
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/providers/openrouter/key')).toBe(true);
    window.removeEventListener(MODELS_CHANGED, changed);
  });

  it('keeps the form and gives the engine’s reason when a key is refused', async () => {
    refuse = 'Unlock the system keyring and try again.';
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add Gemini (Google) key' }));
    await user.type(screen.getByLabelText('Gemini (Google) API key', { selector: 'input' }), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unlock the system keyring and try again.');
    expect(screen.getByLabelText('Gemini (Google) API key', { selector: 'input' })).toHaveValue('fixture-key');
  });

  it.each([
    ['locked while Tiller runs', { keyed: true, available: 4 }],
    ['already locked when Tiller started', { keyed: false, available: 0 }],
  ])('says the keyring is locked and what to do: %s', async (_when, over) => {
    providers = [row('xai', 'xAI', { ...over, locked: true }), row('google', 'Google')];
    problem = 'Unlock the system keyring and try again.';
    render(<ProviderKeys />);
    expect(await names()).toEqual(['Grok (xAI)', 'Gemini (Google)']); // a provider with a saved key stays first
    const [locked, other] = within(screen.getByRole('list', { name: 'Providers' })).getAllByRole('listitem');
    expect(locked).toHaveTextContent('Keyring locked. Unlock it, then reopen this page.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // the row already says it
    expect(locked).not.toHaveTextContent('Key saved');
    expect(within(locked).getByRole('button', { name: 'Replace Grok (xAI) key' })).toBeInTheDocument();
    expect(other).not.toHaveTextContent('Keyring locked');
  });

  it('tells the model menu to read again once an unlocked keyring gives its keys back', async () => {
    const changed = vi.fn(); window.addEventListener(MODELS_CHANGED, changed);
    providers = [row('xai', 'xAI', { keyed: true, available: 4 })]; // the engine has just read the key for this page
    render(<ProviderKeys />);
    await names();
    await waitFor(() => expect(changed).toHaveBeenCalled());
    window.removeEventListener(MODELS_CHANGED, changed);
  });

  it('still says why a save failed while another key is locked', async () => {
    providers = [row('xai', 'xAI', { locked: true }), row('google', 'Google')];
    problem = 'Unlock the system keyring and try again.'; refuse = problem;
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add Gemini (Google) key' }));
    await user.type(screen.getByLabelText('Gemini (Google) API key'), 'placeholder');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unlock the system keyring and try again.');
  });

  it('finds a provider by name, and says when saved keys could not be read', async () => {
    problem = 'Unlock the system keyring and try again.';
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await screen.findByRole('list', { name: 'Providers' });
    expect(screen.getByRole('alert')).toHaveTextContent('Unlock the system keyring');
    await user.type(screen.getByRole('textbox', { name: 'Find a provider' }), 'router');
    expect(await names()).toEqual(['OpenRouter']);
    await user.type(screen.getByRole('textbox', { name: 'Find a provider' }), 'zzz');
    expect(screen.getByText('No provider matches “routerzzz”.')).toBeInTheDocument();
  });
});

// Elroy, 16 Dec: "i cant add other models like glms, deepseek". GLM is listed as Z.AI, so its own name found nothing.
describe('Other models on the Models page', () => {
  const many = () => { providers = [row('amazon-bedrock', 'Amazon Bedrock'), row('zai', 'Z.AI'), row('deepseek', 'DeepSeek'), row('moonshotai', 'Moonshot AI'), row('ant-ling', 'Ant Ling', { keyed: true, available: 3 }), row('xai', 'xAI')]; };

  it('finds a provider by the model people know it for', async () => {
    many();
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await screen.findByRole('list', { name: 'Providers' });
    for (const [typed, found] of [['glm', 'GLM (Z.AI)'], ['kimi', 'Kimi (Moonshot AI)'], ['grok', 'Grok (xAI)'], ['z.ai', 'GLM (Z.AI)']]) {
      const field = screen.getByRole('textbox', { name: 'Find a provider' });
      await user.clear(field); await user.type(field, typed);
      expect(await names()).toEqual([found]);
    }
  });

  it('shows the well-known ones first, with the rest one click away', async () => {
    many();
    const user = userEvent.setup();
    render(<ProviderKeys short />);
    expect(await names()).toEqual(['Ant Ling', 'DeepSeek', 'GLM (Z.AI)', 'Kimi (Moonshot AI)', 'Grok (xAI)']);
    await user.click(screen.getByRole('button', { name: 'Add DeepSeek key' }));
    expect(screen.getByLabelText('DeepSeek API key', { selector: 'input' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Show all 6 providers' }));
    expect(await names()).toContain('Amazon Bedrock');
  });

  it('keeps saying "Saving…" until the saved state shows, never "Add key" again in between', async () => {
    many();
    const user = userEvent.setup();
    render(<ProviderKeys short />);
    await user.click(await screen.findByRole('button', { name: 'Add DeepSeek key' }));
    await user.type(screen.getByLabelText('DeepSeek API key', { selector: 'input' }), 'fixture-key');
    const serve = globalThis.fetch; let list = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') await new Promise<void>((go) => { list = go; });
      return serve(url, init);
    }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add DeepSeek key' })).toBeNull();
    list();
    expect(await screen.findByRole('button', { name: 'Replace DeepSeek key' })).toBeInTheDocument();
  });

  it('says where to use the models once a key is saved', async () => {
    many();
    const user = userEvent.setup();
    render(<ProviderKeys short />);
    await user.click(await screen.findByRole('button', { name: 'Add DeepSeek key' }));
    await user.type(screen.getByLabelText('DeepSeek API key', { selector: 'input' }), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('DeepSeek is added. Pick one of its models from the model menu in a chat.');
  });
});
