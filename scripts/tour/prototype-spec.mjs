#!/usr/bin/env node
// The prototype is the measured spec (Manager, 7 Dec). This renders the approved prototype.html headless at 1360x860 in
// light and dark, drives it into each of its screens through its own ?shot= switches, and dumps the computed geometry and
// style of every visible element in each region, plus a PNG of each screen. The JSON it writes is the spec the tour's
// parity check measures the app against; nobody's notes are.
//
// usage: node scripts/tour/prototype-spec.mjs <prototype.html> <out-dir>
//   writes <out-dir>/prototype-geometry.json and <out-dir>/frames/<screen>-<theme>.png
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { launch } from './cdp.mjs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [protoArg, outArg] = process.argv.slice(2);
if (!protoArg || !outArg) { console.error('usage: prototype-spec.mjs <prototype.html> <out-dir>'); process.exit(2); }
const proto = resolve(protoArg);
const out = resolve(outArg);
if (!existsSync(proto)) { console.error(`no prototype at ${proto}`); process.exit(2); }
mkdirSync(join(out, 'frames'), { recursive: true });

// Each screen the prototype can show, by its own switches. `query` is appended to ?fast=…&theme=….
const SCREENS = [
  ['task-chat', ''],
  ['task-needs', 'shot=cal'],
  ['task-changes', 'shot=review'],
  ['task-code', 'shot=code'],
  ...['files', 'search', 'changes', 'comments', 'history', 'term', 'context', 'usage', 'preview'].map((p) => [`panel-${p}`, `shot=cal&panel=${p}`]),
  ['palette', 'shot=palette&pq=re'],
  ['newtask', 'shot=newtask'],
  ...['models', 'perm', 'pi', 'mcp', 'acct', 'look', 'keys'].map((s) => [`settings-${s}`, `shot=settings&sec=${s}`]),
  ['board', 'shot=board'],
  ...[0, 1, 2, 3, 4].map((n) => [`wizard-${n}`, `shot=team&step=${n}`]),
  ['team-edit', 'shot=teamedit'],
  ['lane-panel', 'shot=lane&ln=0'],
  ['who-decides', 'shot=auth'],
];
const THEMES = ['light', 'dark'];

const { page, evaluate: eval_, close } = await launch();

// Runs in the page: every visible element under each region, with its box and the computed styles that make the look.
const DUMP = `(() => {
  const REGIONS = { titlebar: '#titlebar', sidebar: '#side', main: '#main', rail: '#right', status: '#status', overlay: '#overlay', toasts: '#toasts' };
  const PROPS = ['display','padding-top','padding-right','padding-bottom','padding-left','gap','row-gap','column-gap',
    'font-family','font-size','font-weight','line-height','letter-spacing','text-transform','color','background-color',
    'border-top-width','border-right-width','border-bottom-width','border-left-width','border-top-color','border-top-style',
    'border-top-left-radius','box-shadow','opacity','text-align','white-space','text-overflow'];
  const path = (el, root) => { const parts = []; for (let n = el; n && n !== root.parentElement; n = n.parentElement) {
    let s = n.id ? '#' + n.id : n.tagName.toLowerCase() + [...n.classList].map((c) => '.' + c).join('');
    if (!n.id && n.parentElement) { const same = [...n.parentElement.children].filter((c) => c.tagName === n.tagName && c.className === n.className); if (same.length > 1) s += ':nth(' + same.indexOf(n) + ')'; }
    parts.unshift(s); if (n.id) break; } return parts.join(' > '); };
  const own = (el) => [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join('').replace(/\\s+/g, ' ').trim();
  const textW = (el) => { let w = 0, any = false; for (const c of el.childNodes) { if (c.nodeType !== 3 || !c.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(c); w += rg.getBoundingClientRect().width; any = true; } return any ? Math.round(w * 100) / 100 : undefined; };
  const out = {};
  for (const [name, sel] of Object.entries(REGIONS)) {
    const root = document.querySelector(sel); if (!root) continue;
    const items = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
      const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      const style = {}; for (const p of PROPS) style[p] = cs.getPropertyValue(p);
      items.push({ path: path(el, root), tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || undefined,
        label: el.getAttribute('aria-label') || el.dataset.tip || undefined, text: own(el).slice(0, 80) || undefined, textW: own(el) ? textW(el) : undefined,
        box: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
        style });
    }
    if (items.length) out[name] = items;
  }
  return out;
})()`;

// Provenance without a clock or a local path: the prototype file's own checksum, so the spec is reproducible byte for byte.
const spec = { source: { file: 'prototype.html', sha256: createHash('sha256').update(readFileSync(proto)).digest('hex') }, viewport: { width: 1360, height: 860 }, screens: {} };
let failures = 0;
try {
  for (const theme of THEMES) {
    for (const [name, query] of SCREENS) {
      const url = `${pathToFileURL(proto).href}?fast=0.02&theme=${theme}${query ? '&' + query : ''}`;
      await page('Page.navigate', { url });
      // The prototype animates its first task and opens shot screens after `at` ms (200 by default); wait well past both.
      await new Promise((r) => setTimeout(r, 2500));
      // A toast or a running animation may still be fading; fix the time-dependent parts by waiting for two equal reads.
      // Pulses and spinners would make two measurements of one screen differ; stop every animation before reading.
      await eval_(`(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.appendChild(s); return true; })()`);
      let regions = await eval_(DUMP);
      for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 400)); const again = await eval_(DUMP); if (JSON.stringify(again) === JSON.stringify(regions)) break; regions = again; }
      const shot = await page('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1360, height: 860, scale: 1 } });
      const file = join(out, 'frames', `${name}-${theme}.png`);
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
      const count = Object.values(regions || {}).reduce((n, list) => n + list.length, 0);
      if (!count) { failures++; console.error(`prototype-spec: ${name} ${theme}: nothing measured`); }
      (spec.screens[name] ??= { query, themes: {} }).themes[theme] = { frame: `frames/${name}-${theme}.png`, regions };
      console.error(`prototype-spec: ${name} ${theme}: ${count} elements`);
    }
  }
} finally { writeFileSync(join(out, 'prototype-geometry.json'), compact(spec)); await close(); }

// Most elements share one of a few hundred computed styles: store each style once and point at it, one element per line.
function compact(full) {
  const styles = []; const index = new Map();
  const ref = (style) => { const k = JSON.stringify(style); if (!index.has(k)) { index.set(k, styles.length); styles.push(style); } return index.get(k); };
  for (const screen of Object.values(full.screens)) for (const t of Object.values(screen.themes))
    for (const list of Object.values(t.regions)) for (const el of list) { el.s = ref(el.style); delete el.style; }
  const lines = JSON.stringify({ ...full, styles }, null, 0)
    .replace(/(\{"path":)/g, '\n$1');
  return lines + '\n';
}
console.error(`prototype-spec: wrote ${join(out, 'prototype-geometry.json')}`);
process.exit(failures ? 1 : 0);
