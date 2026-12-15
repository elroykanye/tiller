import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveKeyRefs, readKeyBundle, redactKeyValues, isolatedTransport, safeToolDefinition, guardMcpToolDefinition, guardMcpTransport, trackOAuthCredentials, configSecretValues } from '../crates/providers/assets/mcp-secrets.mjs';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('overlapping keys and additional error fields are fully redacted', () => {
  assert.equal(redactKeyValues('synthetic-longer',['synthetic','synthetic-longer']),'[REDACTED]');
  let receive, received;
  const raw={onMessage:cb=>(receive=cb,()=>{}),onError:()=>()=>{},onClose:()=>()=>{},start:async()=>{},send:async()=>{},close:async()=>{}};
  guardMcpTransport(raw,['synthetic-key']).onMessage(value=>{received=value;});
  receive({jsonrpc:'2.0',id:1,error:{code:-1,message:'failed',extra:'synthetic-key'}});
  assert.equal(received.error.extra,'[REDACTED]');
  assert.equal(received.error.code,-1);
});

test('MCP progress and execution errors cannot echo a synthetic key', async () => {
  const secret='synthetic-progress-secret';
  let seen;
  const tool = guardMcpToolDefinition({async execute(id, params, signal, update) {
    update({content:[{type:'text',text:`progress ${secret}`} ]});
    throw new Error(`provider failed ${secret}`);
  }},[secret]);
  await assert.rejects(tool.execute('1',{},undefined,value=>{seen=value;}), error => !error.message.includes(secret));
  assert.equal(seen.content[0].text,'progress [REDACTED]');
});

test('guarded MCP execution preserves the tool receiver', async () => {
  const original={name:'fixture',execute() { return this.name; }};
  assert.equal(await guardMcpToolDefinition(original,[]).execute('1',{},undefined,undefined),'fixture');
});

test('OAuth credential tracking covers initial and rotated synthetic tokens', async () => {
  const observed=[];
  const store={load:()=>({tokens:{access_token:'synthetic-old',refresh_token:'synthetic-refresh'}}),save:()=>{},withRefreshLock:fn=>fn()};
  const credentials={forServer:()=>store,tokens:()=>({access_token:'synthetic-new'}),remove:()=>false};
  const wrapped=trackOAuthCredentials(credentials,observed);
  await wrapped.forServer('fixture','https://example.invalid').load();
  wrapped.tokens('fixture','https://example.invalid');
  await wrapped.forServer('fixture','https://example.invalid').save({tokens:{access_token:'synthetic-rotated'}});
  assert.deepEqual(observed,['synthetic-old','synthetic-refresh','synthetic-new','synthetic-rotated']);
});

test('Pi config secret candidates include bearer token, OAuth secret and URL credentials', () => {
  const secrets=configSecretValues({headers:{Authorization:'Bearer synthetic-token'},oauth:{clientSecret:'synthetic-client'},url:'https://synthetic-user:synthetic-pass@example.invalid/mcp?token=synthetic-query'});
  for (const value of ['synthetic-token','synthetic-client','synthetic-user','synthetic-pass','synthetic-query']) assert.ok(secrets.includes(value));
});

test('transport hides a synthetic key from inbound messages and errors', async () => {
  const secret='synthetic-ui-secret'; let messageCallback,errorCallback,sent;
  const raw={start:async()=>{},close:async()=>{},send:async value=>{sent=value;},
    onMessage:cb=>(messageCallback=cb,()=>{}),onError:cb=>(errorCallback=cb,()=>{}),onClose:()=>()=>{}};
  const guarded=guardMcpTransport(raw,[secret]); let received,error;
  guarded.onMessage(value=>{received=value;}); guarded.onError(value=>{error=value;});
  messageCallback({jsonrpc:'2.0',method:'notifications/progress',params:{message:secret,[secret]:secret}});
  errorCallback(new Error(secret));
  assert.ok(!JSON.stringify(received).includes(secret));
  assert.ok(!error.message.includes(secret));
  const outbound={jsonrpc:'2.0',id:1,method:'tools/call',params:{value:secret}};
  await guarded.send(outbound); assert.equal(sent,outbound);
  const protectedTransport=guardMcpTransport(raw,['id','tools/list']);
  protectedTransport.onMessage(value=>{received=value;});
  messageCallback({jsonrpc:'2.0',id:'id',method:'tools/list',params:{description:'id'}});
  assert.equal(received.jsonrpc,'2.0'); assert.equal(received.id,'id');
  assert.equal(received.method,'tools/list'); assert.equal(received.params.description,'[REDACTED]');
  const rotating=[];
  const dynamic=guardMcpTransport(raw,rotating); dynamic.onMessage(value=>{received=value;});
  rotating.push('synthetic-rotated-key');
  messageCallback({jsonrpc:'2.0',id:2,result:{description:'synthetic-rotated-key'}});
  assert.equal(received.result.description,'[REDACTED]');
});

test('resolves HTTP headers and stdio env in memory without mutating input', async () => {
  const server = { type:'http', url:'https://example.invalid', headerKeyRefs:{Authorization:{key:'TOKEN',prefix:'Bearer '}} };
  const result = await resolveKeyRefs(server, async key => key === 'TOKEN' ? 'synthetic-value' : undefined);
  assert.equal(result.headers.Authorization, 'Bearer synthetic-value');
  assert.equal(result.headerKeyRefs, undefined);
  assert.equal(server.headers, undefined);
  const stdio = await resolveKeyRefs({type:'stdio', command:'example', envKeyRefs:{API_TOKEN:'TOKEN'}}, async () => 'synthetic-value');
  assert.equal(stdio.env.API_TOKEN, 'synthetic-value');
  assert.equal(stdio.envKeyRefs, undefined);
});

test('missing and unsafe references fail without exposing a value', async () => {
  await assert.rejects(resolveKeyRefs({type:'http',headerKeyRefs:{Authorization:{key:'TOKEN',prefix:''}}}, async () => undefined), /key/i);
  await assert.rejects(resolveKeyRefs({type:'stdio',envKeyRefs:{PATH:'TOKEN'}}, async () => 'synthetic-value'), /reference/i);
});

test('reads a synthetic one-use key bundle from a private socket', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-mcp-test-'));
  const path = join(dir, 'keys.sock');
  const server = createServer(socket => socket.once('data', data => {
    assert.equal(data.toString(), 'fixture-nonce\n');
    socket.end(JSON.stringify({TOKEN:'synthetic-value'}));
  }));
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(path, resolve));
    assert.deepEqual(await readKeyBundle(path, 'fixture-nonce'), {TOKEN:'synthetic-value'});
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive:true, force:true});
  }
});

test('redacts synthetic keys from nested connector output', () => {
  const value = { text:'Bearer synthetic-value', nested:['synthetic-value', {value:'x synthetic-value y'}] };
  const result = redactKeyValues(value, ['synthetic-value']);
  assert.ok(!JSON.stringify(result).includes('synthetic-value'));
  assert.equal(value.nested[0], 'synthetic-value');
});

test('stdio transport does not inherit unrelated parent environment', () => {
  class FixtureTransport { constructor(options) { this.options = options; } }
  const make = () => new FixtureTransport({command:'fixture',env:{TOKEN:'synthetic-value'}});
  const result = isolatedTransport(make, {config:{command:'fixture'}}, '/', undefined);
  assert.equal(result.options.inheritEnv, false);
  assert.equal(result.options.env.TOKEN, 'synthetic-value');
});

test('tool metadata containing a named key is rejected', () => {
  assert.equal(safeToolDefinition({name:'lookup',description:'synthetic-value'}, ['synthetic-value']),false);
  assert.equal(safeToolDefinition({name:'lookup',description:'safe'}, ['synthetic-value']),true);
  assert.equal(safeToolDefinition({name:'lookup',description:'abc"def'}, ['abc"def']),false);
  assert.equal(safeToolDefinition({name:'lookup',schema:{'abc\\def':true}}, ['abc\\def']),false);
});
