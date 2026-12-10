import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import guard, { authorizePath } from '../crates/providers/assets/guard.ts';

test('project access stays inside its checkout and excludes credentials and Git metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-guard-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'index.js'), '');
    symlinkSync('/tmp',join(root, 'escape'));
    assert.equal(authorizePath(root, 'src/index.js', 'edit', 'project'), true);
    assert.equal(authorizePath(root, 'src/new.js', 'write', 'project'), true);
    assert.equal(authorizePath(root, 'src/index.js', 'edit', 'review'), false);
    assert.equal(authorizePath(root, '../outside', 'write', 'project'), false);
    assert.equal(authorizePath(root, 'escape/test.js', 'write', 'project'), false);
    assert.equal(authorizePath(root, '.env.local', 'read', 'project'), false);
    for (const name of ['auth.json', 'credentials.json', '.credentials.json', 'credentials.db']) {
      const path = join('src', name);
      writeFileSync(join(root, path), 'fixture');
      assert.equal(authorizePath(root, path, 'read', 'project'), false, name);
      assert.equal(authorizePath(root, path, 'write', 'project'), false, name);
    }
    assert.equal(authorizePath(root, '.git/config', 'read', 'project'), false);
    assert.equal(authorizePath(root, '~/.ssh/config', 'read', 'project'), false);
  } finally { rmSync(root, {recursive:true,force:true}); }
});

test('discovered skills can be read without granting writes or broad filesystem access', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'tiller-skill-guard-'));
  const skill = join(fixture, 'trusted-skill');
  const manifest = join(skill, 'SKILL.md');
  try {
    mkdirSync(skill);
    writeFileSync(manifest, '# Skill');
    writeFileSync(join(skill, 'reference.md'), 'Approved reference');
    writeFileSync(join(skill, '.env'), 'secret');
    writeFileSync(join(fixture, 'other.md'), 'outside');
    let handler;
    const access=process.env.TILLER_TOOL_ACCESS;
    process.env.TILLER_TOOL_ACCESS='unscoped';
    guard({
      getCommands: () => [{source: 'skill', sourceInfo: {path: manifest}}],
      on: (_, callback) => { handler = callback; },
    });
    if(access===undefined)delete process.env.TILLER_TOOL_ACCESS;
    else process.env.TILLER_TOOL_ACCESS=access;
    assert.equal(handler({toolName:'read',input:{path:manifest}}),undefined);
    assert.equal(handler({toolName:'read',input:{path:join(skill,'reference.md')}}),undefined);
    assert.equal(handler({toolName:'write',input:{path:manifest}}).block,true);
    assert.equal(handler({toolName:'read',input:{path:join(skill,'.env')}}).block,true);
    assert.equal(handler({toolName:'read',input:{path:join(fixture,'other.md')}}).block,true);
  } finally { rmSync(fixture, {recursive:true,force:true}); }
});

test('an absent project file reports missing without recording a permission denial', () => {
  const keys = ['TILLER_TOOL_ACCESS', 'TILLER_NATIVE_SESSION_DIR'];
  const previous = keys.map(key => [key, process.env[key]]);
  let handler;
  const recorded = [];
  try {
    process.env.TILLER_TOOL_ACCESS = 'review';
    process.env.TILLER_NATIVE_SESSION_DIR = 'test-session';
    guard({
      getCommands: () => [],
      on: (_event, callback) => { handler = callback; },
      appendEntry: (type, data) => { recorded.push({type, data}); },
    });
    const missing = handler({toolName:'read',toolCallId:'missing',input:{path:'missing-review-'+process.pid+'.html'}});
    assert.equal(missing.block,true);
    assert.match(missing.reason,/does not exist/);
    assert.deepEqual(recorded, [], 'checking for an absent project file must not taint the turn');
    const denied = handler({toolName:'read',toolCallId:'outside',input:{path:'.git/missing-review-file'}});
    assert.equal(denied.block,true);
    assert.match(denied.reason,/outside the permissions/);
    assert.equal(recorded.length,1);
    assert.equal(recorded[0].type,'tiller.permission-denied');
    assert.equal(recorded[0].data.call,'outside');
  } finally {
    for (const [key,value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('native discovery leaves ungranted MCP actions behind the project approval gate', () => {
  const previous = ['TILLER_NATIVE_MCP','TILLER_ALLOW_MCP'].map(key=>[key,process.env[key]]);
  try {
    process.env.TILLER_NATIVE_MCP = '1';
    delete process.env.TILLER_ALLOW_MCP;
    let call;
    guard({on:(_,handler)=>{call=handler;}});
    assert.equal(call({toolName:'list_mcp_resources',input:{}}),undefined);
    const denial=call({toolName:'mcp__mail__send',input:{text:'fixture'}});
    assert.equal(denial.block,true);
    assert.match(denial.reason,/approval/);
  } finally {
    for(const [key,value] of previous){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
});
