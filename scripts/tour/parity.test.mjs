// node --test scripts/tour/parity.test.mjs
// The parity matcher must compare like with like: a text matcher that lands on a label inside a control (Mantine puts a
// button's text in an inner span) compares the control, the same element the prototype's own text sits in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARITY, applies, compare, find, pixelRule, cropRGBA, diffRGBA } from './parity.mjs';

const box = (x, y, w, h) => ({ x, y, w, h });

test('a text match inside a button resolves to the button', () => {
  const items = [
    { tag: 'nav', box: box(0, 42, 268, 792) },
    { tag: 'button', box: box(12, 54, 244, 32) },
    { tag: 'span', box: box(20, 60, 40, 20) },
    { tag: 'span', text: 'New task', box: box(40, 63, 60, 14) },
  ];
  assert.equal(find(items, { text: /^New task/ }, 'app'), items[1]);
});

test('a row scrolled under the footer is not taken for the footer text’s control', () => {
  const items = [
    { tag: 'nav', box: box(0, 42, 268, 792) },
    { tag: 'button', box: box(8, 790, 252, 55) },
    { tag: 'div', box: box(0, 795, 268, 40) },
    { tag: 'span', text: '2 running · 8 tasks', box: box(12, 805, 120, 18.6) },
  ];
  assert.equal(find(items, { text: /running · \d+ tasks/ }, 'app'), items[3]);
});

test('an element that is itself the control stays as it is', () => {
  const items = [{ tag: 'nav', box: box(0, 0, 200, 200) }, { tag: 'button', text: 'New task', box: box(10, 10, 100, 28) }];
  assert.equal(find(items, { text: 'New task' }, 'proto'), items[1]);
});

test('text outside any control is compared as text', () => {
  const items = [{ tag: 'footer', box: box(0, 834, 1360, 26) }, { tag: 'span', text: '2 running', box: box(983, 840, 60, 14) }];
  assert.equal(find(items, { text: /\d+ running/ }, 'app'), items[1]);
});

test('a control that does not contain the text is never taken for its parent', () => {
  const items = [
    { tag: 'div', box: box(0, 0, 300, 100) },
    { tag: 'button', box: box(0, 0, 50, 28) },
    { tag: 'span', text: 'Status', box: box(100, 10, 40, 14) },
  ];
  assert.equal(find(items, { text: 'Status' }, 'app'), items[2]);
});

test('role tab and role button count as controls', () => {
  const items = [{ tag: 'div', role: 'tab', box: box(290, 120, 120, 32) }, { tag: 'span', text: 'Conversation', box: box(309, 131, 80, 12) }];
  assert.equal(find(items, { text: 'Conversation' }, 'app'), items[0]);
});

test('the title-bar search matcher finds the app\'s search button (dump of run 3, step 008)', async () => {
  const { PARITY } = await import('./parity.mjs');
  const [, , , app] = PARITY.find(([r, name]) => r === 'titlebar' && name === 'search');
  const items = [
    { tag: 'header', role: 'banner', box: box(0, 0, 1360, 42) },
    { tag: 'button', cls: 'Zli-oq_search', box: box(250.4, 6.5, 460, 28) },
    { tag: 'span', text: 'Search files, tasks and commands', cls: 'Zli-oq_searchLabel', box: box(284.4, 11, 359.1, 19) },
  ];
  assert.equal(find(items, app, 'app'), items[1]);
});

test('an entry can leave out a measure that follows from content by design, and still compares the rest', () => {
  const p = { box: { x: 416.8, y: 6.5, w: 460, h: 28 }, text: 'Search', style: { 'font-size': '13px' } };
  const a = { box: { x: 447.6, y: 6.5, w: 460, h: 28 }, text: 'Search', style: { 'font-size': '14px' } };
  assert.deepEqual(compare(p, a, (el) => el.style, { ignore: ['x'] }), ['font-size 14px vs 13px']);
  assert.ok(compare(p, a, (el) => el.style).some((d) => d.startsWith('x ')));
});

test('compare: tol widens one coordinate only, and a difference past it still flags', () => {
  const p = { text: 'Changes', box: { x: 425.4, y: 10, w: 60, h: 28 }, style: {} };
  assert.deepEqual(compare(p, { ...p, box: { ...p.box, x: 428 } }, (el) => el.style, { tol: { x: 3 } }), []);
  assert.deepEqual(compare(p, { ...p, box: { ...p.box, x: 428 } }, (el) => el.style), ['x 428 vs 425.4']);
  assert.deepEqual(compare(p, { ...p, box: { ...p.box, x: 429 } }, (el) => el.style, { tol: { x: 3 } }), ['x 429 vs 425.4']);
  assert.deepEqual(compare(p, { ...p, box: { ...p.box, y: 13 } }, (el) => el.style, { tol: { x: 3 } }), ['y 13 vs 10']);
});

test('the wizard screens skip the task-view rows, with the board behind them by design, and every other screen keeps them', () => {
  const row = (name) => PARITY.find(([, n]) => n === name)[4];
  for (const name of ['main pane', 'Conversation tab', 'Changes tab', 'composer', 'side panel', 'panel heading']) {
    assert.equal(applies(row(name), { prototype: 'wizard-0' }), false, name);
    assert.equal(applies(row(name), { prototype: 'task-chat' }), true, name);
  }
  assert.equal(applies(row('task title'), { prototype: 'wizard-0' }), true);
  assert.equal(applies(row('Board'), { prototype: 'wizard-0' }), false);
  assert.equal(applies(row('Board'), { prototype: 'board' }), true);
});

test('a row kept to one check is compared only on frames tagged with it', () => {
  const branch = PARITY.find(([, n]) => n === 'branch')[4];
  assert.equal(applies(branch, { prototype: 'task-chat', checks: [] }), false);
  assert.equal(applies(branch, { prototype: 'task-chat', checks: ['branch'] }), true);
});

test('the wizard pixel diff skips the board behind it and keeps the wizard itself, cropped to its sheet', () => {
  assert.equal(pixelRule('wizard-2', 'main')?.skip, true);
  assert.equal(pixelRule('wizard-2', 'rail')?.skip, true);
  assert.equal(pixelRule('wizard-2', 'overlay')?.skip, undefined);
  assert.equal(pixelRule('wizard-2', 'overlay')?.cropTo, 'sheet');
  assert.ok(PARITY.some(([r, n]) => r === 'overlay' && n === 'sheet'));
  assert.equal(pixelRule('task-chat', 'main'), null);
  assert.equal(pixelRule('settings-models', 'overlay')?.cropTo, 'sheet');
  assert.equal(pixelRule('settings-models', 'main'), null);
});

// Two synthetic 1360x860 frames: the same grey page, and a dialog at the prototype sheet's box (210,60 940x645) that
// differs only in a 100x50 patch inside it, while the page outside the dialog differs everywhere. Cropped to the dialog's
// box in both frames, the diff has the dialog's size and counts only the patch.
test('the overlay crop takes the same rectangle from both frames and counts only the dialog', () => {
  const W = 1360, H = 860, box = { x: 210, y: 60, w: 940, h: 645 };
  const frame = (page, patch) => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inDialog = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
      const inPatch = x >= 300 && x < 400 && y >= 200 && y < 250;
      const v = inDialog ? (inPatch ? patch : 240) : page;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
    return d;
  };
  const app = cropRGBA(frame(20, 0), W, box), proto = cropRGBA(frame(200, 240), W, box);
  assert.deepEqual([app.w, app.h, proto.w, proto.h], [940, 645, 940, 645]);
  const d = diffRGBA(app, proto);
  assert.equal(d.differ, 100 * 50);
  assert.equal(d.heat.length, 940 * 645 * 4);
  assert.throws(() => diffRGBA(app, cropRGBA(frame(200, 240), W, { x: 0, y: 0, w: 1360, h: 860 })), /crop sizes differ/);
});


// Native d7a56f5: every prototype overlay is rooted at the full-window scrim (1360x860) and the app's at the dialog, so an
// uncropped overlay diff compared unlike rectangles (settings heatmap 105, 64 to 66 percent). Every overlay is cropped to
// its dialog: .sheet, or .palette for the command menu.
test('every overlay pixel diff is cropped to the dialog, the palette included', () => {
  for (const s of ['settings-pi', 'newtask', 'palette', 'who-decides', 'wizard-2']) assert.equal(pixelRule(s, 'overlay')?.cropTo, 'sheet', s);
  const sheetRow = PARITY.find(([r, n]) => r === 'overlay' && n === 'sheet');
  const proto = [
    { path: '#overlay > div.scrim', tag: 'div', box: { x: 0, y: 0, w: 1360, h: 860 } },
    { path: '#overlay > div.scrim > div.palette', tag: 'div', box: { x: 370, y: 103.2, w: 620, h: 466.8 } },
  ];
  assert.equal(find(proto, sheetRow[2], 'proto'), proto[1]);
  const sheet = [proto[0], { path: '#overlay > div.scrim > div.sheet', tag: 'div', box: {} }, { path: '#overlay > div.scrim > div.sheet > div.sheet-h', tag: 'div', box: {} }];
  assert.equal(find(sheet, sheetRow[2], 'proto'), sheet[1]);
});

test('the status branch row matches only the lane branch the engine mints, never a task/ name', () => {
  const row = PARITY.find(([r, n]) => r === 'status' && n === 'branch');
  const lane = { tag: 'button', label: 'Branch tiller/lane-ff983cc8-55a1-4769-b488-3c38b7b60d3e', box: {} };
  assert.equal(find([lane], row[3], 'app'), lane);
  assert.equal(find([{ tag: 'button', label: 'Branch task/fix-session-restore', box: {} }], row[3], 'app'), null);
});

// Native 328ece4 (Manager, 7 Dec): the Settings sheet follows its section's content under the prototype's own rules, so
// its height on Models and Pi is accepted on those screens only; a row's other measures, and other screens, still compare.
test('a row can accept one measure on named screens only (byScreen), and keeps it everywhere else', async () => {
  const { optsFor } = await import('./parity.mjs');
  const row = PARITY.find(([r, n]) => r === 'overlay' && n === 'sheet');
  const p = { path: '#overlay > div.scrim > div.sheet', tag: 'div', box: { x: 250, y: 103.2, w: 860, h: 531.5 }, style: {} };
  const a = { tag: 'div', role: 'dialog', box: { x: 250, y: 103.2, w: 860, h: 519 }, style: {} };
  assert.deepEqual(compare(p, a, (el) => el.style, optsFor(row[4], 'settings-models')), []);
  assert.deepEqual(compare(p, a, (el) => el.style, optsFor(row[4], 'settings-look')), ['h 519 vs 531.5']);
  assert.deepEqual(compare(p, { ...a, box: { ...a.box, x: 260 } }, (el) => el.style, optsFor(row[4], 'settings-models')), ['x 260 vs 250']);
});

test('a frame with no task open (the chats home, tagged no-task) skips the task-view rows and keeps the sidebar ones', () => {
  const row = (name) => PARITY.find(([, n]) => n === name)[4];
  for (const name of ['task title', 'Conversation tab', 'Changes tab', 'composer']) {
    assert.equal(applies(row(name), { prototype: 'task-chat', checks: ['no-task'] }), false, name);
    assert.equal(applies(row(name), { prototype: 'task-chat', checks: [] }), true, name);
  }
  assert.equal(applies(row('grouping'), { prototype: 'task-chat', checks: ['no-task'] }), true);
});

test('a backlog task has no composer by design (Manager, 7 Dec), so only the composer row is skipped on it', () => {
  const row = (name) => PARITY.find(([, n]) => n === name)[4];
  assert.equal(applies(row('composer'), { prototype: 'task-chat', checks: ['backlog'] }), false);
  assert.equal(applies(row('task title'), { prototype: 'task-chat', checks: ['backlog'] }), true);
  assert.equal(applies(row('Conversation tab'), { prototype: 'task-chat', checks: ['backlog'] }), true);
});

// Parity decision (Manager, 7 Dec): the status branch's x follows from the leading label, which differs by design (the
// prototype's "Prototype · sample data" against Tiller's "Demo data" badge), so the gap after that label is compared
// instead. Boxes from tour b2626f7, frame 144 against prototype task-chat: both gaps are 16 px.
test('the status branch compares the gap after the leading label, not its absolute x', async () => {
  const { gapOpts } = await import('./parity.mjs');
  const row = PARITY.find(([r, n]) => r === 'status' && n === 'branch');
  const pItems = [
    { tag: 'footer', box: { x: 0, y: 834, w: 1360, h: 26 }, style: {} },
    { tag: 'span', path: '#status > span:nth(0)', text: 'Prototype · sample data, nothing runs', box: { x: 12, y: 838.6, w: 204.5, h: 17.8 }, style: {} },
    { tag: 'button', path: '#status > button:nth(0)', text: 'task/restore', box: { x: 232.5, y: 838.6, w: 83.2, h: 17.8 }, style: {} },
  ];
  const badge = { tag: 'div', cls: 'm_347db0ec mantine-Badge-root', box: { x: 12, y: 839.5, w: 73.8, h: 16 }, style: {} };
  const branch = { tag: 'button', cls: 'mantine-focus-auto Zli-oq_stat', label: 'Branch tiller/lane-d4c97d04-591d-430b-993a-87909e6a56d8', box: { x: 101.8, y: 839, w: 319.1, h: 17 }, style: {} };
  const aItems = [{ tag: 'footer', box: { x: 0, y: 834, w: 1360, h: 26 }, style: {} }, badge, branch];
  const p = find(pItems, row[2], 'proto'), a = find(aItems, row[3], 'app');
  assert.deepEqual(compare(p, a, (el) => el.style, gapOpts(row[4], pItems, aItems, p, a)), []);
  // A branch that drifts from its label still flags, by the gap.
  const far = { ...branch, box: { ...branch.box, x: 115.8 } };
  assert.deepEqual(compare(p, far, (el) => el.style, gapOpts(row[4], pItems, [aItems[0], badge, far], p, far)), ['gap after the leading label 30 vs 16']);
  // With no leading label to measure from, the absolute x is compared as before.
  assert.deepEqual(compare(p, a, (el) => el.style, gapOpts(row[4], pItems, [aItems[0], branch], p, a)), ['x 101.8 vs 232.5']);
});

// Parity decision (Manager, 7 Dec): on New task (092) and Settings · Pi (106) the main and rail regions are the page
// behind the sheet, as on the wizard, so their pixels are not diffed; the sheet's own diff stays.
test('New task and Settings · Pi skip the page behind the sheet and keep the sheet diff; other screens keep theirs', () => {
  for (const screen of ['newtask', 'settings-pi']) {
    assert.equal(pixelRule(screen, 'main')?.skip, true, screen);
    assert.equal(pixelRule(screen, 'rail')?.skip, true, screen);
    assert.equal(pixelRule(screen, 'overlay')?.cropTo, 'sheet', screen);
    assert.ok(pixelRule(screen, 'main')?.reason, screen);
  }
  assert.match(pixelRule('newtask', 'main').reason, /plan 3\.10/);
  for (const screen of ['settings-models', 'settings-look', 'task-chat']) assert.equal(pixelRule(screen, 'main'), null, screen);
});

// Frame 130 triage (Manager, 7 Dec, option a): the lane-review frame's main pixels are not diffed; the reason and the
// measured split are in parity.mjs. Frames 126 and 128 share the lane-panel key and keep their whole-region diff, and
// every element row still compares on all three.
test('only the lane-review frame skips main pixels; the other lane frames and the element rows keep comparing', () => {
  const rule = pixelRule('lane-panel', 'main', '130-1360-lane-review');
  assert.equal(rule?.skip, true);
  assert.match(rule.reason, /18\.5%.*20\.2%/);
  assert.equal(pixelRule('lane-panel', 'main', '126-1360-lane-docs'), null);
  assert.equal(pixelRule('lane-panel', 'main', '128-1360-lane-helpers'), null);
  assert.equal(pixelRule('lane-panel', 'rail', '130-1360-lane-review'), null);
  assert.equal(pixelRule('board', 'main', '124-1360-board'), null);
  for (const [r, n, , , o] of PARITY.filter(([r]) => r === 'main')) assert.equal(applies(o, { prototype: 'lane-panel', id: '130-1360-lane-review' }), true, n);
});
