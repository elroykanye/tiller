// Stylesheet rules that jsdom cannot compute: checked in the CSS text here, and by computed style in the frames.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].split(',').map((s) => s.trim()).includes(selector)) ?? '';

describe('selected and clipped states', () => {
  it('a pressed top-bar button has a selected background in both themes (theme tokens, not a fixed colour)', () => {
    expect(ruleFor(css('frame.module.css'), ".quiet[aria-pressed='true']")).toMatch(/background:\s*var\(--/);
  });
  it('the lane permissions tag is cut short with an ellipsis inside the card', () => {
    const rule = ruleFor(css('look-team.css'), '.c-rule-tag');
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/min-width:\s*0/);
  });
});

describe('old rules never undo Mantine (plan 2a)', () => {
  // 8 Dec frames: the bare-button reset in look.css loaded after Mantine and wiped New task's teal fill.
  it('the bare-button reset skips Mantine controls', () => {
    const resets = css('look.css').split('\n').filter((l) => /:where\(button/.test(l));
    expect(resets.length).toBeGreaterThan(0);
    for (const r of resets) expect(r).toMatch(/button:not\(\[class\*='mantine-'\]\)/);
  });
});

describe('pane dividers (Manager on f2193c1: the side divider drew double at x≈995)', () => {
  it('the side panel inside its pane draws no border beside the divider', () => {
    expect(ruleFor(css('frame.module.css'), '.right')).not.toMatch(/border/);
  });
  it('the divider stays a 1px hairline on hover and drag, never a thicker ring', () => {
    const rule = ruleFor(css('frame.module.css'), '.divider:hover');
    expect(rule).toMatch(/background:\s*var\(--teal\)/);
    expect(rule).not.toMatch(/box-shadow|outline:\s*[1-9]/);
    expect(ruleFor(css('frame.module.css'), '.divider')).toMatch(/width:\s*1px/);
  });
});

// Tour run 2 at 900 wide: the side panel and rail were pushed out of the window because the frame's grid column grew to
// its content's min width. The column may shrink; the panes then share the window.
describe('the frame fits the window', () => {
  it('gives the frame grid one column that may shrink below its content', () => {
    expect(ruleFor(css('frame.module.css'), '.frame')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});

