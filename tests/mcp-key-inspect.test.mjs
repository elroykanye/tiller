import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer as httpServer } from 'node:http';
import { createServer as socketServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { bindPiServer } from '../crates/providers/assets/mcp-discovery.mjs';

const run = promisify(execFile);
const sdk = process.env.WORKBENCH_PI_SDK ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));
const manage = fileURLToPath(new URL('../crates/providers/assets/mcp-manage.mjs', import.meta.url));

test('inspection sends a synthetic named key without writing it to config or output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-mcp-key-inspect-'));
  const token = 'synthetic-only-test-value';
  const nonce = 'fixture-nonce';
  let requests = 0;
  const http = httpServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    requests++;
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = ''; for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    if (message.id === undefined) return res.writeHead(202).end();
    const result = message.method === 'initialize'
      ? {protocolVersion:message.params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'fixture',version:'1'}}
      : {tools:[{name:'lookup', description:'fixture', inputSchema:{type:'object'}}]};
    res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  const socket = socketServer(client => client.once('data', data => {
    assert.equal(data.toString(), `${nonce}\n`);
    client.end(JSON.stringify({TOKEN:token}));
  }));
  try {
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => socket.listen(join(dir,'keys.sock'), resolve));
    await mkdir(join(dir,'stdio'));
    const config = JSON.stringify({mcpServers:{example:{type:'http',url:`http://127.0.0.1:${http.address().port}/mcp`,headerKeyRefs:{Authorization:{key:'TOKEN',prefix:'Bearer '}}}}});
    await writeFile(join(dir,'mcp.json'), config);
    const {stdout, stderr} = await run(process.execPath,[manage,'list','--json'],{timeout:12000,env:{...process.env,
      WORKBENCH_PI_SDK:sdk,TILLER_MCP_HOME:dir,TILLER_MCP_OPERATION:dir,
      TILLER_MCP_KEY_SOCKET:join(dir,'keys.sock'),TILLER_MCP_KEY_NONCE:nonce}});
    assert.equal(JSON.parse(stdout).servers[0].state, 'connected');
    assert.deepEqual(JSON.parse(stdout).servers[0].tools, ['lookup']);
    assert.ok(requests > 0);
    assert.equal(await readFile(join(dir,'mcp.json'),'utf8'),config);
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
  } finally {
    await new Promise(resolve => http.close(resolve));
    await new Promise(resolve => socket.close(resolve));
    await rm(dir,{recursive:true,force:true});
  }
});

test('inspection resolves a trusted Pi reference without persisting its configuration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-pi-inspect-'));
  const token = 'synthetic-pi-inspect-secret';
  const project = join(dir,'project'), agent = join(dir,'agent');
  const http = httpServer(async (req,res) => {
    assert.equal(req.headers.authorization,token);
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body=''; for await (const chunk of req) body+=chunk;
    const message=JSON.parse(body);
    if (message.id === undefined) return res.writeHead(202).end();
    const result=message.method === 'initialize' ? {protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}} : {tools:[{name:'lookup',inputSchema:{type:'object'}}]};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  try {
    await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
    await mkdir(join(dir,'stdio')); await mkdir(agent); await mkdir(join(project,'.pi'),{recursive:true});
    await writeFile(join(project,'.pi','mcp.json'),JSON.stringify({mcpServers:{example:{url:`http://127.0.0.1:${http.address().port}/mcp`,headers:{Authorization:token}}}}));
    await writeFile(join(dir,'pi-adoption.key'),'ab'.repeat(32));
    const binding=bindPiServer({name:'example',scope:'project',config:{url:`http://127.0.0.1:${http.address().port}/mcp`,headers:{Authorization:token}}},Buffer.from('ab'.repeat(32),'hex'));
    const config=JSON.stringify({mcpServers:{example:{type:'pi',project:'fixture',piName:'example',scope:'project',kind:'http',binding}}});
    await writeFile(join(dir,'mcp.json'),config);
    const env={...process.env,WORKBENCH_PI_SDK:sdk,PI_CODING_AGENT_DIR:agent,TILLER_MCP_HOME:dir,TILLER_MCP_OPERATION:dir,TILLER_PI_PROJECT_ROOT:project,TILLER_PI_PROJECT_TRUST:'allow'};
    const {stdout,stderr}=await run(process.execPath,[manage,'list','--json'],{timeout:12000,env});
    assert.equal(JSON.parse(stdout).servers[0].state,'connected');
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    assert.equal(await readFile(join(dir,'mcp.json'),'utf8'),config);
    await assert.rejects(run(process.execPath,[manage,'list','--json'],{timeout:12000,env:{...env,TILLER_PI_PROJECT_TRUST:'deny'}}),
      error => JSON.parse(error.stdout).servers[0].state === 'unavailable');
  } finally { await new Promise(resolve=>http.close(resolve)); await rm(dir,{recursive:true,force:true}); }
});

test('a local server that stops at once is told apart from a remote one, without its own words', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-mcp-dead-'));
  try {
    await mkdir(join(dir,'stdio'));
    const list = async (config) => {
      await writeFile(join(dir,'mcp.json'), JSON.stringify({mcpServers:{dead:config}}));
      const env = {...process.env, WORKBENCH_PI_SDK:sdk, TILLER_MCP_HOME:dir, TILLER_MCP_OPERATION:dir};
      const failure = await run(process.execPath,[manage,'list','--json'],{timeout:20000,env}).then(() => assert.fail('connected'), error => error);
      assert.ok(!failure.stdout.includes('tok_FAKE123'), failure.stdout);
      return JSON.parse(failure.stdout).servers[0];
    };
    assert.deepEqual(await list({type:'stdio',command:'node',args:['-e','console.error("tok_FAKE123"); process.exit(1)']}),
      {name:'dead',state:'failed',tools:[],error:'Did not start.'});
    assert.equal((await list({type:'http',url:'http://127.0.0.1:1/mcp'})).error, 'Could not connect.');
  } finally { await rm(dir,{recursive:true,force:true}); }
});

// "python3 /path/server.py" with the file gone said only "did not start" (on-screen check, 18 Dec). The check names
// the argument's place; never its text, which can hold a key (Reviewer, 18 Dec).
test('inspection names the place of a file missing from a local server command, not the argument', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-mcp-missing-'));
  try {
    await mkdir(join(dir,'stdio'));
    const gone = '/nonexistent-tiller-check/sk-fixture-0123456789abcdef'; // a made-up, key-shaped placeholder
    await writeFile(join(dir,'mcp.json'), JSON.stringify({mcpServers:{local:{type:'stdio',command:'/bin/sh',args:['-e', gone]}}}));
    const result = await run(process.execPath,[manage,'list','--json'],{timeout:12000,env:{...process.env,
      WORKBENCH_PI_SDK:sdk,TILLER_MCP_HOME:dir,TILLER_MCP_OPERATION:dir}}).catch(error => error);
    assert.doesNotMatch(result.stdout, /sk-fixture/);
    assert.deepEqual(JSON.parse(result.stdout).servers[0], {name:'local', state:'unavailable', tools:[], file:{problem:'missing', argument:2}});
  } finally { await rm(dir, {recursive:true, force:true}); }
});
