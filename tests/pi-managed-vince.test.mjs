import assert from 'node:assert/strict';
import {copyFile,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {registerManagedVince} from '../crates/providers/assets/native-shell.mjs';

const sdk=await import(process.env.TILLER_TEST_PI_SDK ?? '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js');

test('managed Vince sees only the protected project view and reports unverified evidence',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-vince-tools-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project'),profile=join(fixture,'profile');
  const runtime=join(profile,'managed-vince/releases/vince-fixture');
  await mkdir(join(runtime,'python/bin'),{recursive:true});
  await mkdir(join(profile,'managed-vince/store/saved-task'),{recursive:true});
  await writeFile(join(profile,'managed-vince/store/saved-task/verification-ledger.md'),'# Managed ledger\n## Resume\n');
  await copyFile('/usr/bin/python3',join(runtime,'python/bin/python3.12'));
  await mkdir(join(runtime,'gate'),{recursive:true});
  execFileSync('/usr/bin/python3',['-I','-S','-c',
    'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
    'crates/desktop/vince/vince-gate-0.15.2.zip',join(runtime,'gate')]);
  await mkdir(join(project,'.vince'),{recursive:true}); await mkdir(join(project,'tasks'));
  await mkdir(join(project,'.secrets'));
  await writeFile(join(project,'.vince/profile.md'),'Safe project profile');
  await writeFile(join(project,'tasks/verification-ledger.md'),'# Ledger\n## Resume\n');
  await writeFile(join(project,'.secrets/verification-ledger.md'),'PRIVATE_FIXTURE');
  await symlink('../.secrets',join(project,'secret-link'));
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',project,...args],{
    env:{HOME:fixture,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1'},encoding:'utf8',stdio:'pipe'});
  git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
  const helper=join(fixture,'helper');
  await writeFile(helper,`#!/bin/sh\nprintf '%s\\n' '${runtime}'\n`,{mode:0o755});
  const old=process.env.TILLER_VINCE_HELPER; process.env.TILLER_VINCE_HELPER=helper;
  t.after(()=>{if(old===undefined)delete process.env.TILLER_VINCE_HELPER;else process.env.TILLER_VINCE_HELPER=old;});
  const tools=new Map();
  assert.equal(registerManagedVince({registerTool(value){tools.set(value.name,value);}},sdk,project,profile,{commandCache:join(profile,'cache')}),true);
  const run=(name,args)=>tools.get(name).execute('fixture',args,undefined,undefined,{});
  const context=JSON.parse((await run('vince_project_context',{})).content[0].text);
  assert.equal(context.status,'unverified');
  assert.equal(context.result.head,git('rev-parse','HEAD').trim());
  assert.equal(context.result.knowledge.profile.excerpt,'Safe project profile');
  const task=JSON.parse((await run('vince_validate_task',{task:'tasks'})).content[0].text);
  assert.equal(task.status,'unverified');
  const managed=JSON.parse((await run('vince_validate_task',{task:'saved-task',location:'managed_store'})).content[0].text);
  assert.equal(managed.status,'unverified');
  await assert.rejects(run('vince_validate_task',{task:'../.secrets'}));
  await assert.rejects(run('vince_validate_task',{task:'secret-link'}));
});
