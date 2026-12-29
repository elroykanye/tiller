import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('workflow failures are failed Pi tool results and successes remain successful', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-workflow-errors-'));
  const socket = join(dir, 'workflow.sock');
  let response = { error: 'The project is unavailable.' };
  const server = createServer((stream) => stream.once('data', () => stream.end(JSON.stringify(response))));
  await new Promise((resolve) => server.listen(socket, resolve));
  const previous = { ...process.env };
  try {
    process.env.TILLER_CHAT_WORKFLOW = socket;
    process.env.TILLER_CHAT_CAN_ASK = '1';
    const { default: configure } = await import('../crates/providers/assets/chat-workflow.mjs');
    const tools = new Map();
    configure({ registerTool: (tool) => tools.set(tool.name, tool), on: () => {} });
    const run = () => tools.get('tiller_list_chats').execute('fixture', {}, undefined);
    const rejected = await run();
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /project is unavailable/);
    response = { chats: [] };
    const success = await run();
    assert.notEqual(success.isError, true);
    assert.deepEqual(JSON.parse(success.content[0].text), { chats: [] });
    await new Promise((resolve) => server.close(resolve));
    const disconnected = await run();
    assert.equal(disconnected.isError, true);
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    process.env = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
