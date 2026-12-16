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
    expect(await names()).toEqual(['Azure', 'Groq', 'Google', 'OpenRouter']);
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
    await user.click(await screen.findByRole('button', { name: 'Add Google key' }));
    await user.type(screen.getByLabelText('Google API key', { selector: 'input' }), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unlock the system keyring and try again.');
    expect(screen.getByLabelText('Google API key', { selector: 'input' })).toHaveValue('fixture-key');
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
