// The conversation view model for the Calm chat. It is read from the 0.1.0 run API shapes (Chat and Run in
// app/workspace.tsx) through conversationFromRun, so a later engine route for chat only needs a new adapter.
import type { EditPrompt, InboxItem, LaneSpec, NativeConversation } from '../../lib/teams-api';
import type { Chat, Run } from '../workspace';

export type PermissionMode = LaneSpec['mode'];
export const PERMISSION_MODES: { value: PermissionMode; label: string }[] = [
  { value: 'ask_edits', label: 'Ask before edits' },
  { value: 'allow_edits', label: 'Allow edits' },
  { value: 'plan_first', label: 'Plan first' },
  { value: 'allow_all', label: 'Allow everything' },
];

export type DiffLine = { kind: 'context' | 'added' | 'removed'; old: number | null; new: number | null; text: string };
export type DiffFile = { path: string; status: 'modified' | 'added' | 'deleted'; added: number; removed: number; lines: DiffLine[] };

export type ChatEntry =
  | { kind: 'you'; id: string; text: string; tag?: 'queued' | 'steering' }
  | { kind: 'say'; id: string; by: string; text: string }
  | { kind: 'tool'; id: string; tool: string; target: string; running: boolean; failed?: boolean }
  | { kind: 'ask-edit'; id: string; file: DiffFile; answer: string | null }
  | { kind: 'ask-command'; id: string; command: string; why: string; answer: string | null; choices?: { id: string; label: string }[] }
  | { kind: 'ask-plan'; id: string; by: string; steps: string[]; answer: string | null };

export interface Conversation {
  running: boolean;
  /** Share of the context window in use, or null when the run reported no usage: never estimated. */
  contextPercent: number | null;
  entries: ChatEntry[];
}

export function parseUnifiedDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldN = 0;
  let newN = 0;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const m = / b\/(.+)$/.exec(raw);
      file = { path: m ? m[1] : raw.slice(11), status: 'modified', added: 0, removed: 0, lines: [] };
      files.push(file);
    } else if (!file) {
      continue;
    } else if (raw.startsWith('new file mode')) {
      file.status = 'added';
    } else if (raw.startsWith('deleted file mode')) {
      file.status = 'deleted';
    } else if (raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('index ')) {
      continue;
    } else if (raw.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) { oldN = Number(m[1]); newN = Number(m[2]); }
    } else if (raw.startsWith('\\')) {
      continue;
    } else if (raw.startsWith('+')) {
      file.lines.push({ kind: 'added', old: null, new: newN++, text: raw.slice(1) });
      file.added++;
    } else if (raw.startsWith('-')) {
      file.lines.push({ kind: 'removed', old: oldN++, new: null, text: raw.slice(1) });
      file.removed++;
    } else if (raw.startsWith(' ')) {
      file.lines.push({ kind: 'context', old: oldN++, new: newN++, text: raw.slice(1) });
    }
  }
  return files;
}

const TOOL_NAMES: Record<string, string> = {
  read: 'Read', grep: 'Search', find: 'Search', glob: 'Search', ls: 'List', bash: 'Run', edit: 'Edit', write: 'Write',
};
const toolName = (tool: string) => TOOL_NAMES[tool.toLowerCase()] ?? tool.charAt(0).toUpperCase() + tool.slice(1);
const ACTIVE = ['Queued', 'Running', 'Checking'];

function planSteps(plan: string): string[] {
  return plan.split('\n').map((l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean);
}

function runEntries(run: Run): ChatEntry[] {
  const out: ChatEntry[] = [];
  const activity = Object.entries(run.tool_activity ?? {}).sort(([a], [b]) => Number(a) - Number(b));
  for (const [n, a] of activity) {
    out.push({ kind: 'tool', id: `${run.id}:t${n}`, tool: toolName(a.tool), target: a.path ?? '', running: a.finished_at_ms == null && !a.failed, failed: !!a.failed });
  }
  if (run.mode === 'Plan' && run.plan && run.accepting_input) {
    out.push({ kind: 'ask-plan', id: `${run.id}:plan`, by: run.model, steps: planSteps(run.plan), answer: null });
  }
  if (run.review_pending && run.patch) {
    for (const file of parseUnifiedDiff(run.patch)) out.push({ kind: 'ask-edit', id: `${run.id}:${file.path}`, file, answer: null });
  }
  return out;
}

export function conversationFromRun(chat: Chat, runs: Run[]): Conversation {
  const mine = runs.filter((r) => r.chat_id === chat.id);
  const placed = new Set<string>();
  const entries: ChatEntry[] = [];
  chat.messages.forEach((m, i) => {
    const id = `m${i}`;
    if (m.speaker === 'You') entries.push({ kind: 'you', id, text: m.text });
    else entries.push({ kind: 'say', id, by: m.speaker === 'Workbench' ? 'Tiller' : m.speaker, text: m.text });
    const r = m.run_id ? mine.find((x) => x.id === m.run_id) : undefined;
    if (r && !placed.has(r.id)) { placed.add(r.id); entries.push(...runEntries(r)); }
  });
  for (const r of mine) if (!placed.has(r.id)) entries.push(...runEntries(r));

  const latest = mine.at(-1);
  const usage = latest?.context_usage?.at(-1);
  const contextPercent = usage && usage.context_window && usage.context_tokens != null
    ? Math.round((usage.context_tokens / usage.context_window) * 100) : null;
  return { running: !!latest && ACTIVE.includes(latest.status), contextPercent, entries };
}

/**
 * The conversation from the engine's native session (NativeConversation) and the snapshot's pending edit prompts.
 * The native session carries no run state or context usage in the typed contract, so running is false and context
 * is unmeasured rather than guessed.
 */
export type UnresolvedCall = { entry: string; tool: string; path: string | null };

/**
 * The one place that reads session fields the server returns but the typed contract does not declare yet (engine
 * request 8): `unresolved`, the tool calls still waiting for a result. Anything malformed reads as nothing.
 */
export function readUntypedSession(raw: unknown): { unresolved: UnresolvedCall[] } {
  const list = raw && typeof raw === 'object' ? (raw as { unresolved?: unknown }).unresolved : undefined;
  if (!Array.isArray(list)) return { unresolved: [] };
  const unresolved = list.flatMap((c): UnresolvedCall[] => {
    if (!c || typeof c !== 'object') return [];
    const { entry, tool, path } = c as Record<string, unknown>;
    if (typeof entry !== 'string' || typeof tool !== 'string') return [];
    return [{ entry, tool, path: typeof path === 'string' ? path : null }];
  });
  return { unresolved };
}

export function conversationFromNative(native: NativeConversation, pendingEdits: EditPrompt[],
  extras: { unresolved?: UnresolvedCall[]; commands?: InboxItem[] } = {}): Conversation {
  const waiting = [...(extras.unresolved ?? [])];
  const entries: ChatEntry[] = [];
  const open: Extract<ChatEntry, { kind: 'tool' }>[] = [];
  const asks = pendingEdits.filter((p) => p.sessionId === native.session);
  const placed = new Set<string>();
  const askFor = (p: EditPrompt) => {
    placed.add(p.id);
    parseUnifiedDiff(p.patch).forEach((file, i, all) => entries.push({ kind: 'ask-edit', id: all.length > 1 ? `${p.id}:${file.path}` : p.id, file, answer: null }));
  };
  for (const n of native.entries ?? []) {
    if (n.type === 'custom_message') {
      if (n.text) entries.push({ kind: 'say', id: n.entry, by: 'Tiller', text: n.text });
    } else if (n.role === 'user') {
      if (n.text) entries.push({ kind: 'you', id: n.entry, text: n.text });
    } else if (n.role === 'assistant') {
      if (n.text) entries.push({ kind: 'say', id: n.entry, by: n.model ?? 'Agent', text: n.text });
      n.calls.forEach((c, i) => {
        const w = waiting.findIndex((u) => u.entry === n.entry && u.tool === c.name && u.path === c.path);
        const running = w >= 0 && waiting.splice(w, 1).length > 0;
        const tool: Extract<ChatEntry, { kind: 'tool' }> = { kind: 'tool', id: `${n.entry}:c${i}`, tool: toolName(c.name), target: c.path ?? '', running, failed: false };
        entries.push(tool);
        open.push(tool);
      });
    } else if (n.role === 'toolResult') {
      const i = open.findIndex((t) => t.tool === toolName(n.tool ?? ''));
      if (i >= 0) { const [t] = open.splice(i, 1); t.failed = !!n.error; }
    }
    for (const p of asks) if (p.entryId === n.entry && !placed.has(p.id)) askFor(p);
  }
  for (const p of asks) if (!placed.has(p.id)) askFor(p);
  // Commands wait on you through the team inbox (kind cmd), with the item's own choices.
  for (const item of extras.commands ?? []) {
    if (item.kind !== 'cmd' || item.status !== 'pending') continue;
    entries.push({ kind: 'ask-command', id: item.id, command: item.proposed, why: item.recommendation, answer: null, choices: item.choices });
  }
  return { running: false, contextPercent: null, entries };
}
