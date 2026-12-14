// An agent's own chat as a chat (spec row 2: open any agent's chat). Pi records what was delivered to a session, its
// replies and its tool calls; this turns those entries into rows a person reads: a delivered task by its title, a
// delivered message by its text, a tool call as one quiet line, and never a raw payload or an entry type name.
import type { NativeEntry } from '../../lib/teams-api';

export type SessionRow =
  | { kind: 'you' | 'delivered'; id: string; text: string }
  | { kind: 'assigned'; id: string; task: string; text: string }
  | { kind: 'reply'; id: string; text: string; model: string | null }
  | { kind: 'tool'; id: string; tool: string; text: string; failed: boolean };

/** The JSON object a delivery ends with, parsed from the first `{` at which the rest of the text is valid JSON. */
function trailingJson(text: string): { at: number; value: Record<string, unknown> } | null {
  for (let at = text.indexOf('{'); at >= 0; at = text.indexOf('{', at + 1)) {
    try {
      const value = JSON.parse(text.slice(at)) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) return { at, value: value as Record<string, unknown> };
    } catch { /* not the start of the payload */ }
  }
  return null;
}

const firstLine = (text: string) => text.trim().split('\n')[0].slice(0, 160);

/** What a delivery says: its message, and the task it assigns when the message ends with one. */
function delivery(text: string): { message: string; task: string | null } | null {
  const outer = trailingJson(text);
  if (!outer || typeof outer.value.message !== 'string') return null;
  const message = outer.value.message;
  const inner = trailingJson(message);
  const task = inner && typeof inner.value.task === 'string' && inner.value.task.trim() ? inner.value.task.trim() : null;
  return { message: (inner ? message.slice(0, inner.at) : message).trim(), task };
}

export function sessionRows(entries: NativeEntry[]): SessionRow[] {
  const rows: SessionRow[] = [];
  for (const e of entries) {
    const text = e.text?.trim() ?? '';
    if (e.role === 'assistant') {
      if (text) rows.push({ kind: 'reply', id: e.entry, text, model: e.model });
      for (const call of e.calls ?? []) rows.push({ kind: 'tool', id: `${e.entry}:${call.call ?? call.name}`, tool: call.name, text: call.path ?? '', failed: false });
      continue;
    }
    if (e.role === 'user' || e.type === 'custom_message') {
      const d = delivery(text);
      if (d?.task) rows.push({ kind: 'assigned', id: e.entry, task: d.task, text: d.message });
      else if (d) rows.push({ kind: 'delivered', id: e.entry, text: d.message });
      else if (text) rows.push({ kind: e.role === 'user' ? 'you' : 'delivered', id: e.entry, text });
      continue;
    }
    if (e.tool || e.role === 'toolResult' || e.type === 'tool') {
      // The call itself is already a line from the assistant entry; a result adds a line only when it failed.
      if (e.error) rows.push({ kind: 'tool', id: e.entry, tool: e.tool ?? 'tool', text: firstLine(text), failed: true });
      continue;
    }
    if (e.error && text) rows.push({ kind: 'tool', id: e.entry, tool: 'error', text: firstLine(text), failed: true });
  }
  return rows;
}

/** What a tool did, and what it could not do, in words (sweep B13: bare tool names in mono read as a log). */
const TOOL_WORDS: Record<string, [string, string]> = {
  read: ['Read', 'Could not read'], write: ['Wrote', 'Could not write'], edit: ['Edited', 'Could not edit'],
  bash: ['Ran a command', 'Could not run a command'], ls: ['Listed', 'Could not list'], find: ['Searched for files', 'Could not search for files'],
  grep: ['Searched the text', 'Could not search the text'], git_inspect: ['Checked Git', 'Could not check Git'],
  project_roots: ['Listed the project folders', 'Could not list the project folders'], team_status: ['Checked the team', 'Could not check the team'],
  team_handover: ['Read the handover', 'Could not read the handover'], team_finish: ['Reported the result', 'Could not report the result'],
  team_decide: ['Asked for a decision', 'Could not ask for a decision'], error: ['Error', 'Error'],
};
export function toolWords(tool: string, failed: boolean): string {
  const known = TOOL_WORDS[tool];
  if (known) return known[failed ? 1 : 0];
  const words = tool.replaceAll('_', ' ');
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return failed ? `${name} failed` : name;
}

/** An error in words: a reason wrapped in its error type (`Forbidden("…")`) is shown as the reason alone. */
export function plainError(text: string): string {
  return text.replace(/\b[A-Z][A-Za-z]*\("((?:[^"\\]|\\.)*)"\)/g, (_, inner: string) => inner.charAt(0).toLowerCase() + inner.slice(1));
}

const segments = (path: string) => path.replace(/\/+$/, '').split('/').filter(Boolean);

/** The folder a session works in, read from its tool paths: the folder most of them are in (at least two), or else their
 *  shared folder when it is deeper than a home folder. Null when the paths do not say. */
export function sessionRoot(paths: string[]): string | null {
  const absolute = paths.filter((p) => p.startsWith('/')).map((p) => p.replace(/\/+$/, ''));
  if (absolute.length < 2) return null;
  let best: { root: string; count: number } | null = null;
  for (const root of new Set(absolute)) {
    const count = absolute.filter((p) => p === root || p.startsWith(`${root}/`)).length;
    if (count >= 2 && (!best || count > best.count || (count === best.count && root.length > best.root.length))) best = { root, count };
  }
  if (best) return best.root;
  const prefix: string[] = [];
  for (const [i, s] of segments(absolute[0]).entries()) { if (absolute.some((p) => segments(p)[i] !== s)) break; prefix.push(s); }
  return prefix.length >= 3 ? `/${prefix.join('/')}` : null;
}

/** A path as a person reads it: inside the session's folder, relative to it; in a home folder, from ~. */
export function shortPath(path: string, root: string | null): string {
  const clean = path.replace(/\/+$/, '');
  if (root && clean === root) return 'the project folder';
  if (root && clean.startsWith(`${root}/`)) return clean.slice(root.length + 1);
  const home = clean.match(/^\/home\/[^/]+\/(.*)$/);
  return home ? `~/${home[1]}` : path;
}
