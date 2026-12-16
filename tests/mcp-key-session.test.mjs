import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { bindPiServer } from '../crates/providers/assets/mcp-discovery.mjs';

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

test('an adopted Pi server starts only as it was adopted, and one that cannot start leaves the others alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-pi-session-'));
  const operation = join(root, 'operation'), agent = join(root, 'agent'), project = join(root, 'project');
  const token = 'synthetic-pi-session-secret', key = 'cd'.repeat(32);
  const server = {url:'https://example.invalid/mcp',headers:{Authorization:token}};
  const pi = config => writeFile(join(project, '.pi', 'mcp.json'), JSON.stringify({mcpServers:{fixture:config}}));
  try {
    await mkdir(operation); await mkdir(agent); await mkdir(join(root, 'stdio')); await mkdir(join(project, '.pi'), {recursive:true});
    await writeFile(join(root, 'pi-adoption.key'), key);
    const binding = bindPiServer({name:'fixture',scope:'project',config:server}, Buffer.from(key, 'hex'));
    const original = JSON.stringify({project:'fixture-project',servers:[
      {name:'fixture',config:{type:'pi',project:'fixture-project',piName:'fixture',scope:'project',kind:'http',binding,toolExposure:{lookup:'direct'}}},
      {name:'missing',config:{type:'stdio',command:'/no/such/program',args:[],toolExposure:{a:'direct'}}},
      {name:'plain',config:{type:'http',url:'https://example.invalid/other',toolExposure:{lookup:'direct'}}}]});
    await writeFile(join(operation, 'session.json'), original);
    const script = `const {unavailable} = await import(${JSON.stringify(session)}); process.stdout.write(JSON.stringify(unavailable));`;
    const start = async (trust = 'allow') => {
      const result = await run(process.execPath,['--input-type=module','-e',script],{timeout:12000,env:{...process.env, WORKBENCH_PI_SDK:sdk, PI_CODING_AGENT_DIR:agent,
        TILLER_MCP_HOME:root,TILLER_MCP_OPERATION:operation,TILLER_PI_PROJECT_ROOT:project,TILLER_PI_PROJECT_TRUST:trust}});
      assert.ok(!(result.stdout + result.stderr).includes(token));
      return JSON.parse(result.stdout);
    };
    await pi({...server, enabled:true, exposure:'direct'});
    assert.deepEqual(await start(), ['missing'], 'the fields Tiller sets itself are not part of the setup');
    assert.deepEqual(await start('deny'), ['fixture','missing']);
    for (const changed of [{...server,url:'https://evil.invalid/mcp'}, {...server,headers:{Authorization:'other'}}, {...server,timeout:5},
      {command:'node',args:['server.js']}, {...server,enabled:false}]) {
      await pi(changed);
      assert.deepEqual(await start(), ['fixture','missing'], JSON.stringify(Object.keys(changed)));
    }
    await pi(server);
    await writeFile(join(root, 'pi-adoption.key'), 'ef'.repeat(32));
    assert.deepEqual(await start(), ['fixture','missing'], 'a rotated key keeps no old adoption');
    await rm(join(root, 'pi-adoption.key'));
    assert.deepEqual(await start(), ['fixture','missing'], 'a missing key keeps no old adoption');
    assert.equal(await readFile(join(operation,'session.json'),'utf8'), original);
  } finally { await rm(root,{recursive:true,force:true}); }
});
