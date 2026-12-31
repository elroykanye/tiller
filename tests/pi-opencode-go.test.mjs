import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';

test('a Go key exposes Go models without configuring pay-as-you-go',async t=>{
  const home=await mkdtemp(join(tmpdir(),'tiller-go-provider-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const sdk=process.env.WORKBENCH_PI_SDK || resolve('crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
  const child=spawn(process.execPath,['crates/providers/assets/provider-list.mjs'],{
    env:{HOME:home,PATH:'/usr/bin:/bin',PI_CODING_AGENT_DIR:join(home,'agent'),PI_OFFLINE:'1',
      WORKBENCH_PI_SDK:sdk,TILLER_PROVIDER_KEYS_FD:'3'},stdio:['ignore','pipe','pipe','pipe'],
  });
  child.stdio[3].end(JSON.stringify({'opencode-go':'fixture-only-go-key'}));
  let stdout='',stderr='';
  child.stdout.on('data',data=>{stdout+=data});child.stderr.on('data',data=>{stderr+=data});
  const status=await new Promise(resolve=>child.on('close',resolve));
  assert.equal(status,0,stderr);
  const rows=JSON.parse(stdout);
  const go=rows.find(p=>p.id==='opencode-go'), zen=rows.find(p=>p.id==='opencode');
  assert.equal(go?.acceptsKey,true);assert.ok(go.available>0,'Pi must expose the Go catalog');
  assert.equal(zen?.available,0,'a Go key must not configure the pay-as-you-go provider');
  assert.ok(!stdout.includes('fixture-only-go-key'),'provider listing must not expose the key');
});
