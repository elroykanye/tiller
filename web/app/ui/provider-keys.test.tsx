// Settings · Accounts · Other providers, against the engine's routes (crates/server/src/provider_keys.rs):
// GET /api/providers -> {providers:[{id,name,acceptsKey,models,available,keyed}],problem}; PUT/DELETE /api/providers/{id}/key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ProviderKeys, resetProviderKeyOperationForTests, type ProviderRow } from './provider-keys';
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
afterEach(() => { resetProviderKeyOperationForTests(); vi.unstubAllGlobals(); });
const names = async () => within(await screen.findByRole('list', { name: 'Providers' })).getAllByRole('listitem').map((li) => li.querySelector('b')?.textContent);

describe('Other providers', () => {
  it('guides OpenCode Go setup without changing pay-as-you-go or other providers', async () => {
    providers = [row('opencode-go', 'OpenCode Go', {models: 29}), row('opencode', 'OpenCode Zen', {models: 83}), row('openrouter', 'OpenRouter')];
    const user = userEvent.setup();
    const changed = vi.fn(); window.addEventListener(MODELS_CHANGED, changed);
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', {name: 'Connect OpenCode Go'}));
    expect(screen.getByRole('link', {name: 'Open OpenCode Console'})).toHaveAttribute('href', 'https://opencode.ai/console');
    expect(screen.getByText(/does not offer a browser-only sign-in/)).toBeInTheDocument();
    expect(screen.getByText(/does not import workspace policies/)).toBeInTheDocument();
    const key = screen.getByLabelText('OpenCode Go API key');
    expect(key).toHaveAttribute('type', 'password');
    await user.type(key, 'fixture-go-key');
    await user.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    await user.click(screen.getByRole('button', {name: 'Connect OpenCode Go'}));
    expect(screen.getByLabelText('OpenCode Go API key')).toHaveValue('');
    await user.type(screen.getByLabelText('OpenCode Go API key'), 'fixture-go-key');
    changed.mockClear();
    await user.click(screen.getByRole('button', {name: 'Save'}));
    expect(await screen.findByText('OpenCode Go key saved. Pi has not verified the key.')).toBeInTheDocument();
    expect(screen.getByText(/29 models in Pi. The key has not been verified/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{url: '/api/providers/opencode-go/key', method: 'PUT', body: {value: 'fixture-go-key'}}]);
    expect(screen.getByRole('button', {name: 'Add OpenCode Zen key'})).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('fixture-go-key');
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(MODELS_CHANGED, changed);
  });

  it('keeps the Go key draft on failure and allows a retry', async () => {
    providers = [row('opencode-go', 'OpenCode Go')]; refuse = 'Unlock the system keyring and try again';
    const user = userEvent.setup(); render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', {name: 'Connect OpenCode Go'}));
    await user.type(screen.getByLabelText('OpenCode Go API key'), 'fixture-go-key');
    await user.click(screen.getByRole('button', {name: 'Save'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unlock the system keyring');
    expect(screen.getByLabelText('OpenCode Go API key')).toHaveValue('fixture-go-key');
    refuse = null;
    await user.click(screen.getByRole('button', {name: 'Save'}));
    expect(await screen.findByText('OpenCode Go key saved. Pi has not verified the key.')).toBeInTheDocument();
  });

  it('explains that saving a Go key takes precedence over existing Pi credentials', async () => {
    providers = [row('opencode-go', 'OpenCode Go', {available: 29})];
    const user = userEvent.setup(); render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', {name: 'Connect OpenCode Go'}));
    expect(screen.getByText(/instead of any existing Pi credentials for Go/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
  });

  it('explains when Pi does not offer the Go provider', async () => {
    render(<ProviderKeys />);
    expect(await screen.findByText(/does not list OpenCode Go as an API-key provider/)).toBeInTheDocument();
  });

  it('checks provider status after a key save response is interrupted', async () => {
    const user = userEvent.setup();
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { await original(url, init); throw new Error('Connection interrupted'); }
      return original(url, init);
    }));
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the key change: Connection interrupted');
    expect(screen.getByRole('region', { name: 'Other providers' })).toHaveTextContent('Key saved');
    expect(screen.getByLabelText('OpenRouter API key')).toHaveValue('fixture-key');
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });
  it('keeps an open key draft from being resubmitted until a failed status check recovers', async () => {
    const user = userEvent.setup();
    const original = globalThis.fetch;
    let failStatus = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { failStatus = true; throw new Error('Connection interrupted'); }
      if (url === '/api/providers' && failStatus) throw new Error('Status unavailable');
      return original(url, init);
    }));
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Could not confirm the key change/)).toHaveTextContent('Refresh the provider list before retrying');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    failStatus = false;
    await user.click(screen.getByRole('button', { name: 'Refresh providers' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByLabelText('OpenRouter API key')).toHaveValue('fixture-key');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });
  it('keeps a key save pending across navigation and prevents a duplicate', async () => {
    const user = userEvent.setup();
    const original = globalThis.fetch;
    let release!: () => void, writes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { writes++; await new Promise<void>((resolve) => { release = resolve; }); }
      return original(url, init);
    }));
    const first = render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    first.unmount();
    render(<ProviderKeys />);
    expect(await screen.findByRole('status')).toHaveTextContent('Updating provider key');
    expect(await screen.findByRole('button', { name: 'Resume OpenRouter key' })).toBeDisabled();
    release();
    expect(await screen.findByText('OpenRouter key saved. Pi has not verified the key.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Replace OpenRouter key' })).toBeEnabled();
    expect(writes).toBe(1);
    expect(document.body.innerHTML).not.toContain('fixture-key');
  });

  it('ignores an older provider list that returns after the post-save refresh', async () => {
    const user = userEvent.setup();
    const original = globalThis.fetch;
    let releaseSave!: () => void, releaseOldList!: () => void, holdNextList = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { await new Promise<void>((resolve) => { releaseSave = resolve; }); return original(url, init); }
      if (url === '/api/providers' && holdNextList) {
        holdNextList = false;
        const oldResponse = await original(url, init);
        await new Promise<void>((resolve) => { releaseOldList = resolve; });
        return oldResponse;
      }
      return original(url, init);
    }));
    const first = render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'fixture-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    first.unmount(); holdNextList = true;
    render(<ProviderKeys />);
    await waitFor(() => expect(releaseOldList).toBeDefined());
    releaseSave();
    expect(await screen.findByRole('button', { name: 'Replace OpenRouter key' })).toBeEnabled();
    await act(async () => releaseOldList());
    expect(screen.getByRole('button', { name: 'Replace OpenRouter key' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add OpenRouter key' })).toBeNull();
  });

  it('shows a failed key save after navigation and keeps the draft for retry', async () => {
    const user = userEvent.setup();
    const original = globalThis.fetch;
    let fail!: () => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return new Promise<Response>((resolve) => { fail = () => resolve(new Response(JSON.stringify({ error: 'Keyring unavailable' }), { status: 503 })); });
      return original(url, init);
    }));
    const first = render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'unfinished-fixture');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    first.unmount();
    render(<ProviderKeys />);
    expect(await screen.findByRole('status')).toHaveTextContent('Updating provider key');
    fail();
    expect(await screen.findByRole('alert')).toHaveTextContent('Keyring unavailable');
    await user.click(await screen.findByRole('button', { name: 'Resume OpenRouter key' }));
    expect(screen.getByLabelText('OpenRouter API key')).toHaveValue('unfinished-fixture');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });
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
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const confirm = screen.getByRole('dialog', { name: 'Remove OpenRouter key' });
    await user.click(within(confirm).getByRole('button', { name: 'Remove key' }));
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
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('reports a successful key save separately from a failed refresh and recovers without saving twice', async () => {
    const user = userEvent.setup();
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'fixture-key');
    const original = globalThis.fetch;
    let failRefresh = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if ((!init?.method || init.method === 'GET') && failRefresh) return new Response(JSON.stringify({ error: 'Service temporarily unavailable' }), { status: 503 });
      return original(url, init);
    }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('OpenRouter key saved. Pi has not verified the key. The provider list is out of date');
    expect(screen.getByRole('alert')).toHaveTextContent('Service temporarily unavailable');
    expect(screen.getByRole('button', { name: 'Add OpenRouter key' })).toBeDisabled();
    expect(document.body.innerHTML).not.toContain('fixture-key');
    failRefresh = false;
    await user.click(screen.getByRole('button', { name: 'Refresh providers' }));
    expect(await screen.findByRole('button', { name: 'Replace OpenRouter key' })).toBeEnabled();
    expect(screen.getByRole('status')).not.toHaveTextContent('out of date');
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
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
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('does not hide a separate provider problem just because another key is locked', async () => {
    providers = [row('xai', 'xAI', { locked: true }), row('google', 'Google')];
    problem = 'The saved key could not be read for: google.';
    render(<ProviderKeys />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be read for: google');
    expect(screen.getByText(/Keyring locked/)).toBeInTheDocument();
  });

  it('keeps an unfinished key only in memory across reopening and clears it on cancel', async () => {
    const user = userEvent.setup();
    const first = render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Add OpenRouter key' }));
    await user.type(screen.getByLabelText('OpenRouter API key'), 'unfinished-fixture');
    first.unmount();
    render(<ProviderKeys />);
    await user.click(await screen.findByRole('button', { name: 'Resume OpenRouter key' }));
    expect(screen.getByLabelText('OpenRouter API key')).toHaveValue('unfinished-fixture');
    expect(JSON.stringify(localStorage)).not.toContain('unfinished-fixture');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add OpenRouter key' })).toBeInTheDocument();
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

  it('searches every provider without first expanding the list', async () => {
    many();
    const user = userEvent.setup();
    render(<ProviderKeys short />);
    await screen.findByRole('list', { name: 'Providers' });
    await user.type(screen.getByRole('textbox', { name: 'Find a provider' }), 'bedrock');
    expect(await names()).toEqual(['Amazon Bedrock']);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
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
    expect(await screen.findByRole('status')).toHaveTextContent('DeepSeek key saved. Pi has not verified the key.');
  });
});
