import { describe, expect, it } from 'vitest';
import { javascript } from '@codemirror/lang-javascript';
import { highlightDiff } from './diff-highlight';
import type { DiffLine } from './conversation';

const lines: DiffLine[] = [
  { kind: 'context', old: 1, new: 1, text: 'const a = "x";' },
  { kind: 'removed', old: 2, new: null, text: 'return a;' },
  { kind: 'added', old: null, new: 2, text: 'return call(a);' },
  { kind: 'context', old: 3, new: 3, text: '' },
];

describe('diff syntax colouring', () => {
  it('colours keywords and strings with the editor highlight classes and keeps every character', () => {
    const t = highlightDiff(javascript().language, lines);
    expect(t.map((l) => l.map((x) => x.text).join(''))).toEqual(lines.map((l) => l.text));
    const cls = (i: number, word: string) => t[i].find((x) => x.text === word)?.cls;
    expect(cls(0, 'const')).toBeTruthy();
    expect(cls(0, '"x"')).toBeTruthy();
    expect(cls(0, '"x"')).not.toBe(cls(0, 'const'));
    expect(cls(1, 'return')).toBe(cls(0, 'const'));
    expect(cls(2, 'return')).toBe(cls(0, 'const'));
  });
});
