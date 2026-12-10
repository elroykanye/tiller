// Letter text in the team channel, with tool calls a model wrote as text instead of calling the tool (a haiku Manager on
// 10 Dec ended a letter with `<invoke_tool name="team_status">`; nothing ran). The raw markup is not prose, so it is not
// shown as prose; the attempt is not hidden either: one line says which call was written and that it did not run.
// Only blocks that start on their own line count, so a letter that mentions a tag in a sentence is left as written.
import { Fragment } from 'react';

export type TextPart = string | { tool: string | null };

const BLOCK = /(?:^|\n)[ \t]*<(invoke_tool|invoke)\s+name="([^"]*)"[^>]*>[\s\S]*?<\/(?:invoke_tool|invoke)>/g;
const WRAPPER = /(?:^|\n)[ \t]*<\/?function_calls>[ \t]*(?=\n|$)/g;
const OPEN_TAIL = /(?:^|\n)[ \t]*<(?:invoke_tool|invoke)\b(?:\s+name="([^"\n]*)")?[^\n]*(?:\n[\s\S]*)?$/;

/** The letter split into prose and written-out tool calls. A block still arriving (`streaming`) is left out, not named. */
export function splitToolText(text: string, streaming = false): TextPart[] {
  const parts: TextPart[] = [];
  const clean = text.replace(WRAPPER, '\n');
  let last = 0;
  for (const m of clean.matchAll(BLOCK)) {
    parts.push(clean.slice(last, m.index));
    parts.push({ tool: m[2] || null });
    last = m.index + m[0].length;
  }
  const rest = clean.slice(last);
  const open = rest.match(OPEN_TAIL);
  if (open && open.index !== undefined) {
    parts.push(rest.slice(0, open.index));
    // The name is captured only when its closing quote arrived, so a cut-off name is never shown.
    if (!streaming) parts.push({ tool: open[1] || null });
  } else parts.push(rest);
  // Drop the blank lines the removed markup leaves at the edges of the prose around it.
  return parts
    .map((p, i) => (typeof p === 'string' ? (i === 0 ? p.trimEnd() : p.trim()) : p))
    .filter((p) => typeof p !== 'string' || p.length > 0);
}

/** The letter as the channel shows it. */
export function ChannelText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const parts = splitToolText(text, streaming);
  if (parts.length === 1 && typeof parts[0] === 'string') return <>{parts[0]}</>;
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          {typeof p === 'string'
            ? p
            : <span className="c-msg-note">{p.tool ? `Wrote a ${p.tool} call as text. It did not run.` : 'Wrote a tool call as text. It did not run.'}</span>}
        </Fragment>
      ))}
    </>
  );
}
