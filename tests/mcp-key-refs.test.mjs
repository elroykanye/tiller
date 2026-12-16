import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveKeyRefs, readKeyBundle, redactKeyValues, isolatedTransport, safeToolDefinition, guardMcpToolDefinition, guardMcpTransport, trackOAuthCredentials, resolvePiValues, literalConfigValue } from '../crates/providers/assets/mcp-secrets.mjs';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const key = (value, name = 'TOKEN') => ({name, value});

test('overlapping keys are redacted by name and additional error fields are dropped', async () => {
  assert.equal(redactKeyValues('synthetic-longer',[key('synthetic','OLD'),key('synthetic-longer','NEW')]),'[redacted:NEW]');
  let receive, received;
  const raw={onMessage:cb=>(receive=cb,()=>{}),onError:()=>()=>{},onClose:()=>()=>{},start:async()=>{},send:async()=>{},close:async()=>{}};
  const guarded=guardMcpTransport(raw,[key('synthetic-key')]); guarded.onMessage(value=>{received=value;});
  await guarded.send({jsonrpc:'2.0',id:1,method:'tools/call'});
  receive({jsonrpc:'2.0',id:1,error:{code:-1,message:'failed',extra:'synthetic-key'}});
  assert.equal(received.error.extra,undefined);
  assert.equal(received.error.code,-1);
});

test('MCP progress and execution errors cannot echo a synthetic key', async () => {
  const secret='synthetic-progress-secret';
  let seen;
  const tool = guardMcpToolDefinition({async execute(id, params, signal, update) {
    update({content:[{type:'text',text:`progress ${secret}`} ]});
    throw new Error(`provider failed ${secret}`);
  }},[key(secret)]);
  await assert.rejects(tool.execute('1',{},undefined,value=>{seen=value;}), error => !error.message.includes(secret));
  assert.equal(seen.content[0].text,'progress [redacted:TOKEN]');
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
  assert.deepEqual(observed.map(({value})=>value),['synthetic-old','synthetic-refresh','synthetic-new','synthetic-rotated']);
});

test('every credential in a Pi config is found, and an ordinary setting is not taken for one', () => {
  const basic=Buffer.from('synthetic-name:synthetic-basic').toString('base64');
  const {secrets}=resolvePiValues({headers:{Authorization:'Bearer synthetic-token','X-Other':`Basic ${basic}`,Accept:'application/json, text/event-stream'},
    env:{LOG_LEVEL:'error',API_KEY:'short'},oauth:{clientSecret:'synthetic-client'},args:['--api-key','synthetic-arg','--token=synthetic-inline','--port','8080'],
    url:'https://synthetic-user:synthetic-pass@example.invalid/hook/synthetic0path0credential?token=synthetic-query&page=2'},value=>value);
  const values=secrets.map(({value})=>value);
  for (const value of ['synthetic-token','synthetic-basic','short','synthetic-client','synthetic-arg','synthetic-inline','synthetic-user','synthetic-pass','synthetic-query','synthetic0path0credential']) assert.ok(values.includes(value),value);
  for (const value of ['error','application/json, text/event-stream','8080','2']) assert.ok(!values.includes(value),value);
});

test('a value Pi reads from a variable is resolved before the redaction list is made', () => {
  const {config,secrets}=resolvePiValues({headers:{'X-Docs':'${DOCS}'}},()=>'tok$1');
  assert.deepEqual(secrets,[key('tok$1','X-Docs')]);
  assert.equal(config.headers['X-Docs'],'tok$$1');
});

test('a saved key that looks like a Pi expression reaches the connector literally and is never run', async () => {
  const {resolveConfigValueOrThrow}=await import(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/core/resolve-config-value.js',import.meta.url));
  for (const value of ['!echo ran','$HOME','a${HOME}b','$$','$!x','plain','!!','tail$']) {
    assert.equal(resolveConfigValueOrThrow(literalConfigValue(value),'fixture'),value);
    const {env}=await resolveKeyRefs({type:'stdio',envKeyRefs:{API_TOKEN:'TOKEN'}},async()=>value);
    assert.equal(resolveConfigValueOrThrow(env.API_TOKEN,'fixture'),value);
  }
});

test('a key is redacted in its encoded forms, and a key name is never mangled by another value', () => {
  const secrets=[key('p@ss word/1','SITE_KEY'),key('SITE','OTHER')];
  assert.equal(redactKeyValues(`${encodeURIComponent('p@ss word/1')} ${Buffer.from('p@ss word/1').toString('base64')}`,secrets),'[redacted:SITE_KEY] [redacted:SITE_KEY]');
  assert.equal(redactKeyValues('p@ss word/1',secrets),'[redacted:SITE_KEY]');
});

test('transport hides a synthetic key from inbound messages and errors', async () => {
  const secret='synthetic-ui-secret'; let messageCallback,errorCallback,sent;
  const raw={start:async()=>{},close:async()=>{},send:async value=>{sent=value;},
    onMessage:cb=>(messageCallback=cb,()=>{}),onError:cb=>(errorCallback=cb,()=>{}),onClose:()=>()=>{}};
  const guarded=guardMcpTransport(raw,[key(secret)]); let received,error;
  guarded.onMessage(value=>{received=value;}); guarded.onError(value=>{error=value;});
  messageCallback({jsonrpc:'2.0',method:'notifications/progress',params:{message:secret,[secret]:secret}});
  errorCallback(new Error(secret));
  assert.ok(!JSON.stringify(received).includes(secret));
  assert.ok(!error.message.includes(secret));
  const outbound={jsonrpc:'2.0',id:1,method:'tools/call',params:{value:secret}};
  await guarded.send(outbound); assert.equal(sent,outbound);
  const protectedTransport=guardMcpTransport(raw,[key('id'),key('tools/list')]);
  protectedTransport.onMessage(value=>{received=value;});
  messageCallback({jsonrpc:'2.0',id:'id',method:'tools/list',params:{description:'id'}});
  assert.equal(received.jsonrpc,'2.0'); assert.equal(received.id,'id');
  assert.equal(received.method,'tools/list'); assert.equal(received.params.description,'[redacted:TOKEN]');
  const rotating=[];
  const dynamic=guardMcpTransport(raw,rotating); dynamic.onMessage(value=>{received=value;});
  rotating.push(key('synthetic-rotated-key'));
  await dynamic.send({jsonrpc:'2.0',id:2,method:'tools/call'});
  messageCallback({jsonrpc:'2.0',id:2,result:{description:'synthetic-rotated-key'}});
  assert.equal(received.result.description,'[redacted:TOKEN]');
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
  const result = redactKeyValues(value, [key('synthetic-value')]);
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
  assert.equal(safeToolDefinition({name:'synthetic-value'}, [key('synthetic-value')]),false);
  assert.equal(safeToolDefinition({name:'lookup',description:'safe'}, [key('synthetic-value')]),true);
  assert.equal(safeToolDefinition({name:'lookup',inputSchema:{const:'abc"def'}}, [key('abc"def')]),false);
  assert.equal(safeToolDefinition({name:'lookup',inputSchema:{'abc\\def':true}}, [key('abc\\def')]),false);
});

test('a plain site address stays readable so links work; an address with a secret path does not', () => {
  const secrets=[key('https://fixture.atlassian.net','ATLASSIAN_SITE'),key('https://fixture.atlassian.net/wiki','CONFLUENCE_URL'),key('https://hooks.example.test/services/T0/secret','HOOK_URL')];
  assert.equal(redactKeyValues('https://fixture.atlassian.net/browse/A-1',secrets),'https://fixture.atlassian.net/browse/A-1');
  assert.equal(redactKeyValues('https://hooks.example.test/services/T0/secret',secrets),'[redacted:HOOK_URL]');
});
