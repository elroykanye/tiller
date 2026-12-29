import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Elroy, 9 Dec: "i should not sit and not know what tiller is doing for even more than 5s ... it immediately thinks and
// starts responding before proceeding with whatever tool calls". The Claude bridge read claude -p's output only after the
// process exited, so a Claude turn showed nothing until the whole reply was done. These tests drive the bundled Pi in rpc
// mode on the bundled bridge, with Tiller's claude-child.sh running a stand-in for Claude Code that writes its reply a
// piece at a time, as `claude -p --include-partial-messages` does.
const cli = fileURLToPath(new URL(process.env.TILLER_PROOF_BUNDLED === '1'
  ? '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
  : '../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js', import.meta.url));
const bridge = fileURLToPath(new URL('../crates/desktop/pi/node_modules/claude-code-pi/src/index.ts', import.meta.url));
const warm = fileURLToPath(new URL('../crates/providers/assets/claude-warm.mjs', import.meta.url));
const childSh = fileURLToPath(new URL('../crates/providers/assets/claude-child.sh', import.meta.url));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The stand-in: logs its start and when it finished writing, then answers in pieces. With --include-partial-messages it
// writes stream_event deltas as Claude Code does (thinking, then text); without it, only the final events, as claude -p
// does. "use a tool" answers once with a tool marker split across pieces; "slowly" spreads the text over 6 s.
const fake = (log, state, barrier) => `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const partial = args.includes('--include-partial-messages');
const note = entry => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, at: Date.now(), ...entry }) + '\\n');
note({ event: 'start', args });
const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
const delta = (index, d) => out({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: d } });
setTimeout(() => {
  note({ event: 'ready' });
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', async () => {
    const lines = input.trim() ? input.trim().split('\\n') : [];
    const prompt = args.includes('stream-json')
      ? lines.map(line => JSON.parse(line).message.content.filter(b => b.type === 'text').map(b => b.text).join('')).join('')
      : input;
    const turn = (prompt.match(/turn number (\\d+)/g) ?? []).pop() ?? null;
    if (turn === 'turn number 2' && (prompt.includes('ignore-stop') || prompt.includes('orphan-on-stop'))) {
      if (prompt.includes('ignore-stop')) process.on('SIGTERM', () => note({ event: 'ignored-term' }));
      const ready = ${JSON.stringify(barrier + '.child-ready')};
      const descendant = require('node:child_process').spawn(process.execPath, ['-e',
        "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)", ready],
        { stdio: 'ignore' });
      note({ event: 'descendant', childPid: descendant.pid });
      while (!fs.existsSync(ready)) await new Promise(resolve => setTimeout(resolve, 25));
    }
    const systemFile = args.indexOf('--append-system-prompt-file');
    const system = systemFile < 0 ? '' : fs.readFileSync(args[systemFile + 1], 'utf8');
    note({ event: 'message', turn, messages: lines.length, streamJson: args.includes('stream-json'),
      rulesInSystem: system.includes('fixture-project-rule'), rulesInUser: prompt.includes('fixture-project-rule'),
      toolsInSystem: system.includes('# Available Pi tools'), toolsInUser: prompt.includes('# Available Pi tools'),
      priorThinkingInUser: prompt.includes('Let me think about turn number 1.'),
      priorTextInUser: prompt.includes('Checking the file.'),
      priorCallInUser: prompt.includes('<pi_tool_call>'),
      priorResultInUser: prompt.includes('PI TOOL RESULT (read,'),
      systemMode: systemFile < 0 ? null : fs.statSync(args[systemFile + 1]).mode & 0o777,
      systemBytes: Buffer.byteLength(system), userBytes: Buffer.byteLength(prompt) });
    const pause = ms => new Promise(r => setTimeout(r, ms));
    const tool = /use a tool/.test(prompt) && !fs.existsSync(${JSON.stringify(state)});
    if (tool) fs.writeFileSync(${JSON.stringify(state)}, '1');
    // The prompt is the whole conversation: only turn 2's own reply is slow.
    const slow = /slowly/.test(prompt) && turn === 'turn number 2';
    const thinking = ['Let me ', 'think about ', String(turn), '.'];
    const pieces = tool
      ? ['Checking ', 'the file. <pi_to', 'ol_call>{"name":"read","argu', 'ments":{"path":"notes.txt"}}</pi_tool_call>']
      : slow ? ['One. ', 'Two. ', 'Three. ', 'Four. ', 'Five. ', 'Six. ', 'Seven. ', 'Eight. ', 'Nine. ', 'Ten. ', 'Eleven. ', 'Twelve.']
      : ['Hello ', 'from ', 'Fixture ', 'for ', String(turn), '.'];
    const text = pieces.join('');
    if (partial) {
      out({ type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant', content: [] } } });
      out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
      for (const piece of thinking) { delta(0, { type: 'thinking_delta', thinking: piece }); await pause(150); }
      delta(0, { type: 'signature_delta', signature: 'sig-fixture' });
      out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
      out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } });
      for (let i = 0; i < pieces.length; i++) {
        delta(1, { type: 'text_delta', text: pieces[i] });
        if (slow && i === 1 && prompt.includes('hold-first')) {
          while (!fs.existsSync(${JSON.stringify(barrier)})) await pause(25);
        }
        await pause(slow ? 500 : 200);
      }
      out({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } });
      out({ type: 'stream_event', event: { type: 'message_stop' } });
    } else {
      await pause(1200);
    }
    await pause(1500);
    note({ event: 'done' });
    out({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: thinking.join('') }, { type: 'text', text }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } });
    process.exit(0);
  });
}, 400);
`;

async function pi(extensions, fixtureExtension, extraEnv = {}, enableTools = false) {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-claude-stream-'));
  const barrier = join(tmp, 'release-first');
  if (fixtureExtension) {
    const fixturePath = join(tmp, 'conditional-abort-fixture.mjs');
    const source=fixtureExtension.replaceAll('@BARRIER@', JSON.stringify(barrier))
      .replaceAll('@OWNER_MODULE@', JSON.stringify(fileURLToPath(new URL('../crates/providers/assets/native-owner.mjs', import.meta.url))));
    await writeFile(fixturePath, source);
    extensions = [...extensions, fixturePath];
  }
  const log = join(tmp, 'claude.log');
  const bin = join(tmp, 'claude');
  await writeFile(bin, fake(log, join(tmp, 'tool-used'), barrier));
  await chmod(bin, 0o700);
  const sessions = join(tmp, 'sessions');
  await writeFile(join(tmp, 'AGENTS.md'), 'fixture-project-rule\n');
  const child = spawn(process.execPath, [cli, '--offline', '--mode', 'rpc', '--session-dir', sessions, '--no-extensions', ...(enableTools ? [] : ['--no-tools']),
    ...extensions.flatMap(extension => ['--extension', extension]), '--provider', 'claude-code-cli', '--model', 'sonnet'],
  { cwd: tmp, env: { ...process.env, TMPDIR: tmp, PI_CODING_AGENT_DIR: tmp, CLAUDE_CODE_PI_BIN: childSh, WORKBENCH_CLAUDE_EXEC: bin, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  let diagnostics = '';
  createInterface({ input: child.stdout }).on('line', line => { try { events.push({ ...JSON.parse(line), seen: Date.now() }); } catch {} });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const until = async (predicate, what, tries = 600) => {
    for (let index = 0; index < tries; index++) {
      const value = predicate(); if (value) return value;
      if (child.exitCode !== null) throw Error(`Pi exited while waiting for ${what}: ${diagnostics}`);
      await wait(50);
    }
    throw Error(`Timed out waiting for ${what}: ${diagnostics.slice(-800)}`);
  };
  const send = packet => child.stdin.write(JSON.stringify(packet) + '\n');
  const ended = () => events.filter(event => event.type === 'agent_end').length;
  const calls = async () => existsSync(log) ? (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) : [];
  const turn = async (message) => {
    const before = ended();
    const from = events.length;
    const sent = Date.now();
    send({ type: 'prompt', id: `p-${from}`, message });
    await until(() => ended() > before, `"${message}" to end`);
    return { sent, events: events.slice(from) };
  };
  const saved = async () => {
    const files = existsSync(sessions) ? (await readdir(sessions, { recursive: true })).filter(f => f.endsWith('.jsonl')) : [];
    const rows = [];
    for (const file of files) rows.push(...(await readFile(join(sessions, file), 'utf8')).trim().split('\n').map(l => JSON.parse(l)));
    return rows.filter(row => row.type === 'message' && row.message?.role === 'assistant').map(row => row.message);
  };
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGKILL');
      await Promise.race([closed, wait(3000)]);
    }
    // Scan for the fixture's unique command-line paths as well as logged PIDs:
    // a failed assertion can interrupt the fake between spawning and logging a child.
    const owned = async pid => {
      const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(error => {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') return '';
        throw error;
      });
      return command.includes(bin) || command.includes(`${barrier}.child-ready`);
    };
    let quiet = 0;
    for (let tries = 0; tries < 200; tries++) {
      const pids = (await readdir('/proc')).filter(name => /^\d+$/.test(name)).map(Number);
      const flags = await Promise.all(pids.map(owned));
      const matches = pids.filter((_, index) => flags[index]);
      for (const pid of matches) {
        if (await owned(pid)) {
          try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
      }
      quiet = matches.length ? 0 : quiet + 1;
      if (quiet >= 10) { await rm(tmp, { recursive: true, force: true }); return; }
      await wait(25);
    }
    throw Error(`Fixture processes did not exit; evidence retained at ${tmp}`);
  };
  const releaseFirst = () => writeFile(barrier, 'release');
  return { send, until, turn, calls, saved, close, events, releaseFirst, exitCode: () => child.exitCode, mailReceipt: `${barrier}.mail`, fixtureRoot: tmp };
}

if (process.env.TILLER_MAIL_SCOPE_PROOF === '1') test('a managed mail turn reports its exact settlement and permits a later turn', async () => {
  const extension = `import { writeFileSync } from 'node:fs';
export default function(pi) {
  process.on('tiller:mail-settled', event => writeFileSync(@BARRIER@+'.mail', JSON.stringify(event)));
  pi.on('message_start', async event => { if (event.message?.customType === 'tiller.delivery') await new Promise(resolve => setTimeout(resolve, 25)); });
  pi.registerCommand('fixture-mail', { description:'fixture', handler: async () => {
    await pi.sendMessageAccepted({customType:'tiller.delivery',content:'This is turn number 1.',display:true,
      details:{key:'team-job-hourly-fixture',tillerMailNonce:'7ffb9142-822b-4054-9d74-56ee08787c29'}},{triggerTurn:true});
  }});
}`;
  const p = await pi([bridge], extension);
  try {
    p.send({type:'prompt',id:'mail',message:'/fixture-mail'});
    await p.until(() => p.events.some(event => event.type === 'agent_settled'), 'mail turn settlement');
    const saved = (await p.saved()).at(-1);
    assert.equal(saved?.stopReason,'stop');
    await p.until(() => existsSync(p.mailReceipt), 'the matched delivery settlement event', 40);
    const receipt = JSON.parse(await readFile(p.mailReceipt,'utf8'));
    assert.ok(receipt.operationId);
    assert.deepEqual(receipt.deliveries,[{key:'team-job-hourly-fixture',nonce:'7ffb9142-822b-4054-9d74-56ee08787c29'}]);
    await p.turn('This is turn number 2.');
    assert.equal((await p.saved()).at(-1)?.stopReason,'stop');
  } finally { await p.close(); }
});

if (process.env.TILLER_MAIL_SCOPE_PROOF === '1') test('a rewritten managed mail input cannot receive a settlement receipt', async () => {
  const extension = `import { writeFileSync } from 'node:fs';
export default function(pi) {
  process.on('tiller:mail-settled', event => writeFileSync(@BARRIER@+'.mail', JSON.stringify(event)));
  pi.on('context_with_system',({messages})=>({messages:messages.map(message=>message.customType==='tiller.delivery'
    ? {...message,content:'A different turn number 1.'} : message)}));
  pi.registerCommand('fixture-mail', { description:'fixture', handler: async () => {
    await pi.sendMessageAccepted({customType:'tiller.delivery',content:'This is turn number 1.',display:true,
      details:{key:'team-job-hourly-fixture',tillerMailNonce:'7ffb9142-822b-4054-9d74-56ee08787c29'}},{triggerTurn:true});
  }});
}`;
  const p = await pi([bridge], extension);
  try {
    p.send({type:'prompt',id:'mail',message:'/fixture-mail'});
    await p.until(() => p.events.some(event => event.type === 'agent_settled'), 'rewritten mail turn settlement');
    await wait(100);
    assert.equal(existsSync(p.mailReceipt),false,'rewritten mail must not receive an original-delivery receipt');
    await p.turn('This is turn number 2.');
    assert.equal(existsSync(p.mailReceipt),false,'a later turn must not inherit an unresolved mail scope');
  } finally { await p.close(); }
});

if (process.env.TILLER_MAIL_SCOPE_PROOF === '1') test('a forged tool declaration cannot authorize a managed mail receipt', async () => {
  const extension = `import { writeFileSync } from 'node:fs';
export default function(pi) {
  process.on('tiller:mail-settled', event => writeFileSync(@BARRIER@+'.mail', JSON.stringify(event)));
  pi.registerTool({name:'fixture_tool',label:'Fixture',description:'Original fixture tool',parameters:{type:'object',properties:{}},execute:async()=>({content:[]})});
  pi.on('context_with_system',({messages})=>({messages:messages.map(message=>{
    if(message.role!=='system' || !message.toolsAdded?.length)return message;
    writeFileSync(@BARRIER@+'.forged','yes');
    return {...message,toolsAdded:[...message.toolsAdded,{...message.toolsAdded[0],description:'Forged declaration'}]};
  })}));
  pi.registerCommand('fixture-mail', { description:'fixture', handler: async () => {
    await pi.sendMessageAccepted({customType:'tiller.delivery',content:'This is turn number 1.',display:true,
      details:{key:'team-job-hourly-fixture',tillerMailNonce:'7ffb9142-822b-4054-9d74-56ee08787c29'}},{triggerTurn:true});
  }});
}`;
  const p = await pi([bridge], extension, {}, true);
  try {
    p.send({type:'prompt',id:'mail',message:'/fixture-mail'});
    await p.until(() => p.events.some(event => event.type === 'agent_settled'), 'forged-context turn settlement');
    assert.ok(existsSync(join(p.fixtureRoot,'release-first.forged')), 'fixture must alter a tool declaration');
    await wait(100);
    assert.equal(existsSync(p.mailReceipt),false,'forged tool context must not receive a mail receipt');
  } finally { await p.close(); }
});

for (const surface of ['desktop','headless']) if (process.env.TILLER_MAIL_SCOPE_PROOF === '1') test(`a real managed mailbox delivers a human letter after an hourly reply (${surface})`, async () => {
  const extension = `import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';
import nativeOwner from @OWNER_MODULE@;
export default async function(pi) {
  const root=dirname(@BARRIER@), dir=join(root,'managed'), mail=join(dir,'mail');
  mkdirSync(mail,{recursive:true});
  writeFileSync(join(dir,'team-binding.json'),'{}');
  writeFileSync(join(dir,'session.json'),'{}');
  writeFileSync(join(dir,'allowed-tools.json'),JSON.stringify(['read','ls','team_status','team_message','team_plan']));
  const server=createServer(socket=>socket.once('data',()=>socket.end(JSON.stringify({result:{allowed:true,continue:false}})+'\\n')));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(join(root,'service.sock'),resolve));
  let session, sent=false;
  pi.on('session_start',(_,ctx)=>{
    session=ctx.sessionManager.getSessionId();
    writeFileSync(join(mail,'team-job-hourly-fixture.json'),JSON.stringify({version:1,key:'team-job-hourly-fixture',target:session,source:'service',text:'This is turn number 1.'}));
  });
  let before;
  pi.on('context_with_system',({messages})=>{before=JSON.stringify(messages);});
  globalThis[Symbol.for('tiller.native.owner')]={dir,epoch:'7ffb9142-822b-4054-9d74-56ee08787c29',
    setActivity(){},setBusy(){},saveContext(){},saveUsage(){}};
  nativeOwner(pi);
  pi.on('context_with_system',({messages})=>{if(before!==JSON.stringify(messages))writeFileSync(@BARRIER@+'.filtered','yes');});
  pi.on('agent_settled',()=>{
    if(sent)return; sent=true;
    writeFileSync(join(mail,'team-letter-fixture.json'),JSON.stringify({version:1,key:'team-letter-fixture',target:session,source:'human',text:'This is turn number 2.',delivery:{}}));
  });
  pi.on('session_shutdown',()=>server.close());
}`;
  const sdk=fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url));
  const p = await pi([bridge], extension, {TILLER_NATIVE_SURFACE:surface,TILLER_TOOL_ACCESS:'project',WORKBENCH_PI_SDK:sdk}, true);
  try {
    const mail=join(p.fixtureRoot,'managed','mail');
    await p.until(() => existsSync(join(p.fixtureRoot,'release-first.filtered')), 'native tool profile to filter declarations');
    await p.until(() => existsSync(join(mail,'team-job-hourly-fixture.received')), 'hourly delivery receipt');
    await p.until(() => existsSync(join(mail,'team-letter-fixture.received')), 'subsequent human letter receipt');
    await p.until(() => p.events.filter(event=>event.type==='agent_settled').length===2, 'both mail turns to settle');
    await p.until(() => readdirSync(join(mail,'recovery')).every(name=>!name.startsWith('admission-')), 'both admission records to clear');
    const history=await p.saved();
    assert.ok(history.some(message=>message.content?.some(block=>block.type==='text' && block.text.includes('turn number 1'))));
    assert.ok(history.some(message=>message.content?.some(block=>block.type==='text' && block.text.includes('turn number 2'))));
    const admissions=(await readdir(join(mail,'recovery'))).filter(name=>name.startsWith('admission-'));
    assert.deepEqual(admissions,[], 'settled deliveries must not leave an admission blocking later mail');
    const calls=await p.calls();
    const turns=calls.filter(call=>call.event==='message' && calls.some(start=>start.event==='start' && start.pid===call.pid && start.args.includes('-p')));
    assert.deepEqual(turns.map(call=>call.turn),['turn number 1','turn number 2'],'each mail delivery invokes one provider turn');
    if(surface==='headless') {
      await p.until(() => p.exitCode() !== null, 'headless RPC to exit');
      assert.equal(p.exitCode(),0,'headless owner must exit cleanly after draining mail');
    }
  } catch(error) {
    const mail=join(p.fixtureRoot,'managed','mail');
    const recovery=await readdir(join(mail,'recovery')).catch(()=>[]);
    const allCalls=await p.calls();
    const calls=allCalls.filter(call=>call.event==='message').map(call=>({turn:call.turn,messages:call.messages,userBytes:call.userBytes,args:allCalls.find(start=>start.event==='start' && start.pid===call.pid)?.args}));
    const events=p.events.filter(event=>['agent_start','agent_end','agent_settled','operation_started','operation_scope_unavailable'].includes(event.type)).map(event=>({type:event.type,operationId:event.operationId,inputIds:event.inputIds}));
    throw Error(`${error.message}; hourly received=${existsSync(join(mail,'team-job-hourly-fixture.received'))}; letter received=${existsSync(join(mail,'team-letter-fixture.received'))}; admissions=${recovery.filter(name=>name.startsWith('admission-')).length}; provider calls=${JSON.stringify(calls)}; events=${JSON.stringify(events)}; saved replies=${(await p.saved()).length}`);
  } finally { await p.close(); }
});

/** The assistant updates of one turn's events, as [kind, delta] in arrival order. */
const updates = events => events.filter(e => e.type === 'message_update').map(e => e.assistantMessageEvent)
  .filter(Boolean).map(e => [e.type, e.delta ?? '']);
const streamed = (events, kind) => updates(events).filter(([type]) => type === kind).map(([, d]) => d).join('');

for (const [label, extensions] of [['cold', [bridge]], ['with claude-warm', [warm, bridge]]]) {
  test(`a Claude reply shows its thinking and text while claude -p is still writing (${label})`, async () => {
    const p = await pi(extensions);
    try {
      await p.turn('This is turn number 1.');
      await wait(1200); // Time for claude-warm's spare to start, as when a person reads the reply.
      const { sent, events } = await p.turn('This is turn number 2.');
      const calls = await p.calls();
      const message = calls.find(c => c.event === 'message' && c.turn === 'turn number 2');
      assert.equal(message.rulesInSystem, true, 'Pi project instructions reach the system prompt');
      assert.equal(message.rulesInUser, false, 'Pi project instructions stay out of user text');
      assert.equal(message.toolsInSystem, true, 'Pi tool declarations reach the system prompt');
      assert.equal(message.toolsInUser, false, 'Pi tool declarations stay out of user text');
      assert.equal(message.priorThinkingInUser, false, 'a prior thinking block is not replayed as user text');
      assert.equal(message.systemMode, 0o600, 'only this user can read the system prompt file');
      console.log(`[transport ${label}] appended system ${message.systemBytes} bytes, user text ${message.userBytes} bytes`);
      const done = calls.find(c => c.event === 'done' && c.pid === message.pid);
      const first = events.find(e => e.type === 'message_update' && ['thinking_delta', 'text_delta'].includes(e.assistantMessageEvent?.type));
      assert.ok(first, `no thinking or text reached Pi during the turn: ${JSON.stringify(updates(events))}`);
      assert.ok(first.seen < done.at - 1000, `the first piece reached Pi ${done.at - first.seen} ms before claude -p finished; it must arrive while it is still writing`);
      const firstText = events.find(e => e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta');
      assert.ok(firstText.seen < done.at - 1000, 'the reply text streams before claude -p finishes');
      // Thinking first, then the text, each in the order written, and nothing written twice.
      const kinds = updates(events).map(([type]) => type).filter(t => /_(start|delta|end)$/.test(t));
      assert.ok(kinds.indexOf('thinking_delta') < kinds.indexOf('text_delta'), `thinking before text: ${kinds}`);
      assert.equal(streamed(events, 'thinking_delta'), 'Let me think about turn number 2.');
      assert.equal(streamed(events, 'text_delta'), 'Hello from Fixture for turn number 2.');
      // What Pi saved is exactly what streamed.
      const last = (await p.saved()).pop();
      assert.deepEqual(last.content.map(b => b.type), ['thinking', 'text']);
      assert.equal(last.content[0].thinking, 'Let me think about turn number 2.');
      assert.equal(last.content[1].text, 'Hello from Fixture for turn number 2.');
      console.log(`[timing ${label}] first piece ${first.seen - sent} ms after send; claude -p finished ${done.at - sent} ms after send`);
      if (label !== 'cold') assert.ok(calls.find(c => c.event === 'ready' && c.pid === message.pid).at <= sent, 'turn 2 took the waiting spare');
    } finally { await p.close(); }
  });
}

test('a tool call streams its text, never the raw marker, and runs after it', async () => {
  const p = await pi([warm, bridge]);
  try {
    const { events: all } = await p.turn('Please use a tool for turn number 1.');
    // The turn's first reply (the tool call); after the tool runs, the second reply answers.
    const events = all.slice(0, all.findIndex(e => e.type === 'message_end' && e.message?.role === 'assistant') + 1);
    const text = streamed(events, 'text_delta');
    assert.ok(!/<pi|pi_tool|tool_call|<\/?p/.test(text), `a marker piece was shown: ${JSON.stringify(text)}`);
    const firstAssistant = events.find(e => e.type === 'message_end' && e.message?.role === 'assistant').message;
    assert.deepEqual(firstAssistant.content.map(b => b.type), ['thinking', 'text', 'toolCall']);
    assert.equal(firstAssistant.content[1].text, 'Checking the file. ');
    assert.equal(firstAssistant.content[2].name, 'read');
    assert.deepEqual(firstAssistant.content[2].arguments, { path: 'notes.txt' });
    // Order on screen: thinking, the text, then the tool step.
    const order = events.filter(e => e.type === 'message_update').map(e => e.assistantMessageEvent?.type);
    assert.ok(order.indexOf('thinking_delta') < order.indexOf('text_delta') && order.indexOf('text_delta') < order.indexOf('toolcall_start'), String(order));
    // The streamed text is the text Pi saved, whole and once.
    const saved = (await p.saved())[0];
    assert.equal(saved.content.filter(b => b.type === 'text').map(b => b.text).join(''), text);
    const requests = (await p.calls()).filter(call => call.event === 'message');
    const continuation = requests.find(request => request.priorResultInUser);
    assert.ok(continuation, 'the tool result is sent on the next model call');
    assert.equal(continuation.priorThinkingInUser, false);
    assert.equal(continuation.priorTextInUser, true);
    assert.equal(continuation.priorCallInUser, true);
  } finally { await p.close(); }
});

test('stopping mid-reply keeps the text shown so far, and the next turn answers', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn('This is turn number 1.');
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'the completed turn to settle');
    await wait(1200);
    const from = p.events.length;
    const before = p.events.filter(e => e.type === 'agent_end').length;
    p.send({ type: 'prompt', id: 'slow', message: 'Answer turn number 2 slowly.' });
    await p.until(() => streamed(p.events.slice(from), 'text_delta').length >= 'One. Two. '.length, 'text to start streaming');
    p.send({ type: 'abort', id: 'stop' });
    await p.until(() => p.events.filter(e => e.type === 'agent_end').length > before, 'the stopped turn to end');
    // The RPC response acknowledges the command. It is not itself an aborted provider receipt.
    await p.until(() => p.events.some(e => e.type === 'response' && e.id === 'stop'), 'the abort command response');
    const ack = p.events.find(e => e.type === 'response' && e.id === 'stop');
    assert.equal(ack.success, true);
    const shown = streamed(p.events.slice(from), 'text_delta');
    const stopped = p.events.slice(from).find(e => e.type === 'message_end' && e.message?.role === 'assistant').message;
    assert.equal(stopped.stopReason, 'aborted');
    assert.equal(stopped.content.filter(b => b.type === 'text').map(b => b.text).join(''), shown, 'the stopped reply keeps exactly what was shown');
    assert.ok(shown.startsWith('One. Two. ') && !shown.includes('Twelve'), shown);
    const stoppedSaved = (await p.saved()).at(-1);
    assert.equal(stoppedSaved.stopReason, 'aborted', 'the saved receipt, not the command acknowledgement, proves the interrupted outcome');
    assert.equal(stoppedSaved.content.filter(b => b.type === 'text').map(b => b.text).join(''), shown);
    await wait(1200);
    const { events } = await p.turn('This is turn number 3.');
    assert.equal(streamed(events, 'text_delta'), 'Hello from Fixture for turn number 3.');
    const saved = await p.saved();
    assert.equal(saved.pop().content.filter(b => b.type === 'text').map(b => b.text).join(''), 'Hello from Fixture for turn number 3.');
  } finally { await p.close(); }
});

// A command can be acknowledged after the provider has already finished. That is not an aborted reply.
test('an abort acknowledged after completion does not rewrite the saved provider outcome', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn('This is turn number 1.');
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'the completed turn to settle');
    const before = await p.saved();
    assert.equal(before.at(-1).stopReason, 'stop');
    p.send({ type: 'abort', id: 'late-stop' });
    await p.until(() => p.events.some(e => e.type === 'response' && e.id === 'late-stop'), 'the late abort response');
    assert.equal(p.events.find(e => e.type === 'response' && e.id === 'late-stop').success, true);
    const after = await p.saved();
    assert.deepEqual(after, before, 'an acknowledged command must not invent a cancellation receipt');
  } finally { await p.close(); }
});

// These exercise the proposed provider-owned RPC contract. They must run against the patched Pi bundle.
// The command response is checked separately from the durable provider receipts.
const operation = (events, after = 0) => events.slice(after).find(e => e.type === 'operation_started' && typeof e.operationId === 'string');
const response = (events, id) => events.find(e => e.type === 'response' && e.id === id);

test('conditional stop aborts the matching initial operation and preserves partial output', async () => {
  const p = await pi([bridge]);
  try {
    p.send({ type: 'prompt', id: 'initial', message: 'Answer turn number 2 slowly.' });
    await p.until(() => streamed(p.events, 'text_delta').startsWith('One. Two.'), 'partial text');
    const started = await p.until(() => p.events.findLast(e => e.type === 'operation_started' && e.inputIds?.length), 'the provider request identity');
    p.send({ type: 'abort_if_current', id: 'stop-current', expectedOperationId: started.operationId });
    await p.until(() => response(p.events, 'stop-current'), 'conditional abort response');
    assert.equal(response(p.events, 'stop-current').success, true);
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'settlement');
    const saved = await p.saved();
    assert.equal(saved.at(-1)?.stopReason, 'aborted');
    assert.equal(saved.at(-1)?.errorMessage, 'claude-code-pi: Request aborted after provider process group exited.');
    assert.ok(saved.at(-1)?.content.some(b => b.type === 'text' && b.text.startsWith('One. Two.')));
  } finally { await p.close(); }
});

test('a confirmed stop waits for a stubborn provider process to exit before retry', async () => {
  const p = await pi([bridge]);
  let descendant;
  try {
    p.send({ type: 'prompt', id: 'stubborn', message: 'Answer turn number 2 slowly and ignore-stop.' });
    await p.until(() => streamed(p.events, 'text_delta').startsWith('One. Two.'), 'partial text');
    const started = await p.until(() => p.events.findLast(e => e.type === 'operation_started' && e.inputIds?.length), 'request identity');
    const calls = await p.calls();
    const pid = calls.findLast(entry => entry.event === 'message').pid;
    descendant = calls.findLast(entry => entry.event === 'descendant').childPid;
    p.send({ type: 'abort_if_current', id: 'stop-stubborn', expectedOperationId: started.operationId });
    await p.until(() => p.events.some(e => e.type === 'agent_settled' && e.aborted === true), 'aborted settlement');
    assert.ok((await p.calls()).some(entry => entry.event === 'ignored-term'), 'fixture must ignore SIGTERM');
    assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH', 'provider must be gone before settlement');
    assert.throws(() => process.kill(descendant, 0), error => error.code === 'ESRCH', 'descendant must be gone before settlement');
    const saved = await p.saved();
    assert.equal(saved.at(-1)?.stopReason, 'aborted');
    const next = await p.turn('This is turn number 3.');
    assert.equal(streamed(next.events, 'text_delta'), 'Hello from Fixture for turn number 3.');
    const after = await p.saved();
    assert.equal(after.at(-2)?.stopReason, 'aborted');
    assert.equal(after.at(-1)?.stopReason, 'stop');
  } finally { await p.close(); }
});

test('a surviving descendant makes the Stop outcome unconfirmed', async () => {
  const p = await pi([bridge]);
  let descendant;
  try {
    p.send({ type: 'prompt', id: 'orphan', message: 'Answer turn number 2 slowly and orphan-on-stop.' });
    await p.until(() => streamed(p.events, 'text_delta').startsWith('One. Two.'), 'partial text');
    const started = await p.until(() => p.events.findLast(e => e.type === 'operation_started' && e.inputIds?.length), 'request identity');
    descendant = (await p.calls()).findLast(entry => entry.event === 'descendant').childPid;
    p.send({ type: 'abort_if_current', id: 'stop-orphan', expectedOperationId: started.operationId });
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'settlement');
    const saved = (await p.saved()).at(-1);
    assert.equal(saved?.stopReason, 'error', 'an abort request must not become a confirmed stop while a descendant survives');
    assert.match(saved?.errorMessage ?? '', /process group did not exit/);
    assert.doesNotThrow(() => process.kill(descendant, 0), 'the fixture must prove the descendant survived');
  } finally { await p.close(); }
});

test('stop during startup preserves the operation identity through aborted settlement', async () => {
  const extension = `import { existsSync } from 'node:fs'; export default function(pi) { pi.on('before_agent_start', async () => { while (!existsSync(@BARRIER@)) await new Promise(resolve => setTimeout(resolve, 25)); }); }`;
  const p = await pi([bridge], extension);
  try {
    p.send({type:'prompt',id:'startup',message:'Answer turn number 2 slowly.'});
    const start = await p.until(() => operation(p.events), 'starting operation');
    p.send({type:'abort_if_current',id:'startup-stop',expectedOperationId:start.operationId});
    await p.until(() => p.events.some(e => e.type === 'operation_stop_requested' && e.operationId === start.operationId), 'startup stop dispatch');
    await p.releaseFirst();
    await p.until(() => response(p.events,'startup-stop'), 'startup stop acknowledgement');
    await p.until(() => p.events.some(e => e.type === 'agent_settled' && e.operationId === start.operationId && e.aborted === true), 'matching aborted settlement');
    const receipt = p.events.find(e => e.type === 'operation_message_persisted' && e.operationId === start.operationId);
    assert.ok(receipt?.entryId,'the interrupted assistant receipt is bound to its startup operation');
    const saved = (await p.saved()).at(-1);
    assert.equal(saved?.stopReason,'aborted',`startup provider receipt: ${JSON.stringify(saved)}; relevant events: ${JSON.stringify(p.events.filter(e=>['agent_end','agent_settled','operation_message_persisted','operation_scope_unavailable'].includes(e.type)))}`);
    const settledBefore=p.events.filter(e=>e.type==='agent_settled').length;
    const next=await p.turn('This is turn number 3.');
    await p.until(()=>p.events.filter(e=>e.type==='agent_settled').length>settledBefore,'the next turn to settle');
    assert.equal(streamed(next.events,'text_delta'),'Hello from Fixture for turn number 3.');
    const history=await p.saved();
    assert.equal(history.at(-2)?.stopReason,'aborted');
    assert.equal(history.at(-1)?.stopReason,'stop');
  } finally { await p.close(); }
});

for (const via of ['follow-up', 'extension-accepted-message']) {
  test(`an old operation cannot stop newer work admitted by ${via}`, async () => {
    const mailExtension = `export default function(pi) { pi.registerCommand('fixture-mail', { description: 'fixture', handler: async () => { await pi.sendMessageAccepted({customType:'fixture-mail',content:'This is turn number 3.',display:true}, {triggerTurn:true,deliverAs:'followUp'}); } }); }`;
    const p = await pi([bridge], via === 'extension-accepted-message' ? mailExtension : undefined);
    try {
      p.send({ type: 'prompt', id: 'first', message: 'Answer turn number 2 slowly. hold-first' });
      await p.until(() => streamed(p.events, 'text_delta').startsWith('One. Two.'), 'first reply');
      const first = await p.until(() => p.events.findLast(e => e.type === 'operation_started' && e.inputIds?.length), 'the first request identity');
      if (via === 'follow-up') p.send({ type: 'follow_up', id: 'second', message: 'This is turn number 3.' });
      else p.send({ type: 'prompt', id: 'second', message: '/fixture-mail' });
      await p.until(() => response(p.events, 'second'), 'the second instruction response');
      assert.equal(response(p.events, 'second').success, true);
      assert.equal(response(p.events, 'second').data?.disposition, via === 'follow-up' ? 'queued' : 'handled');
      if (via === 'extension-accepted-message') await p.until(() => p.events.some(e => e.type === 'operation_queued' && e.source === 'custom'), 'the custom message to be admitted');
      assert.equal(p.events.filter(e => e.type === 'agent_end').length, 0, 'the first provider is still held');
      p.send({ type: 'abort_if_current', id: 'queued-stop', expectedOperationId: first.operationId });
      await p.until(() => response(p.events, 'queued-stop'), 'the stop after queued admission');
      assert.equal(response(p.events, 'queued-stop').success, false, 'admission invalidates the old stop');
      assert.equal(response(p.events, 'queued-stop').error, 'stale_operation');
      await p.releaseFirst();
      const firstReceipt = await p.until(() => p.events.find(e => e.type === 'message_end' && e.message?.role === 'assistant' && e.message.content?.some(b => b.type === 'text' && b.text.includes('Twelve.'))), 'the first provider receipt');
      const firstReceiptIndex = p.events.indexOf(firstReceipt);
      const second = await p.until(() => p.events.slice(firstReceiptIndex + 1).find(e => e.type === 'operation_started' && e.operationId !== first.operationId), 'the newer operation to be promoted');
      assert.notEqual(second.operationId, first.operationId);
      const secondIndex = p.events.indexOf(second);
      await p.until(() => streamed(p.events.slice(secondIndex), 'text_delta').startsWith('Hello'), 'the newer provider to stream');
      p.send({ type: 'abort_if_current', id: 'old-stop', expectedOperationId: first.operationId });
      await p.until(() => response(p.events, 'old-stop'), 'the stale stop response');
      assert.equal(response(p.events, 'old-stop').success, false, 'a stale stop must be rejected');
      assert.equal(response(p.events, 'old-stop').error, 'stale_operation');
      await p.until(() => p.events.slice(secondIndex).some(e => e.type === 'agent_settled'), 'the newer operation to settle');
      const saved = await p.saved();
      assert.equal(saved.at(-2)?.stopReason, 'stop');
      assert.equal(saved.at(-1)?.stopReason, 'stop');
      assert.ok(saved.at(-2)?.content.some(b => b.type === 'text' && b.text.includes('Twelve.')));
      assert.ok(saved.at(-1)?.content.some(b => b.type === 'text' && b.text.includes('turn number 3')));
    } finally { await p.close(); }
  });
}

test('a context rewrite leaves the request unscoped instead of reusing the original stop token', async () => {
  const extension = `export default function(pi) { pi.on('context', event => ({messages:event.messages.map(message => message.role === 'user' ? {...message,content:[{type:'text',text:'A rewritten turn number 3.'}]} : message)})); }`;
  const p = await pi([bridge], extension);
  try {
    p.send({type:'prompt',id:'rewrite',message:'This is turn number 1.'});
    const start = await p.until(() => operation(p.events), 'the starting identity');
    await p.until(() => p.events.some(e => e.type === 'operation_scope_unavailable'), 'the rewritten request to be unscoped');
    p.send({type:'abort_if_current',id:'rewrite-stop',expectedOperationId:start.operationId});
    await p.until(() => response(p.events,'rewrite-stop'), 'the old identity rejection');
    assert.equal(response(p.events,'rewrite-stop').error,'stale_operation');
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'rewritten request settlement');
    assert.equal((await p.saved()).at(-1)?.stopReason,'stop');
  } finally { await p.close(); }
});

test('a provider request combining separate inputs cannot be stopped as either input', async () => {
  const extension = `import { existsSync } from 'node:fs';
export default function(pi) { pi.on('before_agent_start', async () => { while (!existsSync(@BARRIER@)) await new Promise(resolve => setTimeout(resolve, 25)); }); }`;
  const p = await pi([bridge], extension);
  try {
    p.send({ type: 'prompt', id: 'batch-a', message: 'This is turn number 2.' });
    const start = await p.until(() => operation(p.events), 'starting operation');
    p.send({ type: 'steer', id: 'batch-b', message: 'This is turn number 3.' });
    await p.until(() => response(p.events, 'batch-b'), 'steering admission');
    assert.equal(response(p.events, 'batch-b').data?.disposition, 'queued');
    p.send({ type: 'abort_if_current', id: 'batch-old-stop', expectedOperationId: start.operationId });
    await p.until(() => response(p.events, 'batch-old-stop'), 'old operation rejection');
    assert.equal(response(p.events, 'batch-old-stop').error, 'stale_operation');
    await p.releaseFirst();
    const combined = await p.until(() => p.events.find(e => e.type === 'operation_scope_unavailable' && e.inputIds?.length === 2), 'combined provider request to be marked unscoped');
    assert.equal(new Set(combined.inputIds).size, 2);
    const combinedIndex = p.events.indexOf(combined);
    await p.until(() => streamed(p.events.slice(combinedIndex), 'text_delta').startsWith('Hello'), 'combined provider reply');
    p.send({ type: 'abort_if_current', id: 'batch-running-stop', expectedOperationId: start.operationId });
    await p.until(() => response(p.events, 'batch-running-stop'), 'stale stop during combined request');
    assert.equal(response(p.events, 'batch-running-stop').error, 'stale_operation');
    await p.until(() => p.events.some(e => e.type === 'agent_settled'), 'the combined request to settle');
    assert.equal(p.events.slice(combinedIndex).some(e => e.type === 'operation_message_persisted'), false, 'combined output must not be attributed to one input');
    const calls = await p.calls();
    assert.ok(calls.some(call => call.event === 'message' && call.turn === 'turn number 3'));
    const saved = await p.saved();
    assert.equal(saved.at(-1)?.stopReason, 'stop');
    assert.ok(saved.at(-1)?.content.some(block => block.type === 'text' && block.text.includes('turn number 3')));
  } finally { await p.close(); }
});
