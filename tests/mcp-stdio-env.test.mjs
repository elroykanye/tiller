import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardMcpTransport, isolatedTransport } from '../crates/providers/assets/mcp-secrets.mjs';
import { pathToFileURL } from 'node:url';

test('real Pi stdio transport passes declared env but not parent-only values', async () => {
  const sdk = process.env.WORKBENCH_PI_SDK
    ? pathToFileURL(process.env.WORKBENCH_PI_SDK)
    : new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url);
  const {createDefaultTransport} = await import(new URL('extensions/mcp/runtime.js',sdk));
  const dir = await mkdtemp(join(tmpdir(),'tiller-mcp-env-'));
  const path = join(dir,'observed.json');
  const original = process.env.TILLER_FIXTURE_PARENT_ONLY;
  process.env.TILLER_FIXTURE_PARENT_ONLY = 'synthetic-parent';
  const source = `require('node:fs').writeFileSync(${JSON.stringify(path)},JSON.stringify({parent:process.env.TILLER_FIXTURE_PARENT_ONLY,token:process.env.TOKEN}));setTimeout(()=>{},10000)`;
  const entry = {name:'fixture',config:{command:process.execPath,args:['-e',source],env:{TOKEN:'synthetic-child'}}};
  const transport = isolatedTransport(createDefaultTransport,entry,dir,undefined);
  try {
    await transport.start();
    let result;
    for (let i=0;i<100 && !result;i++) {
      result = await readFile(path,'utf8').catch(()=>undefined);
      if (!result) await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(result,'the fixture child started');
    assert.deepEqual(JSON.parse(result),{token:'synthetic-child'});
  } finally {
    await transport.close();
    if (original === undefined) delete process.env.TILLER_FIXTURE_PARENT_ONLY;
    else process.env.TILLER_FIXTURE_PARENT_ONLY = original;
    await rm(dir,{recursive:true,force:true});
  }
});

test('real Pi connection does not expose a synthetic stdio stderr key on failure', async () => {
  const sdk = process.env.WORKBENCH_PI_SDK ? pathToFileURL(process.env.WORKBENCH_PI_SDK) : new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url);
  const {createDefaultTransport, McpServerConnection} = await import(new URL('extensions/mcp/runtime.js',sdk));
  const token='synthetic-stderr-key';
  const entry={name:'fixture',scope:'extension',source:'Tiller',config:{command:process.execPath,args:['-e',"process.stderr.write(process.env.TOKEN);process.exit(1)"],env:{TOKEN:token}}};
  const connection = new McpServerConnection({entry,cwd:tmpdir(),onTools:()=>{},onChange:()=>{},
    credentials:{forServer:()=>undefined},createTransport:(server,cwd,auth)=>guardMcpTransport(isolatedTransport(createDefaultTransport,server,cwd,auth),[token])});
  try {
    await assert.rejects(connection.getClient(), error=>!error.message.includes(token));
    assert.ok(!String(connection.error).includes(token));
  } finally { await connection.close(); }
});
