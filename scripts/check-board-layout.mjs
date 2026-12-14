#!/usr/bin/env node
// Board header layout in a real browser (web/layout-check): in the whole app frame at 900, 1360 and 1920 px windows,
// the team budget label must be whole, uncovered, inside its chip, and the chip inside the header's padding. jsdom has no layout, so the vitest suite
// cannot see a label that runs past the right edge (10 Dec: "1.7M / 2M team budget toda" at 900 px).
// Usage: node scripts/check-board-layout.mjs [frames-dir]. Exits 1 when a width fails.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '../web');
const WIDTHS = [900, 1360, 1920];
const framesDir = process.argv[2];

const out = mkdtempSync(join(tmpdir(), 'board-layout-'));
const build = spawn(join(web, 'node_modules/.bin/vite'), ['build', '--logLevel', 'warn', '--outDir', out, '--emptyOutDir',
  '--base', '/', join(web, 'layout-check')], { cwd: web, stdio: 'inherit' });
const built = await new Promise((ok) => build.once('exit', ok));
if (built !== 0) { console.error(`vite build exited ${built}`); process.exit(2); }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const asked = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const path = asked === '/' ? '/index.html' : asked;
  for (const root of [out, join(web, 'public')]) {
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }); res.end(body); return;
    } catch { /* try the next root */ }
  }
  res.writeHead(404); res.end();
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}/`;

// A private X display for WebKitGTK (never the person's screen): Xvfb picks a free number and reports it.
const xvfb = spawn(process.env.XVFB || 'Xvfb', ['-displayfd', '3', '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
const display = await new Promise((ok, no) => {
  let buf = ''; const t = setTimeout(() => no(new Error('Xvfb did not start')), 10000);
  xvfb.stdio[3].on('data', (d) => { buf += d; if (buf.includes('\n')) { clearTimeout(t); ok(`:${buf.trim()}`); } });
});
const measure = (win, frame, then, url = base) => new Promise((ok) => {
  const args = [join(import.meta.dirname, 'board-layout-webkit.py'), url, String(win), '860', frame ?? '', ...(then ? [String(then)] : [])];
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, DISPLAY: display, GDK_BACKEND: 'x11', NO_AT_BRIDGE: '1',
    WEBKIT_DISABLE_DMABUF_RENDERER: '1', XDG_RUNTIME_DIR: mkdtempSync(join(tmpdir(), 'board-layout-run-')) };
  const p = spawn('python3', args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  p.once('exit', () => { try { ok(JSON.parse(out.trim().split('\n').pop())); } catch { ok({ error: `no reading: ${out}` }); } });
});

let failed = 0;
try {
  for (const win of WIDTHS) {
    const m = await measure(win, framesDir ? join(framesDir, `board-header-${win}.png`) : null);
    const ok = !m.error && !!m.text && !m.labelClipped && m.labelVisibleAtEnd && m.labelRight <= m.chipRight && m.chipRight <= m.headContentRight;
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} window ${win} (WebKitGTK, display ${display}): ${JSON.stringify(m)}`);
  }
  // The channel keeps its newest letter in view when the window narrows (10 Dec: older entries after 1360 -> 900).
  const r = await measure(1360, framesDir ? join(framesDir, 'board-resized-1360-to-900.png') : null, 900);
  const kept = !r.error && r.window === 900 && r.before?.channelScrolls && r.before.channelGap < 8 && r.channelGap < 8;
  if (!kept) failed += 1;
  console.log(`${kept ? 'PASS' : 'FAIL'} channel after 1360 -> 900: gap before ${r.before?.channelGap}, after ${r.channelGap} (window ${r.window}${r.error ? `, ${r.error}` : ''})`);
  // A saved channel height never takes the lanes' room: with 900 px saved in an 860 px window the columns keep at least
  // 300 px (preview 3245ba7: lane cards were cut to about 120 px under a dragged-up channel).
  const t = await measure(1360, framesDir ? join(framesDir, 'board-saved-channel-900.png') : null, undefined, `${base}?chan=900`);
  const roomy = !t.error && t.lanesHeight >= 300 && t.channelHeight >= 120;
  if (!roomy) failed += 1;
  console.log(`${roomy ? 'PASS' : 'FAIL'} lanes under a saved 900 px channel at 1360x860: lanes ${t.lanesHeight} px, channel ${t.channelHeight} px${t.error ? `, ${t.error}` : ''}`);
} finally {
  server.close();
  xvfb.kill();
  rmSync(out, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
