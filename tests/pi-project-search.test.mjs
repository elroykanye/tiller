import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,link,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import guard,{authorizeGrepFile,isProjectDirectory} from '../crates/providers/assets/guard.ts';
import {registerProjectShell} from '../crates/providers/assets/native-shell.mjs';

const sdk=await import(pathToFileURL(process.env.WORKBENCH_PI_SDK || resolve('crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js')));

test('project folder search uses a filtered isolated project view',async t=>{
  const base=await mkdtemp(join(tmpdir(),'tiller-search-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'project'), state=join(base,'state');
  await mkdir(root); await mkdir(state); await mkdir(join(root,'src')); await mkdir(join(root,'.secrets'));
  await writeFile(join(root,'src','index.html'),'Needle public\n');
  await writeFile(join(root,'.env'),'Needle SECRET_ENV\n');
  await writeFile(join(root,'.secrets','private'),'Needle SECRET_FOLDER\n');
  await writeFile(join(base,'external'),'Needle SECRET_LINK\n');
  await symlink(join(base,'external'),join(root,'src','link'));
  await link(join(base,'external'),join(root,'src','hardlink'));
  const tools=new Map();
  registerProjectShell({registerTool(tool){tools.set(tool.name,tool);}},sdk,root,state,undefined,
    {isProjectDirectory,authorizeGrepFile,ensureRg:async()=>process.env.TILLER_TEST_RG || '/usr/bin/rg'});
  const result=await tools.get('grep').execute('search',{pattern:'needle',path:'.',glob:'**/*',ignoreCase:true},undefined,undefined,{});
  assert.equal(result.structuredContent.exit_code,0,result.content[0].text);
  const text=result.content.map(item=>item.text||'').join('\n');
  assert.match(text,/Needle public/);
  assert.doesNotMatch(text,/SECRET_|\.env|\.secrets|hardlink|link/);
  await writeFile(join(root,'src','literal.txt'),"quote ' $(touch /tmp/tiller-unwanted)\n");
  const literal=await tools.get('grep').execute('literal',{pattern:"quote ' $(touch /tmp/tiller-unwanted)",literal:true},undefined,undefined,{});
  assert.match(literal.content[0].text,/quote ' \$\(touch/);
  const originalPath=process.env.PATH;
  try{
    process.env.PATH=dirname(process.env.TILLER_TEST_RG || '/usr/bin/rg')+':'+originalPath;
    const pathTools=new Map();
    registerProjectShell({registerTool(tool){pathTools.set(tool.name,tool);}},sdk,root,state,undefined,
      {isProjectDirectory,authorizeGrepFile,ensureRg:async()=>'rg'});
    const pathResult=await pathTools.get('grep').execute('path',{pattern:'Needle'},undefined,undefined,{});
    assert.match(pathResult.content[0].text,/Needle public/);
  } finally {process.env.PATH=originalPath;}
  await assert.rejects(()=>tools.get('grep').execute('escape',{pattern:'Needle',path:'src/link'},undefined,undefined,{}),/outside project permissions/);
});

test('guard only permits project folder grep after the isolated override is installed',()=>{
  const old=process.env.TILLER_TOOL_ACCESS, session=process.env.TILLER_NATIVE_SESSION_DIR;
  const symbol=Symbol.for('tiller.native.owner'), previous=globalThis[symbol];
  try{
    process.env.TILLER_TOOL_ACCESS='project'; process.env.TILLER_NATIVE_SESSION_DIR='fixture';
    globalThis[symbol]={tools:new Set(),isolatedProjectGrep:false};
    let check; guard({on:(_name,fn)=>{check=fn},appendEntry(){}});
    assert.equal(check({toolName:'grep',input:{path:'.'}}).block,true);
    globalThis[symbol].isolatedProjectGrep=true;
    assert.equal(check({toolName:'grep',input:{path:'.'}}),undefined);
    assert.equal(check({toolName:'grep',input:{path:'..'}}).block,true);
  } finally {
    if(old===undefined)delete process.env.TILLER_TOOL_ACCESS;else process.env.TILLER_TOOL_ACCESS=old;
    if(session===undefined)delete process.env.TILLER_NATIVE_SESSION_DIR;else process.env.TILLER_NATIVE_SESSION_DIR=session;
    if(previous===undefined)delete globalThis[symbol];else globalThis[symbol]=previous;
  }
});
