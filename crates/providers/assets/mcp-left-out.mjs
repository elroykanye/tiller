import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Why a server takes no part in a turn, as a code. The engine has the words for each one (connectors.rs); a server's or
// Pi's own text can quote a key or an address, so it stays here.

// The messages are Tiller's own, thrown while a server is prepared.
export function preparationReason(error) {
  const said = String(error?.message ?? '');
  if (/executable was not found/.test(said)) return 'program';
  if (/connector path could not be found/.test(said)) return 'folder';
  if (error?.fileProblem === 'missing') return 'file';
  if (error?.fileProblem === 'refused') return 'file-refused';
  if (/named key|variable of this server/.test(said)) return 'key';
  if (/not authorized for this project/.test(said)) return 'trust';
  if (/Pi connector/.test(said)) return 'pi';
  return 'setup';
}

const sandboxRefused = raw => /bwrap:.*(namespace|Permission denied|Operation not permitted)/.test(String(raw?.stderr ?? ''));

// Follows one connection until its tools are known. `set` gets "slow" at once, nothing when it works, and the reason
// when it is closed before that.
export function watchStart(transport, {raw, local, keyed}, set) {
  const {start, send, close} = transport, asked = new Map();
  let works = false, reason;
  const note = error => { if (error?.status === 401 || /Auth(orization)?Required/.test(error?.name)) reason = keyed ? 'refused' : 'sign-in'; };
  set('slow');
  transport.onMessage(message => {
    const method = asked.get(message.id);
    if (!method || !Object.hasOwn(message, 'result')) return;
    asked.delete(message.id);
    if (method === 'tools/list' || !message.result?.capabilities?.tools) { works = true; set(undefined); }
  });
  return Object.assign(transport, {
    async start() { try { return await start.call(transport); } catch (error) { note(error); throw error; } },
    async send(message, options) {
      if (message?.id !== undefined && (message.method === 'initialize' || message.method === 'tools/list')) asked.set(message.id, message.method);
      try { return await send.call(transport, message, options); } catch (error) { note(error); throw error; }
    },
    async close() {
      if (!works) set(reason ?? (!local ? 'not-reached' : sandboxRefused(raw) ? 'sandbox' : 'not-started'));
      return await close.call(transport);
    },
  });
}

// Always written, also when it is empty: the engine then knows that every server takes part.
export async function writeLeftOut(directory, reasons) {
  const file = join(directory, 'left-out.json');
  await writeFile(file + '.tmp', JSON.stringify(Object.fromEntries([...reasons].filter(([, reason]) => reason))), {mode:0o600});
  await rename(file + '.tmp', file);
}
