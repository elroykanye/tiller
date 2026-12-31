import assert from 'node:assert/strict';
import {copyFile,link,mkdir,mkdtemp,readFile,rename,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const sdk=await import(process.env.TILLER_TEST_PI_SDK ?? '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const {Agent}=await import(process.env.TILLER_TEST_PI_CORE ?? '../crates/desktop/pi/node_modules/@earendil-works/pi-agent-core/dist/index.js');
const {createAssistantMessageEventStream}=await import(process.env.TILLER_TEST_PI_AI ?? '../crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/index.js');
import {registerProjectShell} from '../crates/providers/assets/native-shell.mjs';

test('Git inspection hides tracked secrets and Bash cannot open the object store',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-git-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(project,'runtime-state');
  await mkdir(project);
  await mkdir(state);
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',project,...args],{
    env:{PATH:'/usr/bin:/bin',HOME:fixture,GIT_CONFIG_NOSYSTEM:'1'},stdio:'pipe',
  });
  git('init','--quiet');
  await writeFile(join(project,'answer'),'before\n');
  await writeFile(join(project,'.env'),'PRIVATE_TRACKED_FIXTURE\n');
  await writeFile(join(state,'receipt'),'PRIVATE_RUNTIME_FIXTURE\n');
  await writeFile(join(project,'replace-me'),'public line\n');
  git('add','answer','.env','replace-me','runtime-state/receipt');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial fixture');
  git('config','fixture.private','private fixture');
  await writeFile(join(project,'.git/hooks/private-fixture'),'private fixture');
  await writeFile(join(project,'answer'),'after\n');
  const tools=new Map();
  registerProjectShell({registerTool(value){tools.set(value.name,value);}},sdk,project,state,undefined,
    {commandCache:join(state,'command-cache')});
  const run=command=>tools.get('bash').execute('fixture',{command},undefined,undefined,{});
  const inspect=async (view,options={})=>{
    const result=await tools.get('git_inspect').execute(view,{view,...options},undefined,undefined,{});
    assert.equal(result.structuredContent.exit_code,0,result.content[0].text);
    return result.content[0].text;
  };
  const status=await inspect('status');
  const diff=await inspect('diff');
  assert.match(status,/ M answer/);
  assert.match(diff,/\+after/);
  assert.doesNotMatch(status+diff,/\.env|PRIVATE_TRACKED_FIXTURE|runtime-state|PRIVATE_RUNTIME_FIXTURE/);
  assert.match(await inspect('log'),/Initial fixture/);
  const hidden=await tools.get('git_inspect').execute('hidden',{view:'diff',paths:['.env']},undefined,undefined,{});
  assert.notEqual(hidden.structuredContent.exit_code,0);
  const absent=await run('test ! -e .git && test ! -e /tiller-git-objects && ! git show HEAD:.env');
  assert.equal(absent.structuredContent.exit_code,0,absent.content[0].text);
  assert.notEqual((await run('git add answer')).structuredContent.exit_code,0);
  assert.equal(git('diff','--cached','--name-only').toString(),'');
  await rm(join(project,'replace-me'));
  await mkdir(join(project,'replace-me'));
  await writeFile(join(project,'replace-me/.env'),'PRIVATE_DIR_FIXTURE\n');
  git('add','-A','--','replace-me');
  const filtered=await inspect('staged_diff');
  assert.match(filtered,/-public line/);
  assert.doesNotMatch(filtered,/\.env|PRIVATE_DIR_FIXTURE/);

  const worktree=join(fixture,'worktree');
  git('worktree','add','--detach',worktree,'HEAD');
  await writeFile(join(worktree,'answer'),'worktree change\n');
  await writeFile(join(worktree,'runtime-state/receipt'),'PRIVATE_WORKTREE_FIXTURE\n');
  const metadata=await stat(worktree,{bigint:true});
  const grant={id:'0123456789abcdef0123456789abcdef',path:worktree,
    device:String(metadata.dev),inode:String(metadata.ino),command:true};
  registerProjectShell({registerTool(value){tools.set(value.name,value);}},sdk,project,state,()=>[grant],
    {commandCache:join(state,'command-cache')});
  assert.match(await inspect('status',{root_id:grant.id}),/ M answer/);
  assert.match(await inspect('diff',{root_id:grant.id}),/\+worktree change/);
  assert.doesNotMatch(await inspect('diff',{root_id:grant.id}),
    /runtime-state|PRIVATE_RUNTIME_FIXTURE|PRIVATE_WORKTREE_FIXTURE/);
  assert.match(await inspect('log',{root_id:grant.id}),/Initial fixture/);
  registerProjectShell({registerTool(value){tools.set(value.name,value);}},sdk,worktree,state,undefined,
    {commandCache:join(state,'command-cache')});
  const ungranted=await run('test ! -e .git && ! git rev-parse --git-dir');
  assert.equal(ungranted.structuredContent.exit_code,0,ungranted.content[0].text);
  const ungrantedGit=await tools.get('git_inspect').execute('ungranted',{view:'status'},undefined,undefined,{});
  assert.notEqual(ungrantedGit.structuredContent.exit_code,0);
});

test('Git inspection stays inside a nested project in a repository',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-git-nested-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const repository=join(fixture,'repository');
  const project=join(repository,'project');
  const state=join(fixture,'private');
  await mkdir(project,{recursive:true});
  await mkdir(state);
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',repository,...args],{
    env:{PATH:'/usr/bin:/bin',HOME:fixture,GIT_CONFIG_NOSYSTEM:'1'},stdio:'pipe',
  }).toString();
  git('init','--quiet');
  await writeFile(join(project,'visible.txt'),'original\n');
  await writeFile(join(project,'.env'),'nested secret before\n');
  await writeFile(join(repository,'sibling.txt'),'outside original\n');
  git('add','.');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial fixture');
  await writeFile(join(project,'visible.txt'),'inside change\n');
  await writeFile(join(project,'.env'),'nested secret after\n');
  await writeFile(join(repository,'sibling.txt'),'outside private change\n');
  const tools=new Map();
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,project,state,undefined,
    {commandCache:join(state,'command-cache')});
  for(const view of ['status','diff','log']) {
    const result=await tools.get('git_inspect').execute(view,{view},undefined,undefined,{});
    assert.equal(result.structuredContent.exit_code,0,result.content[0].text);
    assert.match(result.content[0].text,view==='log'?/Initial fixture/:/visible\.txt/);
    assert.doesNotMatch(result.content[0].text,/sibling|outside private|\.env|nested secret/);
  }
  const escape=await tools.get('git_inspect').execute('escape',
    {view:'diff',paths:['../sibling.txt']},undefined,undefined,{});
  assert.notEqual(escape.structuredContent.exit_code,0);
  const stage=tools.get('git_stage');
  const rejected=await stage.execute('escape',{paths:['../sibling.txt']},undefined,undefined,{});
  assert.notEqual(rejected.structuredContent.exit_code,0);
  const result=await stage.execute('stage',{paths:['visible.txt']},undefined,undefined,{});
  assert.equal(result.structuredContent.exit_code,0,result.content[0].text);
  assert.equal(git('diff','--cached','--name-only'),'project/visible.txt\n');
  const args={paths:['visible.txt'],message:'Nested change',author_name:'Fixture',
    author_email:'fixture@example.invalid'};
  git('add','sibling.txt');
  const commit=tools.get('git_commit');
  const mixed=await commit.execute('mixed',args,undefined,undefined,{});
  assert.notEqual(mixed.structuredContent.exit_code,0);
  git('restore','--staged','sibling.txt');
  const committed=await commit.execute('commit',args,undefined,undefined,{});
  assert.equal(committed.structuredContent.exit_code,0,committed.content[0].text);
  assert.equal(git('show','--format=','--name-only','HEAD'),'project/visible.txt\n');
  assert.match(git('diff','--name-only'),/sibling\.txt/);
  const linked=join(fixture,'linked');
  git('worktree','add','-b','nested-lane',linked,'HEAD');
  await writeFile(join(linked,'project/visible.txt'),'linked change\n');
  const source=await stat(repository,{bigint:true});
  const grant={id:'0123456789abcdef0123456789abcdef',path:repository,
    device:String(source.dev),inode:String(source.ino),command:true,edit:true};
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,join(linked,'project'),state,
    undefined,{commandCache:join(state,'command-cache')});
  const missingGrant=await tools.get('git_inspect').execute('ungranted',{view:'diff'},undefined,undefined,{});
  assert.notEqual(missingGrant.structuredContent.exit_code,0);
  const wrongSource=join(fixture,'other-repository');
  await mkdir(wrongSource);
  execFileSync('/usr/bin/git',['init','--quiet',wrongSource],{stdio:'pipe'});
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,join(linked,'project'),state,
    ()=>({roots:[],gitSource:wrongSource}),{commandCache:join(state,'command-cache')});
  const mismatch=await tools.get('git_inspect').execute('mismatch',{view:'diff'},undefined,undefined,{});
  assert.notEqual(mismatch.structuredContent.exit_code,0);
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,join(linked,'project'),state,
    ()=>({roots:[],gitSource:project}),{commandCache:join(state,'command-cache')});
  const managed=await tools.get('git_inspect').execute('managed',{view:'diff'},undefined,undefined,{});
  assert.equal(managed.structuredContent.exit_code,0,managed.content[0].text);
  assert.match(managed.content[0].text,/\+linked change/);
  const shell=await tools.get('bash').execute('shell',
    {command:`test ! -e '${repository}' && test ! -e /tiller-git-objects`},undefined,undefined,{});
  assert.equal(shell.structuredContent.exit_code,0,shell.content[0].text);
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,join(linked,'project'),state,
    ()=>[grant],{commandCache:join(state,'command-cache')});
  const linkedDiff=await tools.get('git_inspect').execute('linked',{view:'diff'},undefined,undefined,{});
  assert.equal(linkedDiff.structuredContent.exit_code,0,linkedDiff.content[0].text);
  assert.match(linkedDiff.content[0].text,/\+linked change/);
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,join(linked,'project'),state,
    ()=>({roots:[],gitSource:project}),{commandCache:join(state,'command-cache')});
  const linkedStage=await tools.get('git_stage').execute('linked',{paths:['visible.txt']},undefined,undefined,{});
  assert.equal(linkedStage.structuredContent.exit_code,0,linkedStage.content[0].text);
  const linkedCommit=await tools.get('git_commit').execute('linked',args,undefined,undefined,{});
  assert.equal(linkedCommit.structuredContent.exit_code,0,linkedCommit.content[0].text);
  assert.equal(git('-C',linked,'show','--format=','--name-only','HEAD'),'project/visible.txt\n');
});

test('Git tools stage and commit the selected paths in real repositories and worktrees',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-git-stage-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(fixture,'private');
  await mkdir(project);
  await mkdir(state);
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',project,...args],{
    env:{PATH:'/usr/bin:/bin',HOME:fixture,GIT_CONFIG_NOSYSTEM:'1'},stdio:'pipe',
  }).toString();
  git('init','--quiet');
  await writeFile(join(project,'answer.txt'),'old answer\n');
  await mkdir(join(project,'removed'));
  await writeFile(join(project,'removed/first'),'first\n');
  await writeFile(join(project,'removed/second'),'second\n');
  git('add','answer.txt','removed');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial fixture');
  await writeFile(join(project,'answer.txt'),'new answer\n');
  await writeFile(join(project,'.gitattributes'),'answer.txt filter=tiller-fixture\n');
  git('config','filter.tiller-fixture.clean','touch /tiller-git-index/filter-ran; cat');
  await writeFile(join(project,'unrelated.txt'),'leave unstaged\n');
  await writeFile(join(project,'.env'),'private fixture\n');
  const tools=new Map();
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,project,state,undefined,
    {commandCache:join(state,'command-cache')});
  const stage=tools.get('git_stage');
  assert.ok(stage,'The native project tool loadout should include Git staging.');
  await rm(join(project,'removed'),{recursive:true});
  const missingDirectory=await stage.execute('directory',{paths:['removed']},undefined,undefined,{});
  assert.notEqual(missingDirectory.structuredContent.exit_code,0,missingDirectory.content[0].text);
  assert.equal(git('diff','--cached','--name-only'),'');
  const denied=await stage.execute('blocked',{paths:['answer.txt','.env']},undefined,undefined,{});
  assert.notEqual(denied.structuredContent.exit_code,0,denied.content[0].text);
  assert.equal(git('diff','--cached','--name-only'),'');
  const result=await stage.execute('approved',{paths:['answer.txt']},undefined,undefined,{});
  assert.equal(result.structuredContent.exit_code,0,result.content[0].text);
  assert.equal(git('diff','--cached','--name-only'),'answer.txt\n');
  assert.equal(git('show',':answer.txt'),'new answer\n');
  await assert.rejects(stat(join(project,'.git/filter-ran')),{code:'ENOENT'});
  git('config','--unset','filter.tiller-fixture.clean');
  assert.match(git('status','--short'),/\?\? unrelated.txt/);
  assert.equal(await readFile(join(project,'.env'),'utf8'),'private fixture\n');
  const worktree=join(fixture,'worktree');
  git('worktree','add','-b','worktree-stage',worktree,'HEAD');
  await rm(join(worktree,'answer.txt'));
  const metadata=await stat(worktree,{bigint:true});
  const grant={id:'0123456789abcdef0123456789abcdef',path:worktree,
    device:String(metadata.dev),inode:String(metadata.ino),edit:true,command:true};
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,project,state,()=>[grant],
    {commandCache:join(state,'command-cache')});
  const linked=await tools.get('git_stage').execute('worktree',{paths:['answer.txt'],root_id:grant.id},
    undefined,undefined,{});
  assert.equal(linked.structuredContent.exit_code,0,linked.content[0].text);
  assert.equal(git('-C',worktree,'diff','--cached','--name-status'),'D\tanswer.txt\n');
  assert.equal(git('show',':answer.txt'),'new answer\n');
  const commit=tools.get('git_commit');
  const args={paths:['answer.txt'],message:'Verify local commit',author_name:'Fixture',
    author_email:'fixture@example.invalid'};
  const linkedCommit=await commit.execute('worktree-commit',{...args,root_id:grant.id},
    undefined,undefined,{});
  assert.equal(linkedCommit.structuredContent.exit_code,0,linkedCommit.content[0].text);
  assert.equal(git('-C',worktree,'show','--format=','--name-status','HEAD'),'D\tanswer.txt\n');
  assert.equal(git('show','HEAD:answer.txt'),'old answer\n');
  git('add','unrelated.txt');
  const before=git('rev-parse','HEAD');
  const refused=await commit.execute('mixed',args,undefined,undefined,{});
  assert.notEqual(refused.structuredContent.exit_code,0,refused.content[0].text);
  assert.equal(git('rev-parse','HEAD'),before);
  assert.equal(git('diff','--cached','--name-only'),'answer.txt\nunrelated.txt\n');
  git('restore','--staged','unrelated.txt');
  await writeFile(join(project,'.git/hooks/reference-transaction'),
    '#!/bin/sh\ntouch /tiller-git-index/reference-hook-ran\nexit 1\n',{mode:0o700});
  const committed=await commit.execute('commit',args,undefined,undefined,{});
  assert.equal(committed.structuredContent.exit_code,0,committed.content[0].text);
  assert.equal(git('log','-1','--format=%s'),'Verify local commit\n');
  assert.equal(git('show','HEAD:answer.txt'),'new answer\n');
  await assert.rejects(stat(join(project,'.git/reference-hook-ran')),{code:'ENOENT'});
  assert.match(git('status','--short'),/\?\? unrelated.txt/);
  const sha256=join(fixture,'sha256');
  await mkdir(sha256);
  git('-C',sha256,'init','--quiet','--object-format=sha256');
  await writeFile(join(sha256,'answer.txt'),'untracked\n');
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,sha256,state,undefined,
    {commandCache:join(state,'command-cache')});
  const format=await tools.get('git_stage').execute('sha256',{paths:['answer.txt']},undefined,undefined,{});
  assert.notEqual(format.structuredContent.exit_code,0);
  assert.match(format.content[0].text,/standard SHA-1 repository/);
  assert.equal(git('-C',sha256,'diff','--cached','--name-only'),'');
});

test('offline npm installs into a managed command cache shared by later Bash calls',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-dependencies-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(fixture,'private');
  const commandCache=join(state,'command-cache');
  await mkdir(join(project,'package'),{recursive:true});
  await mkdir(state);
  await writeFile(join(state,'profile'),'private fixture');
  await writeFile(join(project,'package/package.json'),JSON.stringify({
    name:'tiller-offline-fixture',version:'1.0.0',main:'index.cjs',
  }));
  await writeFile(join(project,'package/index.cjs'),"module.exports = 'loaded offline';\n");
  await writeFile(join(project,'package.json'),JSON.stringify({name:'fixture',version:'1.0.0',private:true}));
  let tool;
  const npmRoot=process.env.TILLER_TEST_NPM_ROOT ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/npm',import.meta.url));
  registerProjectShell({registerTool(value){tool=value;}},sdk,project,state,undefined,{commandCache,npmRoot});
  const run=command=>tool.execute('fixture',{command},undefined,undefined,{});
  const installed=await run('npm install --offline --no-audit --ignore-scripts --install-links --no-save ./package');
  assert.equal(installed.structuredContent.exit_code,0,installed.content[0].text);
  const used=await run('node -p "require(\'tiller-offline-fixture\')" && test ! -e /tiller-build/../profile');
  assert.equal(used.structuredContent.exit_code,0,used.content[0].text);
  assert.match(used.content[0].text,/loaded offline/);
  assert.equal(await readFile(join(state,'profile'),'utf8'),'private fixture');
  await assert.rejects(readFile(join(project,'node_modules/tiller-offline-fixture/index.cjs')), {code:'ENOENT'});
});

test('npm ci installs a locked registry package from an authorized local download',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-npm-seed-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(fixture,'private');
  const seed=join(state,'npm-downloads');
  await mkdir(project);
  await mkdir(seed,{recursive:true});
  await mkdir(join(fixture,'package'));
  const name='fixture-registry-dependency',version='1.0.0';
  await writeFile(join(fixture,'package/package.json'),JSON.stringify({name,version,main:'index.cjs'}));
  await writeFile(join(fixture,'package/index.cjs'),"module.exports='locked package ready';\n");
  const artifact=join(seed,'fixture.tgz');
  execFileSync('/usr/bin/tar',['-czf',artifact,'-C',fixture,'package']);
  const integrity='sha512-'+createHash('sha512').update(await readFile(artifact)).digest('base64');
  const manifest={name:'fixture',version,dependencies:{[name]:version}};
  await writeFile(join(project,'package.json'),JSON.stringify(manifest));
  const lock=JSON.stringify({name:manifest.name,version,lockfileVersion:3,packages:{
    '':manifest,[`node_modules/${name}`]:{
      version,integrity,resolved:`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    },
  }});
  await writeFile(join(project,'package-lock.json'),lock);
  const batch=createHash('sha256').update(lock).digest('hex');
  const batchDir=join(seed,batch);
  await mkdir(batchDir);
  await rename(artifact,join(batchDir,'fixture.tgz'));
  let tool;
  const npmRoot=process.env.TILLER_TEST_NPM_ROOT ?? fileURLToPath(new URL('../crates/desktop/pi/node_modules/npm',import.meta.url));
  registerProjectShell({registerTool(value){tool=value;}},sdk,project,state,undefined,
    {commandCache:join(state,'command-cache'),npmRoot,npmDownloads:seed});
  const run=command=>tool.execute('fixture',{command},undefined,undefined,{});
  const path=`/tiller-packages/${batch}/fixture.tgz`;
  const installed=await run(`npm cache add --offline ${path} && npm ci --offline --no-audit --ignore-scripts`);
  assert.equal(installed.structuredContent.exit_code,0,installed.content[0].text);
  const used=await run(`node -p "require('${name}')" && test ! -w ${path}`);
  assert.equal(used.structuredContent.exit_code,0,used.content[0].text);
  assert.match(used.content[0].text,/locked package ready/);
  assert.equal(await readFile(join(project,'package-lock.json'),'utf8'),lock);
  await assert.rejects(stat(join(project,'node_modules')),{code:'ENOENT'});
  const worktree=join(fixture,'worktree');
  await mkdir(worktree);
  await writeFile(join(worktree,'package.json'),JSON.stringify(manifest));
  await writeFile(join(worktree,'package-lock.json'),lock);
  const info=await stat(worktree,{bigint:true});
  const grant={id:'0123456789abcdef0123456789abcdef',path:worktree,device:String(info.dev),
    inode:String(info.ino),command:true};
  const scopedBatch=join(seed,grant.id,batch);
  await mkdir(scopedBatch,{recursive:true});
  await copyFile(join(batchDir,'fixture.tgz'),join(scopedBatch,'fixture.tgz'));
  registerProjectShell({registerTool(value){tool=value;}},sdk,project,state,()=>[grant],
    {commandCache:join(state,'command-cache'),npmRoot,npmDownloads:seed});
  const scoped=await run(`cd /roots/${grant.id} && npm cache add --offline /tiller-packages/${grant.id}/${batch}/fixture.tgz && npm ci --offline --no-audit --ignore-scripts && node -p "require('${name}')"`);
  assert.equal(scoped.structuredContent.exit_code,0,scoped.content[0].text);
  assert.match(scoped.content[0].text,/locked package ready/);
  await assert.rejects(stat(join(worktree,'node_modules')),{code:'ENOENT'});
  await writeFile(join(project,'package-lock.json'),lock+'\n');
  const changed=await run(`test ! -e ${path}`);
  assert.equal(changed.structuredContent.exit_code,0,changed.content[0].text);
});

test('Pi Bash returns a failed test and observes the next edit without exposing private files',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-shell-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'workbench');
  const privateRoot=join(project,'private');
  await mkdir(privateRoot,{recursive:true});
  await writeFile(join(privateRoot,'hidden'),'private value');
  await writeFile(join(project,'.env'),'fixture secret');
  await symlink(join(privateRoot,'hidden'),join(project,'shortcut'));
  await link(join(privateRoot,'hidden'),join(project,'hardlinked-secret'));
  await writeFile(join(project,'answer'),'wrong');
  let tool;
  registerProjectShell({registerTool(value){tool=value;}},sdk,project,privateRoot);
  const run=command=>tool.execute('fixture',{command},undefined,undefined,{});
  assert.equal((await run('grep -qx correct answer')).structuredContent.exit_code,1);
  assert.notEqual((await run("printf 'outside write' > answer")).structuredContent.exit_code,0);
  assert.equal(await readFile(join(project,'answer'),'utf8'),'wrong');
  await writeFile(join(project,'answer'),'correct\n');
  const result=await run('grep -qx correct answer && test ! -e .env && test ! -e private && test ! -e shortcut && test ! -e hardlinked-secret && printf verified');
  assert.equal(result.structuredContent.exit_code,0);
  assert.match(result.content[0].text,/verified/);
});

test('one Pi prompt uses native writes and Bash outcomes for a failure and correction cycle',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-cycle-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(fixture,'private');
  await Promise.all([mkdir(project),mkdir(state)]);
  let bash;
  registerProjectShell({registerTool(tool){bash=tool;}},sdk,project,state);
  const model={id:'fixture',api:'openai-completions',provider:'openai-codex',input:['text']};
  const usage={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
  const call=(id,name,args)=>({type:'toolCall',id:String(id),name,arguments:args});
  let turn=0;
  const agent=new Agent({initialState:{model},streamFn(_model,context){
    const previous=context.messages.at(-1);
    let content;
    switch(turn++){
      case 0: content=[call(0,'write',{path:'answer',content:'wrong\n'})];break;
      case 1: content=[call(1,'bash',{command:'grep -qx correct answer'})];break;
      case 2:
        assert.equal(previous.isError,true);
        content=[call(2,'write',{path:'answer',content:'correct\n'})];break;
      case 3: content=[call(3,'bash',{command:'grep -qx correct answer && printf verified'})];break;
      case 4:
        assert.equal(previous.isError,false);
        assert.match(previous.content[0].text,/verified/);
        content=[{type:'text',text:'The corrected answer passed the test.'}];break;
      default: assert.fail('Unexpected model request');
    }
    const stopReason=content[0].type==='toolCall'?'toolUse':'stop';
    const stream=createAssistantMessageEventStream();
    stream.push({type:'done',reason:stopReason,message:{role:'assistant',content,
      api:model.api,provider:model.provider,model:model.id,usage,stopReason,timestamp:Date.now()}});
    return stream;
  }});
  agent.state.tools=[sdk.createWriteTool(project),{...bash,
    execute(id,input,signal,onUpdate){return bash.execute(id,input,signal,onUpdate,{});},
  }];
  await agent.prompt('Make answer pass its test. Correct it if necessary and verify.');
  assert.equal(turn,5);
  assert.equal(agent.state.messages.at(-1).content[0].text,'The corrected answer passed the test.');
});

test('Pi streams foreground command output before canceling it',{timeout:4000},async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-cancel-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project');
  const state=join(fixture,'private');
  await Promise.all([mkdir(project),mkdir(state)]);
  let tool;
  registerProjectShell({registerTool(value){tool=value;}},sdk,project,state);
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const stopped=tool.execute('cancel',{command:'printf ready; sleep 15'},controller.signal,update=>{
    if(update.content.some(part=>part.type==='text'&&part.text.includes('ready')))controller.abort();
  },{});
  await assert.rejects(stopped,/aborted/i);
});

test('a command blocked by the read-only project explains how to proceed',async t=>{
  const fixture=await mkdtemp(join(tmpdir(),'tiller-pi-command-feedback-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const project=join(fixture,'project'), state=join(fixture,'private');
  await mkdir(project); await mkdir(state);
  let bash;
  registerProjectShell({registerTool(tool){if(tool.name==='bash')bash=tool;}},sdk,project,state,undefined,
    {commandCache:join(state,'command-cache')});
  await writeFile(join(project,'existing.txt'),'original');
  const denied=await bash.execute('write',{command:'printf changed > created.txt'},undefined,undefined,{});
  assert.notEqual(denied.structuredContent.exit_code,0);
  assert.match(denied.content[0].text,/project.*read.only/i);
  assert.match(denied.content[0].text,/file.*edit/i);
  await assert.rejects(stat(join(project,'created.txt')),{code:'ENOENT'});
  const existing=await bash.execute('existing',{command:'printf changed > existing.txt'},undefined,undefined,{});
  assert.notEqual(existing.structuredContent.exit_code,0);
  assert.equal(await readFile(join(project,'existing.txt'),'utf8'),'original');
  const success=await bash.execute('success',{command:"printf 'Read-only file system'"},undefined,undefined,{});
  assert.equal(success.structuredContent.exit_code,0);
  assert.doesNotMatch(success.content[0].text,/project.*read.only/i);
  const ordinary=await bash.execute('failure',{command:'printf ordinary-error >&2; exit 7'},undefined,undefined,{});
  assert.equal(ordinary.structuredContent.exit_code,7);
  assert.doesNotMatch(ordinary.content[0].text,/project.*read.only/i);
});
