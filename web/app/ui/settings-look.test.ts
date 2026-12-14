// Settings stylesheet rules jsdom cannot compute (sweep c5363ff S1, S2, S4, S14): checked in the CSS text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim()).includes(selector)) ?? '';

describe('the Settings sheet', () => {
  it('is a fixed, tall sheet, so every section is reachable and picking one never resizes it (S1, S2)', () => {
    const sheet = ruleFor(css('look.css'), '.c-settings.c-settings-sheet');
    expect(sheet).toMatch(/height:\s*min\(720px/);
    expect(ruleFor(css('look.css'), '.c-settings-sheet > .c-settings-body')).toMatch(/max-height:\s*none/);
  });
  it('always shows the nav scrollbar, as the hint that more sections lie below (S1)', () => {
    expect(ruleFor(css('look.css'), '.c-settings-nav::-webkit-scrollbar-thumb')).toMatch(/background:\s*var\(--line-strong\)/);
  });
  it('draws hover lighter than selected, and selected in bold, so the two never look alike (S2)', () => {
    const mod = css('layout-parts.module.css');
    expect(ruleFor(mod, '.section:hover')).not.toMatch(/var\(--raised\)/);
    expect(ruleFor(mod, '.section:hover')).toMatch(/color-mix/);
    expect(ruleFor(mod, ".section[aria-selected='true']")).toMatch(/font-weight:\s*600/);
  });
  it('lays every field out as label left, control right, in the same columns (S4)', () => {
    expect(ruleFor(css('look.css'), '.c-sfield')).toMatch(/grid-template-columns:/);
  });
  it('draws disclosures with a chevron, not the text triangle (S14)', () => {
    expect(ruleFor(css('look.css'), '.c-settings-body details > summary::-webkit-details-marker')).toMatch(/display:\s*none/);
    expect(ruleFor(css('look.css'), '.c-settings-body details > summary')).toMatch(/list-style:\s*none/);
    expect(ruleFor(css('look.css'), '.c-settings-body details > summary::before')).toMatch(/border-right/);
  });
});
