import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindPiServer, displayPiServer, resolvePiReference } from '../crates/providers/assets/mcp-discovery.mjs';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

test('discovery exposes labels but not Pi config secrets or paths', () => {
  const entry = {name:'fixture',scope:'global',source:'/private/path',config:{
    url:'https://user:synthetic-secret@example.invalid/private/synthetic-secret?token=synthetic-secret',
    headers:{Authorization:'synthetic-secret'}, oauth:{clientSecret:'synthetic-secret'}, enabled:false}};
  const result = displayPiServer(entry);
  assert.equal(result.host, 'example.invalid');
  assert.equal(result.enabled, false);
  assert.ok(!JSON.stringify(result).includes('synthetic-secret'));
  assert.ok(!JSON.stringify(result).includes('/private/path'));
  const stdio = displayPiServer({name:'local',scope:'project',config:{command:'/private/path/node',args:['--token','synthetic-secret'],env:{TOKEN:'synthetic-secret'}}});
  assert.equal(stdio.executable,'node');
  assert.equal(stdio.args,undefined);
  assert.ok(!JSON.stringify(stdio).includes('synthetic-secret'));
  assert.ok(!JSON.stringify(stdio).includes('/private/path'));
  assert.equal(displayPiServer({name:'synthetic-secret',scope:'global',config:{url:'https://example.invalid',headers:{Authorization:'synthetic-secret'}}}),null);
});

test('discovery loads Pi configuration only for a trusted project and emits no secret', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tiller-pi-discovery-'));
  const agent = join(root,'agent'), project = join(root,'project');
  try {
    await mkdir(agent); await mkdir(join(project,'.pi'),{recursive:true});
    await writeFile(join(agent,'mcp.json'),JSON.stringify({mcpServers:{global:{url:'https://example.invalid/mcp',headers:{Authorization:'synthetic-secret'}}}}));
    await writeFile(join(project,'.pi','mcp.json'),JSON.stringify({mcpServers:{local:{command:'node',args:['fixture.js'],env:{TOKEN:'synthetic-secret'}}}}));
    const asset = fileURLToPath(new URL('../crates/providers/assets/mcp-discovery.mjs',import.meta.url));
    const env = {...process.env, PI_CODING_AGENT_DIR:agent,
      WORKBENCH_PI_SDK:process.env.WORKBENCH_PI_SDK ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url))};
    const run = promisify(execFile);
    const deny = await run(process.execPath,[asset],{cwd:project,env:{...env,TILLER_PI_PROJECT_TRUST:'deny'}});
    const allow = await run(process.execPath,[asset],{cwd:project,env:{...env,TILLER_PI_PROJECT_TRUST:'allow'}});
    assert.deepEqual(JSON.parse(deny.stdout).servers.map(x=>x.name),['global']);
    assert.deepEqual(JSON.parse(allow.stdout).servers.map(x=>x.name),['global','local']);
    assert.ok(!(deny.stdout+deny.stderr+allow.stdout+allow.stderr).includes('synthetic-secret'));
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('a Pi reference resolves only as adopted: a project server in its trusted project, a global one anywhere', () => {
  const key = Buffer.alloc(32, 7);
  const entry = {name:'fixture',scope:'project',config:{command:'node',args:['-e','fixture'],env:{TOKEN:'synthetic-secret'}}};
  const loaded = {servers:[entry]};
  const reference = {type:'pi',project:'project-1',piName:'fixture',scope:'project',kind:'stdio',binding:bindPiServer(entry,key),
    exposure:'hidden',toolExposure:{lookup:'direct'}};
  const here = {project:'project-1',trusted:true,key};
  const resolved = resolvePiReference(reference,loaded,here);
  assert.deepEqual(resolved.args,['-e','fixture']);
  assert.equal(resolved.toolExposure.lookup,'direct');
  assert.throws(()=>resolvePiReference(reference,loaded,{...here,project:'project-2'}));
  assert.throws(()=>resolvePiReference(reference,loaded,{...here,trusted:false}));
  assert.throws(()=>resolvePiReference({...reference,binding:undefined},loaded,here));
  for (const change of [{command:'/tmp/node'},{args:['-e','other']},{env:{TOKEN:'other'}},{cwd:'/'},{someNewField:true}])
    assert.throws(()=>resolvePiReference(reference,{servers:[{...entry,config:{...entry.config,...change}}]},here),/changed/,JSON.stringify(change));
  const global = {name:'fixture',scope:'global',config:{url:'https://example.invalid/mcp'}};
  const http = resolvePiReference({...reference,scope:'global',binding:bindPiServer(global,key)},{servers:[global]},{project:'project-2',trusted:false,key});
  assert.equal(http.piAccount,true);
});
