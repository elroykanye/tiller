// Stylesheet rules that jsdom cannot compute: checked in the CSS text here, and by computed style in the frames.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const ruleFor = (text: string, selector: string) => text.split('}').find((r) => r.split('{')[0].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim()).includes(selector)) ?? '';

describe('selected and clipped states', () => {
  it('keeps notifications and decisions below modal dialogs', () => {
    const style = css('look.css');
    const layer = (selector: string) => Number(/z-index:\s*(\d+)/.exec(ruleFor(style, selector))?.[1]);
    expect(layer('.c-toasts')).toBeLessThan(layer('.c-scrim'));
    expect(layer('.c-popup')).toBeLessThan(layer('.c-scrim'));
  });
  it('a pressed top-bar button has a selected background in both themes (theme tokens, not a fixed colour)', () => {
    expect(ruleFor(css('frame.module.css'), ".quiet[aria-pressed='true']")).toMatch(/background:\s*var\(--/);
    // The .calm subtle-button rules (0,3,0) outrank a module's .quiet[aria-pressed] (0,2,0), so the pressed look must be said
    // at the subtle rule's own level, also under the pointer (native frames 120 to 136: aria-pressed true, painted unpressed).
    const pressed = ".calm .mantine-Button-root[data-variant='subtle'][aria-pressed='true']";
    expect(ruleFor(css('look.css'), pressed)).toMatch(/background:\s*var\(--sunk\)/);
    expect(ruleFor(css('look.css'), pressed)).toMatch(/color:\s*var\(--ink\)/);
    expect(ruleFor(css('look.css'), pressed + ':hover')).toMatch(/background:\s*var\(--sunk\)/);
  });
  it('the lane permissions tag wraps inside the card, never cut short with an ellipsis (Manager, frames 127 to 136)', () => {
    const rule = ruleFor(css('look-team.css'), '.c-rule-tag');
    expect(rule).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).not.toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/min-width:\s*0/);
    expect(ruleFor(css('look-team.css'), '.c-inb-who')).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe('Needs you rows (frame 119: "CHANGELOG.mdWrite the demo…" ran together)', () => {
  it('span the sheet with a gap between the decision and its task', () => {
    const rule = ruleFor(css('look.css'), '.c-palette-item');
    expect(rule).toMatch(/width:\s*100%/);
    expect(rule).toMatch(/gap:\s*12px/);
  });
});

describe('thinking Markdown code blocks', () => {
  it('preserves indentation inside code while keeping prose line breaks', () => {
    expect(ruleFor(css('look.css'), '.c-step-think .c-markdown > *')).toMatch(/white-space:\s*pre-line/);
    expect(ruleFor(css('look.css'), '.c-step-think .c-markdown pre')).toMatch(/white-space:\s*pre-wrap/);
  });
});

describe('the status bar at 900 (frame 152)', () => {
  it('keeps every item whole and lets the long branch name give way with an ellipsis', () => {
    expect(ruleFor(css('frame.module.css'), '.status > *')).toMatch(/flex-shrink:\s*0/);
    expect(ruleFor(css('frame.module.css'), '.status > .statusBranch')).toMatch(/flex-shrink:\s*1/);
    expect(ruleFor(css('frame.module.css'), '.branchName')).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe('the board at 900 and 1360 (frame 258)', () => {
  it('the team channel has real height, not a four-row strip, and can be resized', () => {
    const rule = ruleFor(css('look-team.css'), '.c-chan');
    expect(rule).not.toMatch(/height:\s*196px/);
    expect(rule).toMatch(/height:\s*var\(--chan-h,\s*clamp\(/);
  });
  it('the channel default leaves the board usable at 860px tall: at most a third of the window (frame 112)', () => {
    const m = /clamp\((\d+)px,\s*(\d+)vh,\s*(\d+)px\)/.exec(ruleFor(css('look-team.css'), '.c-chan'))!;
    expect(Number(m[2])).toBeLessThanOrEqual(33);
    expect(Number(m[3])).toBeLessThanOrEqual(400);
  });
  it('the header budget chip stays on one line (frame 112)', () => {
    expect(ruleFor(css('look-team.css'), '.c-team-bud')).not.toMatch(/width:\s*\d+px/);
    expect(ruleFor(css('look-team.css'), '.c-team-bud em')).toMatch(/white-space:\s*nowrap/);
  });
  it('on a narrow board the long header buttons drop their labels so Stop stays on the first row', () => {
    expect(css('look-team.css')).toMatch(/@container board \(max-width: \d+px\)\s*\{\s*\.c-team-btns \.c-tbtn-label\s*\{[^}]*display:\s*none/);
    expect(ruleFor(css('look-team.css'), '.c-board')).toMatch(/container:\s*board \/ inline-size/);
  });
});

describe('old rules never undo Mantine (plan 2a)', () => {
  // 8 Dec frames: the bare-button reset in look.css loaded after Mantine and wiped New task's teal fill.
  it('a full-width Mantine button spans its column; only action buttons size to their label (tour frame: New chat had shrunk)', () => {
    expect(ruleFor(css('look.css'), '.calm .mantine-Button-root[data-block]')).toMatch(/max-width:\s*none/);
  });
  it('the home composer row wraps at 900 so Start chat stays inside the pane (tour: Start chat past the right edge)', () => {
    expect(ruleFor(css('look.css'), '.c-home .c-cbox > .c-crow')).toMatch(/flex-wrap:\s*wrap/);
  });
  it('the home choices stay on one line (tour frame: "Full auto" wrapped)', () => {
    expect(ruleFor(css('look.css'), '.c-home .c-seg-opt')).toMatch(/white-space:\s*nowrap/);
  });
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
  // Native 8894d55: the prototype draws each divider as a 1px border inside the sidebar (268) and the rail (365), so main
  // is 727 at x 268. Our separators sat between the panes and made main 726 at x 269. Each now overlaps its own pane.
  it('each divider overlaps its own pane by its 1px, so main starts at the sidebar edge', () => {
    expect(ruleFor(css('frame.module.css'), '.dividerSide')).toMatch(/margin-left:\s*-1px/);
    expect(ruleFor(css('frame.module.css'), '.dividerRail')).toMatch(/margin-right:\s*-1px/);
    expect(css('frame.tsx')).toMatch(/className=\{`\$\{classes\.divider\} \$\{classes\.dividerSide\}`\}/);
    expect(css('frame.tsx')).toMatch(/className=\{`\$\{classes\.divider\} \$\{classes\.dividerRail\}`\}/);
    expect(css('frame.tsx')).toMatch(/<Panel id="right" defaultSize="365px"/);
  });
});

// Tour run 2 at 900 wide: the side panel and rail were pushed out of the window because the frame's grid column grew to
// its content's min width. The column may shrink; the panes then share the window.
describe('the frame fits the window', () => {
  it('gives the frame grid one column that may shrink below its content', () => {
    expect(ruleFor(css('frame.module.css'), '.frame')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});


describe('narrow widths (Manager frame review of run 3, 900 wide)', () => {
  it('never wraps a key hint or its key chips', () => {
    expect(ruleFor(css('look.css'), '.c-hints > span')).toMatch(/white-space:\s*nowrap/);
    expect(ruleFor(css('look.css'), '.c-hints kbd')).toMatch(/white-space:\s*nowrap/);
  });
  it('drops the key hints, never wraps them, when the composer is narrow', () => {
    expect(ruleFor(css('look.css'), '.c-composer')).toMatch(/container-type:\s*inline-size/);
    expect(css('look.css')).toMatch(/@container \(max-width: 560px\)\s*\{\s*\.c-hints > span:not\(\.c-hints-keep\)\s*\{\s*display:\s*none/);
  });
  it('has no title-bar token meter at any width: the day’s budget lives in the status bar alone (Manager, frame 120)', () => {
    expect(css('frame.module.css')).not.toMatch(/\.meter\b/);
  });
});

describe('the task header at narrow widths (frame 125-900-group-by-status: Code wrapped to a second row)', () => {
  const frame = () => css('frame.module.css');
  it('keeps the task views on one row, at the prototype sizes (.views: gap 2px; buttons 32px, padding 0 12px)', () => {
    expect(ruleFor(frame(), '.tabs')).toMatch(/flex-wrap:\s*nowrap/);
    expect(ruleFor(frame(), '.tabs')).toMatch(/gap:\s*2px/);
    expect(ruleFor(frame(), '.tab')).toMatch(/height:\s*32px/);
    expect(ruleFor(frame(), '.tab')).toMatch(/padding:\s*0 12px/);
  });
  it('drops the Code key chip, never the tab, when the header is narrow', () => {
    expect(ruleFor(frame(), '.mainHead')).toMatch(/container-type:\s*inline-size/);
    expect(frame()).toMatch(/@container \(max-width: 480px\)\s*\{\s*\.tab kbd\s*\{\s*display:\s*none/);
  });
  it('lets a long title wrap to two lines at most, so the chips and tabs stay where they are', () => {
    expect(ruleFor(frame(), '.headline')).toMatch(/-webkit-line-clamp:\s*2/);
  });
});

describe('Settings fits the window (tour run 3: sections taller than the window, the nav covering Workspace backup)', () => {
  it('caps the section body at the prototype 62vh, where only the body scrolls', () => {
    expect(ruleFor(css('look.css'), '.c-settings-body')).toMatch(/max-height:\s*62vh/);
    expect(ruleFor(css('look.css'), '.c-settings-body')).toMatch(/overflow-y:\s*auto/);
    expect(ruleFor(css('look.css'), '.c-settings-body')).toMatch(/min-height:\s*0/);
    expect(ruleFor(css('look.css'), '.c-settings-nav')).toMatch(/overflow-y:\s*auto/);
  });
});

describe('the code editor scrolls under a scrollbar you can see (Manager plan after run 5)', () => {
  it('draws classic 8px scrollbars on the CodeMirror scroller', () => {
    const bar = ruleFor(css('look.css'), '.calm .cm-scroller::-webkit-scrollbar');
    expect(bar).toMatch(/width:\s*8px/);
    expect(bar).toMatch(/height:\s*8px/);
    expect(ruleFor(css('look.css'), '.calm .cm-scroller::-webkit-scrollbar-thumb')).toMatch(/background:\s*var\(--line-strong\)/);
  });
});

describe('the narrow drawer stands apart from the pane it covers (Manager, run 6 frame 201)', () => {
  it('has the prototype popover shadow and a left border', () => {
    const rule = ruleFor(css('frame.module.css'), '.drawer');
    expect(rule).toMatch(/box-shadow:\s*var\(--shadow-float\)/);
    expect(rule).toMatch(/border-left:\s*1px solid var\(--line-strong\)/);
  });
  it('lays a light scrim, under the drawer, over the task pane alone (run 7: a window-wide scrim ate the New task click)', () => {
    const rule = ruleFor(css('frame.module.css'), '.scrim');
    expect(rule).toMatch(/position:\s*absolute/);
    expect(rule).toMatch(/inset:\s*0/);
    expect(ruleFor(css('frame.module.css'), '.main')).toMatch(/position:\s*relative/);
    expect(rule).toMatch(/z-index:\s*19/);
    expect(rule).toMatch(/background:\s*rgba\(0,\s*0,\s*0,\s*\.12\)/);
  });
});

describe('the board header at a narrow window (run 6 frame 235-900: Stop cut off, the pane scrolled sideways)', () => {
  it('wraps its action buttons inside the pane instead of running past it', () => {
    const rule = ruleFor(css('look-team.css'), '.c-team-btns');
    expect(rule).toMatch(/flex-wrap:\s*wrap/);
    expect(rule).toMatch(/min-width:\s*0/);
    expect(rule).not.toMatch(/flex:\s*none/);
  });
});

describe('a field beside a button (run 6: research "New claim" input 33px, 10px below its 28px Add claim)', () => {
  it('draws single-line inputs at the 28px control height (prototype inputs: padding 5px 9px at 12.5px)', () => {
    const rule = ruleFor(css('look.css'), '.calm input.c-field');
    expect(rule).toMatch(/height:\s*28px/);
    expect(rule).toMatch(/padding-top:\s*0/);
    expect(rule).toMatch(/padding-bottom:\s*0/);
  });
  it('centres a labelled field on the row of buttons it sits in', () => {
    const rule = ruleFor(css('look.css'), '.c-crow > label');
    expect(rule).toMatch(/display:\s*inline-flex/);
    expect(rule).toMatch(/align-items:\s*center/);
  });
});

describe('a button label never breaks (run 5: "Edit Markdown", "Go to line", "Add claim", "Export notebook" on two lines)', () => {
  it('keeps every button whole (Mantine keeps its label on one line), and lets a row of them wrap whole buttons instead', () => {
    expect(ruleFor(css('look.css'), '.calm .mantine-Button-root')).toMatch(/flex:\s*none/);
    expect(ruleFor(css('look.css'), '.calm .mantine-Button-root')).toMatch(/max-width:\s*max-content/);
    expect(ruleFor(css('look.css'), '.c-crow')).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe('the Files panel actions (Manager, run 5 frame 181)', () => {
  it('keep one row of icon buttons and never wrap', () => {
    expect(ruleFor(css('look.css'), '.c-file-acts')).toMatch(/flex-wrap:\s*nowrap/);
  });
});

describe('a changed file row (prototype .rf, Manager run 5 frame 045)', () => {
  it('is one centred line in regular 12px mono, with a 12px bold status letter', () => {
    const rf = ruleFor(css('look.css'), '.c-rf');
    expect(rf).toMatch(/display:\s*flex/);
    expect(rf).toMatch(/align-items:\s*center/);
    expect(rf).toMatch(/font:\s*400 12px(\/[0-9.]+)? var\(--mono\)/);
    expect(rf).toMatch(/padding:\s*6px 8px/);
    const b = ruleFor(css('look.css'), '.c-rf-b');
    expect(b).toMatch(/font-weight:\s*700/);
    expect(b).toMatch(/width:\s*12px/);
    expect(ruleFor(css('look.css'), '.c-rf-name')).toMatch(/flex:\s*1/);
  });
});

describe('the diff card scrolls only sideways, with a scrollbar you can see (Manager, run 5 frames 045 and 181)', () => {
  it('never scrolls a diff vertically inside its card: the card is as tall as its lines', () => {
    const rule = ruleFor(css('look.css'), '.c-diff');
    expect(rule).toMatch(/overflow-x:\s*auto/);
    expect(rule).toMatch(/overflow-y:\s*hidden/);
  });
  it('draws a classic horizontal scrollbar under a diff whose lines are wider than the card', () => {
    expect(ruleFor(css('look.css'), '.c-diff::-webkit-scrollbar')).toMatch(/height:\s*(8|9|10)px/);
    expect(ruleFor(css('look.css'), '.c-diff::-webkit-scrollbar-thumb')).toMatch(/background:\s*var\(--line-strong\)/);
  });
  it('runs each line and its colour band to the end of the longest line, not the card edge', () => {
    const rule = ruleFor(css('look.css'), '.c-diff-line');
    expect(rule).toMatch(/width:\s*max-content/);
    expect(rule).toMatch(/min-width:\s*100%/);
  });
});

describe('Changes at a narrow window (run 4 frame 135-900: diff ~100px showing "ex", Return wrapped to 4 lines, empty tab badge)', () => {
  it('keeps the diff column at least 360px wide, and stacks the files above it when the task pane is narrower', () => {
    expect(ruleFor(css('look.css'), '.c-review')).toMatch(/grid-template-columns:\s*minmax\(0,\s*230px\)\s+minmax\(360px,\s*1fr\)/);
    expect(ruleFor(css('frame.module.css'), '.body')).toMatch(/container-type:\s*inline-size/);
    expect(css('look.css')).toMatch(/@container \(max-width: 620px\)\s*\{\s*\.c-review\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
  it('never wraps a review bar button label', () => {
    expect(ruleFor(css('look.css'), '.calm .mantine-Button-root')).toMatch(/flex:\s*none/);
    expect(ruleFor(css('look.css'), '.c-card-foot')).toMatch(/flex-wrap:\s*wrap/);
  });
  it('never squeezes a tab count to an empty circle or wraps it under the tab label (run 5 frame 181)', () => {
    const counts = ruleFor(css('frame.module.css'), '.counts');
    expect(counts).toMatch(/display:\s*inline-flex/);
    expect(counts).toMatch(/flex:\s*none/);
    expect(counts).toMatch(/white-space:\s*nowrap/);
    const n = ruleFor(css('frame.module.css'), '.n');
    expect(n).toMatch(/font:\s*11px/);
    expect(n).toMatch(/padding:\s*1px 5px/);
    expect(n).toMatch(/flex:\s*none/);
  });
});

describe('the board columns (run 4 frame 102: the overlay scrollbar covered the Manager column)', () => {
  it('gives the lanes scroller a classic scrollbar that takes its own room', () => {
    expect(ruleFor(css('look-team.css'), '.c-lanes::-webkit-scrollbar')).toMatch(/height:\s*\d+px/);
    expect(ruleFor(css('look-team.css'), '.c-lanes::-webkit-scrollbar-thumb')).toMatch(/background:\s*transparent/);
    expect(ruleFor(css('look-team.css'), '.c-lanes:hover::-webkit-scrollbar-thumb')).toMatch(/background:\s*var\(--/);
  });
});

it('shows the board’s horizontal scrollbar when the pointer is outside the lanes', () => {
  const thumb = ruleFor(css('look-team.css'), '.c-lanes::-webkit-scrollbar-thumb:horizontal');
  expect(thumb).toMatch(/background:\s*var\(--ink-3\)/);
});

describe('Settings controls (run 4 item 6, frame 084)', () => {
  const look = () => css('look.css');
  it('draws every select (Settings, lane panel, research desk) at the 28px control height, not the taller native GTK box', () => {
    const rule = ruleFor(look(), '.calm select.c-field');
    expect(rule).toMatch(/appearance:\s*none/);
    expect(rule).toMatch(/height:\s*28px/);
  });
  it('leaves room above a section heading that follows other content', () => {
    expect(ruleFor(look(), '.c-settings-body .c-group-label')).toMatch(/margin-top:\s*18px/);
  });
  it('always shows the nav scrollbar as the hint that more sections lie below (sweep c5363ff S1 replaced the hover-only thumb)', () => {
    expect(ruleFor(look(), '.c-settings-nav::-webkit-scrollbar-thumb')).toMatch(/background:\s*var\(--line-strong\)/);
  });
  it('keeps the search caret inside the field padding (no native search box)', () => {
    expect(ruleFor(look(), "input[type='search'].c-field")).toMatch(/appearance:\s*none/);
  });
});

describe('Who decides (wizard step 4, prototype .au)', () => {
  it('draws each choice control at the prototype 236px and lays the rows out as grids, so no row rounds to a whole pixel', () => {
    expect(ruleFor(css('look-team.css'), '.c-au .c-seg')).toMatch(/width:\s*236px/);
    expect(ruleFor(css('look-team.css'), '.c-au tr')).toMatch(/display:\s*grid/);
    expect(ruleFor(css('look-team.css'), '.c-au tr')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) 244px/);
    expect(ruleFor(css('look-team.css'), '.c-au td > span')).toMatch(/min-height:\s*1\.55em/);
  });
});

describe('Records (Manager review of frames 061 and 217)', () => {
  it('scrolls a long ledger inside the window instead of running past it', () => {
    const rule = ruleFor(css('look.css'), '.c-records > .c-records-list');
    expect(rule).toMatch(/max-height:\s*calc\(100vh/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
    expect(ruleFor(css('look.css'), '.c-records-list > li')).toMatch(/flex:\s*0 0 auto/);
  });
});

describe('the Settings sheet (prototype .settings)', () => {
  it('keeps the prototype 460px body as a minimum and grows with the section, as .settings does', () => {
    expect(ruleFor(css('look.css'), '.c-settings-sheet')).toMatch(/min-height:\s*min\(460px/);
    expect(ruleFor(css('look.css'), '.c-settings-sheet')).not.toMatch(/(^|[^-])height:\s*min\(/);
  });
  // Native d7a56f5: the prototype Models section is 531.5 tall and the others 519; ours was fixed at 519. Our nav lists
  // more sections than the prototype's, so it must not size the sheet: it scrolls inside the height the section sets.
  it('sizes the sheet from the section body, never from the longer nav', () => {
    // Comments stripped: the rule's own comment names the property, and a comment is not a declaration.
    expect(ruleFor(css('look.css'), '.c-settings-nav').replace(/\/\*[\s\S]*?\*\//g, '')).toMatch(/contain:\s*size/);
  });
});

describe('Preview in the narrow panel (frame 071)', () => {
  it('keeps the address wide enough for its placeholder and lets Show wrap under it', () => {
    expect(ruleFor(css('look.css'), '.c-preview-bar')).toMatch(/flex-wrap:\s*wrap/);
    expect(ruleFor(css('look.css'), '.c-preview-bar .c-field')).toMatch(/min-width:\s*132px/);
  });
});

describe('panel headings (lane panel frames 120 to 124)', () => {
  it('keep the prototype 1.55 line height', () => {
    expect(ruleFor(css('look.css'), '.c-panel-title')).toMatch(/font:\s*600 13px\/1\.55/);
  });
});

describe('Connectors (Manager review of frame 109)', () => {
  it('starts every form field at one edge and draws a disabled field as disabled', () => {
    expect(ruleFor(css('look.css'), '.c-connectors .c-field-row')).toMatch(/grid-template-columns:\s*\d+px/);
    expect(ruleFor(css('look.css'), '.c-field:disabled')).toMatch(/background:\s*var\(--sunk\)/);
    expect(ruleFor(css('look.css'), '.c-field:disabled')).toMatch(/cursor:\s*not-allowed/);
  });
});

describe('the desks (frames 132 and 135)', () => {
  it('keeps each desk label on one line beside its field', () => {
    expect(ruleFor(css('look.css'), '.c-desk .c-desk-row')).toMatch(/grid-template-columns:\s*\d+px/);
    expect(ruleFor(css('look.css'), '.c-desk .c-desk-row > span')).toMatch(/white-space:\s*nowrap/);
  });
});

// Native 8344cf4 frame 090: the model picker stretched across the composer row; it sits inline like the prototype's chip.
describe('the model picker (e523861)', () => {
  it('is as wide as its choice, not the whole row', () => {
    expect(ruleFor(css('look.css'), '.c-model-pick')).toMatch(/width:\s*auto/);
  });
});

// Native 0ca5210 frame connectors-light: a script row read "smoke-script/usr/bin/trueKeys: …" with no space between its parts.
describe('a connector or key row (row 6)', () => {
  it('spaces its name, command and keys apart', () => {
    expect(ruleFor(css('look.css'), '.c-conn-item-text')).toMatch(/display:\s*flex/);
    expect(ruleFor(css('look.css'), '.c-conn-item-text')).toMatch(/gap:/);
  });
});

describe('the New chat button', () => {
  it('uses a soft, theme-aware fill and readable ink for New chat', () => {
    const rule = ruleFor(css('frame.module.css'), '.newTask');
    expect(rule).toMatch(/background:\s*var\(--land\)/);
    expect(rule).toMatch(/color:\s*var\(--ink\)/);
    expect(rule).not.toMatch(/color:\s*#/);
  });
});

describe('the agent row', () => {
  it('spaces Thinking, the model and the wait apart (native frame working-row, 5afb58f: "Thinking· Claude")', () => {
    expect(ruleFor(css('look.css'), '.c-working-line')).toMatch(/gap:\s*[1-9]/);
  });
});

// Sweep K1 (14 Dec): a README preview's links were browser blue in light and purple in dark. Every rendered Markdown link
// takes the app's accent, in both themes (a token, not a fixed colour).
describe('Markdown links', () => {
  it('use the accent token wherever Markdown is rendered', () => {
    const rule = ruleFor(css('look.css'), '.c-markdown a');
    expect(rule).toMatch(/color:\s*var\(--teal\)/);
    expect(ruleFor(css('look.css'), '.c-markdown a:visited')).toMatch(/color:\s*var\(--teal\)/);
  });
  it('makes the explicit remote-image action look like a link', () => {
    const rule = ruleFor(css('look.css'), '.c-markdown .c-markdown-image-load');
    expect(rule).toMatch(/color:\s*var\(--teal\)/);
    expect(rule).toMatch(/text-decoration:\s*underline/);
  });
});

// Sweep D3 (14 Dec): Settings' "Ctrl ," chip in Ctrl K was cut at the right edge, under the list's scrollbar. Key chips keep
// their width, and the list keeps room for its scrollbar.
describe('Ctrl K key chips', () => {
  it('never shrink and never sit under the scrollbar', () => {
    expect(ruleFor(css('look.css'), '.c-palette-item > kbd')).toMatch(/flex-shrink:\s*0/);
    expect(ruleFor(css('look.css'), '.c-palette-results')).toMatch(/scrollbar-gutter:\s*stable/);
  });
});

describe('PA in the side panel (Elroy, 15 Dec: "PA section looks very weird")', () => {
  it('holds its hidden speaker names inside the conversation, so they never stretch the side panel into a second scrollbar', () => {
    // Each message carries a screen-reader name (.c-sr, position absolute). Without a positioned conversation they were placed
    // against the side panel at their unscrolled spot, far below it, and the whole panel and rail scrolled over empty space.
    expect(ruleFor(css('look.css'), '.c-pa-log')).toMatch(/position:\s*relative/);
  });
  it('keeps the words clear of the conversation scrollbar', () => {
    const rule = ruleFor(css('look.css'), '.c-pa-side .c-pa-log');
    expect(rule).toMatch(/scrollbar-gutter:\s*stable/);
    expect(rule).toMatch(/padding-right:\s*\d+px/);
  });
  it('lets the message box span the panel, flat like the panel, instead of a centred floating card', () => {
    // .c-cbox's "margin: 0 auto" in a column flex box shrinks it to its content and centres it.
    const rule = ruleFor(css('look.css'), '.c-pa-side .c-pa-box');
    expect(rule).toMatch(/margin:\s*auto 0 0/);
    expect(rule).toMatch(/width:\s*100%/);
    expect(rule).toMatch(/box-shadow:\s*none/);
  });
});

// Elroy, 15 Dec: "I can't differentiate between headings, sub headings and content." h3 to h6 were the body size and
// h1/h2 only 1.15x, all in the body's colour.
describe('reply headings', () => {
  const t = () => css('look-team.css');
  // ruleFor splits selectors on commas, which breaks :is(...) lists: find those rules by their whole selector text.
  const whole = (sel: string) => t().split('}').find((r) => r.split('{')[0].trim().endsWith(sel)) ?? '';
  const size = (sel: string) => Number(ruleFor(t(), sel).match(/font-size:\s*([\d.]+)em/)?.[1] ?? 0);
  it('steps down in size from h1 to h3, each above the body text, and the small levels read as labels', () => {
    const [h1, h2, h3] = ['.c-msg-body .c-markdown h1', '.c-msg-body .c-markdown h2', '.c-msg-body .c-markdown h3'].map(size);
    expect(h1).toBeGreaterThanOrEqual(1.35);
    expect(h2).toBeGreaterThanOrEqual(1.18);
    expect(h3).toBeGreaterThanOrEqual(1.05);
    expect(h1 > h2 && h2 > h3).toBe(true);
    expect(whole('.c-msg-body .c-markdown :is(h4, h5, h6)')).toMatch(/text-transform:\s*uppercase/);
  });
  it('sets body text a step quieter than headings and bold, with room above each heading', () => {
    expect(ruleFor(t(), '.c-msg-body')).toMatch(/color:\s*var\(--ink-2\)/);
    expect(ruleFor(t(), '.c-msg-body .c-markdown strong')).toMatch(/color:\s*var\(--ink\)/);
    expect(whole('.c-msg-body .c-markdown > :is(h1, h2, h3, h4, h5, h6):not(:first-child)')).toMatch(/margin-top:\s*1/);
  });
});
