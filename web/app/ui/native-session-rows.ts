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
