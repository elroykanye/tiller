// Letter text in the team channel, with tool calls a model wrote as text instead of calling the tool (a haiku Manager on
// 10 Dec ended a letter with `<invoke_tool name="team_status">`; nothing ran). The raw markup is not prose, so it is not
// shown as prose; the attempt is not hidden either: one line says which call was written and that it did not run.
// Only blocks that start on their own line count, so a letter that mentions a tag in a sentence is left as written.
import { MessageMarkdown } from './message-markdown';

export type TextPart = string | { tool: string | null };

const MARKUP = /(?:^|\n)[ \t]*(?:<(?:invoke_tool|invoke)\s+name="([^"]*)"[^>]*>[\s\S]*?<\/(?:invoke_tool|invoke)>|<\/?function_calls>[ \t]*(?=\n|$)|(<tool_call>)[ \t]*(?=\n|$)(?:\n(?:[ \t]*\n)*[ \t]*<br[ \t]*\/?>[ \t]*(?=\n|$))*)/g;
const OPEN_TAIL = /(?:^|\n)[ \t]*<(?:invoke_tool|invoke)\b(?:\s+name="([^"\n]*)")?[^\n]*(?:\n[\s\S]*)?$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const BREAK_BEFORE_PLACEHOLDER = /(?:^|\n)[ \t]*<br[ \t]*\/?>[ \t\n]*$/;

// Keep offsets into the original text while ignoring tags shown in Markdown code examples.
function outsideCode(text: string): string {
  let open: string | undefined;
  return text.split('\n').map((line) => {
    const fence = line.match(FENCE);
    if (open) {
      if (fence && fence[1][0] === open[0] && fence[1].length >= open.length && !fence[2].trim()) {
        open = undefined;
      }
    } else if (fence && (fence[1][0] === '~' || !fence[2].includes('`'))) {
      open = fence[1];
    } else {
      return line;
    }
    return '\0'.repeat(line.length);
  }).join('\n');
}

/** Split prose and written-out tool calls without disturbing its Markdown paragraphs. */
export function splitToolText(text: string, streaming = false): TextPart[] {
  const parts: TextPart[] = [];
  const scan = outsideCode(text);
  let prose = '';
  let last = 0;
  for (const match of scan.matchAll(MARKUP)) {
    prose += text.slice(last, match.index);
    const placeholder = match[2] !== undefined;
    if (placeholder) prose = prose.replace(BREAK_BEFORE_PLACEHOLDER, '');
    if (match[1] !== undefined || placeholder) {
      if (prose.trim()) parts.push(prose.trimEnd());
      if (!placeholder || !streaming || match.index + match[0].length < scan.trimEnd().length) {
        parts.push({ tool: match[1] || null });
      }
      prose = '';
    }
    last = match.index + match[0].length;
  }
  const open = scan.slice(last).match(OPEN_TAIL);
  if (open?.index !== undefined) {
    prose += text.slice(last, last + open.index);
    if (prose.trim()) parts.push(prose.trimEnd());
    // An incomplete tool call is described only once the message settles.
    if (!streaming) parts.push({ tool: open[1] || null });
  } else {
    prose += text.slice(last);
    if (prose.trim()) parts.push(prose.trimEnd());
  }
  return parts;
}

export function isToolPlaceholder(text: string) {
  return /^(?:=""|_call_placeholder)$/.test(text.trim());
}

export function ReplyText({ text, project, streaming = false }: { text: string; project?: string; streaming?: boolean }) {
  return splitToolText(text, streaming).map((part, index) => typeof part === 'string'
    ? <MessageMarkdown key={index} text={part} project={project} />
    : <div key={index} className="c-msg-note">{part.tool ? `Wrote a ${part.tool} call as text. It did not run.` : 'Wrote a tool call as text. It did not run.'}</div>);
}
