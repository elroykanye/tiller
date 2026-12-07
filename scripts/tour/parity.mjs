// Prototype parity: which elements are compared between the prototype and the app, and how. Kept apart from report.mjs so
// the matcher has its own tests (parity.test.mjs).

// Elements matched between the prototype and the app, region by region. A matcher picks the first element of the region
// whose fields match: text/label/tag are exact strings or /regexes/, path (prototype) and cls (app) are substrings.
export const PARITY = [
  ['titlebar', 'title bar', { root: true }, { root: true }],
  ['titlebar', 'app name', { text: 'Tiller' }, { text: 'Tiller' }],
  // The prototype centres the search between the title bar's two groups (.search { margin: 0 auto }). Tiller's groups differ
  // by design: the project's own name on the left, and the spec's PA, Sessions and desk picker on the right, with the budget
  // moved to the status bar (Manager, frame 120). So the search's and Board's x follow from content, not from a defect;
  // every other measure (y, height, font, colours, padding) is still compared.
  ['titlebar', 'search', { text: /^Search files/ }, { text: /^Search files/ }, { ignore: ['x'] }],
  // On the New team wizard Tiller's board is open behind the sheet, so Board is pressed where the prototype's task view
  // leaves it unpressed (by design, Manager 7 Dec); it is compared on every other screen.
  ['titlebar', 'Board', { text: 'Board' }, { text: /^Board/ }, { ignore: ['x'], except: /^wizard-/ }],
  ['sidebar', 'task list', { root: true }, { root: true }],
  // The prototype's New task is Tiller's New chat (TILLER-SPEC-0.1.0 row 1: Tiller opens on the chats home).
  ['sidebar', 'New task', { text: 'New task', tag: 'button' }, { text: /^New chat/ }],
  ['sidebar', 'grouping', { text: 'Status' }, { text: 'Status' }],
  // Text against text: the app side used to match the whole footer box (label Task totals) against the prototype's span.
  ['sidebar', 'footer', { text: /running · \d+ tasks/ }, { text: /running · \d+ tasks/ }],
  // The New team wizard opens from the board, so Tiller draws the board behind it where the prototype draws a task
  // (Manager, 7 Dec: accepted by design). The task-view rows and the side panel are not compared on the wizard screens.
  ['main', 'main pane', { root: true }, { root: true }, { except: /^wizard-/ }],
  // A frame tagged no-task is the chats home with no task open (TILLER-SPEC-0.1.0 row 1), compared with the prototype's
  // task view for its sidebar only (tour step "group by Status", frame 008 viewed 7 Dec): the task-view rows are skipped.
  ['main', 'task title', { tag: /^h[12]$/ }, { tag: /^h[12]$/ }, { unless: ['no-task'] }],
  ['main', 'Conversation tab', { text: 'Conversation' }, { text: 'Conversation' }, { except: /^wizard-/, unless: ['no-task'] }],
  // Changes tab x (native 8894d55, frame 009): the Conversation tab before it has equal padding (12/12), icon (16) and
  // gap (7) on both sides; its text draws 87.98 natively against 86.36 in the prototype (Range rect), +1.62 from the layout
  // engine. The other 1px of the 2.6 was ours (pane dividers outside the panes) and is fixed. tol x 2 so a new 1px
  // regression on top of the engine's 1.62 still flags (Manager 7 Dec).
  ['main', 'Changes tab', { text: 'Changes' }, { text: /^Changes/ }, { except: /^wizard-/, tol: { x: 2 }, unless: ['no-task'] }],
  // A backlog task has not started, so it shows "Not started yet" and no composer: accepted by design (Manager, 7 Dec;
  // frames 029 and 033 viewed). The tour tags a backlog task's frame with the backlog check.
  ['main', 'composer', { tag: 'textarea' }, { tag: 'textarea' }, { except: /^wizard-/, unless: ['no-task', 'backlog'] }],
  ['rail', 'side panel', { root: true }, { root: true }, { except: /^wizard-/ }],
  ['rail', 'rail strip', { path: '.strip' }, { cls: 'strip' }],
  ['rail', 'panel heading', { path: '.panel-h > span' }, { tag: /^h[1-6]$/ }, { except: /^wizard-/ }],
  ['rail', 'Files button', { label: 'Files' }, { label: 'Files' }],
  ['rail', 'Context button', { label: 'Context' }, { label: 'Context' }],
  ['status', 'status bar', { root: true }, { root: true }],
  // The branch is compared only on frames tagged with the 'branch' check: the tour's solo runs carry no branch from the
  // engine, and the status bar shows one only when the engine reports it. The tour's "lane task with its branch" step opens
  // a lane task whose evidence carries the engine's branch and is tagged (Manager, 7 Dec).
  // The engine names no task/ branch: a solo task runs in a detached worktree with no branch, and only a lane task gets one,
  // tiller/lane-<uuid>, minted at start (crates/server/src/project.rs:60-70, Manager 7 Dec). So the app side matches only
  // that name, and a task/ name in the app is never matched.
  // Its x follows from the label that leads the bar, which differs by design: the prototype's "Prototype · sample data,
  // nothing runs" (204.5 wide) against Tiller's "Demo data" badge (73.8 wide), so the branch sits at 232.5 there and 101.8
  // here (tour b2626f7, frame 144). The gap after that label is compared instead, 16 against 16 in that run, so a branch
  // that drifts from its label still flags (parity decision, Manager 7 Dec).
  ['status', 'branch', { text: /^task\// }, { label: /^Branch tiller\/lane-/ },
    { only: 'branch', gapAfter: [{ text: /^Prototype · sample data/ }, { cls: 'mantine-Badge-root' }] }],
  // The status bar's right group is right-aligned and its items differ by design (the team budget wording, no dev-server
  // port), so the running count's x follows from its neighbours; its y, size and style are still compared.
  ['status', 'running', { text: /\d+ running/ }, { text: /\d+ running/ }, { ignore: ['x'] }],
  // The dialog: .sheet, or .palette for the command menu (the prototype's own classes).
  // byScreen: the sheet's height is accepted on three screens, by decision, with the numbers (native 328ece4):
  // - settings-models 519 vs 531.5 and settings-pi 592.2 vs 519: our sheet follows its section's content under the
  //   prototype's own rules (.settings min-height 460, .sbody max-height 62vh = 533 at 860 high, so 57 + 533 + 2 = 592 is
  //   the cap). Our Models section is shorter than the prototype's and our Compaction section longer than its Pi section;
  //   the content is not padded to match (Manager, 7 Dec).
  // - newtask 319 vs 520: plan 3.10 is split (Manager, 7 Dec), and the team sheet's right column has only Run, Model and
  //   Permissions, so it is shorter than the prototype's by design.
  ['overlay', 'sheet', { path: /div\.(sheet|palette)$/, tag: 'div' }, { role: 'dialog' },
    { byScreen: { 'settings-models': { ignore: ['h'] }, 'settings-pi': { ignore: ['h'] }, newtask: { ignore: ['h'] } } }],
  ['overlay', 'sheet title', { tag: /^h[1-3]$/ }, { tag: /^h[1-3]$/ }],
];
// Whole-region pixel differences, per prototype screen. The New team wizard opens from the board, so its main and rail
// regions are only the board behind it, not the wizard, and are not diffed (Manager, 7 Dec). Its overlay is the wizard
// itself and stays live, diffed on the prototype sheet's own box, the same rectangle in both frames, so the page behind
// it does not count.
export const PIXEL_RULES = [
  { screens: /^wizard-/, region: 'main', skip: true },
  { screens: /^wizard-/, region: 'rail', skip: true },
  // Parity decision (Manager, 7 Dec): on New task and Settings · Pi the main and rail regions are the page behind the
  // sheet, the same as on the wizard, so they are not diffed; the sheet itself is (the overlay rule below).
  ...['main', 'rail'].map((region) => ({ screens: /^newtask$/, region, skip: true,
    reason: 'New task (frame 092): plan 3.10 is split, so the team sheet is shorter than the prototype\'s (319 vs 520) and leaves more of the page behind it uncovered; that page is the fixture\'s, not the prototype\'s sample' })),
  ...['main', 'rail'].map((region) => ({ screens: /^settings-pi$/, region, skip: true,
    reason: 'Settings · Pi (frame 106): the sheet follows its Compaction section under the prototype\'s own height cap (592.2 vs 519, accepted on the sheet row), so it covers a different part of the page behind it' })),
  // Frame 130, lane review (triage and decision, Manager 7 Dec, option a): its main pixels are not diffed. Measured on the
  // final144 tour with the report's own rule (max channel delta > 24, main crop 268,42 727x792), frames 126 / 130:
  //   header (title, chips, toolbar, legend, y 42-220)            10.2% / 10.2% of its rows differ: same layout, other words
  //   lane columns (220-559)                                      24.3% / 27.8%
  //   rows between the two channel tops (559-638, decided height) 18.4% / 18.6% (63a8deb: a third of the window, 275 px
  //                                                                against the prototype's 196)
  //   channels (638-834)                                          16.0% / 16.9%
  // The fixture team's content differs from the prototype's sample team (its cards, budgets and letters), and the Docs
  // card count changes as the demo runs, so the region swings between 18.5% and 20.2%. Checked equal: the Manager
  // column (290 px, the prototype's flex-basis 290px) and the header rows' y. The element rows still compare on this
  // frame, and frames 126 and 128 (the same lane-panel key) keep their whole-region diff.
  { screens: /^lane-panel$/, frames: /-lane-review$/, region: 'main', skip: true,
    reason: 'lane review (frame 130): the fixture team against the prototype\'s sample team swings the region between 18.5% and 20.2% (lanes 24.3/27.8, header 10.2, channel band 18.4/18.6, channels 16.0/16.9); layout checked equal' },
  // Every prototype overlay is rooted at the full-window scrim and the app's at the dialog, so an uncropped overlay diff
  // compares unlike rectangles (settings heatmap, native d7a56f5). Every overlay is diffed on the dialog's own box.
  { screens: /./, region: 'overlay', cropTo: 'sheet' },
];
/** A row's compare options with the gap after its leading label measured on both sides (`gapAfter`: the prototype's and
 *  the app's matcher for that label). With either label missing, the options stay as they are and x is compared. */
export const gapOpts = (opts, pItems, aItems, p, a) => {
  if (!opts?.gapAfter || !p || !a) return opts ?? {};
  const lp = find(pItems, opts.gapAfter[0], 'proto'), la = find(aItems, opts.gapAfter[1], 'app');
  if (!lp || !la) return opts;
  const gap = (el, lead) => Math.round((el.box.x - (lead.box.x + lead.box.w)) * 10) / 10;
  return { ...opts, gap: { p: gap(p, lp), a: gap(a, la) } };
};
// frame: the tour step's id; a rule with `frames` applies only to the steps it matches.
export const pixelRule = (prototype, region, frame = '') => PIXEL_RULES.find((r) => r.region === region && r.screens.test(prototype ?? '')
  && (!r.frames || r.frames.test(frame ?? ''))) ?? null;

/** Whether a PARITY entry is compared on a tour frame: `only` needs the frame tagged with that check, `except` skips the
 *  prototype screens it matches, and `unless` skips frames tagged with any of its checks. */
export const applies = (opts, frame) => (!opts?.only || (frame.checks ?? []).includes(opts.only)) && !(opts?.except && opts.except.test(frame.prototype ?? ''))
  && !(opts?.unless ?? []).some((check) => (frame.checks ?? []).includes(check));
/** A row's compare options on one prototype screen: its own, with that screen's byScreen entry over them. */
export const optsFor = (opts, screen) => ({ ...(opts ?? {}), ...(opts?.byScreen?.[screen ?? ''] ?? {}) });
export const matches = (v, m) => (m instanceof RegExp ? m.test(v ?? '') : v === m);
export const find = (items, m, side) => {
  if (!items || !items.length) return null;
  if (m.root) return items[0];
  const i = items.findIndex((el) => Object.entries(m).every(([k, v]) => {
    if (k === 'path') return side === 'proto' && (v instanceof RegExp ? v.test(el.path || '') : (el.path || '').includes(v));
    if (k === 'cls') return side === 'app' && (el.cls || '').includes(v);
    return matches(el[k], v);
  }));
  if (i < 0) return null;
  return 'text' in m ? controlOf(items, i) : items[i];
};

// The dumps list elements in document order without parent links, so an ancestor is an earlier element whose box
// contains this one. Text matched inside a control is compared as the control, as the prototype's text sits in its own.
const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'label']);
const CONTROL_ROLES = new Set(['button', 'tab', 'link', 'menuitem', 'option', 'radio', 'checkbox', 'switch']);
const isControl = (el) => CONTROL_TAGS.has(el.tag) || CONTROL_ROLES.has(el.role);
const contains = (o, b) => o.x <= b.x + 0.5 && o.y <= b.y + 0.5 && o.x + o.w >= b.x + b.w - 0.5 && o.y + o.h >= b.y + b.h - 0.5;
const controlOf = (items, i) => {
  const el = items[i];
  if (isControl(el)) return el;
  // A real ancestor contains every box found between it and the element. A row scrolled under the sidebar footer
  // contains the footer text's box on screen but not the footer's own wider box, so it is not taken for its control
  // (frames 009 to 042: the footer was measured as a task row).
  const between = [];
  for (let j = i - 1; j >= 0; j--) {
    if (!contains(items[j].box, el.box)) continue;
    if (isControl(items[j]) && between.every((b) => contains(items[j].box, b.box))) return items[j];
    if (!isControl(items[j])) between.push(items[j]);
  }
  return el;
};
export const family = (f) => (f || '').split(',')[0].replace(/["']/g, '').trim();
// tol: a wider tolerance for one coordinate of one row (default 2px), for a difference measured to come from the layout
// engine; unlike ignore, a larger difference still flags.
// gap: the gap after a leading label on each side (gapOpts), compared in place of x.
export const compare = (p, a, styleOf = (el) => el.style, { ignore = [], tol = {}, gap = null } = {}) => {
  const out = [];
  const pb = p.box, ab = a.box;
  if (gap && Math.abs(gap.a - gap.p) > (tol.x ?? 2)) out.push(`gap after the leading label ${gap.a} vs ${gap.p}`);
  for (const k of ['x', 'y', 'h']) if (!(gap && k === 'x') && !ignore.includes(k) && Math.abs(pb[k] - ab[k]) > (tol[k] ?? 2)) out.push(`${k} ${ab[k]} vs ${pb[k]}`);
  if (!p.text && Math.abs(pb.w - ab.w) > 2) out.push(`w ${ab.w} vs ${pb.w}`);
  const ps = styleOf(p), as = styleOf(a);
  if (family(ps['font-family']) !== family(as['font-family'])) out.push(`font ${family(as['font-family'])} vs ${family(ps['font-family'])}`);
  for (const k of ['font-size', 'font-weight', 'line-height', 'color', 'background-color', 'border-top-left-radius', 'padding-left', 'padding-top'])
    if (!sameStyle(ps[k] || '', as[k] || '')) out.push(`${k} ${as[k]} vs ${ps[k]}`);
  return out;
};

// Two computed values are the same when they differ only in float rounding (17.825001px vs 17.825px).
const sameStyle = (a, b) => a === b || (/^-?[\d.]+px$/.test(a) && /^-?[\d.]+px$/.test(b) && Math.abs(parseFloat(a) - parseFloat(b)) < 0.01);

// Pixel diff maths, kept pure so node tests it on synthetic frames and report.mjs runs the same source in the browser.
// cropRGBA cuts a box out of an RGBA buffer (row-major, `width` pixels wide); diffRGBA compares two crops of the same size.
export function cropRGBA(data, width, box) {
  const x0 = Math.round(box.x), y0 = Math.round(box.y), w = Math.round(box.w), h = Math.round(box.h);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * width + x0) * 4;
    out.set(data.subarray(from, from + w * 4), y * w * 4);
  }
  return { w, h, data: out };
}
export function diffRGBA(a, p) {
  if (a.w !== p.w || a.h !== p.h) throw new Error(`crop sizes differ: ${a.w}x${a.h} vs ${p.w}x${p.h}`);
  const heat = new Uint8ClampedArray(a.data.length);
  let differ = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(Math.abs(a.data[i] - p.data[i]), Math.abs(a.data[i + 1] - p.data[i + 1]), Math.abs(a.data[i + 2] - p.data[i + 2]));
    const g = (p.data[i] + p.data[i + 1] + p.data[i + 2]) / 3;
    if (d > 24) { differ++; heat[i] = 255; heat[i + 1] = Math.max(0, 200 - d); heat[i + 2] = 0; }
    else { heat[i] = heat[i + 1] = heat[i + 2] = 180 + g / 6; }
    heat[i + 3] = 255;
  }
  return { w: a.w, h: a.h, differ, percent: Math.round(1000 * differ / (a.w * a.h)) / 10, heat };
}

