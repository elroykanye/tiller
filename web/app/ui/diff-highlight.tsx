import { useEffect, useState } from 'react';
import { LanguageDescription, defaultHighlightStyle, type Language } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightTree } from '@lezer/highlight';
import type { DiffFile, DiffLine } from './conversation';

/** One coloured run of a diff line; cls is the class the editor's own highlight style gives it. */
export type Token = { text: string; cls?: string };

let styleMounted = false;
/** The Code editor mounts these rules itself; a diff shown before the editor opened needs them too. */
function mountHighlightStyle() {
  if (styleMounted || typeof document === 'undefined') return;
  const rules = defaultHighlightStyle.module?.getRules();
  if (!rules) return;
  const el = document.createElement('style');
  el.dataset.tiller = 'diff-highlight';
  el.textContent = rules;
  document.head.appendChild(el);
  styleMounted = true;
}

function sideTokens(language: Language, texts: string[]): Token[][] {
  const text = texts.join('\n');
  const starts: number[] = [];
  let at = 0;
  for (const t of texts) { starts.push(at); at += t.length + 1; }
  const spans: { from: number; to: number; cls: string }[] = [];
  highlightTree(language.parser.parse(text), defaultHighlightStyle, (from, to, cls) => { spans.push({ from, to, cls }); });
  let s = 0;
  return texts.map((line, i) => {
    const start = starts[i], end = start + line.length;
    const out: Token[] = [];
    let pos = start;
    while (s < spans.length && spans[s].to <= start) s++;
    for (let k = s; k < spans.length && spans[k].from < end; k++) {
      const from = Math.max(spans[k].from, start), to = Math.min(spans[k].to, end);
      if (to <= from) continue;
      if (from > pos) out.push({ text: text.slice(pos, from) });
      out.push({ text: text.slice(from, to), cls: spans[k].cls });
      pos = to;
    }
    if (pos < end) out.push({ text: text.slice(pos, end) });
    return out;
  });
}

/** Colours each diff line the way the Code editor colours the file: the old side (context and removed
 *  lines) and the new side (context and added lines) are each parsed as one text, so a line inside a
 *  string or comment keeps that colour. */
export function highlightDiff(language: Language, lines: DiffLine[]): Token[][] {
  const oldIdx: number[] = [], newIdx: number[] = [];
  lines.forEach((l, i) => { if (l.kind !== 'added') oldIdx.push(i); if (l.kind !== 'removed') newIdx.push(i); });
  const out: Token[][] = lines.map((l) => [{ text: l.text }]);
  const oldT = sideTokens(language, oldIdx.map((i) => lines[i].text));
  oldIdx.forEach((i, k) => { if (lines[i].kind === 'removed') out[i] = oldT[k]; });
  const newT = sideTokens(language, newIdx.map((i) => lines[i].text));
  newIdx.forEach((i, k) => { out[i] = newT[k]; });
  return out;
}

const loaded = new Map<string, Promise<Language | null>>();
function languageFor(path: string): Promise<Language | null> {
  const desc = LanguageDescription.matchFilename(languages, path);
  if (!desc) return Promise.resolve(null);
  let p = loaded.get(desc.name);
  if (!p) { p = desc.load().then((s) => s.language).catch(() => null); loaded.set(desc.name, p); }
  return p;
}

/** Tokens for every line of the file's diff once its language has loaded; null while loading or when no language matches. */
export function useDiffHighlight(file: DiffFile): Token[][] | null {
  const [tokens, setTokens] = useState<{ file: DiffFile; t: Token[][] } | null>(null);
  useEffect(() => {
    let live = true;
    void languageFor(file.path).then((language) => {
      if (!live || !language) return;
      mountHighlightStyle();
      setTokens({ file, t: highlightDiff(language, file.lines) });
    });
    return () => { live = false; };
  }, [file]);
  return tokens && tokens.file === file ? tokens.t : null;
}

export function lineText(tokens: Token[] | undefined, text: string) {
  if (!tokens || !text) return text || ' ';
  return tokens.map((t, i) => t.cls ? <span key={i} className={t.cls}>{t.text}</span> : t.text);
}
