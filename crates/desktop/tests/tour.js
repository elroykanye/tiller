// The native tour (scripts/check-native-tour, tour.rs): walks every screen and state of the app in the real desktop window
// with real pointer and keyboard input, one frame per step, and records what each step found. Every step runs the same
// generic checks, so a defect is found without a check written for it:
//   [expect]   the step's expected element is visible, inside the window, on top and not cut off by a container;
//   [pane]     the task list, main pane, side panel and rail are present, inside the window and not collapsed;
//   [click]    a click that changed nothing;
//   [console]  a console error, an uncaught error or an unhandled rejection;
//   [text]     placeholder text, a native title tooltip, text cut off or outside the window, a clipped input placeholder;
//   [geometry] controls in one row that differ in height or vertical centre, siblings that overlap, form controls that do
//              not share a column edge, a label and its control off the same line.
// Steps tagged with a prototype screen also send the computed geometry of every element (GEOM) for the parity report.
(() => {
  if (window.tour) return;
  const ipc = text => window.ipc.postMessage(text);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const errors = [];
  const origError = console.error.bind(console);
  console.error = (...args) => { errors.push(args.map(a => (a && a.stack) || String(a)).join(' ').slice(0, 300)); origError(...args); };
  window.addEventListener('error', e => errors.push(('error: ' + (e.message || e.error)).slice(0, 300)));
  window.addEventListener('unhandledrejection', e => errors.push(('unhandled rejection: ' + ((e.reason && e.reason.message) || e.reason)).slice(0, 300)));

  // The click ring: drawn only in the tour, where the real pointer is about to press, so the video shows every click.
  const ring = (x, y) => {
    const r = document.createElement('div');
    r.setAttribute('data-tour-ring', '');
    r.style.cssText = `position:fixed;left:${x - 16}px;top:${y - 16}px;width:32px;height:32px;border:3px solid #ff2d55;border-radius:50%;` +
      'pointer-events:none;z-index:2147483647;box-shadow:0 0 0 3px rgba(255,45,85,.25)';
    document.documentElement.appendChild(r);
    setTimeout(() => r.remove(), 650);
  };
  // The caption: the step's name in a corner of the video, also tour-only and never measured.
  const caption = text => {
    let c = document.querySelector('[data-tour-caption]');
    if (!c) {
      c = document.createElement('div');
      c.setAttribute('data-tour-caption', '');
      c.style.cssText = 'position:fixed;right:8px;bottom:30px;max-width:420px;padding:3px 8px;border-radius:4px;background:rgba(20,20,20,.82);' +
        'color:#fff;font:12px/1.4 monospace;pointer-events:none;z-index:2147483646;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      document.documentElement.appendChild(c);
    }
    c.textContent = text;
  };
  const tourOwned = el => !!el.closest('[data-tour-ring],[data-tour-caption]');
  // Text meant only for screen readers is clipped to a pixel on purpose; it is not a clipping defect.
  const srOnly = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return (r.width <= 1 && r.height <= 1) || /rect\(0/.test(s.clip) || /inset\(50%\)/.test(s.clipPath); };

  const visible = el => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const label = el => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50);
  const where = el => {
    const parts = [];
    for (let n = el; n && n !== document.body && parts.length < 4; n = n.parentElement) {
      const name = n.getAttribute('aria-label') || n.getAttribute('role') || '';
      parts.unshift(n.tagName.toLowerCase() + (name ? `[${name.slice(0, 30)}]` : ''));
      if (n.getAttribute('aria-label')) break;
    }
    return parts.join(' > ');
  };
  // The rectangle an element can be seen in: the window, narrowed by every ancestor that clips.
  const clipRect = el => {
    let r = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (/(hidden|clip|auto|scroll)/.test(s.overflow + s.overflowX + s.overflowY)) {
        const b = a.getBoundingClientRect();
        r = { left: Math.max(r.left, b.left), top: Math.max(r.top, b.top), right: Math.min(r.right, b.right), bottom: Math.min(r.bottom, b.bottom) };
      }
      if (s.position === 'fixed') break;
    }
    return r;
  };
  const scrollable = el => {
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      if ((/(auto|scroll)/.test(s.overflowY) && a.scrollHeight > a.clientHeight + 1) || (/(auto|scroll)/.test(s.overflowX) && a.scrollWidth > a.clientWidth + 1)) return a;
    }
    return null;
  };

  const placement = (el, what) => {
    if (!el) return [`[expect] ${what}: not on screen`];
    if (!visible(el)) return [`[expect] ${what}: present but not visible`];
    const out = [];
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
      out.push(`[expect] ${what}: outside the window (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} in ${innerWidth}x${innerHeight})`);
    const c = clipRect(el);
    if (!scrollable(el) && (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1))
      out.push(`[expect] ${what}: cut off by its container`);
    const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), y = Math.min(Math.max(r.top + Math.min(r.height / 2, 12), 0), innerHeight - 1);
    const top = document.elementFromPoint(x, y);
    if (top && top !== el && !el.contains(top) && !tourOwned(top) && !(top.closest('[role="dialog"]') && !el.closest('[role="dialog"]')))
      out.push(`[expect] ${what}: covered by ${top.tagName.toLowerCase()} "${label(top)}"`);
    return out;
  };

  // The frame's panes: whatever hides or collapses one is caught on every step, without a check written for it.
  const panes = () => {
    const out = [];
    if (document.querySelector('[role="dialog"]')) return out; // a sheet covers the frame on purpose
    const nav = document.querySelector('nav[aria-label="Tasks"]');
    const main = document.querySelector('main');
    const aside = [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(visible) || document.querySelector('aside[aria-label="Side panel"]');
    const rail = document.querySelector('[role="toolbar"][aria-label="Panels"]');
    for (const [el, name, min] of [[nav, 'task list', 120], [main, 'main pane', 200], [aside, 'side panel', 30], [rail, 'rail', 30]]) {
      if (!el) { out.push(`[pane] ${name}: missing`); continue; }
      if (!visible(el)) { out.push(`[pane] ${name}: not visible`); continue; }
      const r = el.getBoundingClientRect();
      if (r.width < min) out.push(`[pane] ${name}: collapsed to ${Math.round(r.width)}px`);
      if (r.left < -1 || r.right > innerWidth + 1) out.push(`[pane] ${name}: outside the window (x ${Math.round(r.left)} to ${Math.round(r.right)} of ${innerWidth})`);
    }
    const page = document.documentElement;
    if (page.scrollWidth > innerWidth + 1) out.push(`[pane] the page is ${page.scrollWidth}px wide in a ${innerWidth}px window`);
    if (rail) for (const b of rail.querySelectorAll('button')) {
      const r = b.getBoundingClientRect();
      if (!visible(b) || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1) out.push(`[pane] rail button ${label(b)}: not fully in the window`);
    }
    return out;
  };

  // "not reported" is left out: it is Tiller's own wording for a figure the engine did not report ("Model not reported",
  // "Token usage ... is not reported"), which the data rules require in place of an invented value (triage, 7 Dec).
  const PLACEHOLDER = /Coming in this build|\b[A-Z][a-z]+: unknown\b|lorem ipsum|\bNaN\b|\bundefined\b|\[object Object\]|\bnull\b/gi;
  const canvas = document.createElement('canvas').getContext('2d');
  const textWidth = (text, s) => { canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; return canvas.measureText(text).width; };
  const textFlags = () => {
    const out = [];
    const m = document.body.innerText.match(PLACEHOLDER);
    if (m) out.push(`[text] placeholder text: ${[...new Set(m)].join(', ')}`);
    // The sidebar team block is the prototype teamSide(): "Team · <name>" with Open/Close board, then the lanes, then Add lane
    // (Manager, run 5 frame 045, where the list was scrolled to its end by an earlier click and only Add lane showed).
    const teamBlock = document.querySelector('nav[aria-label="Tasks"] section[aria-labelledby="c-side-team"]');
    if (teamBlock) {
      const h = teamBlock.querySelector('h2'), rows = teamBlock.querySelectorAll('[data-lane]');
      const addLane = [...teamBlock.querySelectorAll('button')].some(b => /Add lane/.test(b.textContent));
      if (addLane && !/^Team · \S/.test(h?.textContent.trim() || '')) out.push('[text] the team block has Add lane but no "Team · name" heading');
      if (rows.length && !/^(Open|Close) board$/.test([...h.querySelectorAll('button')].map(b => b.textContent.trim()).join(''))) out.push('[text] the team heading has lanes but no Open board link');
    }
    // Each lane task carries its own summary (Manager, run 6 frame 201: every lane task read "Wrote the demo CHANGELOG entry…").
    // State notes ("Solo · Running", "Docs · Queued") are shared legitimately, so only summary sentences are compared.
    const notes = [...document.querySelectorAll('nav[aria-label="Tasks"] section:not([aria-labelledby="c-side-team"]) button')]
      .map(b => [b.textContent.trim(), b.lastElementChild?.textContent.trim() || '']).filter(([, n]) => n && !/ · /.test(n) && n.split(/\s+/).length >= 4); // summaries, not "Docs · Queued" states
    const seen = new Map(), shared = new Set();
    for (const [, n] of notes) { if (seen.has(n)) shared.add(n); seen.set(n, true); }
    // Two tasks with the same goal can honestly finish with the same summary (the fixture's "Demo backlog: check the
    // README links" and "Check the README links"); the defect this guards (run 6 frame 201) was every task reading one line,
    // so it flags a summary shared by three or more tasks (triage, 7 Dec).
    for (const n of [...shared]) if (notes.filter(([, m]) => m === n).length < 3) shared.delete(n);
    if (shared.size) out.push(`[text] lane tasks share a subtitle: ${[...shared].slice(0, 2).map(n => `"${n.slice(0, 40)}"`).join(', ')}`);
    // The composer offering to ask about changes on a task with none (run 4 item 7, frame 047).
    const box = [...document.querySelectorAll('main textarea[aria-label="Message"]')].find(visible);
    const changesTab = [...document.querySelectorAll('main [role="tab"]')].find(t => /^Changes/.test(t.textContent.trim()));
    if (box && /ask about the changes/.test(box.placeholder) && changesTab && !/[1-9]/.test(changesTab.textContent))
      out.push('[text] the composer offers to ask about changes on a task with none');
    // The sidebar team block's heading in view (run 4 item 8: cut off under the groups at 1360x860).
    const teamHead = document.querySelector('nav[aria-label="Tasks"] section[aria-labelledby] h2');
    const navList = teamHead?.closest('.mantine-ScrollArea-root');
    if (teamHead && navList && teamHead.getBoundingClientRect().bottom > navList.getBoundingClientRect().bottom + 1)
      out.push('[text] the sidebar team block starts below the visible list');
    // A count of one in the plural (run 4 item 6: "1 models").
    const plural = document.body.innerText.match(/(?<![\d.,])1 (models|tasks|files|items|lanes|slots|lines|replies|comments|edits|cards|changes|hours|minutes|days|turns|runs|agents)\b/g);
    if (plural) out.push(`[text] a count of one in the plural: ${[...new Set(plural)].join(', ')}`);
    const titled = [...document.querySelectorAll('[title]')].filter(e => !(e instanceof SVGElement) && e.tagName !== 'TITLE' && e.getAttribute('title'));
    if (titled.length) out.push(`[text] native title tooltip on: ${titled.slice(0, 4).map(label).join(' | ')}`);
    const hard = [], soft = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (tourOwned(el) || !visible(el) || srOnly(el)) continue;
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) continue;
      const s = getComputedStyle(el);
      const text = `"${el.textContent.trim().slice(0, 40)}" in ${where(el)}`;
      // The prototype truncates task subtitles and titles, lane names, channel authors and the search label with an ellipsis
      // by design (.task .t1/.t2, .lrow .t1, .lh .nm, .msg .w, .search .sl), and the status bar's branch gives way first at 900
      // (frame 152); those are not flagged (triage, 7 Dec). The task details' branch chip (a lane's tiller/lane-<uuid>, frame
      // 144) and the terminal's folder (frame 068) end in an ellipsis by decision and carry the full text as their tooltip
      // (Manager, 7 Dec: item 144).
      const designed = el.closest('nav[aria-label="Tasks"] button, .c-lname, .c-msg-w, footer [aria-label^="Branch "], .c-branch-chip, .c-term-cwd') || /search/i.test(el.className || '');
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && /(hidden|clip)/.test(s.overflowX)) { if (s.textOverflow !== 'ellipsis') hard.push(text); else if (!designed) soft.push(text); }
      else if (!scrollable(el) && (r.right > innerWidth + 1 || r.left < -1)) hard.push(text + ' (outside the window)');
      else if (!scrollable(el)) { const c = clipRect(el); if (r.right > c.right + 2 || r.left < c.left - 2) hard.push(text + ' (cut off by its container)'); }
    }
    // An input's placeholder or value wider than the box it is typed in (the Search panel's "ch as ext:ts").
    for (const input of document.querySelectorAll('input:not([type=radio]):not([type=checkbox]):not([type=hidden]), textarea')) {
      if (!visible(input) || tourOwned(input)) continue;
      const s = getComputedStyle(input);
      const shown = input.value || input.placeholder;
      if (!shown || input.tagName === 'TEXTAREA') continue;
      const room = input.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      if (textWidth(shown, s) > room + 1) hard.push(`input ${input.value ? 'value' : 'placeholder'} "${shown.slice(0, 40)}" in ${where(input)} (${Math.round(textWidth(shown, s))}px of text in ${Math.round(room)}px)`);
    }
    if (hard.length) out.push(`[text] ${hard.length} clipped text: ${hard.slice(0, 5).join(' | ')}`);
    if (soft.length) out.push(`[text] ${soft.length} truncated with an ellipsis: ${soft.slice(0, 5).join(' | ')}`);
    return out;
  };

  // Geometry, measured from the DOM (Manager, 7 Dec): one height and one centre per row of controls, no overlapping
  // siblings, one column edge per form, and each label on its control's line.
  const CONTROL = 'button, a[href], input:not([type=radio]):not([type=checkbox]):not([type=hidden]), select, [role="combobox"], [role="tab"], [role="radio"]';
  const geometry = () => {
    const rows = [], overlaps = [], columns = [], lines = [];
    const scope = [...document.querySelectorAll('[role="dialog"]')].filter(visible).pop() || document.body;
    for (const box of scope.querySelectorAll('*')) {
      if (!visible(box) || tourOwned(box) || box.closest('svg')) continue;
      const s = getComputedStyle(box);
      const kids = [...box.children].filter(k => visible(k) && !tourOwned(k));
      if (kids.length < 2) continue;
      // The board's lanes are a row of columns, not a row of controls: a column holding one button (the Manager name) is
      // not a control to line up with the Add lane column (triage, 7 Dec).
      if (box.matches('.c-lanes')) continue;
      // Rows of controls: a flex row whose children are controls, or wrap exactly one control.
      if (/flex/.test(s.display) && !/column/.test(s.flexDirection)) {
        const controls = kids.map(k => k.matches(CONTROL) ? k : (k.querySelectorAll(CONTROL).length === 1 ? k.querySelector(CONTROL) : null))
          .filter(c => c && visible(c));
        if (controls.length >= 2) {
          const rects = controls.map(c => [c, c.getBoundingClientRect()]);
          const groups = [];
          for (const [c, r] of rects) {
            const g = groups.find(g => g.some(([, q]) => r.top < q.bottom - 2 && q.top < r.bottom - 2));
            g ? g.push([c, r]) : groups.push([[c, r]]);
          }
          for (const g of groups) {
            if (g.length < 2) continue;
            const cs = g.map(([, r]) => r.top + r.height / 2);
            const dc = Math.max(...cs) - Math.min(...cs);
            // Centres always line up. Heights must match between a field and a button in one row (run 4: Filter, Add
            // project); buttons of different sizes are the prototype's own (run 6: a 30px Send beside 24px chips).
            // A select drawn as a chip (PA's model chip, Elroy 8 Dec) is one of those chips, not a field.
            const FIELD = 'input, select:not(.c-chip), [role="combobox"]:not(.c-chip)';
            const fh = g.filter(([c]) => c.matches(FIELD)).map(([, r]) => Math.round(r.height)), bh = g.filter(([c]) => !c.matches(FIELD)).map(([, r]) => Math.round(r.height));
            const dh = fh.length && bh.length ? Math.max(...fh, ...bh) - Math.min(...fh, ...bh) : 0;
            if (dh > 1 || dc > 1) rows.push(`${where(box)}: ${g.map(([c, r]) => `${label(c) || c.tagName.toLowerCase()} ${Math.round(r.height)}px@${Math.round(r.top + r.height / 2)}`).join(', ')}`);
          }
        }
      }
      // Overlapping siblings in normal flow.
      const flow = kids.filter(k => !/(absolute|fixed)/.test(getComputedStyle(k).position)).slice(0, 60);
      for (let i = 0; i < flow.length; i++) for (let j = i + 1; j < flow.length; j++) {
        const a = flow[i].getBoundingClientRect(), b = flow[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) overlaps.push(`${where(box)}: "${label(flow[i])}" and "${label(flow[j])}" overlap by ${Math.round(w)}x${Math.round(h)}`);
      }
    }
    // Forms: a label beside its control shares the control's line; controls beside labels in one form start at one edge.
    const forms = new Map();
    for (const l of scope.querySelectorAll('label')) {
      const control = l.control || (l.htmlFor && document.getElementById(l.htmlFor));
      if (!control || !visible(l) || !visible(control) || /radio|checkbox/.test(control.type || '')) continue;
      const a = l.getBoundingClientRect(), b = control.getBoundingClientRect();
      const form = l.closest('form,[role="tabpanel"],[role="dialog"],section,fieldset') || document.body;
      if (a.right <= b.left + 1) {
        if (Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) > 2) lines.push(`"${label(l)}" sits ${Math.round((a.top + a.height / 2) - (b.top + b.height / 2))}px off its control's centre`);
        if (!forms.has(form)) forms.set(form, []);
        forms.get(form).push([l, Math.round(b.left)]);
      } else if (a.bottom <= b.top + 1 && Math.abs(a.left - b.left) > 1) {
        lines.push(`"${label(l)}" starts at x ${Math.round(a.left)} but its control at x ${Math.round(b.left)}`);
      }
    }
    for (const [form, list] of forms) {
      const edges = [...new Set(list.map(([, x]) => x))].sort((p, q) => p - q);
      const distinct = edges.filter((x, i) => i === 0 || x - edges[i - 1] > 1);
      if (distinct.length > 1) columns.push(`${where(form)}: controls start at ${distinct.length} edges (${distinct.join(', ')})`);
    }
    // A control's label on more than one line (run 4 frame 135-900: "Return for another pass" on four lines).
    const wrapped = [];
    // Action controls only (buttons, tabs, segments); a list row such as a task in the sidebar may wrap its title.
    for (const b of scope.querySelectorAll('.mantine-Button-root, [role="tab"], .mantine-SegmentedControl-label, .c-seg-opt')) {
      if (!visible(b) || tourOwned(b) || !b.textContent.trim()) continue;
      const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(t);
        const tops = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0).map(r => r.top).sort((x, y) => x - y);
        const lineCount = tops.filter((v, i) => i === 0 || v - tops[i - 1] > 3).length;
        if (lineCount > 1) { wrapped.push(`"${label(b)}" on ${lineCount} lines`); break; }
      }
    }
    // A diff narrower than a readable line (run 4 frame 135-900: the diff was ~100px and showed "ex").
    const narrowDiffs = [...scope.querySelectorAll('[role="table"][aria-label^="Diff of "]')].filter(visible)
      .map(d => [d, Math.round(d.getBoundingClientRect().width)]).filter(([, w]) => w < 360);
    // A native horizontal scrollbar that takes no room is drawn over the content under it (run 4 frame 102: over the
    // Manager column). Mantine's own scroll areas hide the native bar and draw theirs on hover, so they are left out.
    const overlaid = [];
    for (const el of scope.querySelectorAll('*')) {
      if (!visible(el) || tourOwned(el) || el.closest('.mantine-ScrollArea-root')) continue;
      const st = getComputedStyle(el);
      if (!/(auto|scroll)/.test(st.overflowX) || el.scrollWidth <= el.clientWidth + 1 || st.scrollbarWidth === 'none') continue;
      const room = el.offsetHeight - el.clientHeight - parseFloat(st.borderTopWidth) - parseFloat(st.borderBottomWidth);
      if (room < 2) overlaid.push(where(el));
    }
    // A diff is as tall as its lines: no inner vertical scroll and nothing clipped at its foot (Manager, run 5 frame 045).
    const tallDiffs = [...scope.querySelectorAll('[role="table"][aria-label^="Diff of "]')].filter(visible)
      .filter(d => d.scrollHeight > d.clientHeight + 1).map(d => `${d.getAttribute('aria-label')} (${d.scrollHeight - d.clientHeight}px)`);
    // Selects at the 28px control height (prototype select: padding 5px 8px; run 4 frame 084: ~40px native boxes).
    const tall = [...scope.querySelectorAll('select')].filter(visible).map(el => [el, Math.round(el.getBoundingClientRect().height)]).filter(([, h]) => h > 30);
    // Below 1000px an open side panel is a drawer over the task pane: main still reaches the rail (Manager decision, run 5).
    const squeezed = [];
    const asideEl = [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(visible), mainEl = document.querySelector('main');
    if (innerWidth < 1000 && asideEl && mainEl && visible(mainEl) && asideEl.querySelector('h2')) {
      const drawerEl = asideEl.querySelector('[data-drawer="true"]');
      const gap = asideEl.getBoundingClientRect().left - mainEl.getBoundingClientRect().right;
      if (!drawerEl) squeezed.push('a side panel open as a column');
      if (gap > 3) squeezed.push(`main stops ${Math.round(gap)}px short of the rail`);
      // The pane under the drawer's edge is covered by the scrim, not cut through (Manager, run 6 frame 201).
      // A modal dialog lies over everything with its own overlay, so the drawer edge is not checked under one (run 7: Stop now?).
      if (drawerEl && ![...document.querySelectorAll('[role="dialog"]')].some(visible)) {
        const dr = drawerEl.getBoundingClientRect();
        const under = document.elementsFromPoint(Math.max(0, dr.left - 4), dr.top + dr.height / 2).find(e => !tourOwned(e));
        if (!under?.matches('[data-scrim="true"]')) squeezed.push(`the drawer edge meets ${under ? label(under) || under.tagName : 'nothing'}, not its scrim`);
      }
    }
    const out = [];
    if (squeezed.length) out.push(`[geometry] narrow window: ${squeezed.join('; ')}`);
    if (tallDiffs.length) out.push(`[geometry] a diff scrolls or clips vertically inside its card: ${tallDiffs.slice(0, 3).join(' | ')}`);
    // No button in the task pane runs past its right edge (run 6 frame 235-900: the board's Stop cut off at the rail).
    const mainBox = document.querySelector('main');
    if (mainBox && visible(mainBox)) {
      const edge = mainBox.getBoundingClientRect().right;
      const past = [...mainBox.querySelectorAll('button, [role="button"]')].filter(visible).filter(b => !b.closest('[data-drawer="true"], .c-lanes, .c-diff, [role="tablist"][aria-label="Open files"]')) // the open-files strip scrolls, and the open tab is scrolled into it (triage, 7 Dec)
        .filter(b => b.getBoundingClientRect().right > edge + 1).map(b => label(b) || b.textContent.trim().slice(0, 20));
      if (past.length) out.push(`[geometry] ${past.length} button(s) past the task pane's right edge: ${past.slice(0, 4).join(', ')}`);
    }
    // An action button sized to its label (Manager, 7 Dec: Code's Back stretched across the whole pane as a flex-column
    // child). Flagged when wider than 2.5x its text plus padding and icons, or wider than half its parent. Tabs, options,
    // menu items and list rows (a task, a file, a card) are rows by design and are left out.
    const wide = [];
    for (const b of document.querySelectorAll('button, summary, [role="button"]')) {
      if (!visible(b) || tourOwned(b) || b.matches('[role="tab"], [role="option"], [role="menuitem"], [role="radio"], [role="switch"], [role="checkbox"], [role="treeitem"], details > summary')) continue;
      // Rows by design: lists of tasks, files and steps; the lane panel's control grid fills its cells (prototype .lp).
      // A lane's name fills its header by design (prototype .lh .nm flex:1), so the Manager name is a wide button (triage, 7 Dec).
      if (b.closest('nav, ul, ol, [role="listbox"], [role="menu"], [role="tablist"], [role="tree"], .c-rf, .c-bc, .c-bl, .c-diff, .c-lp-ctl, [data-lane]') || b.matches('.c-lname')) continue;
      const text = b.textContent.trim();
      if (!text) continue;
      const r = b.getBoundingClientRect(), s = getComputedStyle(b), parent = b.parentElement;
      const icons = [...b.querySelectorAll('svg')].reduce((w, i) => w + i.getBoundingClientRect().width + 6, 0);
      const need = textWidth(text, s) + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) + icons;
      const pr = parent?.getBoundingClientRect();
      const ofParent = pr && pr.width > 0 ? r.width / pr.width : 0;
      if (r.width > 2.5 * need || (ofParent > 0.5 && r.width > need + 48))
        wide.push(`"${text.slice(0, 30)}" ${Math.round(r.width)}px for ${Math.round(need)}px of label (${Math.round(ofParent * 100)}% of its parent) in ${where(b)}`);
    }
    if (wide.length) out.push(`[geometry] ${wide.length} button(s) wider than their label: ${wide.slice(0, 6).join(' | ')}`);
    // A toolbar is one row (Manager, run 5 frame 181: the Files panel's five buttons wrapped to two rows at 900px).
    for (const bar of [...document.querySelectorAll('[role="toolbar"]')].filter(visible)) {
      // A vertical toolbar (the rail) wraps when its buttons spread across columns, a horizontal one across rows (run 6: the rail was misread).
      const axis = bar.getAttribute('aria-orientation') === 'vertical' ? 'left' : 'top';
      // Two buttons whose ranges along the toolbar's own axis overlap sit side by side across it: the toolbar has wrapped.
      // (Run 7: with names shown the rail's buttons differ in width, so their left edges differ without any wrap.)
      const span = axis === 'left' ? ['top', 'bottom'] : ['left', 'right'];
      const rs = [...bar.querySelectorAll('button')].filter(visible).map(b => b.getBoundingClientRect());
      const wrapped = rs.some((a, i) => rs.some((b, j) => j > i && a[span[0]] < b[span[1]] - 2 && b[span[0]] < a[span[1]] - 2));
      if (wrapped) out.push(`[geometry] the ${bar.getAttribute('aria-label') || 'unnamed'} toolbar wraps onto more than one ${axis === 'left' ? 'column' : 'row'}`);
    }
    // Changed file rows (prototype .rf): the status letter sits on the name's line, and every name has one weight (Manager, run 5 frame 045).
    const fileRows = [...document.querySelectorAll('.c-rf')].filter(visible);
    const offLine = fileRows.filter(r => { const b = r.querySelector('.c-rf-b'), n = r.querySelector('.c-rf-name'); if (!b || !n) return true;
      const bc = b.getBoundingClientRect(), nc = n.getBoundingClientRect(); return Math.abs((bc.top + bc.bottom) / 2 - (nc.top + nc.bottom) / 2) > 1.5; });
    if (offLine.length) out.push(`[geometry] ${offLine.length} file row(s) with the status letter off the name's line`);
    const weights = new Set(fileRows.map(r => r.querySelector('.c-rf-name')).filter(Boolean).map(n => getComputedStyle(n).fontWeight));
    if (weights.size > 1) out.push(`[geometry] file names in more than one weight: ${[...weights].join('/')}`);
    // The task view tabs keep one height, and a Changes count is on the tab's line with its number showing (Manager, run 5 frame 181).
    const viewTabs = [...document.querySelectorAll('[role="tablist"][aria-label="Task views"] [role="tab"]')].filter(visible);
    if (viewTabs.length > 1) {
      const hs = viewTabs.map((t) => Math.round(t.getBoundingClientRect().height));
      if (Math.max(...hs) - Math.min(...hs) > 1) out.push(`[geometry] task view tabs differ in height: ${hs.join('/')}px`);
      for (const t of viewTabs) {
        const tr = t.getBoundingClientRect();
        for (const c of t.querySelectorAll('[data-counts="true"] > *, .mantine-Badge-root')) {
          const r = c.getBoundingClientRect();
          if (!c.textContent.trim() || c.scrollWidth > c.clientWidth + 1) out.push(`[geometry] an empty or clipped count on the ${t.textContent.trim().split(/\s/)[0]} tab`);
          else if (r.top < tr.top - 1 || r.bottom > tr.bottom + 1) out.push(`[geometry] a count wrapped off the ${t.textContent.trim().split(/\s/)[0]} tab's line`);
        }
      }
    }
    if (tall.length) out.push(`[geometry] ${tall.length} select(s) taller than the 28px control: ${tall.slice(0, 4).map(([el, h]) => `${label(el)} ${h}px`).join(' | ')}`);
    if (overlaid.length) out.push(`[geometry] ${overlaid.length} scrollbar(s) drawn over content: ${overlaid.slice(0, 4).join(' | ')}`);
    if (wrapped.length) out.push(`[geometry] ${wrapped.length} control label(s) wrap past one line: ${wrapped.slice(0, 4).join(' | ')}`);
    // A pressed title bar button (PA, Sessions, Board) must look pressed: a broader button rule once outranked the pressed
    // style, so Board read aria-pressed="true" while painted transparent (native frames 120 to 136, Manager 7 Dec).
    const unpressed = [...document.querySelectorAll('header[role="banner"] [aria-pressed="true"]')].filter(visible)
      .filter((b) => { const bg = getComputedStyle(b).backgroundColor; return bg === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(bg); })
      .map((b) => b.getAttribute('aria-label') || b.textContent.trim());
    if (unpressed.length) out.push(`[expect] ${unpressed.length} pressed title bar button(s) painted unpressed: ${unpressed.join(' | ')}`);
    if (narrowDiffs.length) out.push(`[geometry] ${narrowDiffs.length} diff(s) narrower than 360px: ${narrowDiffs.map(([d, w]) => `${d.getAttribute('aria-label')} ${w}px`).join(' | ')}`);
    if (rows.length) out.push(`[geometry] ${rows.length} row(s) of controls differ in height or centre: ${rows.slice(0, 4).join(' | ')}`);
    if (overlaps.length) out.push(`[geometry] ${overlaps.length} overlapping sibling pair(s): ${overlaps.slice(0, 4).join(' | ')}`);
    if (columns.length) out.push(`[geometry] form columns do not line up: ${columns.slice(0, 4).join(' | ')}`);
    if (lines.length) out.push(`[geometry] ${lines.length} label(s) off their control: ${lines.slice(0, 4).join(' | ')}`);
    return out;
  };

  // The same dump the prototype extractor takes (scripts/tour/prototype-spec.mjs), over the app's regions.
  const PROPS = ['display', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'row-gap', 'column-gap',
    'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'color', 'background-color',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-color', 'border-top-style',
    'border-top-left-radius', 'box-shadow', 'opacity', 'text-align', 'white-space', 'text-overflow'];
  const REGIONS = { titlebar: 'header[role="banner"]', sidebar: 'nav[aria-label="Tasks"]', main: 'main', rail: 'aside[aria-label="Side panel"]',
    status: 'footer[role="contentinfo"]', overlay: '[role="dialog"]' };
  // The drawn width of an element's own text (a Range over its text nodes), so a box difference can be split into text
  // width and padding (Manager 7 Dec, the Conversation tab's 2.6px).
  const textW = (el) => { let w = 0, any = false; for (const c of el.childNodes) { if (c.nodeType !== 3 || !c.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(c); w += rg.getBoundingClientRect().width; any = true; } return any ? Math.round(w * 100) / 100 : undefined; };
  const dump = () => {
    const out = {};
    for (const [name, sel] of Object.entries(REGIONS)) {
      const root = [...document.querySelectorAll(sel)].filter(visible).pop(); if (!root) continue;
      const items = [];
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if ((el.closest('svg') && el.tagName.toLowerCase() !== 'svg') || tourOwned(el)) continue;
        const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
        const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
        const style = {}; for (const p of PROPS) style[p] = cs.getPropertyValue(p);
        const own = [...el.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join('').replace(/\s+/g, ' ').trim();
        items.push({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || undefined, label: el.getAttribute('aria-label') || undefined,
          pressed: el.getAttribute('aria-pressed') || undefined, selected: el.getAttribute('aria-selected') || undefined,
          text: own.slice(0, 80) || undefined, textW: own ? textW(el) : undefined, cls: el.className && typeof el.className === 'string' ? el.className.slice(0, 120) : undefined,
          box: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }, style });
      }
      out[name] = items;
    }
    return out;
  };

  // What a click changed: visible text, selection and expansion states, dialogs, focus, URL and stored choices.
  const signature = () => [
    location.href, document.body.innerText.length, document.body.innerText.slice(0, 4000),
    [...document.querySelectorAll('[aria-pressed],[aria-selected],[aria-expanded],[aria-checked],[aria-current],[data-active]')].map(e =>
      ['aria-pressed', 'aria-selected', 'aria-expanded', 'aria-checked', 'aria-current', 'data-active'].map(a => e.getAttribute(a)).join()).join('|'),
    [...document.querySelectorAll('input,select,textarea')].map(i => i.checked + i.value).join('|'),
    document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"]').length,
    document.activeElement && label(document.activeElement),
    document.documentElement.getAttribute('data-mantine-color-scheme'),
    JSON.stringify(localStorage),
  ].join('\u0001');

  const settle = async () => {
    let last = Date.now();
    const seen = new MutationObserver(list => { if (list.some(m => !tourOwned(m.target.nodeType === 1 ? m.target : m.target.parentElement || document.body))) last = Date.now(); });
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const start = Date.now();
    while (Date.now() - last < 300 && Date.now() - start < 4000) await sleep(60);
    seen.disconnect();
    await sleep(120);
  };

  let stepNo = 0;
  const T = window.tour = {
    pass: 'start', flagsTotal: 0, visible, label,
    find(selector, root = document) { return [...root.querySelectorAll(selector)].find(visible) || null; },
    byLabel(name, root = document, sel = 'button,[role="tab"],[role="option"],[role="menuitem"],a,input,select,[role="radio"],label') {
      if (!root) return null;
      const all = [...root.querySelectorAll(sel)];
      const named = e => (e.getAttribute('aria-label') || e.textContent).trim() === name;
      return all.find(e => visible(e) && named(e)) || all.find(named) || null;
    },
    startsWith(prefix, root = document, sel = 'button,[role="tab"],a,[role="menuitem"],[role="option"]') {
      if (!root) return null;
      return [...root.querySelectorAll(sel)].find(e => visible(e) && ((e.getAttribute('aria-label') || '').startsWith(prefix) || e.textContent.trim().startsWith(prefix))) || null;
    },
    // An opened file: the visible editor in the main pane's Code view, labelled "Editor <path>", showing the file's words
    // (Markdown may be a preview, so the words, not the markup). The same check the native smoke makes.
    editor(path, words) {
      const ed = [...document.querySelectorAll(`main [role="tabpanel"][aria-label="Code"] section[aria-label="Editor ${path}"]`)].find(visible);
      return ed && ed.textContent.includes(words) ? ed : null;
    },
    // The side panel as a person sees it: which rail panel is picked, the panel's width, and whether panel and rail are on screen.
    sideState() {
      const aside = [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(visible);
      const rail = document.querySelector('[role="toolbar"][aria-label="Panels"]');
      const r = aside && aside.getBoundingClientRect(), rr = rail && rail.getBoundingClientRect();
      const picked = rail && [...rail.querySelectorAll('button[aria-pressed="true"]')].map(b => b.getAttribute('aria-label')).join(',');
      return { picked: picked || '', width: r ? Math.round(r.width) : 0, inside: !!r && r.width > 0 && r.right <= innerWidth + 1,
        rail: !!rr && rr.width > 0 && rr.right <= innerWidth + 1 };
    },
    // Opening a file must not touch the side panel (prototype openCode): click, wait for the editor, then compare.
    async openKeepingSide(el, path, words) {
      const before = T.sideState();
      const changed = await T.click(el);
      const ed = await T.waitFor(() => T.editor(path, words));
      if (!ed) throw Error(`${path} did not open in the Code view`);
      const after = T.sideState();
      // Below 1000px the panel is a drawer over the task pane, and it closes once it opens the file (Manager, run 6, 913e771).
      if (innerWidth < 1000) {
        if (after.picked || !after.rail || document.querySelector('[data-drawer="true"]'))
          throw Error(`opening ${path} left the narrow drawer open: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
      } else if (after.picked !== before.picked || !after.inside || !after.rail || Math.abs(after.width - before.width) > 1)
        throw Error(`opening ${path} changed the side panel: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
      return changed;
    },
    async waitFor(read, attempts = 60) { for (let i = 0; i < attempts; i++) { let v = null; try { v = read(); } catch { v = null; } if (v) return v; await sleep(100); } return null; },
    // A real pointer move onto an element (no press), the way a person points at a line before its hover controls show.
    async hover(el) {
      if (!el) throw Error('nothing to point at');
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      ipc(`HOVER ${Math.round(r.left + r.width / 2)} ${Math.round(r.top + r.height / 2)}`);
      await sleep(200); await settle();
    },
    // A real click: ring, then an XTest press at the element's centre. Returns whether anything changed.
    async click(el) {
      if (!el) throw Error('nothing to click');
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      await sleep(60);
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw Error(`"${label(el)}" is outside the window at ${x},${y}; a person cannot click it`);
      const before = signature();
      ring(x, y); await sleep(160);
      ipc(`POINT ${x} ${y}`);
      await sleep(260); await settle();
      return signature() !== before;
    },
    async type(text) { const before = signature(); ipc('TYPE ' + text); await sleep(200 + 40 * text.length); await settle(); return signature() !== before; },
    async key(chord) { const before = signature(); ipc('KEY ' + chord); await sleep(250); await settle(); return signature() !== before; },
    async resize(w, h) { ipc(`RESIZE ${w} ${h}`); await T.waitFor(() => Math.abs(innerWidth - w) < 4, 80); await settle(); },
    // One step: the action, then every generic check, then a frame. Never throws.
    async step(name, action, expect, opts = {}) {
      stepNo++;
      const id = `${String(stepNo).padStart(3, '0')}-${T.pass}-${name}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/-$/, '').slice(0, 90);
      caption(`${stepNo} · ${T.pass} · ${name}`);
      const started = Date.now();
      errors.length = 0;
      const flags = [];
      let changed = null;
      try {
        const result = action ? await action() : undefined;
        if (typeof result === 'boolean') { changed = result; if (!result && !opts.mayNotChange) flags.push('[click] the click changed nothing'); }
      } catch (e) { flags.push('[expect] step failed: ' + ((e && e.message) || e)); }
      await settle();
      let target = null;
      if (expect) {
        try { target = typeof expect === 'string' ? await T.waitFor(() => T.find(expect), 30) : await T.waitFor(expect, 30); } catch (e) { flags.push('[expect] expectation failed: ' + e.message); }
        flags.push(...placement(target, 'expected element'));
      }
      flags.push(...panes(), ...textFlags(), ...geometry());
      if (errors.length) flags.push(`[console] ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
      ipc('NOTOOLTIP ' + id);
      const cap = document.querySelector('[data-tour-caption]');
      if (cap) cap.style.visibility = 'hidden';
      await sleep(40);
      ipc('FRAME ' + id);
      await sleep(200);
      if (cap) cap.style.visibility = '';
      T.flagsTotal += flags.length;
      const theme = document.documentElement.getAttribute('data-mantine-color-scheme');
      // Every pressed title bar button with its computed paint, on every step, so "looks pressed" is a measured value.
      const pressed = [...document.querySelectorAll('header[role="banner"] [aria-pressed="true"]')].filter(visible)
        .map((b) => { const c = getComputedStyle(b); return { label: b.getAttribute('aria-label') || b.textContent.trim(), bg: c.backgroundColor, color: c.color }; });
      ipc('STEP ' + JSON.stringify({ id, name, pass: T.pass, at: started, changed, width: innerWidth, height: innerHeight, theme, prototype: opts.prototype || null, pressed, flags }));
      // opts.geom: a GEOM line for a state the prototype has no screen for (PA, Sessions), so its geometry is on record;
      // the report compares only GEOM lines whose prototype screen exists.
      if ((opts.prototype || opts.geom) && innerWidth >= 1300) ipc('GEOM ' + JSON.stringify({ id, prototype: opts.prototype || null, theme, checks: opts.checks || [], regions: dump(),
        // The font faces the frame actually loaded, so a width difference can be traced to the face that drew it.
        fonts: [...document.fonts].map(f => `${f.family} ${f.weight} ${f.style} ${f.status}`) }));
      // TOUR_UNTIL=<n> ends the walk after step n, for region frames beside the prototype without a full tour (Elroy, 7 Dec:
      // the full tour runs once at the end).
      if (window.tourUntil && stepNo >= window.tourUntil) throw Object.assign(Error(`stopped after step ${stepNo} (TOUR_UNTIL)`), { tourUntil: true });
      return target;
    },
  };
})();

// ---- Seeding: demo content written only to this run's throwaway state, through the app's own routes and screens. ----
async function tourSeed(project) {
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) throw Error(`${url} returned ${r.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  };
  const problems = [];
  // Solo tasks in each state: done (two Plan answers, one with thinking), ready to review (a three-file diff and a new
  // file), running (the fixture holds its answer) and one the walk stops from its own screen.
  const tasks = [['Tour: summarise the README', 'Plan'], ['Tour: refactor math helpers across files', 'Build'], ['Tour: add a notes file', 'Build'],
    ['Tour: keep checking the demo', 'Build'], ['Tour: stop me after I start', 'Build'], ['Tour: plan the docs restructure', 'Plan']];
  for (const [task, mode] of tasks) {
    try { await post(`/api/projects/${project}/runs`, { task, model: 'GPT', mode }); } catch (e) { problems.push(e.message); }
  }
  // A team with three lanes on the fixture model: one may edit, one asks before edits, one plans first.
  try {
    const board = async () => (await (await fetch(`/api/v1/projects/${project}/teams`)).json());
    const command = async (teamId, cmd, id) => {
      for (let i = 0; i < 6; i++) {
        const b = await board();
        const team = teamId ? b.teams.find(t => t.id === teamId) : null;
        const r = await fetch(`/api/v1/projects/${project}/teams/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: `${id}-${i}`, teamId, revision: team ? team.revision : null, command: cmd }) });
        if (r.ok) return r.json();
        if (r.status !== 409) throw Error(`${cmd.kind} returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
        await new Promise(res => setTimeout(res, 300));
      }
      throw Error(`${cmd.kind} kept conflicting`);
    };
    const first = await board();
    const template = first.templates && first.templates[0];
    if (!template) throw Error('the board offers no team template');
    const spec = JSON.parse(JSON.stringify(template.spec));
    spec.name = 'Demo team';
    spec.managerModel = { provider: 'openai-codex', id: 'fixture-chat' };
    spec.source = { kind: 'goal', text: 'Tour demo: tidy the project docs and helpers' };
    spec.jobs = ['idle'];
    const base = spec.lanes[0];
    spec.lanes = ['Docs', 'Helpers', 'Review'].map((name, i) => {
      const lane = { ...JSON.parse(JSON.stringify(base)), name, model: { provider: 'claude-code-cli', id: 'fixture-chat' }, mode: ['allow_edits', 'ask_edits', 'plan_first'][i] };
      delete lane.id;
      // Templates carry no budget since 0a4a403 (an explicit team budget is required): the tour states one, the same
      // figures as the engine's own tests (workspace_delivery.rs:783-784). Without it create returned 400 at step 005
      // (native 328ece4) and the board had no lanes.
      lane.dailyTokens = 200_000;
      return lane;
    });
    spec.limits = { ...(spec.limits || {}), dailyTokens: 1_000_000 };
    const created = await command(null, { kind: 'create', spec }, 'tour-create');
    const teamId = created.teamId || (created.team && created.team.id);
    await command(teamId, { kind: 'add_task', title: 'Demo backlog: write a CHANGELOG entry', sourceRef: null }, 'tour-backlog-1');
    await command(teamId, { kind: 'add_task', title: 'Demo backlog: check the README links', sourceRef: null }, 'tour-backlog-2');
    await command(teamId, { kind: 'message', to: 'team', text: 'Demo message: please keep commits small.' }, 'tour-message');
  } catch (e) { problems.push('team: ' + e.message); }
  return problems;
}

// ---- The walk: every screen and state, with real clicks. Run once per width. ----
// PA fits its panel (Elroy, 8 Dec: "its message box is bigger than sidebar"): every element PA draws, its box and its
// content, ends inside the panel; the composer's model chip and round send share one row; a working row is one line.
// Measured in every pass (1360, 900) and at 1920x1080; the PA walk (teams-walk.js) measures the narrowest column too.
function paFits() {
  const panel = [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(a => a.querySelector('textarea[aria-label="Message PA"]'));
  if (!panel) return null;
  const room = panel.querySelector('[data-drawer="true"]') ?? panel, area = room.getBoundingClientRect();
  const rail = panel.querySelector('[role="toolbar"][aria-label="Panels"]')?.getBoundingClientRect();
  const right = rail && rail.left > area.left + 100 ? Math.min(area.right, rail.left) : area.right;
  const drawn = [...room.querySelectorAll('*')].filter(el => !el.closest('[role="toolbar"][aria-label="Panels"]') && !el.closest('.c-sr'));
  const label = el => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/)[0] : '');
  const found = [];
  const past = drawn.filter(el => { const r = el.getBoundingClientRect(); return r.width > 1 && (r.right > right + 0.5 || r.left < area.left - 0.5); });
  if (past.length) found.push(`${past.length} element(s) past the panel's right edge ${Math.round(right)}: ` + past.slice(0, 4).map(el => `${label(el)} to ${Math.round(el.getBoundingClientRect().right)}`).join(', '));
  const spill = drawn.filter(el => el.tagName !== 'SELECT' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden');
  if (spill.length) found.push(`${spill.length} element(s) hold content wider than themselves: ` + spill.slice(0, 4).map(el => `${label(el)} ${el.scrollWidth} in ${el.clientWidth}`).join(', '));
  const pick = panel.querySelector('select[aria-label="Model"]'), send = panel.querySelector('form.c-pa-box button[type="submit"]');
  if (pick && send) {
    const a = pick.getBoundingClientRect(), b = send.getBoundingClientRect();
    if (Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 6) found.push('the round send wraps below the model chip');
  }
  const line = panel.querySelector('[role="status"][aria-label="Agent working"] .c-working-line');
  if (line && line.getBoundingClientRect().height > (parseFloat(getComputedStyle(line).lineHeight) || 20) * 1.5) found.push(`the working row wraps: "${line.textContent.trim()}"`);
  if (found.length) throw Error(`PA at ${innerWidth}x${innerHeight}, panel ${Math.round(area.left)} to ${Math.round(right)}: ${found.join('; ')}`);
  return panel;
}

async function tourWalk() {
  const T = window.tour;
  const q = s => T.find(s);
  const nav = () => q('nav[aria-label="Tasks"]');
  const rail = () => q('[role="toolbar"][aria-label="Panels"]');
  const railButton = name => rail() && [...rail().querySelectorAll('button[data-panel]')].find(b => b.getAttribute('aria-label') === name);
  const side = () => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(T.visible) || null;
  const status = () => q('footer[role="contentinfo"]');
  const dialog = name => q(`[role="dialog"][aria-label="${name}"]`);
  const anyDialog = () => q('[role="dialog"]');
  const tab = name => [...document.querySelectorAll('[role="tablist"][aria-label="Task views"] [role="tab"]')].find(t => t.textContent.trim().startsWith(name));
  const closeDialogs = async () => { for (let i = 0; i < 3 && (anyDialog() || q('[role="menu"]')); i++) await T.key('Escape'); };
  // A radio's clickable face: a native input's label, or a [role=radio] button (the prototype .seg pills).
  const radioLabel = (root, text) => [...(root || document).querySelectorAll('input[type="radio"], [role="radio"]')]
    .map(i => (i.tagName === 'INPUT' ? i.labels && i.labels[0] : i)).find(l => l && l.textContent.trim() === text);

  // The sidebar groupings.
  for (const g of ['Project', 'Lane', 'Status']) {
    // No task is open here (the chats home), so only the sidebar is compared with the prototype's task view (no-task).
    await T.step(`group by ${g}`, () => T.click(radioLabel(nav(), g)), () => nav(), g === 'Status' ? { prototype: 'task-chat', checks: ['no-task'] } : { prototype: null });
  }

  // Every task and each of its views.
  const rows = [...(nav()?.querySelectorAll('[data-task]') ?? [])].map(r => r.getAttribute('data-task'));
  if (!rows.length) await T.step('task rows', null, () => nav()?.querySelector('[data-task]'));
  for (const id of rows) {
    const row = () => document.querySelector(`nav[aria-label="Tasks"] [data-task="${CSS.escape(id)}"]`);
    const title = (row()?.textContent || id).trim().replace(/\s+/g, ' ').slice(0, 40);
    const needs = /need|waiting/i.test(row()?.textContent || '');
    // A backlog task has not started and shows no composer by design; its frame carries the backlog check (parity.mjs).
    const backlog = row()?.querySelector('[data-state-word]')?.textContent.trim() === 'backlog';
    await T.step(`task ${title}`, () => T.click(row()), () => q('main h1, main h2'),
      { mayNotChange: true, prototype: needs ? 'task-needs' : 'task-chat', ...(backlog ? { checks: ['backlog'] } : {}) });
    for (const view of ['Changes', 'Code', 'Conversation']) {
      await T.step(`task ${title} ${view}`, () => T.click(tab(view)), () => q(`[role="tabpanel"][aria-label="${view}"]`) || q('[role="tabpanel"]'),
        { prototype: view === 'Changes' ? 'task-changes' : view === 'Code' ? 'task-code' : null });
    }
  }
  // A line comment in Changes on the task that changed several files.
  const multi = rows.find(id => /refactor/i.test(document.querySelector(`nav[aria-label="Tasks"] [data-task="${CSS.escape(id)}"]`)?.textContent || ''));
  if (multi) {
    await T.step('open the multi-file task', () => T.click(document.querySelector(`nav[aria-label="Tasks"] [data-task="${CSS.escape(multi)}"]`)), () => q('main'), { mayNotChange: true });
    await T.step('its Changes', () => T.click(tab('Changes')), () => q('[role="tabpanel"][aria-label="Changes"]'), { mayNotChange: true, prototype: 'task-changes' });
    // A real save (Manager, run 4 item 1): the form closes, the comment sits in the diff under the line it was opened on,
    // and the review bar counts one more draft.
    const drafts = () => { const m = /(\d+) comments? ready to send/.exec(q('main [role="group"][aria-label="Review"]')?.textContent || ''); return m ? +m[1] : 0; };
    let picked = null, before = 0;
    await T.step('comment on a line', async () => {
      // Point at the first diff line that can take a comment; its button shows on hover, as in the prototype.
      picked = await T.waitFor(() => q('main [role="table"] [role="row"]:has(button[aria-label^="Comment on "])'));
      if (!picked) throw Error('the diff offers no way to comment on a line');
      before = drafts();
      await T.hover(picked);
      const line = await T.waitFor(() => T.startsWith('Comment on ', picked), 20);
      if (!line) throw Error('pointing at the line did not show its comment button');
      return T.click(line);
    }, () => q('main [role="group"][aria-label="New line comment"] textarea'));
    await T.step('type the comment', async () => { const box = q('main [role="group"][aria-label="New line comment"] textarea'); if (!box) throw Error('no comment box'); await T.click(box); return T.type('Demo comment: keep this name'); },
      () => q('main [role="group"][aria-label="New line comment"] textarea'));
    await T.step('save the comment', () => T.click([...(q('main [role="group"][aria-label="New line comment"]')?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === 'Add comment') || null), () => {
      if (q('main [role="group"][aria-label="New line comment"]')) return null;
      const saved = picked?.nextElementSibling;
      if (!saved || !/^You\s*Demo comment: keep this name/.test(saved.textContent.trim())) return null;
      return drafts() === before + 1 ? saved : null;
    });
  }
  // Stop the task that asked to be stopped, from its own screen.
  const stopRow = rows.find(id => /stop me/i.test(document.querySelector(`nav[aria-label="Tasks"] [data-task="${CSS.escape(id)}"]`)?.textContent || ''));
  if (stopRow && T.pass === '1360') {
    await T.step('open the task to stop', () => T.click(document.querySelector(`nav[aria-label="Tasks"] [data-task="${CSS.escape(stopRow)}"]`)), () => q('main'), { mayNotChange: true });
    await T.step('stop it', () => T.click(T.byLabel('Stop', q('main')) || T.startsWith('Stop', q('main'))), () => q('main'));
    if (anyDialog()) await T.step('confirm the stop', () => T.click(T.startsWith('Stop', anyDialog())), () => q('main'));
  }

  // Every rail panel, names hidden and then shown.
  const names = [...(rail()?.querySelectorAll('button[data-panel]') ?? [])].map(b => b.getAttribute('aria-label'));
  for (const name of names) {
    // Records has no prototype frame (it is TILLER-SPEC row 5, after the prototype), so it is walked without a parity pair.
    await T.step(`rail ${name}`, () => T.click(railButton(name)), () => side(), { mayNotChange: true, prototype: name === 'Records' ? null : `panel-${{ Terminal: 'term' }[name] || name.toLowerCase()}` });
    if (name === 'Records') {
      // Each record view, as the engine reports it: the activity ledger, answered decisions, handover notes, the rules editor.
      for (const view of ['Decisions', 'Handovers', 'Rules', 'Activity']) {
        await T.step(`Records ${view}`, () => T.click(radioLabel(side(), view)), () => side()?.querySelector('section[aria-label="Records"]'), { mayNotChange: view === 'Activity' });
      }
    }
  }
  await T.step('rail names shown', () => T.click(T.byLabel('Show panel names', rail())), () => rail());
  for (const name of names) await T.step(`rail ${name} named`, () => T.click(railButton(name)), () => side(), { mayNotChange: true });
  await T.step('rail names hidden', () => T.click(T.byLabel('Hide panel names', rail())), () => rail());

  // Opening a file from Files, from Search and from Ctrl K.
  await T.step('Files panel', async () => { if (railButton('Files')?.getAttribute('aria-pressed') !== 'true') return T.click(railButton('Files')); return true; }, () => side(), { mayNotChange: true });
  await T.step('open README.md from Files', async () => {
    const file = await T.waitFor(() => [...side().querySelectorAll('button,[role="treeitem"],a')].find(b => b.textContent.trim() === 'README.md' || (b.getAttribute('aria-label') || '') === 'README.md'));
    if (!file) throw Error('Files does not list README.md');
    return T.openKeepingSide(file, 'README.md', 'Demo garden');
  }, () => T.editor('README.md', 'Demo garden'));
  await T.step('Search panel', () => T.click(railButton('Search')), () => side(), { mayNotChange: true });
  await T.step('search the project', async () => {
    const box = await T.waitFor(() => side()?.querySelector('input'));
    if (!box) throw Error('Search has no input');
    await T.click(box);
    return T.type('Lavender');
  }, () => side());
  await T.step('run the search', () => T.key('Return'), () => side(), { mayNotChange: true });
  await T.step('open a search result', async () => {
    const hit = await T.waitFor(() => [...side().querySelectorAll('button,li,[role="option"],a')].find(b => /course\.md/.test(b.textContent)));
    if (!hit) throw Error('Search found no course.md for Lavender');
    return T.openKeepingSide(hit, 'course.md', 'Lavender grows');
  }, () => T.editor('course.md', 'Lavender grows'));
  // The prototype's palette sits over the Conversation view; the file steps above left the task on Code (native d7a56f5,
  // frame 080: Code selected at weight 600, Conversation unselected at 400), so go back to Conversation first.
  if (tab('Conversation')) await T.click(tab('Conversation'));
  await T.step('Ctrl K', () => T.key('ctrl+k'), () => anyDialog(), { prototype: 'palette' });
  // The palette lists project files under a Files heading (prototype palette()): the tour project has src/math.mjs.
  const mathRow = () => [...(anyDialog()?.querySelectorAll('[role="group"][aria-label="Files"] [role="option"]') ?? [])].find(o => T.visible(o) && /^math\.mjs/.test(o.textContent)) || null;
  await T.step('Ctrl K search', () => T.type('math'), mathRow);
  await T.step('Ctrl K open a file', () => T.click(mathRow()), () => T.editor('src/math.mjs', 'double'));
  await closeDialogs();

  // The status bar items.
  const statusItems = [...(status()?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('aria-label') || b.textContent.trim());
  for (const name of statusItems) {
    await T.step(`status bar ${name}`, () => T.click(T.byLabel(name, status())), () => side() || q('main'));
    await closeDialogs();
  }

  // New chat: the chats home (spec row 1) and each of its choices, then the team task sheet from Ctrl K.
  await T.step('New chat home', () => T.click(T.startsWith('New chat', nav())), () => q('main .c-home'));
  for (const label of [...(q('main .c-home')?.querySelectorAll('[role="radio"]') ?? [])].map((r) => r.textContent.trim()))
    await T.step(`New chat option ${label}`, () => T.click(radioLabel(q('main .c-home'), label)), () => q('main .c-home'), { mayNotChange: true });
  // Run options (plan 3.10, solo part): the prototype New task sheet's run choices live on the chats home, collapsed.
  const runOptions = q('main .c-home details.c-home-run');
  if (runOptions) {
    // The options above end on No folder; the two-model description names Pi's providers only with the folder chosen.
    const inFolder = q('main .c-home [role="radiogroup"][aria-label="Folder"] [role="radio"]');
    if (inFolder && inFolder.getAttribute('aria-checked') !== 'true') await T.click(inFolder);
    await T.step('Run options on the chats home', () => T.click(runOptions.querySelector('summary')), () => q('main .c-home details.c-home-run[open]'));
    await T.click(runOptions.querySelector('summary'));
  }
  // Plan 3.10 is split (Manager decision, 7 Dec; the spec overrides the plan): spec [1]/[22] make the chats home the place
  // a solo chat starts, so the solo run choices (where it runs, when it finishes, two models) are the home's Run options
  // above. The prototype's newtask screen is paired below with Ctrl K → Add a task to a team, which keeps the prototype
  // frame only (820 wide, prompt left, Run with Model and Permissions for On its own right, Start task at the foot); its
  // right column is shorter than the prototype's by design, so the sheet's height differs.
  // The prototype draws its sheets over an open task (its Conversation view), so the New task sheet and Settings are opened
  // over one too; over the chats home every task-view measure behind the sheet is flagged as missing.
  const openTaskBehind = (what) => T.step(`open a task behind ${what}`, () => T.click(document.querySelector('nav[aria-label="Tasks"] [data-task]')),
    () => q('[role="tablist"][aria-label="Task views"]'), { mayNotChange: true });
  await openTaskBehind('the New task sheet');
  await T.step('New task sheet', async () => {
    await T.key('ctrl+k');
    const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Add a task to a team'));
    if (item) return T.click(item);
    await T.key('Escape');
  }, () => dialog('New task') || q('main'), { prototype: 'newtask', mayNotChange: true });
  const sheet = dialog('New task');
  if (sheet) {
    const face = (i) => (i.tagName === 'INPUT' ? i.labels?.[0]?.textContent.trim() : i.textContent.trim());
    const options = [...sheet.querySelectorAll('input[type="radio"], [role="radio"]')].map(face).filter(Boolean);
    // One choice can hide another (In a team hides Subscription): an option that is not on screen is reached by putting
    // back the choices the sheet opened with, the way a person would, never skipped.
    const initial = [...sheet.querySelectorAll('input[type="radio"]:checked, [role="radio"][aria-checked="true"]')].map(face).filter(Boolean);
    for (const opt of options) await T.step(`New task option ${opt}`, async () => {
      if (!radioLabel(anyDialog(), opt)) for (const o of initial) { const l = radioLabel(anyDialog(), o); if (l) await T.click(l); }
      return T.click(radioLabel(anyDialog(), opt));
    }, () => anyDialog(), { mayNotChange: true });
    for (const select of [...sheet.querySelectorAll('select, [role="combobox"]')].slice(0, 4)) {
      await T.step(`New task ${select.getAttribute('aria-label') || 'menu'}`, () => T.click(select), () => anyDialog(), { mayNotChange: true });
      await T.key('Escape');
      if (!anyDialog()) { await T.key('ctrl+k'); const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Add a task to a team')); if (item) await T.click(item); }
    }
  }
  await closeDialogs();

  // Every Settings section.
  const SETTINGS_PROTOTYPE = { Models: 'settings-models', Permissions: 'settings-perm', 'Compaction and retries': 'settings-pi', 'MCP servers': 'settings-mcp',
    Accounts: 'settings-acct', Appearance: 'settings-look', Keyboard: 'settings-keys' };
  await openTaskBehind('Settings');
  await T.step('Settings', () => T.key('ctrl+comma'), () => dialog('Settings'), { prototype: 'settings-models' });
  const sections = [...(dialog('Settings')?.querySelectorAll('[role="tab"]') ?? [])].map(t => t.textContent.trim());
  for (const s of sections) {
    await T.step(`Settings ${s}`, () => T.click([...dialog('Settings').querySelectorAll('[role="tab"]')].find(t => t.textContent.trim() === s)),
      () => q('[role="dialog"][aria-label="Settings"] [role="tabpanel"]'), { mayNotChange: s === sections[0], prototype: SETTINGS_PROTOTYPE[s] || null });
  }
  await closeDialogs();
  // The same two sheets over the chats home as well, so each is proved over the empty state and not only over a task
  // (Manager, 7 Dec).
  await T.step('chats home again', () => T.click(T.startsWith('New chat', nav())), () => q('main .c-home'));
  await T.step('Settings over the chats home', () => T.key('ctrl+comma'), () => dialog('Settings'));
  await closeDialogs();
  await T.step('New task sheet over the chats home', async () => {
    await T.key('ctrl+k');
    const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Add a task to a team'));
    if (item) return T.click(item);
    await T.key('Escape');
  }, () => dialog('New task') || q('main .c-home'), { mayNotChange: true });
  await closeDialogs();

  // The board: plan approval, lanes, lane panel, stop menu, inbox and the new-team wizard.
  await T.step('Board', () => T.click(T.startsWith('Board')), () => q('main'), { prototype: 'board' });
  const approve = T.startsWith('Approve', q('main'));
  if (approve) await T.step('approve the plan', () => T.click(approve), () => q('main'));
  // The channel summary: manager↔lane traffic folds into one line that opens in place (spec row 2).
  const fold = q('main .c-fold');
  if (fold) await T.step('channel fold open', () => T.click(fold), () => q('main .c-chan'));
  // A board lane is a section named "Lane <name>"; its sliders button ("<name> settings") opens the lane panel, and its
  // name opens the lane's own chat in Sessions (spec row 2).
  const laneSel = 'main section[aria-label^="Lane "]';
  const lanes = [...document.querySelectorAll(laneSel)].map(l => l.getAttribute('aria-label').slice(5)).slice(0, 3);
  if (!lanes.length) await T.step('board lanes', null, () => q(laneSel));
  for (const lane of lanes) {
    const panel = () => q(`aside[aria-label="Lane ${CSS.escape(lane)} settings"]`);
    await T.step(`lane ${lane}`, () => T.click(q(`main section[aria-label="Lane ${CSS.escape(lane)}"] button[aria-label="${CSS.escape(lane)} settings"]`)), panel, { prototype: 'lane-panel' });
    const stop = T.startsWith('Stop', panel() || side());
    if (stop) { await T.step(`lane ${lane} stop menu`, () => T.click(stop), () => q('[role="menu"]') || anyDialog() || side()); await closeDialogs(); }
  }
  if (lanes[0]) {
    await T.step(`lane ${lanes[0]} chat`, () => T.click(q(`main section[aria-label="Lane ${CSS.escape(lanes[0])}"] .c-lname`)), () => q('main'));
    if (!q('.c-lanes')) await T.click(T.startsWith('Board'));
  }
  for (const item of [...document.querySelectorAll('main [data-inbox] button, main [aria-label="Waiting on you"] button')].slice(0, 4)) {
    const name = item.textContent.trim() || item.getAttribute('aria-label');
    await T.step(`inbox ${name}`, () => T.click(item), () => q('main'));
    await closeDialogs();
  }
  // Spec row 3: a question with choices pops up as a card (when the fixture has one waiting), and the bell opens Needs you.
  const popup = q('.c-popup[role="dialog"]');
  if (popup) await T.step('decision popup card', null, () => q('.c-popup[role="dialog"]'), { mayNotChange: true });
  const bellButton = q('button[aria-label$="need you"]');
  if (bellButton) { await T.step('needs you sheet', () => T.click(bellButton), () => dialog('Needs you') || anyDialog()); await closeDialogs(); }
  // Spec row 4: PA lists every team of every project; its chat waits for the engine's PA session and says so.
  const paButton = T.byLabel('PA: oversight of every team');
  if (paButton) {
    await T.step('PA oversight', () => T.click(paButton), () => q('aside[aria-label="Side panel"] .c-pa'), { geom: true });
    await T.step('PA fits its panel', null, paFits, { mayNotChange: true });
    await T.click(T.byLabel('PA: oversight of every team'));
    if (!q('.c-lanes') && T.startsWith('Board')) await T.click(T.startsWith('Board'));
  }
  // The ask-before-edits lane's pending edit (Demo data): its needs-you toast, then Open from the toast to the task's
  // conversation with the edit card (Reject / Allow all edits / Allow), compared with the prototype's task-chat.
  const toast = () => q('[role="region"][aria-label="Notifications"]');
  const waitingRow = () => [...document.querySelectorAll('nav[aria-label="Tasks"] [data-task]')].find(b => /Apply edit to/.test(b.textContent));
  // A toast appears only when a task starts waiting while you look elsewhere; in the 900 pass the edit has been waiting
  // since the 1360 pass, so there is no new toast and the waiting task is opened from the list instead (triage, 7 Dec).
  await T.waitFor(() => toast() || null, 300).catch(() => null);
  if (toast()) await T.step('needs-you toast for a pending edit', null, toast, { mayNotChange: true });
  const openFromToast = toast() && T.byLabel('Open', toast()) || (toast() && [...toast().querySelectorAll('button')].find(b => b.textContent.trim() === 'Open'));
  if (openFromToast) await T.step('open the pending edit from the toast', () => T.click(openFromToast), () => q('main .c-card[data-asking="true"]') || q('main'), { prototype: 'task-chat' });
  else if (waitingRow()) await T.step('open the pending edit task', () => T.click(waitingRow()), () => q('main'), { prototype: 'task-chat' });
  // The toast steps leave the board for the task, and New team lives on the board's toolbar.
  if (!T.startsWith('New team')) await T.step('back to the board', () => T.click(T.startsWith('Board')), () => q('.c-lanes') || q('main'), { prototype: 'board' });
  await T.step('New team wizard', () => T.click(T.startsWith('New team')), () => dialog('New team') || anyDialog(), { prototype: 'wizard-0' });
  for (let i = 1; i <= 5 && anyDialog(); i++) {
    const next = T.byLabel('Next', anyDialog());
    if (!next || next.disabled) break;
    await T.step(`wizard step ${i + 1}`, () => T.click(next), () => anyDialog(), { prototype: `wizard-${i}` });
  }
  await closeDialogs();
  await T.step('back to the task', () => T.click(T.startsWith('Board')), () => q('main'));

  // A lane task that delivered its work carries the branch the engine reports (task.branch from the lane's evidence), and
  // the status bar must show it (Manager, 7 Dec: the branch parity row runs on this frame only, so a missing branch display
  // cannot pass the tour silently). The step fails outright when no branch is shown.
  const laneRow = await T.waitFor(() => [...(nav()?.querySelectorAll('[data-task]') ?? [])].find(r => /Demo backlog/.test(r.textContent) && /Ready to review|\+\d/.test(r.textContent)), 400);
  await T.step('lane task with its branch', () => T.click(laneRow || null), () => q('footer[role="contentinfo"] [aria-label^="Branch "]'),
    { mayNotChange: true, prototype: 'task-chat', checks: ['branch'] });

  // The desks.
  for (const desk of ['student', 'researcher', 'developer']) {
    await T.step(`desk ${desk}`, async () => {
      const select = q('select[aria-label="Workspace"]') || q('[aria-label="Workspace"]');
      if (!select) throw Error('no Workspace switch');
      if (select.tagName === 'SELECT') {
        await T.click(select);
        await T.key('Escape');
        const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        set.call(select, desk); select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        return true;
      }
      await T.click(select);
      return T.click(T.byLabel(desk[0].toUpperCase() + desk.slice(1), document, '[role="option"]'));
    }, () => q('main'));
    // A claim is typed before Add claim, so the click adds one and Export then has a notebook to export (frame 135).
    if (desk === 'researcher') await T.step('desk researcher type a claim', async () => {
      const box = [...(q('main')?.querySelectorAll('label') ?? [])].find(l => l.textContent.trim().startsWith('New claim'))?.querySelector('input, textarea');
      if (!box) throw Error('the Research desk has no New claim field');
      await T.click(box);
      return T.type('Tour claim: the README names the demo garden');
    }, () => q('main'));
    if (desk !== 'developer') for (const b of [...(q('main')?.querySelectorAll('button') ?? [])].filter(T.visible).slice(0, 4)) {
      await T.step(`desk ${desk} ${T.label(b)}`, () => T.click(b), () => q('main'), { mayNotChange: true });
      await closeDialogs();
    }
  }
  await T.step('Sessions', () => T.click(T.byLabel('Sessions')), () => q('main'), { geom: true });
  await T.step('back from Sessions', () => T.click(T.byLabel('Sessions')), () => q('main'));

  // Notifications and confirmations.
  const bell = [...document.querySelectorAll('header button')].find(b => /need|notification/i.test(b.getAttribute('aria-label') || ''));
  await T.step('notifications', () => T.click(bell), () => anyDialog() || q('[role="menu"]') || q('[role="region"]'));
  await closeDialogs();
  const themeButton = () => [...document.querySelectorAll('header button')].find(b => /^Switch to /.test(b.getAttribute('aria-label') || ''));
  await T.step('theme switch', () => T.click(themeButton()), () => q('header'));
  await T.step('theme switch back', () => T.click(themeButton()), () => q('header'));
}

async function nativeTour() {
  const T = window.tour;
  T.pass = 'first-run';
  await T.waitFor(() => document.querySelector('main'), 100);
  await new Promise(r => setTimeout(r, 1200));
  const main = () => T.find('main');
  await T.step('first run', null, () => main(), { prototype: null });
  await T.step('Add project sheet', () => T.click(T.byLabel('Add project', main())), () => T.find('[role="dialog"][aria-label="Add project"]'));
  const sheet = () => T.find('[role="dialog"][aria-label="Add project"]');
  await T.step('Add project browse', async () => {
    const changed = await T.click(T.byLabel('Browse', sheet()));
    await T.waitFor(() => { const i = sheet()?.querySelector('input'); return i && i.value.includes('repo'); }, 150);
    return changed;
  }, () => sheet(), { mayNotChange: true });
  await T.step('Add project confirm', () => T.click(T.byLabel('Add project', sheet())), () => T.find('nav[aria-label="Tasks"]'));
  const project = await T.waitFor(() => new URLSearchParams(location.search).get('project'), 100);
  if (!project) throw Error('adding the demo project did not open it');

  T.pass = 'seed';
  const problems = await tourSeed(project);
  // Let the fixture model take the solo tasks and the team's plan to real states before the walk reads them.
  await T.waitFor(() => (T.find('nav[aria-label="Tasks"]')?.querySelectorAll('[data-task]').length ?? 0) >= 6, 300);
  await new Promise(r => setTimeout(r, 15000));
  await T.step('demo data seeded', async () => { if (problems.length) throw Error(problems.join(' | ')); }, () => T.find('nav[aria-label="Tasks"] [data-task]'));

  T.pass = '1360';
  await tourWalk();
  T.pass = '900';
  await T.resize(900, 860);
  // Long after the plan was approved in the 1360 pass, every lane has finished its tasks with team_finish: none may be
  // Blocked (run 4: the fixture's team_finish named no task and four tasks sat under BLOCKED). Grouped by status here.
  await T.step('no team task left blocked', null, () => {
    const labels = [...(T.find('nav[aria-label="Tasks"]')?.querySelectorAll('h2') ?? [])].map(h => h.textContent.trim());
    return labels.length && !labels.some(l => /^blocked/i.test(l)) ? T.find('nav[aria-label="Tasks"]') : null;
  });
  await tourWalk();
  // Back to the full width: every pane has to come back, with nothing left collapsed by the narrow pass.
  T.pass = 'restored';
  // Elroy's screen is 1920x1080 with Tiller maximised, PA open in its panel: PA must fit there too (the private Xvfb is
  // 1920x1080). PA is opened at 1360, where the title bar is settled, and the window then grows with PA open, as his
  // does when maximised; a press right after the resize lands while the title bar is still being laid out (tours 5-7).
  const paShown = () => [...document.querySelectorAll('aside[aria-label="Side panel"] textarea[aria-label="Message PA"]')].some(t => {
    const r = t.getBoundingClientRect();
    if (r.width < 100 || r.left < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === t || t.contains(hit) || hit.closest('form') === t.closest('form')); });
  await T.resize(1360, 860);
  const paWasShown = paShown();
  if (!paWasShown) await T.click(T.byLabel('PA: oversight of every team'));
  window.ipc.postMessage(`TRACE PA before 1920x1080: ${paWasShown ? 'already open' : paShown() ? 'opened at ' + innerWidth : 'still shut after one press at ' + innerWidth}`);
  await T.resize(1920, 1080);
  await T.step('PA at 1920x1080 fits its panel', null, () => paShown() && paFits(), { mayNotChange: true });
  await T.resize(1360, 860);
  if (!paWasShown && paShown()) await T.click(T.byLabel('PA: oversight of every team'));
  await T.step('width restored', null, () => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(T.visible));
  await T.step('open README.md after the resize', async () => {
    const rail = T.find('[role="toolbar"][aria-label="Panels"]');
    const files = rail && [...rail.querySelectorAll('button[data-panel]')].find(b => b.getAttribute('aria-label') === 'Files');
    if (files && files.getAttribute('aria-pressed') !== 'true') await T.click(files);
    const side = [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(T.visible);
    const file = side && await T.waitFor(() => [...side.querySelectorAll('button,[role="treeitem"],a')].find(b => b.textContent.trim() === 'README.md'));
    if (!file) throw Error('Files does not list README.md');
    return T.openKeepingSide(file, 'README.md', 'Demo garden');
  }, () => T.editor('README.md', 'Demo garden'));
  window.ipc.postMessage('PASS');
}

window.addEventListener('DOMContentLoaded', async () => {
  if (window.tourStarted) return;
  window.tourStarted = true;
  try { await nativeTour(); } catch (error) {
    if (error && error.tourUntil) { window.ipc.postMessage('PASS'); return; }
    window.ipc.postMessage('STEP ' + JSON.stringify({ id: 'tour-stopped', name: 'tour stopped', pass: window.tour.pass, at: Date.now(), flags: ['[expect] the tour stopped: ' + ((error && error.message) || error)] }));
    window.ipc.postMessage('PASS');
  }
});
