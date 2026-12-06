import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,appendFile} from 'node:fs/promises';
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

test('a terminal and desktop share one native writer and preserve acknowledged entries after abrupt exit',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-writer-'));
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
    const file=(await readdir(dir)).find(name=>name.endsWith('.jsonl'));
    const acknowledged=await readFile(join(dir,file),'utf8');
    await assert.rejects(run(process.execPath,[...args,open],options),e=>e.stderr.includes('another writer'));
    assert.equal(await readFile(join(dir,file),'utf8'),acknowledged);
    const exit=once(child,'exit');
    child.kill('SIGKILL');await exit;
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
