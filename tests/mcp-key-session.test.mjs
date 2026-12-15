import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const run = promisify(execFile);
const session = new URL('../crates/providers/assets/mcp-session.mjs', import.meta.url).href;
const sdk = process.env.WORKBENCH_PI_SDK ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));

test('session startup consumes an ephemeral synthetic key without persisting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-mcp-key-session-'));
  const operation = join(root, 'operation');
  const token = 'synthetic-session-value';
  const nonce = 'fixture-nonce';
  const broker = createServer(client => client.once('data', bytes => {
    assert.equal(bytes.toString(), `${nonce}\n`);
    client.end(JSON.stringify({TOKEN:token}));
  }));
  try {
    await mkdir(operation); await mkdir(join(root,'stdio'));
    const original = JSON.stringify({project:'fixture', servers:[{name:'fixture',config:{type:'http',url:'https://example.invalid/mcp',headerKeyRefs:{Authorization:{key:'TOKEN',prefix:'Bearer '}},toolExposure:{lookup:'direct'}}}]});
    await writeFile(join(operation,'session.json'), original);
    await new Promise(resolve => broker.listen(join(operation,'keys.sock'),resolve));
    const script = `await import(${JSON.stringify(session)}); process.stdout.write(JSON.stringify({socket:process.env.TILLER_MCP_KEY_SOCKET,nonce:process.env.TILLER_MCP_KEY_NONCE}));`;
    const {stdout,stderr} = await run(process.execPath,['--input-type=module','-e',script],{timeout:12000,env:{...process.env,
      WORKBENCH_PI_SDK:sdk,TILLER_MCP_HOME:root,TILLER_MCP_OPERATION:operation,
      TILLER_MCP_KEY_SOCKET:join(operation,'keys.sock'),TILLER_MCP_KEY_NONCE:nonce}});
    assert.deepEqual(JSON.parse(stdout),{});
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    assert.equal(await readFile(join(operation,'session.json'),'utf8'),original);
  } finally {
    await new Promise(resolve => broker.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('adopted Pi connector resolves in memory only while project trust holds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-pi-session-'));
  const operation = join(root, 'operation'), agent = join(root, 'agent'), project = join(root, 'project');
  const token = 'synthetic-pi-session-secret';
  try {
    await mkdir(operation); await mkdir(agent); await mkdir(join(project, '.pi'), {recursive:true});
    await writeFile(join(project, '.pi', 'mcp.json'), JSON.stringify({mcpServers:{fixture:{url:'https://example.invalid/mcp',headers:{Authorization:token}}}}));
    const original = JSON.stringify({project:'fixture-project',servers:[{name:'fixture',config:{type:'pi',project:'fixture-project',piName:'fixture',scope:'project',kind:'http',toolExposure:{lookup:'direct'}}}]});
    await writeFile(join(operation, 'session.json'), original);
    const script = `await import(${JSON.stringify(session)}); process.stdout.write('ok');`;
    const env = {...process.env, WORKBENCH_PI_SDK:sdk, PI_CODING_AGENT_DIR:agent,TILLER_MCP_HOME:root,
      TILLER_MCP_OPERATION:operation,TILLER_PI_PROJECT_ROOT:project};
    const result = await run(process.execPath,['--input-type=module','-e',script],{timeout:12000,env:{...env,TILLER_PI_PROJECT_TRUST:'allow'}});
    assert.equal(result.stdout,'ok');
    assert.ok(!result.stderr.includes(token));
    assert.equal(await readFile(join(operation,'session.json'),'utf8'), original);
    await assert.rejects(run(process.execPath,['--input-type=module','-e',script],{timeout:12000,env:{...env,TILLER_PI_PROJECT_TRUST:'deny'}}));
  } finally { await rm(root,{recursive:true,force:true}); }
});
