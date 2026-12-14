// The sweep's shell fixes that live in the stylesheets (jsdom computes no CSS): checked in the CSS text, as
// look-css-rules.test.ts does; the frames check them by eye.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim()).includes(selector)) ?? '';

describe('disclosures and menus', () => {
  it('hides the text triangle on every disclosure and draws a chevron that turns when open (H1, P2, S14)', () => {
    const look = css('look.css');
    expect(ruleFor(look, 'details > summary')).toMatch(/list-style:\s*none/);
    expect(ruleFor(look, 'details > summary::-webkit-details-marker')).toMatch(/display:\s*none/);
    expect(ruleFor(look, 'details:not(.c-code-browse):not(.c-inb-tf) > summary::before')).toMatch(/mask:/);
    expect(ruleFor(look, 'details[open]:not(.c-code-browse):not(.c-inb-tf) > summary::before')).toMatch(/rotate\(90deg\)/);
  });
  it('draws a menu divider as a hairline (M3)', () => {
    expect(ruleFor(css('look.css'), ".c-palette-list > li[role='separator']")).toMatch(/height:\s*1px[\s\S]*background:\s*var\(--line\)/);
  });
});

describe('dialogs and buttons', () => {
  it('centres the Add project dialog and keeps Browse beside the folder field (D2)', () => {
    const look = css('look.css');
    expect(ruleFor(look, '.c-scrim:has(> .c-sheet > .c-add-project)')).toMatch(/place-items:\s*center/);
    expect(ruleFor(look, '.c-add-project .c-crow')).toMatch(/flex-wrap:\s*nowrap/);
    expect(ruleFor(look, '.c-add-project .c-hint')).toMatch(/text-transform:\s*none/);
  });
  it('draws a disabled filled button as a button, not as grey text (H8)', () => {
    expect(ruleFor(css('look.css'), ".calm .mantine-Button-root[data-variant='filled']:disabled")).toMatch(/border:\s*1px solid/);
  });
});

describe('a narrow window (N4)', () => {
  const media = (text: string) => text.slice(text.indexOf('@media (max-width: 1180px)'));
  it('keeps the edit mode in the status bar and a short label in the search box', () => {
    const narrow = media(css('frame.module.css'));
    const hiddenSelectors = narrow.split('{')[1]; // the selector list of the first rule inside the media block
    expect(hiddenSelectors).toMatch(/\.searchLabel/);
    expect(hiddenSelectors).not.toMatch(/\.statusLow/);
    expect(narrow).toMatch(/\.searchShort\s*\{\s*display:\s*inline/);
    // The base rule that hides it comes before the media block, or it would win at every width.
    const all = css('frame.module.css');
    expect(all.indexOf('.searchShort { display: none; }')).toBeGreaterThan(-1);
    expect(all.indexOf('.searchShort { display: none; }')).toBeLessThan(all.indexOf('@media (max-width: 1180px)'));
  });
});
