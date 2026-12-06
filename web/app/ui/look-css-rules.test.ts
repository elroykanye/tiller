// Stylesheet rules that jsdom cannot compute: checked in the CSS text here, and by computed style in the frames.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].split(',').map((s) => s.trim()).includes(selector)) ?? '';

describe('selected and clipped states', () => {
  it('a pressed top-bar button has a selected background in both themes (theme tokens, not a fixed colour)', () => {
    expect(ruleFor(css('look.css'), ".c-ib[aria-pressed='true']")).toMatch(/background:\s*var\(--/);
  });
  it('the lane permissions tag is cut short with an ellipsis inside the card', () => {
    const rule = ruleFor(css('look-team.css'), '.c-rule-tag');
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/min-width:\s*0/);
  });
});
