// Keeps the next `claude -p` started and waiting, so a Claude reply does not first wait for Claude Code to start (Elroy,
// 8 Dec: "I wanted zero startup overhead"). Loaded as a Pi extension before claude-code-pi, which spawns a fresh
// `claude -p` for every model call and writes the whole prompt to its stdin.
//
// A text prompt cannot wait: `claude -p` gives up on stdin after 3 s ("no stdin data received in 3s"). With
// `--input-format stream-json` it finishes its start-up (settings, sign-in, hooks) and then waits for its message, so
// the spare runs in stream-json. Tiller's bridge (crates/desktop/pi/claude-code-pi) runs every turn that way, streaming
// the reply as it is written; for an upstream bridge's text-mode turn, the prompt it writes is sent as one stream-json
// user message.
//
// A spare is used only for a call with the same arguments, working folder and environment; otherwise the call starts
// its own process as before. One spare per Pi worker, ended after TILLER_CLAUDE_WARM_IDLE_MS without a turn
// (15 minutes by default) and with the worker (claude-child.sh ties it to the worker's life).
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const bin = process.env.CLAUDE_CODE_PI_BIN;
const idleMs = Number(process.env.TILLER_CLAUDE_WARM_IDLE_MS) || 15 * 60 * 1000;
const original = childProcess.spawn;
let spare = null;

/**
 * The arguments for a waiting claude -p, and whether the bridge's text prompt must be wrapped as a stream-json message;
 * null when the call is not a bridge turn. Tiller's bridge already streams (stream-json in and out, partial messages):
 * its arguments and input are used as they are. An upstream bridge's text-mode turn is switched to stream-json.
 */
function warmArgs(args) {
  if (!args.includes('-p')) return null;
  const input = args.indexOf('--input-format');
  if (input >= 0) return args[input + 1] === 'stream-json' ? { args, wrap: false } : null;
  const at = args.indexOf('--output-format');
  if (at < 0 || args[at + 1] !== 'json') return null;
  const out = [...args];
  out.splice(at, 2, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose');
  return { args: out, wrap: true };
}

function end(entry) {
  if (!entry) return;
  clearTimeout(entry.timer);
  const { child } = entry;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
}

function prepare(key, args, options) {
  end(spare);
  const child = original.call(childProcess, bin, args, options);
  const entry = { key, child };
  child.on('error', () => { if (spare === entry) spare = null; });
  child.once('exit', () => { if (spare === entry) spare = null; });
  entry.timer = setTimeout(() => { if (spare === entry) { spare = null; end(entry); } }, idleMs);
  entry.timer.unref();
  // A spare waiting on its stdin must not keep the worker alive on its own.
  child.unref();
  spare = entry;
}

/** The bridge writes the prompt as text and closes stdin; the waiting process reads one stream-json user message. */
function asStreamJson(child) {
  const close = child.stdin.end.bind(child.stdin);
  child.stdin.end = (data, ...rest) => {
    if (typeof data !== 'string' && !Buffer.isBuffer(data)) return close(data, ...rest);
    const message = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: String(data) }] } };
    return close(`${JSON.stringify(message)}\n`, ...rest);
  };
  return child;
}

if (bin) {
  childProcess.spawn = function spawn(command, args, options) {
    const plan = command === bin && Array.isArray(args) ? warmArgs(args) : null;
    if (!plan) return original.apply(this, arguments);
    const warm = plan.args;
    const key = JSON.stringify([warm, options?.cwd ?? null, options?.detached ?? false, options?.env ?? null]);
    let child;
    if (spare && spare.key === key && spare.child.exitCode === null && spare.child.signalCode === null) {
      child = spare.child;
      clearTimeout(spare.timer);
      child.ref();
      spare = null;
    } else {
      child = original.call(childProcess, bin, warm, options);
    }
    // The next call's process starts once this one has answered, so its start-up never competes with the answer (a
    // spare started alongside the turn slowed it, 8 Dec timing run), and it is ready while the person reads the reply.
    child.once('close', () => {
      const ready = spare && spare.key === key && spare.child.exitCode === null && spare.child.signalCode === null;
      if (!ready) prepare(key, warm, options);
    });
    return plan.wrap ? asStreamJson(child) : child;
  };
  syncBuiltinESMExports();
  process.once('exit', () => end(spare));
}

export default function claudeWarm() {}
