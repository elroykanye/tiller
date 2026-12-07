// node --test scripts/tour/parity.test.mjs
// The parity matcher must compare like with like: a text matcher that lands on a label inside a control (Mantine puts a
// button's text in an inner span) compares the control, the same element the prototype's own text sits in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARITY, applies, compare, find, pixelRule } from './parity.mjs';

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

test('the wizard screens skip the task-view rows, with the board behind them by design, and every other screen keeps them', () => {
  const row = (name) => PARITY.find(([, n]) => n === name)[4];
  for (const name of ['main pane', 'Conversation tab', 'Changes tab', 'composer', 'side panel', 'panel heading']) {
    assert.equal(applies(row(name), { prototype: 'wizard-0' }), false, name);
    assert.equal(applies(row(name), { prototype: 'task-chat' }), true, name);
  }
  assert.equal(applies(row('task title'), { prototype: 'wizard-0' }), true);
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
  assert.equal(pixelRule('settings-models', 'overlay'), null);
});

