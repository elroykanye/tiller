import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentSession } from '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-MM3LKT73.js';
import { stream } from '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/openai-codex-responses-JQR3IK2C.js';

for (const [mode, stop] of [['parallel', true], ['sequential', true], ['parallel', false], ['sequential', false]]) {
  test(`bundled agent ${mode} tool call ${stop ? 'after Stop' : 'normally'}`, { timeout: 10000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'tiller-bundled-agent-'));
    const model = { id: 'fixture-model', api: 'openai-codex-responses', provider: 'openai-codex', baseUrl: 'https://unused.invalid',
      reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 4096, maxTokens: 128 };
    const tokenPayload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-only' } })).toString('base64url');
    const item = { type: 'function_call', id: 'item', call_id: 'call', name: 'fixture_tool', arguments: '{}' };
    const events = [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { status: 'completed', output: [] } },
    ];
    let session;
    try {
      ({ session } = await createAgentSession({ cwd: root, agentDir: root, model }));
      const agent = session.agent;
      let hookCalls = 0, toolCalls = 0, terminalReason;
      agent.toolExecution = mode;
      agent.state.tools = [{ name: 'fixture_tool', label: 'Fixture', description: 'Fixture only',
        parameters: { type: 'object', properties: {} },
        async execute() { toolCalls++; return { content: [], details: {} }; } }];
      agent.beforeToolCall = async () => { hookCalls++; };
      agent.finishTurn = async ({ message }) => { terminalReason = message.stopReason; return { action: 'end' }; };
      agent.streamFunction = (selected, context, options) => stream(selected, context, {
        ...options, apiKey: `e30.${tokenPayload}.fixture`, transport: 'sse',
        fetch: async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        }),
        onProviderStreamEvent(event) { if (stop && event.type === 'response.completed') agent.abort(); },
      });
      await agent.prompt('fixture');
      assert.equal(terminalReason, 'toolUse', 'the provider terminal must carry the tool call');
      assert.equal(hookCalls, stop ? 0 : 1);
      assert.equal(toolCalls, stop ? 0 : 1);
    } finally {
      session?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
}
