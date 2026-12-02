import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const assets = new URL('../crates/providers/assets/', import.meta.url);
const sdk = new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url);

test('Pi requests configured OAuth scopes, completes browser sign-in, and safely cancels a second login', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'tiller-mcp-oauth-'));
  let root;
  let challenge;
  let callbacks = 0;
  let registrations = 0;
  let authorizationScope;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, root);
    const send = (data, status = 200) => {
      response.writeHead(status, {'Content-Type':'application/json'});
      response.end(JSON.stringify(data));
    };
    switch (url.pathname) {
      case '/.well-known/oauth-protected-resource':
        return send({resource:root+'/mcp',authorization_servers:[root]});
      case '/.well-known/oauth-protected-resource/pending-mcp':
        return send({resource:root+'/pending-mcp',authorization_servers:[root]});
      case '/.well-known/oauth-authorization-server':
        return send({
          issuer:root,authorization_endpoint:root+'/authorize',token_endpoint:root+'/token',
          registration_endpoint:root+'/register',
          response_types_supported:['code'],grant_types_supported:['authorization_code'],
          token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],
        });
      case '/register': {
        let body = '';
        for await (const chunk of request) body += chunk;
        registrations++;
        return send({...JSON.parse(body),client_id:'fixture-dynamic-client'},201);
      }
      case '/authorize': {
        challenge = url.searchParams.get('code_challenge');
        authorizationScope = url.searchParams.get('scope');
        const redirect = new URL(url.searchParams.get('redirect_uri'));
        redirect.searchParams.set('code','fixture-code');
        redirect.searchParams.set('state',url.searchParams.get('state'));
        response.writeHead(302, {Location:redirect.href}).end();
        return;
      }
      case '/token': {
        let body = '';
        for await (const chunk of request) body += chunk;
        const form = new URLSearchParams(body);
        const verifier = form.get('code_verifier');
        if (form.get('code') !== 'fixture-code' || !verifier ||
          createHash('sha256').update(verifier).digest('base64url') !== challenge) {
          return send({error:'invalid_grant'}, 400);
        }
        callbacks++;
        return send({access_token:'fixture-token',token_type:'Bearer',expires_in:3600});
      }
      case '/mcp': {
        if (request.headers.authorization !== 'Bearer fixture-token') {
          response.writeHead(401, {'WWW-Authenticate':'Bearer resource_metadata="'+root+'/.well-known/oauth-protected-resource"'});
          return response.end();
        }
        if (request.method !== 'POST') return response.writeHead(405).end();
        let body = '';
        for await (const chunk of request) body += chunk;
        const message = JSON.parse(body);
        if (message.id === undefined) return response.writeHead(202).end();
        if (message.method === 'initialize') return send({jsonrpc:'2.0',id:message.id,result:{
          protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'oauth-fixture',version:'1'},
        }});
        if (message.method === 'tools/list') return send({jsonrpc:'2.0',id:message.id,result:{tools:[
          {name:'lookup',description:'Look up a fixture',inputSchema:{type:'object'}},
        ]}});
        return send({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Method missing'}});
      }
      case '/pending-mcp':
        response.writeHead(401, {'WWW-Authenticate':'Bearer resource_metadata="'+root+'/.well-known/oauth-protected-resource/pending-mcp"'});
        return response.end();
      default: return response.writeHead(404).end();
    }
  });
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    root = 'http://127.0.0.1:'+server.address().port;
    await mkdir(join(folder,'stdio'));
    await writeFile(join(folder,'mcp.json'),JSON.stringify({mcpServers:{
      example:{url:root+'/mcp',oauth:{scope:'lookup send'}},
    }}));
    // This browser double follows Pi's authorization URL to the real OAuth callback.
    await writeFile(join(folder,'xdg-open'), '#!'+process.execPath+'\nfetch(process.argv[2]).then(async response => { await response.text(); });\n', {mode:0o700});
    const env = {
      ...process.env, PATH:folder+delimiter+process.env.PATH, WORKBENCH_PI_SDK:fileURLToPath(sdk),
      TILLER_MCP_HOME:folder, TILLER_MCP_OPERATION:folder,
    };
    const call = (...args) => run(process.execPath,[fileURLToPath(new URL('mcp-manage.mjs',assets)),...args],{
      env:args[0]==='login'?{...env,TILLER_MCP_CANCELLABLE:'1'}:env,timeout:12000,
    });
    const status = async () => JSON.parse((await call('list','--json')).stdout).servers[0];
    await assert.rejects(call('list','--json'), error => JSON.parse(error.stdout).servers[0].state === 'needs-auth');
    await call('login','example','--timeout','8');
    assert.equal(callbacks,1);
    assert.equal(registrations,1);
    assert.equal(authorizationScope,'lookup send');
    assert.deepEqual((await status()).tools,['lookup']);
    assert.match(await readFile(join(folder,'mcp-auth.json'),'utf-8'),/fixture-token/);

    const config = join(folder,'mcp.json');
    const original = await readFile(config,'utf-8');
    const servers = JSON.parse(original);
    servers.mcpServers.pending = {url:root+'/pending-mcp',oauth:{clientId:'test-public-client'}};
    await writeFile(config,JSON.stringify(servers));
    const opened = join(folder,'opened-url');
    await writeFile(join(folder,'xdg-open'), '#!'+process.execPath+'\nrequire("node:fs").writeFileSync('+JSON.stringify(opened)+',process.argv[2]);\n', {mode:0o700});
    const pending = spawn(process.execPath,[fileURLToPath(new URL('mcp-manage.mjs',assets)),'login','pending','--timeout','6'],
      {env:{...env,TILLER_MCP_CANCELLABLE:'1'},stdio:['pipe','ignore','ignore']});
    const exit = new Promise((resolve,reject) => { pending.once('error',reject);pending.once('exit',resolve); });
    let authorization;
    for (let attempt=0;attempt<160&&!authorization;attempt++) {
      authorization=await readFile(opened,'utf-8').catch(error=>{
        if(error.code==='ENOENT')return undefined;
        throw error;
      });
      if (!authorization) await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.ok(authorization,'Pi opened the second browser sign-in');
    const redirect = new URL(new URL(authorization).searchParams.get('redirect_uri'));
    pending.stdin.end();
    assert.equal(await exit,75,'closing the control pipe let Pi cancel cooperatively');
    await assert.rejects(fetch(redirect,{signal:AbortSignal.timeout(1000)}));
    assert.equal(callbacks,1);
    await writeFile(config,original);
    assert.deepEqual((await status()).tools,['lookup']);
    await call('logout','example');
    await assert.rejects(call('list','--json'), error => JSON.parse(error.stdout).servers[0].state === 'needs-auth');
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(folder,{recursive:true,force:true});
  }
});
