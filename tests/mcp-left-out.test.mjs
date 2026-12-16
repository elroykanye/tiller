// A terminal session has no running app to hand it saved keys. A server that needs one is left out by name; the others start.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const run = promisify(execFile);
const session = new URL('../crates/providers/assets/mcp-session.mjs', import.meta.url).href;
const sdk = process.env.WORKBENCH_PI_SDK ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));

test('without the running app, only the server that needs a saved key is left out, and it is named', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-left-out-'));
  const operation = join(root, 'operation');
  try {
    await mkdir(operation); await mkdir(join(root, 'stdio'));
    await writeFile(join(operation, 'session.json'), JSON.stringify({project:'fixture', servers:[
      {name:'needs-key',config:{type:'http',url:'https://example.invalid/mcp',headerKeyRefs:{Authorization:{key:'TOKEN',prefix:'Bearer '}},toolExposure:{lookup:'direct'}}},
      {name:'plain',config:{type:'http',url:'https://example.invalid/other',toolExposure:{lookup:'direct'}}}]}));
    const env = {...process.env, WORKBENCH_PI_SDK:sdk, TILLER_MCP_HOME:root, TILLER_MCP_OPERATION:operation};
    delete env.TILLER_MCP_KEY_SOCKET; delete env.TILLER_MCP_KEY_NONCE;
    // What Pi shows when the session starts: the real extension, with a Pi that records its handlers and notices.
    const script = `const {unavailable, default:configure} = await import(${JSON.stringify(session)});
      const started = [], notices = [];
      // Every other call the extensions make on Pi is accepted and ignored.
      const ignored = Object.fromEntries(['appendEntry', 'getActiveTools', 'getAllTools', 'getMcpServers', 'registerCommand', 'registerMcpServer', 'registerTool', 'registerToolRenderer', 'setActiveTools'].map(name => [name, () => undefined]));
      configure({...ignored, on:(event, run) => { if (event === 'session_start') started.push(run); }, events:{on() {}, emit() {}}});
      const ctx = {hasUI:true, cwd:process.cwd(), ui:{notify:(text, kind) => notices.push([text, kind]), setStatus() {}}};
      // The notice does not wait for a server to connect; Pi's own start handler is not part of this test.
      await started[0]({type:'session_start'}, ctx);
      process.stdout.write(JSON.stringify({unavailable, notices})); process.exit(0);`;
    const start = async extra => JSON.parse((await run(process.execPath, ['--input-type=module','-e',script], {timeout:12000, env:{...env, ...extra}})).stdout);
    assert.deepEqual(await start(), {unavailable:['needs-key'], notices:[[
      'Not available in this terminal session: needs-key. It needs a saved key, which only the Tiller window can use. Open this chat in Tiller to use it.', 'warning']]});
    await assert.rejects(start({TILLER_MCP_KEY_SOCKET:join(operation, 'gone.sock'), TILLER_MCP_KEY_NONCE:'fixture'}), /Key handoff failed/,
      'in the app, a promised key that does not arrive still stops the start');
  } finally { await rm(root, {recursive:true, force:true}); }
});
