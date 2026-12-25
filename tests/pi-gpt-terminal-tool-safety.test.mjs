import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stream } from '../crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js';
import { runAgentLoop } from '../crates/desktop/pi/node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js';

for (const toolExecution of ['parallel', 'sequential']) test(`a GPT terminal tool call cannot invoke ${toolExecution} hooks or tools after Stop`, { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const tokenPayload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-only' } })).toString('base64url');
  const model = { id: 'fixture-model', api: 'openai-codex-responses', provider: 'openai-codex', baseUrl: 'https://unused.invalid',
    reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 4096, maxTokens: 128 };
  const item = { type: 'function_call', id: 'item', call_id: 'call', name: 'fixture_tool', arguments: '{}' };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { status: 'completed', output: [] } },
  ];
  let hookCalls = 0;
  let toolCalls = 0;
  let terminalReason;
  const tool = { name: 'fixture_tool', label: 'Fixture', description: 'Fixture only', parameters: { type: 'object', properties: {} },
    async execute() { toolCalls++; return { content: [], details: {} }; } };
  const prompt = { role: 'user', content: [{ type: 'text', text: 'fixture' }], timestamp: 1 };
  await runAgentLoop([prompt], { messages: [], tools: [tool] }, {
    model, toolExecution, convertToLlm: async messages => messages,
    beforeToolCall: async () => { hookCalls++; },
    finishTurn: async ({ message }) => { terminalReason = message.stopReason; return { action: 'end' }; },
  }, async () => {}, controller.signal, (selected, context, options) => stream(selected, context, {
    ...options, apiKey: `e30.${tokenPayload}.fixture`, transport: 'sse',
    fetch: async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }),
    onProviderStreamEvent(event) { if (event.type === 'response.completed') controller.abort(); },
  }));
  assert.equal(terminalReason, 'toolUse', 'the test must actually reach a completed tool call');
  assert.equal(hookCalls, 0, 'Stop must prevent extension hooks for this tool call');
  assert.equal(toolCalls, 0, 'Stop must prevent tool execution');
});
