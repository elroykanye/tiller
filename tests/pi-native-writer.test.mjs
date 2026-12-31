import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,appendFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {test} from 'node:test';

const sdk=fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url));
const preload=fileURLToPath(new URL('../crates/providers/assets/pi-runtime.mjs',import.meta.url));
const run=promisify(execFile);
const open=`const {SessionManager}=await import(process.env.WORKBENCH_PI_SDK);
const dir=process.env.TILLER_NATIVE_SESSION_DIR,id=process.env.TEST_SESSION;
const path=SessionManager.findById(process.cwd(),id,dir);
const manager=path?SessionManager.open(path,dir):SessionManager.create(process.cwd(),dir,{id});`;

test('a real Pi cache-warming record leaves a team usage marker across writer exit',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'tiller-warm-usage-')));
  const id=randomUUID(),dir=join(root,id);
  await mkdir(dir);
  await writeFile(join(dir,'session.json'),JSON.stringify({version:1,id,cwd:root}));
  await writeFile(join(dir,'team-binding.json'),'{}');
  const tracker=new URL('../crates/providers/assets/pi-compaction-usage.mjs',import.meta.url).href;
  const options={cwd:root,env:{...process.env,WORKBENCH_PI_SDK:sdk,TILLER_NATIVE_SESSION_DIR:dir,TILLER_NATIVE_SURFACE:'terminal',TEST_SESSION:id,TEST_TRACKER:tracker}};
  try{
    const result=await run(process.execPath,['--import',preload,'--input-type=module','-e',open+`
      manager.appendMessage({role:'user',content:'fixture',timestamp:Date.now()});
      const entry=manager.appendUsage('cache_warm','fixture','model',{input:3,output:1,cacheRead:7,cacheWrite:2});
      const usage={input:4,output:2};
      const {compactionProviders}=await import(process.env.TEST_TRACKER);
      compactionProviders.set(usage,'openai-codex');
      manager.appendCompaction('fixture summary',manager.getLeafId(),20,{},false,usage);
      console.log(entry.id);`],options);
    const marker=Buffer.from(result.stdout.trim()).toString('base64url')+'.pending';
    assert.ok((await readdir(join(dir,'usage-pending'))).includes(marker));
    const history=await readFile(join(dir,(await readdir(dir)).find(name=>name.endsWith('.jsonl'))),'utf8');
    assert.ok(history.split('\n').some(line=>line.includes('"kind":"cache_warm"')));
    const compaction=history.trim().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.type==='compaction');
    assert.equal(compaction.tillerProvider,'openai-codex');
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a terminal and desktop share one native writer and preserve acknowledged entries after abrupt exit',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'tiller-writer-')));
  const id=randomUUID(),dir=join(root,id);
  await mkdir(dir);
  await writeFile(join(dir,'session.json'),JSON.stringify({version:1,id,cwd:root}));
  const options={cwd:root,env:{...process.env,WORKBENCH_PI_SDK:sdk,TILLER_NATIVE_SESSION_DIR:dir,TILLER_NATIVE_SURFACE:'terminal',TEST_SESSION:id}};
  const args=['--import',preload,'--input-type=module','-e'];
  let child;
  try{
    child=spawn(process.execPath,[...args,open+`manager.appendMessage({role:'user',content:'first',timestamp:Date.now()});console.log(manager.getLeafId());setInterval(()=>{},1000);`],options);
    const [output]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw Error('Writer stopped at startup: '+code);})]);
    const first=output.toString().trim();
    assert.match(first,/^[a-z0-9]+$/i);
    const owner=JSON.parse(await readFile(join(dir,'owner.json'),'utf8'));
    const processStart=process.platform==='linux'
      ? (await readFile(`/proc/${child.pid}/stat`,'utf8')).split(') ').at(-1).split(' ')[19]
      : (await run(process.env.TILLER_NATIVE_IDENTITY_HELPER,['--internal-process-identity',String(child.pid)])).stdout.trim();
    assert.equal(owner.pid,child.pid);
    assert.equal(owner.process_start,processStart);
    if(process.platform==='darwin'){
      await assert.rejects(run(process.env.TILLER_NATIVE_IDENTITY_HELPER,['--probe-lock',join(dir,'admission.lock')]));
      await assert.rejects(run(process.env.TILLER_NATIVE_IDENTITY_HELPER,['--probe-lock',join(dir,'writer.lock')]));
    }
    const file=(await readdir(dir)).find(name=>name.endsWith('.jsonl'));
    const acknowledged=await readFile(join(dir,file),'utf8');
    await assert.rejects(run(process.execPath,[...args,open],options),e=>e.stderr.includes('still completing earlier work'));
    assert.equal(await readFile(join(dir,file),'utf8'),acknowledged);
    const exit=once(child,'exit');
    child.kill('SIGKILL');await exit;
    if(process.platform==='darwin'){
      await run(process.env.TILLER_NATIVE_IDENTITY_HELPER,['--probe-lock',join(dir,'admission.lock')]);
      await run(process.env.TILLER_NATIVE_IDENTITY_HELPER,['--probe-lock',join(dir,'writer.lock')]);
    }
    await appendFile(join(dir,file),'{"type":"message"');
    const desktop={...options,env:{...options.env,TILLER_NATIVE_SURFACE:'desktop'}};
    const result=await run(process.execPath,[...args,open+`console.log(manager.getLeafId());manager.appendMessage({role:'user',content:'second',timestamp:Date.now()});`],desktop);
    assert.equal(result.stdout.trim(),first);
    const history=await readFile(join(dir,file),'utf8');
    assert.ok(history.startsWith(acknowledged));
    assert.equal(JSON.parse(history.trimEnd().split('\n').at(-1)).parentId,first);
    const interrupted=(await readdir(dir)).find(name=>name.includes('.interrupted-'));
    assert.equal(await readFile(join(dir,interrupted),'utf8'),'{"type":"message"');
  }finally{if(child && child.exitCode===null)child.kill();await rm(root,{recursive:true,force:true});}
});
