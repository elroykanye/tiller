// No native tooltips. In the desktop build a title attribute becomes a separate GTK tooltip window over the page; on
// a Cinnamon desktop a click landing on it while it shows or fades out never reaches the page (6 Dec: the rail's "Files"
// tooltip sat over Search and swallowed the click). Hints are data-tip, drawn inside the page and never clickable.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = __dirname;
const sources = readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
const css = (f: string) => readFileSync(join(dir, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].split(',').map((s) => s.trim()).includes(selector)) ?? '';

/** Each title= written on a DOM element (lowercase tag); component props such as <ConfirmSheet title> are fine. */
function nativeTitles(file: string): string[] {
  const text = css(file);
  const found: string[] = [];
  for (const m of text.matchAll(/\stitle=/g)) {
    const before = text.slice(0, m.index);
    const tag = [...before.matchAll(/<([A-Za-z][\w.]*)/g)].pop()?.[1] ?? '';
    if (/^[a-z]/.test(tag)) found.push(`${file}:${before.split('\n').length} <${tag}>`);
  }
  return found;
}

describe('hints without native tooltips', () => {
  it('no element in the UI carries a title attribute', () => {
    expect(sources.flatMap(nativeTitles)).toEqual([]);
  });

  it('a data-tip hint is drawn by the page and never takes a click', () => {
    const rule = ruleFor(css('look.css'), '.calm [data-tip]:hover::after');
    expect(rule).toMatch(/content:\s*attr\(data-tip\)/);
    expect(rule).toMatch(/pointer-events:\s*none/);
  });

  it('on the rail the hint is a Mantine tooltip opening to the left, not over the next icon', () => {
    // The rail moved to Mantine (plan 2a); its rendered hint is checked in frame-panes.test.tsx.
    expect(css('frame.tsx')).toMatch(/<Tooltip key=\{p\.key\} label=\{p\.label\} position="left">/);
  });
});

describe('the shortcut list', () => {
  // Audit (4a4824d): a bare Enter must never authorize work, so the list must not promise it answers a card.
  it('does not say Enter answers a waiting card', () => {
    expect(css('settings.tsx')).not.toMatch(/answer the waiting card/i);
  });
});
