import assert from 'node:assert/strict';
import { test } from 'node:test';
const { stream } = await import(process.env.TILLER_TEST_GPT_BUNDLED === '1'
  ? '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/openai-codex-responses-JQR3IK2C.js'
  : '../crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js');

// A synthetic, unsigned fixture token; the fetch implementation below never performs network I/O.
const payload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-only' } })).toString('base64url');
const token = `e30.${payload}.fixture`;
const model = { id: 'fixture-model', api: 'openai-codex-responses', provider: 'openai-codex',
  baseUrl: 'https://unused.invalid', reasoning: false, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 4096, maxTokens: 128 };
const context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture request' }], timestamp: 1 }] };

test('GPT SSE abort cancels the local response reader', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  let canceled = false;
  let fetches = 0;
  const fakeFetch = async () => {
    fetches++;
    return new Response(new ReadableStream({
      pull() { markStarted(); },
      cancel() { canceled = true; },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const output = stream(model, context, { apiKey: token, transport: 'sse', fetch: fakeFetch, signal: controller.signal });
  await started;
  controller.abort();
  const result = await output.result();
  assert.equal(fetches, 1);
  assert.equal(result.stopReason, 'aborted');
  assert.equal(canceled, true, 'the local reader must be cancelled');
});

test('GPT SSE completion remains complete when the signal is aborted later', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const event = { type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } };
  const fakeFetch = async () => new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const output = stream(model, context, { apiKey: token, transport: 'sse', fetch: fakeFetch, signal: controller.signal });
  const result = await output.result();
  assert.equal(result.stopReason, 'stop');
  controller.abort();
  assert.equal(result.stopReason, 'stop');
});

// Tiller's completion-wins requirement: a terminal provider frame observed before Stop remains complete.
test('GPT terminal frame observed before local settlement remains complete', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const terminal = { type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } };
  const fakeFetch = async () => new Response(new ReadableStream({
    start(body) { body.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(terminal)}\n\n`)); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const output = stream(model, context, {
    apiKey: token, transport: 'sse', fetch: fakeFetch, signal: controller.signal,
    onProviderStreamEvent(event) { if (event.type === 'response.completed') controller.abort(); },
  });
  const result = await output.result();
  assert.equal(result.stopReason, 'stop', 'a terminal completed event must remain completed');
});

for (const [name, terminal, expected] of [
  ['failed', { type: 'response.failed', response: { status: 'failed', error: { message: 'fixture failure' } } }, 'error'],
  ['error', { type: 'error', message: 'fixture error' }, 'error'],
  ['incomplete token limit', { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] } }, 'length'],
  ['incomplete content filter', { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] } }, 'error'],
  ['malformed completion', { type: 'response.completed', response: { status: 'in_progress', output: [] } }, 'error'],
]) {
  test(`GPT terminal ${name} remains authoritative when Stop races`, { timeout: 5000 }, async () => {
    const controller = new AbortController();
    const fetch = async () => new Response(`data: ${JSON.stringify(terminal)}\n\n`, {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    });
    const result = await stream(model, context, {
      apiKey: token, transport: 'sse', fetch, signal: controller.signal,
      onProviderStreamEvent() { controller.abort(); },
    }).result();
    assert.equal(result.stopReason, expected);
  });
}

test('GPT callback failure after terminal remains an error when Stop races', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const terminal = { type: 'response.completed', response: { status: 'completed', output: [] } };
  const fetch = async () => new Response(`data: ${JSON.stringify(terminal)}\n\n`, {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
  const result = await stream(model, context, {
    apiKey: token, transport: 'sse', fetch, signal: controller.signal,
    onProviderStreamEvent() { controller.abort(); throw new Error('fixture callback failed'); },
  }).result();
  assert.equal(result.stopReason, 'error');
  assert.match(result.errorMessage, /fixture callback failed/);
});

test('GPT WebSocket terminal completion wins over a later Stop', { timeout: 5000 }, async () => {
  const saved = globalThis.WebSocket;
  const controller = new AbortController();
  let closed = false;
  class FixtureSocket extends EventTarget {
    constructor() { super(); this.readyState = 0; queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }); }
    send() {
      const terminal = { type: 'response.completed', response: { status: 'completed', output: [] } };
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(terminal) })));
    }
    close() { closed = true; this.readyState = 3; }
  }
  globalThis.WebSocket = FixtureSocket;
  try {
    const result = await stream(model, context, {
      apiKey: token, transport: 'websocket', signal: controller.signal,
      fetch: async () => { throw new Error('unexpected SSE fallback'); },
      onProviderStreamEvent() { controller.abort(); },
    }).result();
    assert.equal(result.stopReason, 'stop');
    assert.equal(closed, true, 'the fixture socket must be closed');
  } finally { globalThis.WebSocket = saved; }
});

test('GPT WebSocket Stop before a terminal frame remains aborted', { timeout: 5000 }, async () => {
  const saved = globalThis.WebSocket;
  const controller = new AbortController();
  class FixtureSocket extends EventTarget {
    constructor() { super(); this.readyState = 0; queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }); }
    send() { queueMicrotask(() => controller.abort()); }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = FixtureSocket;
  try {
    const result = await stream(model, context, { apiKey: token, transport: 'websocket', signal: controller.signal,
      fetch: async () => { throw new Error('unexpected SSE fallback'); } }).result();
    assert.equal(result.stopReason, 'aborted');
  } finally { globalThis.WebSocket = saved; }
});
