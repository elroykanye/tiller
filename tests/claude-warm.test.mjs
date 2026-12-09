import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Elroy, 8 Dec: "I wanted zero startup overhead". The Claude bridge starts a fresh `claude -p` for every model call, so
// each reply first waits for Claude Code to start. With claude-warm.mjs loaded before the bridge, the next `claude -p`
// is already started and waiting (stream-json input waits; text input gives up after 3 s), and a turn takes it.
const cli = fileURLToPath(new URL('../crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js', import.meta.url));
const bridge = fileURLToPath(new URL('../crates/desktop/pi/node_modules/claude-code-pi/src/index.ts', import.meta.url));
const warm = fileURLToPath(new URL('../crates/providers/assets/claude-warm.mjs', import.meta.url));
const childSh = fileURLToPath(new URL('../crates/providers/assets/claude-child.sh', import.meta.url));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A stand-in for Claude Code: logs its start (pid, arguments) and every message it is sent, then answers like
// `claude -p` in the output format it was asked for. Its start-up takes 600 ms, as a real start-up takes time; a prompt
// with "slowly" takes 8 s to answer, so a turn can be stopped mid-reply.
const fake = log => `#!/usr/bin/env node
const fs = require('node:fs');
const started = Date.now();
const args = process.argv.slice(2);
const note = entry => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ...entry }) + '\\n');
note({ event: 'start', started, args });
setTimeout(() => {
  const ready = Date.now();
  note({ event: 'ready', ready });
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    const received = Date.now();
    const lines = input.trim() ? input.trim().split('\\n') : [];
    let prompt = input;
    if (args.includes('stream-json')) {
      prompt = lines.map(line => JSON.parse(line).message.content.filter(block => block.type === 'text').map(block => block.text).join('')).join('');
    }
    const turn = (prompt.match(/turn number (\\d+)/g) ?? []).pop() ?? null;
    note({ event: 'message', started, ready, received, messages: lines.length, streamJson: args.includes('stream-json'), turn,
      model: args[args.indexOf('--model') + 1] });
    const reply = 'Fixture answer to ' + turn;
    const result = { type: 'result', subtype: 'success', is_error: false, result: reply, usage: { input_tokens: 1, output_tokens: 1 } };
    setTimeout(() => {
      if (args.includes('stream-json')) process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } }) + '\\n' + JSON.stringify(result) + '\\n');
      else process.stdout.write(JSON.stringify(result));
    }, /slowly/.test(prompt) ? 8000 : 0);
  });
}, 600);
`;

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Starts the bundled Pi in rpc mode on the real Claude bridge, with Tiller's claude-child.sh running the fake. */
async function pi(extensions) {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-claude-warm-'));
  const log = join(tmp, 'claude.log');
  const bin = join(tmp, 'claude');
  await writeFile(bin, fake(log));
  await chmod(bin, 0o700);
  const child = spawn(process.execPath, [cli, '--offline', '--mode', 'rpc', '--no-session', '--no-extensions', '--no-tools',
    ...extensions.flatMap(extension => ['--extension', extension]), '--provider', 'claude-code-cli', '--model', 'sonnet'],
  { cwd: tmp, env: { ...process.env, PI_CODING_AGENT_DIR: tmp, CLAUDE_CODE_PI_BIN: childSh, WORKBENCH_CLAUDE_EXEC: bin }, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  let diagnostics = '';
  createInterface({ input: child.stdout }).on('line', line => { try { events.push(JSON.parse(line)); } catch {} });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const until = async (predicate, what, tries = 150) => {
    for (let index = 0; index < tries; index++) {
      const value = predicate(); if (value) return value;
      if (child.exitCode !== null) throw Error(`Pi exited while waiting for ${what}: ${diagnostics}`);
      await wait(100);
    }
    throw Error(`Timed out waiting for ${what}: ${diagnostics.slice(-800)}`);
  };
  const send = packet => child.stdin.write(JSON.stringify(packet) + '\n');
  const ended = () => events.filter(event => event.type === 'agent_end').length;
  const calls = async () => existsSync(log) ? (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) : [];
  const texts = () => events.filter(event => event.type === 'message_end' && event.message?.role === 'assistant')
    .map(event => event.message.content.filter(block => block.type === 'text').map(block => block.text).join(''));
  const turn = async (n, message = `This is turn number ${n}.`) => {
    const before = ended();
    const sent = Date.now();
    send({ type: 'prompt', id: `turn-${n}`, message });
    await until(() => ended() > before, `turn ${n} to end`);
    return sent;
  };
  const stop = async () => {
    child.kill('SIGTERM');
    await until(() => child.exitCode !== null || child.signalCode !== null || null, 'Pi to exit', 50).catch(() => {});
  };
  const close = async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await rm(tmp, { recursive: true, force: true }); };
  return { send, until, turn, calls, texts, stop, close, events };
}

test('a Claude reply takes a claude -p that was started and ready before the message was sent', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn(1);
    await wait(1500); // A person reads the answer before writing the next message: the spare has time to start.
    const sent = await p.turn(2);
    const messages = (await p.calls()).filter(call => call.event === 'message');
    const second = messages.find(call => call.turn === 'turn number 2');
    assert.ok(second, `turn 2 reached Claude Code: ${JSON.stringify(messages)}`);
    assert.ok(second.ready <= sent, `turn 2's claude -p was ready ${second.ready - sent} ms after the message was sent`);
    assert.equal(second.streamJson, true, 'the waiting claude -p reads stream-json, which waits for its message');
    assert.equal(second.model, 'sonnet');
    assert.equal(second.messages, 1, 'one message, the whole prompt');
    assert.deepEqual(p.texts().slice(-2), ['Fixture answer to turn number 1', 'Fixture answer to turn number 2']);
  } finally { await p.close(); }
});

// Manager, 8 Dec (2): two turns back to back, one on the spare and one cold, both answer, and nothing is left running.
test('back-to-back turns both answer, and no claude -p outlives the worker', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn(1);
    await p.turn(2); // Sent the moment turn 1 ends.
    assert.deepEqual(p.texts().slice(-2), ['Fixture answer to turn number 1', 'Fixture answer to turn number 2']);
    // The next spare starts once turn 2's process has closed: wait for its start line.
    let calls = await p.calls();
    for (let i = 0; i < 30 && calls.filter(call => call.event === 'start' && call.args.includes('-p')).length < 3; i++) { await wait(100); calls = await p.calls(); }
    // The bridge's own `claude --version` check at start-up is not a turn and passes through untouched.
    const turns = calls.filter(call => call.event === 'start' && call.args.includes('-p')).map(call => call.pid);
    const version = calls.find(call => call.event === 'start' && call.args.includes('--version'));
    assert.ok(version && !version.args.includes('stream-json'), 'the version check ran as the bridge asked');
    const starts = calls.filter(call => call.event === 'start').map(call => call.pid);
    const answered = calls.filter(call => call.event === 'message' && turns.includes(call.pid));
    assert.equal(answered.length, 2, JSON.stringify(calls.map(({ pid, event, turn, messages, started, received }) => ({ pid, event, turn, messages, started, received }))));
    assert.ok(answered.every(call => call.messages === 1));
    // While the worker runs, exactly one waiting spare is left: the one for the next turn.
    const running = starts.filter(alive);
    assert.equal(running.length, 1, `processes still running with the worker up: ${running}`);
    assert.ok(!answered.some(call => call.pid === running[0]), 'the running one is a fresh spare, not a used one');
    await p.stop();
    await wait(800);
    const left = starts.filter(alive);
    let listed = '';
    try { listed = execFileSync('ps', ['-o', 'pid=,args=', '-p', starts.join(',')], { encoding: 'utf8' }); } catch {}
    assert.deepEqual(left, [], `claude -p left after the worker exited: ${listed}`);
  } finally { await p.close(); }
});

// Manager, 8 Dec (3): a turn stopped mid-reply; the next turn still answers, on a process that got exactly its message.
test('a turn stopped mid-reply leaves the next turn working, never on a half-used process', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn(1);
    await wait(1500);
    const before = p.events.filter(event => event.type === 'agent_end').length;
    p.send({ type: 'prompt', id: 'slow', message: 'Answer turn number 2 slowly.' });
    await p.until(() => p.events.some(event => event.type === 'agent_start' && p.events.filter(e => e.type === 'agent_start').length >= 2), 'turn 2 to start');
    await wait(1200);
    p.send({ type: 'abort', id: 'stop' });
    await p.until(() => p.events.filter(event => event.type === 'agent_end').length > before, 'the stopped turn to end');
    await wait(1500);
    await p.turn(3);
    const calls = await p.calls();
    const stopped = calls.find(call => call.event === 'message' && call.turn === 'turn number 2');
    const third = calls.find(call => call.event === 'message' && call.turn === 'turn number 3');
    assert.ok(stopped && third, JSON.stringify(calls));
    assert.notEqual(third.pid, stopped.pid);
    assert.equal(third.messages, 1);
    assert.ok(!alive(stopped.pid), 'the stopped turn\'s claude -p was ended');
    assert.equal(p.texts().pop(), 'Fixture answer to turn number 3');
  } finally { await p.close(); }
});

// Manager, 8 Dec (4): a spare started for another model is never used; the turn starts its own on the chosen model.
test('after the model changes, the turn starts its own claude -p on the new model', async () => {
  const p = await pi([warm, bridge]);
  try {
    await p.turn(1);
    await wait(1500);
    p.send({ type: 'set_model', id: 'model', provider: 'claude-code-cli', modelId: 'opus' });
    await p.until(() => p.events.find(event => event.type === 'response' && event.id === 'model'), 'the model change');
    const sent = await p.turn(2);
    await wait(1500);
    const sentThird = await p.turn(3);
    const calls = await p.calls();
    const second = calls.find(call => call.event === 'message' && call.turn === 'turn number 2');
    const third = calls.find(call => call.event === 'message' && call.turn === 'turn number 3');
    assert.equal(second.model, 'opus');
    assert.ok(second.started >= sent, 'turn 2 started its own process, after the message');
    assert.equal(third.model, 'opus');
    assert.ok(third.ready <= sentThird, 'turn 3 took the spare started on opus');
    const sonnetSpare = calls.filter(call => call.event === 'start' && call.args[call.args.indexOf('--model') + 1] === 'sonnet' && call.started > calls[0].started);
    assert.ok(sonnetSpare.every(call => !calls.some(m => m.event === 'message' && m.pid === call.pid && m.turn !== 'turn number 1')), 'the sonnet spare never answered');
  } finally { await p.close(); }
});

// The wrapper changes only the bridge's own claude -p. Tiller's bridge already streams (stream-json in and out, partial
// messages): that call keeps its arguments and its input exactly. An upstream text-mode call is switched to stream-json
// and its prompt wrapped. Any other command, and the bridge's `claude --version`, pass through untouched.
test('the bridge\'s claude -p keeps a streaming call as it is and converts a text-mode one; other spawns pass through', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-claude-warm-filter-'));
  try {
    const bin = join(tmp, 'claude');
    // Prints its arguments and its whole input, so the test sees exactly what claude -p was given.
    await writeFile(bin, `#!/usr/bin/env node
let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => { process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input })); });
`);
    await chmod(bin, 0o700);
    const script = `
      process.env.CLAUDE_CODE_PI_BIN = ${JSON.stringify(bin)};
      process.env.TILLER_CLAUDE_WARM_IDLE_MS = '1';
      const { spawn } = await import('node:child_process');
      const before = spawn;
      await import(${JSON.stringify(warm)});
      const { spawn: after } = await import('node:child_process');
      const run = (cmd, args, input) => new Promise(r => { const c = after(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] }); let o = ''; c.stdout.on('data', d => o += d); c.on('close', () => r(o.trim())); c.on('error', e => r('error ' + e.code)); if (input !== undefined) c.stdin.end(input); else c.stdin.end(); });
      const echo = await run('echo', ['--output-format', 'json']);
      const streaming = await run(${JSON.stringify(bin)}, ['-p', '--model', 'm', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'], '{"type":"user"}\\n');
      const text = await run(${JSON.stringify(bin)}, ['-p', '--model', 'm', '--output-format', 'json'], 'hello');
      const version = await run(${JSON.stringify(bin)}, ['--version']);
      console.log(JSON.stringify({ patched: before !== after, echo, streaming: JSON.parse(streaming), text: JSON.parse(text), version: JSON.parse(version) }));
      process.exit(0);
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    const { patched, echo, streaming, text, version } = JSON.parse(out.trim().split('\n').pop());
    assert.equal(patched, true);
    assert.equal(echo, '--output-format json', 'another command runs unchanged');
    assert.deepEqual(streaming.args, ['-p', '--model', 'm', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'], 'a streaming call keeps its arguments');
    assert.equal(streaming.input, '{"type":"user"}\n', 'and its input, unwrapped');
    assert.deepEqual(text.args, ['-p', '--model', 'm', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], 'a text-mode call is switched to stream-json');
    assert.deepEqual(JSON.parse(text.input.trim()), { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } });
    assert.deepEqual(version.args, ['--version'], 'the version check passes through');
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
