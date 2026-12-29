import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const sdk = fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));
const adapter = fileURLToPath(new URL('../crates/providers/assets/pi-runtime.mjs', import.meta.url));

test('automatic compaction defaults on and honors explicit settings', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-compaction-default-'));
  try {
    const cwd = join(tmp, 'project'); const agent = join(tmp, 'agent');
    await mkdir(join(cwd, '.pi'), {recursive:true}); await mkdir(agent);
    const inspect = async (personal, project, override) => {
      await writeFile(join(agent, 'settings.json'), JSON.stringify(personal));
      await writeFile(join(cwd, '.pi', 'settings.json'), JSON.stringify(project));
      const {stdout} = await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
        import { SettingsManager } from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url).href)};
        const settings=SettingsManager.create(process.cwd(),process.argv[1]); settings.setProjectTrusted(true);
        console.log(JSON.stringify(settings.getCompactionSettings().enabled));
      `, agent], {cwd, env:{...process.env, WORKBENCH_PI_SDK:sdk, TILLER_PI_OVERRIDES:JSON.stringify(override)}});
      return JSON.parse(stdout.trim());
    };
    assert.equal(await inspect({}, {}, {}), true);
    assert.equal(await inspect({compaction:{enabled:false}}, {}, {}), false);
    assert.equal(await inspect({}, {compaction:{enabled:false}}, {}), false);
    assert.equal(await inspect({}, {}, {compaction:{enabled:false}}), false);
    assert.equal(await inspect({compaction:{enabled:false}}, {}, {compaction:{enabled:true}}), true);
    assert.equal(await inspect({}, {compaction:{enabled:false}}, {compaction:{enabled:true}}), false);
  } finally { await rm(tmp,{recursive:true,force:true}); }
});

test('bundled cache warmer reports idle dispatch, persisted usage, and an economic skip', async () => {
  const {stderr} = await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { pathToFileURL } from 'node:url';
    import { setTimeout } from 'node:timers/promises';
    const { CacheWarmer } = await import(new URL('./core/cache-warmer.js', pathToFileURL(process.env.WORKBENCH_PI_SDK)));
    let calls = 0;
    let promptTokens = 25_000;
    let complete;
    const warmed = new Promise(resolve => { complete = resolve; });
    const models = { streamSimple(_model, _context, options) {
      calls++;
      assert.equal(options.maxTokens, 1);
      return { result:async()=>({stopReason:'stop',provider:'fixture',model:'model',usage:{input:4,output:1,cacheRead:20000,cacheWrite:8}}) };
    }};
    const session = {
      getBranch:()=>[{type:'message',message:{role:'assistant',usage:{input:promptTokens, cacheRead:0, cacheWrite:0}}}],
      appendUsage(kind,provider,model,usage) { return {kind,provider,model,usage}; },
    };
    const warmer = new CacheWarmer(models, session, ()=>'idle');
    warmer.onWarmed = complete;
    const request = {model:{api:'openai-completions',promptCache:{short:11},cost:{input:100,output:2,cacheRead:0.1,cacheWrite:0}},context:{},options:{}};
    warmer.start(request,()=>true);
    warmer.onAgentSettled();
    const watchdog = new AbortController();
    try { await Promise.race([warmed,setTimeout(5000,undefined,{signal:watchdog.signal}).then(()=>{throw Error('No warm was recorded');})]); }
    finally { watchdog.abort(); }
    warmer.cancel();
    promptTokens = 1;
    warmer.start(request,()=>true);
    warmer.onAgentSettled();
    await setTimeout(1200);
    assert.equal(calls,1);
  `], {env:{...process.env, WORKBENCH_PI_SDK:sdk, TILLER_PI_INVENTORY:'1'}});
  const events=stderr.split('\n').filter(line=>line.startsWith('TILLER_PI_CACHE '))
    .map(line=>JSON.parse(line.slice('TILLER_PI_CACHE '.length)));
  assert.ok(events.some(event=>event.refresh==='started'&&event.phase==='idle'));
  assert.ok(events.some(event=>event.refresh==='completed'&&event.usage.cacheRead===20000));
  assert.ok(events.some(event=>event.state==='inactive'&&event.reason==='expected savings below threshold'));
  assert.equal(events.filter(event=>event.refresh==='started').length,1);
});

test('team cache warming consults the budget gate before a real warmer calls its provider', async () => {
  await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { pathToFileURL } from 'node:url';
    const { CacheWarmer } = await import(new URL('./core/cache-warmer.js',pathToFileURL(process.env.WORKBENCH_PI_SDK)));
    let calls=0,allowed=false,checks=0,fail=false;
    globalThis[Symbol.for('tiller.native.owner')]={isTeamSession:()=>true,allowCacheWarm:async()=>{checks++;if(fail)throw Error('offline');return allowed;}};
    const models={streamSimple(){calls++;return {result:async()=>({stopReason:'stop',provider:'fixture',model:'model',usage:{input:1,output:1,cacheRead:10,cacheWrite:0}})};}};
    const session={getBranch:()=>[{type:'message',message:{role:'assistant',usage:{input:25000,cacheRead:0,cacheWrite:0}}}],appendUsage(kind,provider,model,usage){return {kind,provider,model,usage};}};
    const warmer=new CacheWarmer(models,session,()=> 'idle');
    const request={model:{api:'openai-completions',promptCache:{short:11},cost:{input:100,output:2,cacheRead:0.1,cacheWrite:0}},context:{},options:{}};
    warmer.start(request,()=>true);warmer.onAgentSettled();await warmer.refresh(warmer.run);
    assert.equal(checks,1);assert.equal(calls,0);
    fail=true;warmer.start(request,()=>true);warmer.onAgentSettled();await warmer.refresh(warmer.run);
    assert.equal(checks,2);assert.equal(calls,0);fail=false;
    allowed=true;warmer.start(request,()=>true);warmer.onAgentSettled();await warmer.refresh(warmer.run);
    assert.equal(checks,3);assert.equal(calls,1);warmer.cancel();
  `], {env:{...process.env, WORKBENCH_PI_SDK:sdk, TILLER_PI_INVENTORY:'1'}});
});

test('native retry dispatch rejects a stale cancellation even during a later backoff', async () => {
  await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { pathToFileURL } from 'node:url';
    const { AgentSession } = await import(pathToFileURL(process.env.WORKBENCH_PI_SDK));
    let scheduled, cancelled = 0;
    const session = Object.create(AgentSession.prototype, {
      isRetrying: {value:true},
      abortRetry: {value:() => {cancelled++;}},
      _eventListeners: {value:[event => {if (event.type === 'auto_retry_start') scheduled = event.tillerRetryId;}]},
    });
    const cancel = id => session.steer(String.fromCharCode(0)+'tiller:cancel-retry:'+id, undefined, {source:'rpc'});
    session._emit({type:'auto_retry_start'});
    const first = scheduled;
    session._emit({type:'turn_start'});
    session._emit({type:'auto_retry_start'});
    assert.notEqual(scheduled,first);
    assert.throws(() => cancel(first), /not waiting for that retry attempt/);
    assert.equal(cancelled,0);
    assert.equal(cancel(scheduled),'handled');
    assert.equal(cancelled,1);
  `], {env:{...process.env, WORKBENCH_PI_SDK:sdk, TILLER_RPC_BOUNDARY:'1'}});
});

test('bundled Pi resolves model and ordinary compaction settings across Tiller, project and user layers', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-setting-layers-'));
  try {
    const cwd = join(tmp, 'project'); const agent = join(tmp, 'agent');
    await mkdir(join(cwd, '.pi'), { recursive:true }); await mkdir(agent);
    await writeFile(join(agent, 'settings.json'), JSON.stringify({ compaction:{reserveTokens:2222, modelOverrides:{'fixture/model':{reserveTokens:5000}}}, cacheWarming:'idle' }));
    await writeFile(join(cwd, '.pi', 'settings.json'), JSON.stringify({ compaction:{keepRecentTokens:444, modelOverrides:{'fixture/model':{reserveTokens:7777}}}, cacheWarming:'off' }));
    const { stdout } = await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
      import { SettingsManager } from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url).href)};
      const settings=SettingsManager.create(process.cwd(),process.argv[1]); settings.setProjectTrusted(true);
      console.log(JSON.stringify({ specific:settings.getCompactionSettings({provider:'fixture',id:'model'}), ordinary:settings.getCompactionSettings({provider:'fixture',id:'other'}), cache:settings.getCacheWarmingMode() }));
    `, agent], { cwd, env:{...process.env, WORKBENCH_PI_SDK:sdk, TILLER_PI_OVERRIDES:JSON.stringify({compaction:{reserveTokens:3000}})} });
    const effective = JSON.parse(stdout.trim());
    assert.equal(effective.specific.reserveTokens, 7777);
    assert.equal(effective.specific.keepRecentTokens, 444);
    assert.equal(effective.ordinary.reserveTokens, 3000);
    assert.equal(effective.cache, 'idle');
  } finally { await rm(tmp,{recursive:true,force:true}); }
});

test('bundled Pi applies Tiller overrides without editing shared settings and inventories actual rules', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-pi-controls-'));
  try {
    const main = join(tmp, 'main');
    const cwd = join(main, 'project');
    const agent = join(tmp, 'agent');
    await exec('git',['init',main]);
    await exec('git',['-c','user.name=Inventory Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--allow-empty','-m','Fixture baseline'],{cwd:main});
    await exec('git',['worktree','add','--detach',cwd],{cwd:main});
    await writeFile(join(main,'AGENTS.md'),'Private main checkout instruction body');
    await mkdir(agent);
    await mkdir(join(cwd,'.pi'));
    const pkg=join(cwd,'local-package');
    await mkdir(join(pkg,'extensions'),{recursive:true});
    await writeFile(join(pkg,'package.json'),JSON.stringify({name:'fixture-inventory',version:'1.0.0',pi:{extensions:['./extensions']}}));
    await writeFile(join(pkg,'extensions','visible.ts'),'export default function configure() {}');
    await writeFile(join(pkg,'extensions','filtered.ts'),'throw Error("This filtered extension must never run");');
    const broken=join(cwd,'.pi','extensions','broken.ts');
    await mkdir(join(cwd,'.pi','extensions'));
    await writeFile(broken,'throw Error("Private extension failure text");');
    await writeFile(join(cwd,'.pi','settings.json'),JSON.stringify({compaction:{keepRecentTokens:444},retry:{baseDelayMs:5000,maxAgentDelayMs:null},
      packages:[{source:'../local-package',extensions:['!extensions/filtered.ts']},'../missing-package',
        'https://fixture-user:fixture-credential@example.invalid/fixture/example.git']}));
    await writeFile(join(cwd, 'AGENTS.md'), 'Private instruction body');
    await writeFile(join(cwd, 'CLAUDE.md'), 'Private companion instruction body');
    await writeFile(join(agent, 'mcp.json'),JSON.stringify({mcpServers:{
      ignored:{command:'should-not-run',env:{EXAMPLE:'Fixture secret'}},
      disabled:{command:'should-not-run',enabled:false},broken:{command:42},
    }}));
    await writeFile(join(agent, 'settings.json'), '{"compaction":{"reserveTokens":2222},"cacheWarming":"idle","retry":{"maxAgentDelayMs":12345}}');
    const { stdout, stderr } = await exec(process.execPath, ['--import', adapter, '--input-type=module', '-e', `
      import { readFileSync } from 'node:fs';
      import { DefaultResourceLoader, SettingsManager } from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url).href)};
      import { builtInExtensions } from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/extensions/index.js', import.meta.url).href)};
      const agentDir = process.argv[1];
      const settingsManager = SettingsManager.create(process.cwd(), agentDir);
      const loader = new DefaultResourceLoader({cwd:process.cwd(), agentDir, settingsManager, disabledBuiltinExtensions:['mcp']});
      await loader.reload({resolveProjectTrust:async () => true});
      console.log(JSON.stringify({companion:loader.getAgentsFiles().agentsFiles.some(f=>f.content.includes("Private companion instruction body")),compaction:settingsManager.getCompactionSettings({provider:'openai-codex',id:'model-test'}),
        retry:settingsManager.getRetrySettings(), cache:settingsManager.getCacheWarmingMode(),
        original:JSON.parse(readFileSync(agentDir+'/settings.json','utf8'))}));
      const explicitMcp = new DefaultResourceLoader({cwd:process.cwd(), agentDir, settingsManager,
        noExtensions:true, extensionFactories:builtInExtensions, additionalExtensionPaths:['builtin:mcp']});
      await explicitMcp.reload();
    `, agent], { cwd, env: { ...process.env, PI_OFFLINE:'1', WORKBENCH_PI_SDK:sdk,
      TILLER_PI_INVENTORY:'1', TILLER_NATIVE_MCP:'1', TILLER_PI_OVERRIDES:JSON.stringify({
        compaction:{enabled:false, modelOverrides:{'openai-codex/model-test':{keepRecentTokens:321}}},
        retry:{maxRetries:6}, cacheWarming:'off'
      })
    } });
    const effective = JSON.parse(stdout.trim());
    assert.deepEqual(effective.compaction,{enabled:false,reserveTokens:2222,keepRecentTokens:321});
    assert.equal(effective.retry.maxRetries,6);
    assert.equal(effective.cache,'off');
    assert.deepEqual(effective.original,{compaction:{reserveTokens:2222},cacheWarming:'idle',retry:{maxAgentDelayMs:12345}});
    const line = stderr.split('\n').find(line=>line.startsWith('TILLER_PI_INVENTORY '));
    assert.ok(line);
    const inventory = JSON.parse(line.slice('TILLER_PI_INVENTORY '.length));
    assert.ok(inventory.resources.some(resource=>resource.kind==='rule' && resource.path===join(cwd,'AGENTS.md')));
    assert.equal(effective.companion,true);
    assert.ok(inventory.resources.some(resource=>resource.kind==='rule'&&resource.path===join(cwd,'CLAUDE.md')&&resource.status==='loaded'));
    assert.ok(inventory.resources.some(resource=>resource.kind==='rule'&&resource.path===join(main,'AGENTS.md')&&resource.status==='shadowed'&&resource.selected_path===join(cwd,'AGENTS.md')));
    assert.ok(inventory.resources.some(resource=>resource.kind==='extension'&&resource.path===join(pkg,'extensions','visible.ts')&&resource.status==='loaded'));
    assert.ok(inventory.resources.some(resource=>resource.kind==='extension'&&resource.path===join(pkg,'extensions','filtered.ts')&&resource.status==='disabled'));
    assert.ok(inventory.resources.some(resource=>resource.kind==='package'&&resource.name==='../missing-package'&&resource.status==='unavailable'));
    assert.ok(inventory.resources.some(resource=>resource.kind==='package'&&resource.name==='https://example.invalid/fixture/example.git'&&resource.status==='unavailable'));
    assert.ok(inventory.diagnostics.some(resource=>resource.kind==='extension'&&resource.path===broken&&resource.status==='failed'));
    assert.ok(inventory.resources.some(resource=>resource.name==='ignored'&&resource.kind==='MCP configuration'&&resource.status==='skipped'));
    assert.ok(inventory.resources.some(resource=>resource.name==='disabled'&&resource.kind==='MCP configuration'&&resource.status==='disabled'));
    assert.ok(inventory.diagnostics.some(resource=>resource.kind==='MCP configuration'&&resource.path===join(agent,'mcp.json')&&resource.status==='failed'));
    assert.ok(!line.includes('Private instruction body'));
    assert.ok(!line.includes('fixture-credential')&&!line.includes('fixture-user')&&!line.includes('Private main checkout instruction body'));
    assert.ok(!line.includes('Private companion instruction body')&&!line.includes('Fixture secret')&&!line.includes('Private extension failure text'));
    const explicitMcp = JSON.parse(stderr.split('\n').filter(line=>line.startsWith('TILLER_PI_INVENTORY ')).at(-1).slice('TILLER_PI_INVENTORY '.length));
    assert.ok(explicitMcp.resources.some(resource=>resource.kind==='extension'&&resource.path==='builtin:mcp'&&resource.status==='loaded'));
    assert.ok(explicitMcp.resources.some(resource=>resource.name==='ignored'&&resource.kind==='MCP configuration'&&resource.status==='configured'));
    const report=inventory.effective.settings;
    assert.deepEqual(report['compaction.enabled'],{value:false,source:'tiller',scope:'global'});
    assert.equal(report['compaction.reserveTokens'].source,'user');
    assert.deepEqual(report['retry.baseDelayMs'],{value:5000,source:'project',scope:'project'});
    assert.equal(report['retry.maxAgentDelayMs'].source,'pi_default');
    assert.equal(report['transport'].source,'pi_default');
  } finally {
    await rm(tmp,{recursive:true,force:true});
  }
});

test('native Pi history pages retained messages and forks without changing the source branch', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-pi-tree-'));
  const helper = fileURLToPath(new URL('../crates/providers/assets/pi-session.mjs', import.meta.url));
  try {
    const source = await exec(process.execPath, ['--input-type=module','-e',`
      import { SessionManager } from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url).href)};
      const session=SessionManager.create(process.argv[1],process.argv[1]);
      session.appendMessage({role:'system',content:'Pinned session instructions',timestamp:Date.now()});
      const user=session.appendMessage({role:'user',content:'Earlier question',timestamp:Date.now()});
      session.appendMessage({role:'assistant',content:[{type:'text',text:'Later response'}],provider:'openai-codex',
        model:'test-model',timestamp:Date.now(),stopReason:'stop',usage:{input:3000,output:2,cacheRead:2000,cacheWrite:0}});
      session.appendMessage({role:'assistant',content:[{type:'text',text:'Uncached answer'}],provider:'openai-codex',
        model:'test-model',timestamp:Date.now(),stopReason:'stop',usage:{input:5000,output:3,cacheRead:0,cacheWrite:0}});
      session.appendUsage('cache_warm','openai-codex','test-model',{input:0,output:1,cacheRead:77,cacheWrite:0});
      const retained=Array.from({length:30},(_,index)=>session.appendMessage({role:'user',content:'Retained message '+index,timestamp:Date.now()}));
      const other=session.appendMessage({role:'assistant',content:[{type:'text',text:'Reply from another provider'}],provider:'openrouter',
        model:'vendor/large',timestamp:Date.now(),stopReason:'stop',usage:{input:1,output:1,cacheRead:0,cacheWrite:0}});
      const checkpoint=session.appendCompaction('Saved checkpoint',retained[0],210,{},false,{input:55,output:9,cacheRead:0,cacheWrite:0});
      session.appendMessage({role:'user',content:'Sent after compacting',timestamp:Date.now()});
      console.log(JSON.stringify({user,other,checkpoint,id:session.getSessionId(),file:session.getSessionFile(),leaf:session.getLeafId()}));
    `,tmp]);
    const {user,other,id,file,leaf,checkpoint} = JSON.parse(source.stdout.trim());
    const invoke=command=>new Promise((resolve,reject)=>{
      const child=execFile(process.execPath,[helper,tmp,id,file],{env:{...process.env,WORKBENCH_PI_SDK:sdk}},
        (error,stdout)=>{if(error)reject(error);else resolve(stdout?JSON.parse(stdout):undefined);});
      child.stdin.end(JSON.stringify(command));
    });
    const before=await invoke({action:'tree'});
    assert.equal(before.leaf,leaf);
    assert.equal(before.cache.usage.cacheRead,77);
    assert.equal(before.cache.replies_with_cache_reads,1);
    assert.equal(before.cache.miss_count,1);
    assert.equal(before.cache.missed_tokens,5000);
    assert.equal(before.compaction.id,checkpoint);
    assert.equal(before.compaction.summary,'Saved checkpoint');
    assert.equal(before.compaction.system_instructions,'Pinned session instructions');
    assert.equal(before.compaction.tokens_before,210);
    assert.equal(before.compaction.usage.output,9);
    assert.equal(before.compaction.retained_count,31);
    assert.equal(before.compaction.retained.length,24);
    const secondPage=await invoke({action:'tree',retained_offset:24});
    assert.equal(secondPage.compaction.retained_offset,24);
    assert.deepEqual(secondPage.compaction.retained.map(message=>message.text),
      [...Array.from({length:6},(_,index)=>'Retained message '+(24+index)),'Reply from another provider']);
    // A reply is named after the provider that wrote it, never after a subscription that did not.
    assert.equal(secondPage.compaction.retained.at(-1).speaker,'openrouter');
    await invoke({action:'label',entry:user,label:'Checkpoint'});
    const tree=await invoke({action:'tree'});
    assert.equal(tree.rows.find(row=>row.id===user)?.label,'Checkpoint');
    const fork=await invoke({action:'fork',entry:user});
    assert.notEqual(fork.session,id);
    assert.equal(fork.messages.length,1);
    assert.equal(fork.messages[0].text,'Earlier question');
    const later=await invoke({action:'fork',entry:other});
    assert.equal(later.messages.at(-1).speaker,'openrouter');
    assert.ok(later.messages.some(message=>message.speaker==='GPT'));
    assert.ok((await invoke({action:'tree'})).rows.some(row=>row.text==='Later response'));
  } finally {
    await rm(tmp,{recursive:true,force:true});
  }
});

test('bundled Pi acknowledges an active follow-up and sends it in a second provider request', {timeout:20000}, async () => {
  const {createServer} = await import('node:http');
  const {spawn} = await import('node:child_process');
  const {createInterface} = await import('node:readline');
  const {setTimeout:wait} = await import('node:timers/promises');
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-pi-steering-'));
  const calls=[];
  let completeFirst;
  const server=createServer(async (request,response)=>{
    let body='';
    for await(const chunk of request) body+=chunk;
    calls.push(JSON.parse(body));
    const finish=()=>{
      response.writeHead(200,{'content-type':'text/event-stream'});
      const delta={id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture-chat',choices:[{index:0,delta:{role:'assistant',content:'Fixture reply'},finish_reason:null}]};
      response.end(`data: ${JSON.stringify(delta)}\n\ndata: ${JSON.stringify({...delta,choices:[{index:0,delta:{},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
    };
    if(calls.length===1)completeFirst=finish;
    else finish();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let child;
  try {
    const extension=join(tmp,'fixture.mjs');
    await writeFile(extension,`export default pi=>pi.registerProvider('local-fixture',{
      baseUrl:'http://127.0.0.1:${server.address().port}/v1',apiKey:'local-fixture-only',api:'openai-completions',
      models:[{id:'fixture-chat',name:'Fixture chat',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:16000,maxTokens:2048}]
    });`);
    const skillDir=join(tmp,'skills','fixture-skill');
    await mkdir(skillDir,{recursive:true});
    const skill=join(skillDir,'SKILL.md');
    await writeFile(skill,'---\nname: fixture-skill\ndescription: Exercise native skill expansion.\n---\nNative skill fixture body.');
    const cli=fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js',import.meta.url));
    const context=fileURLToPath(new URL('../crates/providers/assets/context.ts',import.meta.url));
    child=spawn(process.execPath,['--import',adapter,cli,'--offline','--mode','rpc','--no-session','--no-extensions','--no-mcp','--no-tools',
      '--extension',extension,'--extension',context,'--skill',skill,'--provider','local-fixture','--model','fixture-chat'],
      {cwd:tmp,env:{...process.env,PI_CODING_AGENT_DIR:tmp,WORKBENCH_PI_SDK:sdk,TILLER_PI_INVENTORY:'1',TILLER_CAPTURE_ASSEMBLY:'1',
        TILLER_PI_OVERRIDES:JSON.stringify({compaction:{modelOverrides:{'local-fixture/fixture-chat':{keepRecentTokens:555}}}})},stdio:['pipe','pipe','pipe']});
    const events=[];
    let diagnostics='';
    createInterface({input:child.stdout}).on('line',line=>{try{events.push(JSON.parse(line));}catch{}});
    child.stderr.on('data',chunk=>{diagnostics+=chunk;});
    const until=async predicate=>{
      for(let index=0;index<120;index++){
        const value=predicate();if(value)return value;
        if(child.exitCode!==null)throw Error(diagnostics);
        await wait(100);
      }
      throw Error(JSON.stringify({events:events.map(({type,id,success,error})=>({type,id,success,error})),diagnostics}));
    };
    const send=packet=>child.stdin.write(JSON.stringify(packet)+'\n');
    send({type:'prompt',id:'turn',message:'/skill:fixture-skill Initial request'});
    await until(()=>completeFirst);
    const initial=await until(()=>events.find(event=>event.type==='response'&&event.id==='turn'));
    assert.equal(initial.data.disposition,'started');
    assert.ok(calls[0].messages.some(message=>message.role==='user'&&JSON.stringify(message.content).includes('Native skill fixture body')));
    const capture=await until(()=>diagnostics.split('\n').find(line=>line.startsWith('TILLER_PI_ASSEMBLY ')));
    assert.ok(JSON.parse(capture.slice('TILLER_PI_ASSEMBLY '.length)).observations.read_skills.includes(skill));
    const modelRecord=await until(()=>diagnostics.split('\n').find(line=>line.startsWith('TILLER_PI_ACTIVE ')&&line.includes('local-fixture')));
    const resolved=JSON.parse(modelRecord.slice('TILLER_PI_ACTIVE '.length)).effective.settings['compaction.keepRecentTokens'];
    assert.deepEqual(resolved,{value:555,source:'tiller',scope:'model',model:'local-fixture/fixture-chat'});
    send({type:'follow_up',id:'follow-up',message:'A second live instruction'});
    const acknowledged=await until(()=>events.find(event=>event.type==='response'&&event.id==='follow-up'));
    assert.equal(acknowledged.success,true);
    assert.equal(acknowledged.data.disposition,'queued');
    completeFirst();
    await until(()=>calls.length===2&&events.some(event=>event.type==='agent_settled'));
    const settled=await until(()=>diagnostics.split('\n').find(line=>line.startsWith('TILLER_CONTEXT ')));
    const receipt=JSON.parse(settled.slice('TILLER_CONTEXT '.length)).runtime_settings;
    assert.equal(receipt.keep_recent_tokens,555);
    assert.equal(typeof receipt.retry_enabled,'boolean');
    assert.ok(['idle','off','streaming'].includes(receipt.cache_warming));
    assert.ok(calls[1].messages.some(message=>message.role==='user'&&JSON.stringify(message.content).includes('A second live instruction')));
  } finally {
    child?.kill();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await rm(tmp,{recursive:true,force:true});
  }
});

test('native Pi updates and rolls back a project package and restores its resource filter', {timeout:45000}, async () => {
  const {createServer} = await import('node:http');
  const {createHash}=await import('node:crypto');
  const {readFile,writeFile}=await import('node:fs/promises');
  const {spawn}=await import('node:child_process');
  const root=await mkdtemp(join(tmpdir(),'tiller-package-sdk-'));
  const project=join(root,'project');
  const agent=join(root,'agent');
  const archiveBytes=new Map();
  const name='tiller-fixture-tools';
  const helper=fileURLToPath(new URL('../crates/providers/assets/pi-packages.mjs',import.meta.url));
  const body=(name,version,base)=>({
    name,version,dist:{
      tarball:`${base}/tar/${version}`,
      integrity:'sha512-'+createHash('sha512').update(archiveBytes.get(version)).digest('base64')
    }
  });
  let latest='1.0.0';
  const server=createServer((request,response)=>{
    if(request.url.startsWith('/tar/')){
      const bytes=archiveBytes.get(request.url.slice(5));
      if(!bytes){response.writeHead(404);response.end();return;}
      response.writeHead(200,{'Content-Type':'application/octet-stream'});response.end(bytes);
      return;
    }
    const base=`http://127.0.0.1:${server.address().port}`;
    if(request.url===`/${name}`){
      response.writeHead(200,{'Content-Type':'application/json'});
      response.end(JSON.stringify({name,'dist-tags':{latest},versions:Object.fromEntries([...archiveBytes.keys()].map(version=>[version,body(name,version,base)]))}));
      return;
    }
    response.writeHead(404);response.end();
  });
  try{
    await mkdir(project);
    await mkdir(agent);
    const userConfig=join(agent,'settings.json');
    await writeFile(userConfig,'{"thinkingBudgets":{"low":123}}');
    for(const version of ['1.0.0','2.0.0']){
      const stage=join(root,version);
      await mkdir(join(stage,'package','extensions'),{recursive:true});
      await writeFile(join(stage,'package','package.json'),JSON.stringify({name,version}));
      await writeFile(join(stage,'package','extensions','fixture.mjs'),'export default ()=>{};');
      const archive=join(stage,'source.tar.gz');
      await exec('tar',['-czf',archive,'-C',stage,'package']);
      archiveBytes.set(version,await readFile(archive));
    }
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const invoke=command=>new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[helper,join(root,'history.json')],{
        cwd:project,
        env:{...process.env,WORKBENCH_PI_SDK:sdk,PI_CODING_AGENT_DIR:agent,npm_config_registry:`http://127.0.0.1:${server.address().port}`,npm_config_audit:'false',npm_config_cache:join(root,'npm-cache')},
        stdio:['pipe','pipe','pipe'],
      });
      let output='',stderr='';
      child.stdout.on('data',chunk=>output+=chunk);
      child.stderr.on('data',chunk=>stderr+=chunk);
      child.on('error',reject);
      child.on('close',code=>{
        try{
          if(code!==0)throw Error(stderr);
          const result=JSON.parse(output.trim().split('\n').at(-1));
          if(result.error)throw Error(result.error);
          resolve(result);
        }catch(error){reject(error);}
      });
      child.stdin.end(JSON.stringify(command));
    });
    const source=`npm:${name}`;
    const one=await invoke({action:'install',source});
    assert.equal(one.packages.find(item=>item.scope==='project').version,'1.0.0');
    const settingsFile=join(project,'.pi','settings.json');
    const settings=JSON.parse(await readFile(settingsFile,'utf8'));
    settings.packages=[{source,extensions:['extensions/fixture.mjs']}];
    await writeFile(settingsFile,JSON.stringify(settings));
    const disabled=await invoke({action:'set_enabled',source,enabled:false});
    assert.equal(disabled.packages.find(item=>item.scope==='project').status,'disabled');
    latest='2.0.0';
    const updated=await invoke({action:'update',source});
    assert.equal(updated.packages.find(item=>item.scope==='project').version,'2.0.0');
    assert.equal(updated.packages.find(item=>item.scope==='project').rollback,`${source}@1.0.0`);
    const rolled=await invoke({action:'rollback',source});
    assert.equal(rolled.packages.find(item=>item.scope==='project').version,'1.0.0');
    assert.equal(rolled.packages.find(item=>item.scope==='project').status,'disabled');
    await invoke({action:'set_enabled',source:`${source}@1.0.0`,enabled:true});
    const restored=JSON.parse(await readFile(settingsFile,'utf8'));
    assert.deepEqual(restored.packages,[{source:`${source}@1.0.0`,extensions:['extensions/fixture.mjs']}]);
    assert.equal(await readFile(userConfig,'utf8'),'{"thinkingBudgets":{"low":123}}');
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('native Pi skips a disabled single-file extension and restores it without changing user declarations', {timeout:20000}, async () => {
  const tmp=await mkdtemp(join(tmpdir(),'tiller-package-file-'));
  try{
    const project=join(tmp,'project');
    const agent=join(tmp,'agent');
    await mkdir(join(project,'.pi'),{recursive:true});
    await mkdir(agent);
    const extension=join(project,'example-extension.mjs');
    await writeFile(extension,'export default ()=>{};');
    const projectConfig=join(project,'.pi','settings.json');
    const userConfig=join(agent,'settings.json');
    await writeFile(projectConfig,JSON.stringify({packages:[extension]}));
    await writeFile(userConfig,'{"packages":["npm:uninstalled-fixture-package"]}');
    const helper=fileURLToPath(new URL('../crates/providers/assets/pi-packages.mjs',import.meta.url));
    const {spawn}=await import('node:child_process');
    const invoke=command=>new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[helper,join(tmp,'history.json')],{
        cwd:project,env:{...process.env,WORKBENCH_PI_SDK:sdk,PI_CODING_AGENT_DIR:agent},stdio:['pipe','pipe','pipe'],
      });
      let output='',stderr='';
      child.stdout.on('data',chunk=>output+=chunk);
      child.stderr.on('data',chunk=>stderr+=chunk);
      child.on('error',reject);
      child.on('close',code=>{
        try{
          if(code!==0)throw Error(stderr);
          const report=JSON.parse(output.trim().split('\n').at(-1));
          if(report.error)throw Error(report.error);
          resolve(report.packages);
        }catch(error){reject(error);}
      });
      child.stdin.end(JSON.stringify(command));
    });
    const resolved=async()=>{
      const {stdout}=await exec(process.execPath,['--input-type=module','-e',`
        import {DefaultPackageManager,SettingsManager} from ${JSON.stringify(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url).href)};
        const cwd=process.cwd(),agentDir=process.argv[1];
        const settingsManager=SettingsManager.create(cwd,agentDir,{projectTrusted:true});
        const manager=new DefaultPackageManager({cwd,agentDir,settingsManager});
        console.log(JSON.stringify((await manager.resolve(async ()=>'skip')).extensions));
      `,agent],{cwd:project,env:{...process.env,PI_OFFLINE:'1'}});
      return JSON.parse(stdout.trim());
    };
    assert.ok((await resolved()).some(item=>item.path===extension&&item.enabled));
    const disabled=await invoke({action:'set_enabled',source:extension,enabled:false});
    assert.equal(disabled.find(item=>item.source===extension).status,'disabled');
    assert.ok(!(await resolved()).some(item=>item.path===extension&&item.enabled));
    const restored=await invoke({action:'set_enabled',source:extension,enabled:true});
    assert.equal(restored.find(item=>item.source===extension).status,'available');
    assert.ok((await resolved()).some(item=>item.path===extension&&item.enabled));
    const {readFile}=await import('node:fs/promises');
    assert.equal(await readFile(userConfig,'utf8'),'{"packages":["npm:uninstalled-fixture-package"]}');
  }finally{
    await rm(tmp,{recursive:true,force:true});
  }
});

test('preset connections reuse the matching Pi account and keep custom servers separate', async () => {
  const root = await mkdtemp(join(tmpdir(),'tiller-pi-account-'));
  try {
    const agent = join(root,'agent'), home=join(root,'managed');
    await Promise.all([mkdir(agent), mkdir(home)]);
    const url='https://example.invalid/mcp';
    await writeFile(join(agent,'mcp.json'),JSON.stringify({mcpServers:{work:{url,oauth:{clientId:'fixture-public-id'}}}}));
    const helper=new URL('../crates/providers/assets/mcp.mjs',import.meta.url).href;
    await exec(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {pathToFileURL} from 'node:url';
      const {McpOAuthCredentialStore}=await import(new URL('extensions/mcp/oauth.js',pathToFileURL(process.env.WORKBENCH_PI_SDK)));
      const native=new McpOAuthCredentialStore(), url='https://example.invalid/mcp';
      native.forServer('work',url).save({tokens:{access_token:'local-fixture'}});
      const {piMcp}=await import(${JSON.stringify(helper)});
      const {useAccount,credentials}=await piMcp();
      const config={url,piAccount:true};useAccount('preset',config);
      assert.equal(config.oauth.clientId,'fixture-public-id');
      assert.equal(credentials.tokens('preset',url).access_token,'local-fixture');
      assert.equal(credentials.tokens('other',url),undefined);
      assert.equal(credentials.tokens('preset','https://elsewhere.invalid/mcp'),undefined);
      assert.equal(credentials.remove('preset',url),true);
      assert.equal(native.tokens('work',url),undefined);
    `],{env:{...process.env, PI_CODING_AGENT_DIR:agent,WORKBENCH_PI_SDK:sdk,TILLER_MCP_HOME:home}});
  } finally {await rm(root,{recursive:true,force:true});}
});
