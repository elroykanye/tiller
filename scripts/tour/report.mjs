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
import { PARITY, applies, find, compare, pixelRule, cropRGBA, diffRGBA, optsFor, gapOpts } from './parity.mjs';

const [specPath, protoFrames, ...runs] = process.argv.slice(2);
if (!specPath || !protoFrames || !runs.length) { console.error('usage: report.mjs <spec.json> <prototype-frames-dir> <tour-run-dir> [<tour-run-dir> ...]'); process.exit(2); }
const out = resolve(dirname(resolve(runs[0])));
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const styleOf = (el) => el.style || spec.styles[el.s];

const SEVERITY = ['[pane]', '[expect]', '[console]', '[click]', '[tooltip]', '[geometry]', '[text]', '[parity]'];
const severity = (f) => { const i = SEVERITY.findIndex((s) => f.startsWith(s)); return i < 0 ? SEVERITY.length : i; };
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

// Frames go to the page as data URLs: an about:blank page may not read file:// images, and data URLs never taint a canvas.
const dataUrl = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
const browser = await launch({ width: 1600, height: 1000 });
// Pixel work in the page: load two PNGs, diff a region, write a heat map; and tile frames into a contact sheet.
await browser.evaluate(`window.load = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('cannot load ' + src)); i.src = src; }); true`);
// The region diff: both frames are drawn whole, each box is cut out with cropRGBA and the two crops are compared with
// diffRGBA (parity.mjs, tested on synthetic frames). When the two boxes differ in size the larger size is cut from both
// frames at each box's own origin (past a frame's edge is magenta, which always differs); a crop rule passes one box for
// both frames, so the two crops are the same rectangle.
const diffRegion = async (appPng, protoPng, appBox, protoBox) => browser.evaluate(`(async () => {
  ${cropRGBA.toString()}
  ${diffRGBA.toString()}
  const [a, p] = await Promise.all([load(${JSON.stringify(dataUrl(appPng))}), load(${JSON.stringify(dataUrl(protoPng))})]);
  const A = ${JSON.stringify(appBox)}, P = ${JSON.stringify(protoBox)};
  const w = Math.round(Math.max(A.w, P.w)), h = Math.round(Math.max(A.h, P.h));
  const whole = (img) => { const c = document.createElement('canvas'); c.width = Math.max(img.naturalWidth, Math.round(A.x + w), Math.round(P.x + w)); c.height = Math.max(img.naturalHeight, Math.round(A.y + h), Math.round(P.y + h));
    const x = c.getContext('2d'); x.fillStyle = '#ff00ff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
  const fa = whole(a), fp = whole(p);
  const ca = cropRGBA(fa.data, fa.width, { x: A.x, y: A.y, w, h }), cp = cropRGBA(fp.data, fp.width, { x: P.x, y: P.y, w, h });
  const d = diffRGBA(ca, cp);
  const heat = document.createElement('canvas'); heat.width = d.w; heat.height = d.h;
  heat.getContext('2d').putImageData(new ImageData(d.heat, d.w, d.h), 0, 0);
  return { percent: d.percent, w: d.w, h: d.h, png: heat.toDataURL('image/png').split(',')[1] };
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
      else for (const [r, name, pm, am, opts] of PARITY.filter(([r, , , , o]) => r === region && applies(o, g))) {
        const p = find(pItems, pm, 'proto'), a = find(aItems, am, 'app');
        if (!p) continue;
        if (!a) { flags.push(`[parity] ${name}: missing in the app`); continue; }
        const diffs = compare(p, a, styleOf, gapOpts(optsFor(opts, g.prototype), pItems, aItems, p, a));
        if (diffs.length) flags.push(`[parity] ${name}: ${diffs.join(', ')}`);
      }
      let pixels = null, heat = null;
      const appFrame = join(dir, 'frames', `${g.id}.png`), protoFrame = join(protoFrames, `${g.prototype}-${g.theme}.png`);
      const rule = pixelRule(g.prototype, region, g.id);
      // A crop rule diffs one rectangle, the prototype element's own box, in both frames (see PIXEL_RULES).
      const cropEntry = rule?.cropTo ? PARITY.find(([r, n]) => r === region && n === rule.cropTo) : null;
      const cropBox = cropEntry && pItems ? find(pItems, cropEntry[2], 'proto')?.box ?? null : null;
      if (!rule?.skip && pItems && aItems && existsSync(appFrame) && existsSync(protoFrame)) {
        const d = await diffRegion(appFrame, protoFrame, cropBox ?? aItems[0].box, cropBox ?? pItems[0].box);
        pixels = d.percent;
        heat = join(out, 'parity', `${g.id}-${region}.png`);
        writeFileSync(heat, Buffer.from(d.png, 'base64'));
        // The app shows the fixture's own tasks and team where the prototype shows its sample ones, so a region's pixels
        // always differ by a few to about 15 percent (tour b58e7fe: sidebar 11.6-13.6, status 7.5-14.8). The element rows
        // above carry layout parity; a whole-region difference is a flag only past 20 percent, where the layout itself
        // differs (rail 98, overlay 67-96 in that run). The figure and its heatmap stay in the table (triage, 7 Dec).
        if (pixels > 20) flags.push(`[parity] ${region}${cropBox ? ` (${rule.cropTo} box)` : ''}: ${pixels}% of pixels differ from the prototype`);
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
// One defect repeats on every step that shows it; the headline counts each distinct flag once (a parity flag per screen).
const distinct = new Set([...rows.flatMap((r) => r.flags), ...parityRows.flatMap((p) => p.flags.map((f) => `${p.screen}|${f}`))]).size;
md.push(`Distinct open flags: **${distinct}**, seen ${open} times.`, '');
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
console.error(`report: ${join(out, 'REPORT.md')}, ${distinct} distinct open flag(s), seen ${open} times`);
process.exit(open ? 1 : 0);
