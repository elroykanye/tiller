// A terminal session has no running app to hand it saved keys. A server that needs one is left out by name; the others start.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { watchStart } from '../crates/providers/assets/mcp-left-out.mjs';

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

// Every server that does not take part in a turn is written down with a reason code, never with its own words.
test('a turn names each server that was left out or did not start, and why, and the others start', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-left-out-')), home = join(root, 'profile', 'connectors'), operation = join(root, 'operation');
  const http = await new Promise(resolve => { const made = createServer((request, response) => { response.writeHead(request.url === '/key' || request.url === '/sign-in' ? 401 : 404).end('fixture-own-words'); }); made.listen(0, '127.0.0.1', () => resolve(made)); });
  const at = path => `http://127.0.0.1:${http.address().port}${path}`;
  try {
    await mkdir(operation); await mkdir(home, {recursive:true});
    const good = join(root, 'good.mjs');
    await writeFile(good, `#!${process.execPath}
import {createInterface} from 'node:readline';
createInterface({input:process.stdin}).on('line', line => { const {id, method} = JSON.parse(line); if (id === undefined) return;
  const result = method === 'initialize' ? {protocolVersion:'2025-06-18', capabilities:{tools:{}}, serverInfo:{name:'good', version:'1'}} : {tools:[{name:'lookup', inputSchema:{type:'object'}}]};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0', id, result}) + '\\n'); });`, {mode:0o755});
    const local = (name, command, more = {}) => ({name, config:{type:'stdio', command, args:[], toolExposure:{lookup:'direct'}, ...more}});
    const remote = (name, url, more = {}) => ({name, config:{type:'http', url, toolExposure:{lookup:'direct'}, ...more}});
    await writeFile(join(operation, 'session.json'), JSON.stringify({project:'fixture', servers:[
      local('good', good), local('absent', '/no/such/program'), local('folder', good, {mounts:['/no/such/folder']}), local('stops', '/usr/bin/false'),
      local('valueless', good, {variables:{TOKEN:null}}), local('keyless', good, {envKeyRefs:{TOKEN:'OTHER'}}),
      {name:'moved', config:{type:'pi', project:'fixture', piName:'moved', scope:'project', kind:'http', binding:'0'.repeat(64), toolExposure:{lookup:'direct'}}},
      remote('away', 'http://127.0.0.1:9/mcp'), remote('refuses', at('/key'), {headers:{Authorization:'Bearer fixture-value'}}), remote('asks', at('/sign-in')),
    ]}));
    const socket = join(root, 'keys.sock'), keys = createSocket(client => client.once('data', () => client.end('{}')));
    await new Promise(resolve => keys.listen(socket, resolve));
    const script = `const {default:configure} = await import(${JSON.stringify(session)});
      const handlers = [], registered = [];
      const ignored = Object.fromEntries(['appendEntry', 'getActiveTools', 'getAllTools', 'getMcpServers', 'registerCommand', 'registerMcpServer', 'registerToolRenderer', 'setActiveTools'].map(name => [name, () => []]));
      configure({...ignored, registerTool:tool => registered.push(tool.name), on:(event, run) => handlers.push([event, run]), events:{on() {}, emit() {}}});
      const ctx = {hasUI:false, cwd:process.cwd(), ui:{notify() {}, setStatus() {}}};
      for (const event of ['session_start', 'before_agent_start']) for (const [name, run] of handlers) if (name === event) await run({type:event, systemPromptOptions:{sections:{}}}, ctx);
      process.stdout.write(JSON.stringify(registered)); process.exit(0);`;
    const {stdout, stderr} = await run(process.execPath, ['--input-type=module', '-e', script], {timeout:60000, env:{...process.env, WORKBENCH_PI_SDK:sdk,
      TILLER_MCP_HOME:home, TILLER_MCP_OPERATION:operation, TILLER_MCP_KEY_SOCKET:socket, TILLER_MCP_KEY_NONCE:'fixture', PI_CODING_AGENT_DIR:join(root, 'agent')}});
    await new Promise(resolve => keys.close(resolve));
    assert.deepEqual(JSON.parse(stdout), ['mcp__good__lookup'], stderr);
    const text = await readFile(join(operation, 'left-out.json'), 'utf8');
    assert.deepEqual(JSON.parse(text), {absent:'program', folder:'folder', stops:'not-started', valueless:'key', keyless:'key', moved:'pi',
      away:'not-reached', refuses:'refused', asks:'sign-in'});
    assert.ok(!/fixture|no\/such/.test(text), text);
  } finally { await new Promise(resolve => http.close(resolve)); await rm(root, {recursive:true, force:true}); }
});

test('a server that is slow to answer is named as such, and not once it has answered', () => {
  const seen = []; let deliver;
  const raw = {stderr:''}, transport = {onMessage(listener) { deliver = listener; }, async start() {}, async send() {}, async close() {}};
  const watched = watchStart(transport, {raw, local:true}, state => seen.push(state));
  assert.deepEqual(seen, ['slow']);
  return (async () => {
    await watched.send({jsonrpc:'2.0', id:1, method:'initialize'}); deliver({jsonrpc:'2.0', id:1, result:{capabilities:{tools:{}}}});
    assert.deepEqual(seen, ['slow'], 'its tools are not known yet');
    await watched.send({jsonrpc:'2.0', id:2, method:'tools/list'}); deliver({jsonrpc:'2.0', id:2, result:{tools:[]}});
    await watched.close();
    assert.deepEqual(seen, ['slow', undefined], 'closing a server that worked is no failed start');
  })();
});
