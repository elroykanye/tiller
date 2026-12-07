#!/usr/bin/env node
// Turns one tour run into tour/REPORT.md: a row per step (step, video time, app frame, matching prototype frame, flags),
// the prototype parity per region (geometry against spec/prototype-geometry.json, and a pixel diff with a heat map), and a
// contact sheet per theme. Exits 1 when any flag is open, so the tour gates.
//
// usage: node scripts/tour/report.mjs <spec.json> <prototype-frames-dir> <tour>/run-light [<tour>/run-dark]
//   each run dir holds steps.jsonl, frames/ and video-start (epoch ms) from one theme's run; the report goes to <tour>.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, relative, resolve, dirname, basename } from 'node:path';
import { launch } from './cdp.mjs';

const [specPath, protoFrames, ...runs] = process.argv.slice(2);
if (!specPath || !protoFrames || !runs.length) { console.error('usage: report.mjs <spec.json> <prototype-frames-dir> <tour-run-dir> [<tour-run-dir> ...]'); process.exit(2); }
const out = resolve(dirname(resolve(runs[0])));
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const styleOf = (el) => el.style || spec.styles[el.s];

// Elements matched between the prototype and the app, region by region. A matcher picks the first element of the region
// whose fields match: text/label/tag are exact strings or /regexes/, path (prototype) and cls (app) are substrings.
const PARITY = [
  ['titlebar', 'title bar', { root: true }, { root: true }],
  ['titlebar', 'app name', { text: 'Tiller' }, { text: 'Tiller' }],
  ['titlebar', 'search', { text: /^Search files/ }, { label: /Search|Command menu/ }],
  ['titlebar', 'Board', { text: 'Board' }, { text: /^Board/ }],
  ['sidebar', 'task list', { root: true }, { root: true }],
  ['sidebar', 'New task', { text: 'New task', tag: 'button' }, { text: /^New task/ }],
  ['sidebar', 'grouping', { text: 'Status' }, { text: 'Status' }],
  ['sidebar', 'footer', { text: /running · \d+ tasks/ }, { label: 'Task totals' }],
  ['main', 'main pane', { root: true }, { root: true }],
  ['main', 'task title', { tag: /^h[12]$/ }, { tag: /^h[12]$/ }],
  ['main', 'Conversation tab', { text: 'Conversation' }, { text: 'Conversation' }],
  ['main', 'Changes tab', { text: 'Changes' }, { text: /^Changes/ }],
  ['main', 'composer', { tag: 'textarea' }, { tag: 'textarea' }],
  ['rail', 'side panel', { root: true }, { root: true }],
  ['rail', 'rail strip', { path: '.strip' }, { cls: 'strip' }],
  ['rail', 'panel heading', { path: '.panel-h > span' }, { tag: /^h[1-6]$/ }],
  ['rail', 'Files button', { label: 'Files' }, { label: 'Files' }],
  ['rail', 'Context button', { label: 'Context' }, { label: 'Context' }],
  ['status', 'status bar', { root: true }, { root: true }],
  ['status', 'branch', { text: /^task\// }, { label: /^Branch / }],
  ['status', 'running', { text: /\d+ running/ }, { text: /\d+ running/ }],
  ['overlay', 'sheet', { path: '.sheet', tag: 'div' }, { role: 'dialog' }],
  ['overlay', 'sheet title', { tag: /^h[1-3]$/ }, { tag: /^h[1-3]$/ }],
];
const matches = (v, m) => (m instanceof RegExp ? m.test(v ?? '') : v === m);
const find = (items, m, side) => {
  if (!items || !items.length) return null;
  if (m.root) return items[0];
  return items.find((el) => Object.entries(m).every(([k, v]) => {
    if (k === 'path') return side === 'proto' && (el.path || '').includes(v);
    if (k === 'cls') return side === 'app' && (el.cls || '').includes(v);
    return matches(el[k], v);
  })) || null;
};
const family = (f) => (f || '').split(',')[0].replace(/["']/g, '').trim();
const compare = (p, a) => {
  const out = [];
  const pb = p.box, ab = a.box;
  for (const k of ['x', 'y', 'h']) if (Math.abs(pb[k] - ab[k]) > 2) out.push(`${k} ${ab[k]} vs ${pb[k]}`);
  if (!p.text && Math.abs(pb.w - ab.w) > 2) out.push(`w ${ab.w} vs ${pb.w}`);
  const ps = styleOf(p), as = styleOf(a);
  if (family(ps['font-family']) !== family(as['font-family'])) out.push(`font ${family(as['font-family'])} vs ${family(ps['font-family'])}`);
  for (const k of ['font-size', 'font-weight', 'line-height', 'color', 'background-color', 'border-top-left-radius', 'padding-left', 'padding-top'])
    if ((ps[k] || '') !== (as[k] || '')) out.push(`${k} ${as[k]} vs ${ps[k]}`);
  return out;
};

const SEVERITY = ['[pane]', '[expect]', '[console]', '[click]', '[tooltip]', '[geometry]', '[text]', '[parity]'];
const severity = (f) => { const i = SEVERITY.findIndex((s) => f.startsWith(s)); return i < 0 ? SEVERITY.length : i; };
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

// Frames go to the page as data URLs: an about:blank page may not read file:// images, and data URLs never taint a canvas.
const dataUrl = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
const browser = await launch({ width: 1600, height: 1000 });
// Pixel work in the page: load two PNGs, diff a region, write a heat map; and tile frames into a contact sheet.
await browser.evaluate(`window.load = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('cannot load ' + src)); i.src = src; }); true`);
const diffRegion = async (appPng, protoPng, appBox, protoBox) => browser.evaluate(`(async () => {
  const [a, p] = await Promise.all([load(${JSON.stringify(dataUrl(appPng))}), load(${JSON.stringify(dataUrl(protoPng))})]);
  const A = ${JSON.stringify(appBox)}, P = ${JSON.stringify(protoBox)};
  const w = Math.round(Math.max(A.w, P.w)), h = Math.round(Math.max(A.h, P.h));
  const grab = (img, b) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#ff00ff'; x.fillRect(0, 0, w, h);
    x.drawImage(img, Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h), 0, 0, Math.round(b.w), Math.round(b.h)); return x.getImageData(0, 0, w, h); };
  const da = grab(a, A), dp = grab(p, P);
  const heat = document.createElement('canvas'); heat.width = w; heat.height = h; const hx = heat.getContext('2d'); const out = hx.createImageData(w, h);
  let differ = 0;
  for (let i = 0; i < da.data.length; i += 4) {
    const d = Math.max(Math.abs(da.data[i] - dp.data[i]), Math.abs(da.data[i + 1] - dp.data[i + 1]), Math.abs(da.data[i + 2] - dp.data[i + 2]));
    const g = (dp.data[i] + dp.data[i + 1] + dp.data[i + 2]) / 3;
    if (d > 24) { differ++; out.data[i] = 255; out.data[i + 1] = Math.max(0, 200 - d); out.data[i + 2] = 0; }
    else { out.data[i] = out.data[i + 1] = out.data[i + 2] = 180 + g / 6; }
    out.data[i + 3] = 255;
  }
  hx.putImageData(out, 0, 0);
  return { percent: Math.round(1000 * differ / (w * h)) / 10, png: heat.toDataURL('image/png').split(',')[1] };
})()`);
const contactSheet = async (frames, title) => browser.evaluate(`(async () => {
  const frames = ${JSON.stringify(frames.map(([f, cap]) => [dataUrl(f), cap]))};
  const cols = 5, tw = 320, th = Math.round(320 * 860 / 1360), cap = 18, pad = 6;
  const rows = Math.ceil(frames.length / cols);
  const c = document.createElement('canvas'); c.width = cols * (tw + pad) + pad; c.height = rows * (th + cap + pad) + pad + 28;
  const x = c.getContext('2d'); x.fillStyle = '#222'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#fff'; x.font = '16px sans-serif'; x.fillText(${JSON.stringify(title)}, pad, 20);
  for (let n = 0; n < frames.length; n++) {
    const [src, label] = frames[n]; const i = await load(src).catch(() => null);
    const px = pad + (n % cols) * (tw + pad), py = 28 + pad + Math.floor(n / cols) * (th + cap + pad);
    if (i) x.drawImage(i, px, py, tw, th * Math.min(1, i.height / i.width * 1360 / 860) );
    x.fillStyle = '#ddd'; x.font = '11px monospace'; x.fillText(label.slice(0, 46), px, py + th + 13);
  }
  return c.toDataURL('image/png').split(',')[1];
})()`);

const rows = [];
const parityRows = [];
const regionCounts = {};
let open = 0;
mkdirSync(join(out, 'parity'), { recursive: true });
for (const run of runs) {
  const dir = resolve(run);
  const lines = existsSync(join(dir, 'steps.jsonl')) ? readFileSync(join(dir, 'steps.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const videoStart = existsSync(join(dir, 'video-start')) ? Number(readFileSync(join(dir, 'video-start'), 'utf8').trim()) : null;
  const theme = basename(dir).replace(/^run-/, '');
  const tooltips = new Map(lines.filter((l) => l.kind === 'tooltip').map((l) => [l.id, l.windows]));
  const end = lines.find((l) => l.kind === 'end');
  const steps = lines.filter((l) => l.kind === 'step');
  if (!steps.length) { rows.push({ theme, id: '(none)', name: 'the tour recorded no step', flags: ['[expect] no steps recorded'] }); open++; }
  if (!end || end.result !== 'PASS') { rows.push({ theme, id: 'end', name: 'tour end', flags: [`[expect] the tour did not finish: ${end ? end.result : 'no end line'}`] }); open++; }
  for (const s of steps) {
    const flags = [...s.flags];
    if (tooltips.has(s.id)) flags.push(`[tooltip] ${tooltips.get(s.id)} native tooltip window(s) over the page`);
    const frame = join(dir, 'frames', `${s.id}.png`);
    const proto = s.prototype && s.width >= 1300 ? join(protoFrames, `${s.prototype}-${s.theme || theme}.png`) : null;
    rows.push({ theme, ...s, flags, frame: existsSync(frame) ? frame : null, proto: proto && existsSync(proto) ? proto : null,
      time: videoStart ? mmss(s.at - videoStart) : null });
    open += flags.length;
  }
  // Parity: every GEOM against the spec's screen in the same theme.
  for (const g of lines.filter((l) => l.kind === 'geom')) {
    const screen = spec.screens[g.prototype];
    const protoRegions = screen?.themes[g.theme]?.regions;
    if (!protoRegions) continue;
    for (const region of new Set(PARITY.map(([r]) => r))) {
      const pItems = protoRegions[region], aItems = g.regions[region];
      if (!pItems && !aItems) continue;
      const flags = [];
      if (!aItems) flags.push(`[parity] ${region}: missing in the app`);
      else if (!pItems) flags.push(`[parity] ${region}: the app shows a region the prototype screen does not`);
      else for (const [r, name, pm, am] of PARITY.filter(([r]) => r === region)) {
        const p = find(pItems, pm, 'proto'), a = find(aItems, am, 'app');
        if (!p) continue;
        if (!a) { flags.push(`[parity] ${name}: missing in the app`); continue; }
        const diffs = compare(p, a);
        if (diffs.length) flags.push(`[parity] ${name}: ${diffs.join(', ')}`);
      }
      let pixels = null, heat = null;
      const appFrame = join(dir, 'frames', `${g.id}.png`), protoFrame = join(protoFrames, `${g.prototype}-${g.theme}.png`);
      if (pItems && aItems && existsSync(appFrame) && existsSync(protoFrame)) {
        const d = await diffRegion(appFrame, protoFrame, aItems[0].box, pItems[0].box);
        pixels = d.percent;
        heat = join(out, 'parity', `${g.id}-${region}.png`);
        writeFileSync(heat, Buffer.from(d.png, 'base64'));
        if (pixels > 5) flags.push(`[parity] ${region}: ${pixels}% of pixels differ from the prototype`);
      }
      regionCounts[region] = (regionCounts[region] || 0) + flags.length;
      open += flags.length;
      parityRows.push({ id: g.id, screen: g.prototype, theme: g.theme, region, flags, pixels, heat, appFrame, protoFrame });
    }
  }
  // A contact sheet per theme run.
  const shots = steps.map((s) => [join(dir, 'frames', `${s.id}.png`), s.id]).filter(([f]) => existsSync(f));
  for (let page = 0; page * 60 < shots.length; page++) {
    const png = await contactSheet(shots.slice(page * 60, page * 60 + 60), `Tour ${theme}, frames ${page * 60 + 1}-${Math.min(shots.length, page * 60 + 60)} of ${shots.length}`);
    writeFileSync(join(out, `contact-${theme}-${page + 1}.png`), Buffer.from(png, 'base64'));
  }
}
await browser.close();

const rel = (f) => (f ? relative(out, f) : '');
const link = (f, text) => (f ? `[${text}](${rel(f)})` : '');
const byCategory = {};
for (const r of rows) for (const f of r.flags) { const c = f.match(/^\[[a-z]+\]/)?.[0] || '[other]'; byCategory[c] = (byCategory[c] || 0) + 1; }
for (const p of parityRows) byCategory['[parity]'] = (byCategory['[parity]'] || 0) + p.flags.length;
const md = [];
md.push('# Tiller native tour report', '');
const geomCount = parityRows.length ? new Set(parityRows.map((p) => `${p.id}:${p.theme}`)).size : 0;
const stepFlags = rows.reduce((n, r) => n + r.flags.length, 0);
md.push(`Open flags: **${open}** = ${stepFlags} from the step checks + ${open - stepFlags} from prototype parity. Steps: ${rows.filter((r) => r.id !== 'end').length}. Runs: ${runs.map((r) => basename(r)).join(', ')}.`, '');
md.push(`Each steps.jsonl holds one "step" line per step, one "geom" line per step tagged with a prototype screen at full width (${geomCount} here, the element geometry the parity table is built from), "tooltip" lines when a native tooltip window was open, and one "end" line.`, '');
md.push('Every figure below was measured by this run from the DOM of the real desktop window (steps) or from the frames it saved (pixel parity). The prototype numbers come from spec/prototype-geometry.json.', '');
md.push('## Flags by kind', '', '| Kind | Flags |', '|---|---|');
for (const c of Object.keys(byCategory).sort((a, b) => severity(a) - severity(b))) md.push(`| ${c} | ${byCategory[c]} |`);
md.push('', '## Prototype parity by region', '', '| Region | Flags |', '|---|---|');
for (const [r, n] of Object.entries(regionCounts)) md.push(`| ${r} | ${n} |`);
md.push('', '## Steps', '', '| Step | Video | Frame | Prototype | Flags |', '|---|---|---|---|---|');
for (const r of rows) {
  const flags = [...r.flags].sort((a, b) => severity(a) - severity(b));
  md.push(`| ${esc(r.id)} (${r.theme}) | ${r.time ? `${link(join(out, `tour-${r.theme}.mp4`), r.time)}` : ''} | ${link(r.frame, 'frame')} | ${link(r.proto, 'prototype')} | ${flags.length ? esc(flags.join('<br>')) : 'none'} |`);
}
md.push('', '## Parity, side by side', '', '| Screen | Theme | Region | Prototype | App | Heat map | Pixels differing | Flags |', '|---|---|---|---|---|---|---|---|');
for (const p of parityRows) md.push(`| ${p.screen} | ${p.theme} | ${p.region} | ${link(p.protoFrame, 'prototype')} | ${link(p.appFrame, 'app')} | ${link(p.heat, 'heat')} | ${p.pixels ?? 'not measured'}${p.pixels != null ? '%' : ''} | ${p.flags.length ? esc(p.flags.join('<br>')) : 'none'} |`);
writeFileSync(join(out, 'REPORT.md'), md.join('\n') + '\n');
console.error(`report: ${join(out, 'REPORT.md')}, ${open} open flag(s)`);
process.exit(open ? 1 : 0);
