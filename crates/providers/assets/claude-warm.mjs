// Keeps the next `claude -p` started and waiting, so a Claude reply does not first wait for Claude Code to start (Elroy,
// 8 Dec: "I wanted zero startup overhead"). Loaded as a Pi extension before claude-code-pi, which spawns a fresh
// `claude -p` for every model call and writes the whole prompt to its stdin.
//
// A text prompt cannot wait: `claude -p` gives up on stdin after 3 s ("no stdin data received in 3s"). With
// `--input-format stream-json` it finishes its start-up (settings, sign-in, hooks) and then waits for its message, so
// the spare runs in stream-json, and the prompt the bridge writes is sent as one stream-json user message. The bridge
// reads both output formats (parseClaudeOutput), and it already runs this way for turns with images.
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

/** The bridge's text-mode arguments as stream-json in and out; null when the call is not a plain text turn. */
function streamArgs(args) {
  if (args.includes('--input-format')) return null;
  const at = args.indexOf('--output-format');
  if (at < 0 || args[at + 1] !== 'json') return null;
  const out = [...args];
  out.splice(at, 2, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose');
  return out;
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
    const warm = command === bin && Array.isArray(args) ? streamArgs(args) : null;
    if (!warm) return original.apply(this, arguments);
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
    return asStreamJson(child);
  };
  syncBuiltinESMExports();
  process.once('exit', () => end(spare));
}

export default function claudeWarm() {}
