// Runs inside the desktop WebKit view against the real in-process routes. The app is one page at /: it opens with no
// project, adds one through the Add project sheet and the native folder chooser, then drives the side panels (Files,
// Search, Changes, Terminal; the five still being built show their slot), Connectors in Settings, a project switch and the dark theme. FRAME <name> saves a frame
// when TILLER_NATIVE_FRAMES is set. It shares one init script with teams-walk.js, whose trace() it uses.
const waitFor = async (read, description, attempts = 100) => {
  for (let i = 0; i < attempts; i++) {
    const result = read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(description);
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const shot = async name => { await pause(300); window.ipc.postMessage('FRAME ' + name); await pause(200); };
// Bring an element into the window by scrolling its own scrolling containers (the 0.2 Settings body scrolls on its own).
const reveal = async element => {
  // Scroll each scrolling container directly (smooth scrolling is turned off for the move), centring the element in the
  // part of the container inside the window. Sections above can still be loading and push it down, so this repeats until
  // the element has stayed inside the window for half a second.
  const centre = () => {
    for (let e = element.parentElement; e; e = e.parentElement) {
      if (e.scrollHeight <= e.clientHeight || !/auto|scroll/.test(getComputedStyle(e).overflowY)) continue;
      const box = e.getBoundingClientRect();
      const at = element.getBoundingClientRect();
      const top = Math.max(box.top, 0), bottom = Math.min(box.top + e.clientHeight, window.innerHeight);
      const smooth = e.style.scrollBehavior;
      e.style.scrollBehavior = 'auto';
      e.scrollTop = e.scrollTop + at.top + at.height / 2 - (top + bottom) / 2;
      e.style.scrollBehavior = smooth;
    }
  };
  const inside = () => { const r = element.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; };
  let steady = 0;
  for (let tries = 0; tries < 50 && steady < 5; tries++) {
    if (!inside()) { centre(); steady = 0; } else steady++;
    await pause(100);
  }
  if (!inside()) {
    const r = element.getBoundingClientRect();
    const scrollers = [];
    for (let e = element.parentElement; e; e = e.parentElement) {
      const b = e.getBoundingClientRect();
      if (e.scrollHeight > e.clientHeight) scrollers.push(`${e.tagName.toLowerCase()}.${[...e.classList].join('.')} overflow-y:${getComputedStyle(e).overflowY} ${e.scrollTop}/${e.scrollHeight - e.clientHeight} box ${Math.round(b.top)}-${Math.round(b.bottom)}`);
    }
    throw Error(`Could not scroll ${element.textContent.trim().slice(0, 40)} into the window (top ${Math.round(r.top)}, window ${window.innerHeight}); scrollable ancestors: ${scrollers.join(' | ') || 'none'}`);
  }
};
const named = (root, role, name) => [...root.querySelectorAll(role)].find(e => (e.getAttribute('aria-label') ?? e.textContent.trim()) === name);
const inputValue = (element, value) => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
};
const panelButton = label => document.querySelector(`[role="toolbar"][aria-label="Panels"] button[aria-label="${label}"]`);
const sidePanel = () => document.querySelector('aside[aria-label="Side panel"]');
const openPanel = async label => {
  const toggle = await waitFor(() => panelButton(label), 'The rail has no ' + label + ' button');
  if (toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
  await waitFor(() => panelButton(label).getAttribute('aria-pressed') === 'true' && sidePanel(), label + ' did not open');
  return sidePanel();
};
// A dialog named by aria-label, or by the heading its aria-labelledby points at (the 0.2 popovers).
const sheet = name => [...document.querySelectorAll('[role="dialog"]')].find(d => d.getAttribute('aria-label') === name
  || (d.getAttribute('aria-labelledby') && document.getElementById(d.getAttribute('aria-labelledby'))?.textContent.trim() === name));
// A file opens in the main pane's Code view, in an editor section labelled "Editor <path>"; Markdown may show as a preview,
// so the check reads the words, not the "#". On a miss it says what the Code view held instead.
const editorShows = (path, words, message) => waitFor(() => {
  const ed = document.querySelector(`main [role="tabpanel"][aria-label="Code"]:not([hidden]) section[aria-label="Editor ${path}"]`);
  return ed && ed.textContent.includes(words) ? ed : null;
}, message).catch(error => {
  const code = document.querySelector('main [role="tabpanel"][aria-label="Code"]');
  trace(`Code view ${code ? (code.hidden ? 'hidden' : 'shown') + ', sections: ' + [...code.querySelectorAll('section[aria-label]')].map(s => s.getAttribute('aria-label')).join(', ') + '; text: ' + code.textContent.slice(0, 160) : 'not mounted'}`);
  throw error;
});
const chip = () => document.querySelector('header button[aria-label^="Project "], header button[aria-label="Choose project"]');
// A Mantine segmented choice: a visually hidden radio input whose visible part is its label.
// A segmented option: a [role=radio] pill (prototype .seg); its own face is what a person clicks.
const segment = (root, text) => [...root.querySelectorAll('[role="radio"]')].find(r => r.textContent.trim() === text);
const sidebarNewChat = () => [...document.querySelectorAll('nav[aria-label="Tasks"] button')].find(b => b.textContent.trim().startsWith('New chat'));
const settingsButton = () => document.querySelector('button[aria-label="Settings (Ctrl ,)"]');
const projectsMenu = async () => {
  chip().click();
  return waitFor(() => document.querySelector('[role="menu"][aria-label="Projects"]'), 'The project chip did not open the Projects menu');
};
// A real click: the harness moves the X pointer to the control's centre (or an inset point) and presses and releases
// button 1 through XTest. It passes only if a trusted click reached that control, and records what was under the pointer.
const describeEl = el => el ? el.tagName.toLowerCase() + (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') : 'nothing';
// Opening a file must leave the side panel as it was (prototype openCode: the Code view opens, the panel stays): the same
// panel still picked on the rail, the side panel and rail still on screen, and the same width to the pixel.
const sideState = label => {
  const aside = sidePanel(), rail = document.querySelector('[role="toolbar"][aria-label="Panels"]');
  const r = aside?.getBoundingClientRect(), rr = rail?.getBoundingClientRect();
  return { picked: panelButton(label)?.getAttribute('aria-pressed') === 'true', width: r ? Math.round(r.width) : 0,
    inside: !!r && r.width > 0 && r.right <= innerWidth + 1, rail: !!rr && rr.width > 0 && rr.right <= innerWidth + 1 };
};
const sideKept = (label, before, what) => {
  const after = sideState(label);
  if (!after.picked || !after.inside || !after.rail || Math.abs(after.width - before.width) > 1)
    throw Error(`${what} changed the side panel: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
  return after;
};
async function realClick(el, label, at = 'centre') {
  if (!el) throw Error('Real click: no ' + label + ' on screen');
  const r = el.getBoundingClientRect();
  const x = Math.round(at === 'left-edge' ? r.left + 2 : at === 'right-edge' ? r.right - 3 : r.left + r.width / 2);
  const y = Math.round(r.top + r.height / 2);
  const under = document.elementFromPoint(x, y);
  let received = null, inside = false;
  // Containment is read when the click arrives: a control may swap its own icon in response.
  const seen = e => { if (e.isTrusted && received === null) { received = e.target; inside = el.contains(e.target); } };
  window.addEventListener('click', seen, true);
  window.ipc.postMessage(`POINT ${x} ${y}`);
  await waitFor(() => received, `A real pointer click on ${label} (${at}, ${x},${y}) reached nothing; under the pointer: ${describeEl(under)}`, 40);
  window.removeEventListener('click', seen, true);
  if (!inside) throw Error(`A real pointer click on ${label} (${at}) went to ${describeEl(received)} instead`);
  trace(`Real click on ${label} (${at}, ${x},${y}): under the pointer ${describeEl(under)}, received by ${describeEl(received)}`);
  await pause(150);
}

async function realInput() {
  const main = document.querySelector('main');
  // Tiller opens on the chats home (spec row 1): its composer, the subscription and the mode, Start chat off while empty.
  const t0 = Date.now();
  try {
    await waitFor(() => main.querySelector('h1')?.textContent === 'What do you want to do?', 'Tiller did not open on the chats home');
  } catch (err) {
    // Say what was on screen instead, so a failure names its cause (reading, an engine error, or something else).
    throw Error(`${err.message}; after ${Date.now() - t0} ms the main pane shows: ${JSON.stringify(main.textContent.trim().slice(0, 300))}`);
  }
  trace(`The chats home showed ${Date.now() - t0} ms after the project opened`);
  await realClick(sidebarNewChat(), 'New chat in the sidebar');
  await waitFor(() => document.activeElement === main.querySelector('#c-home-text'), 'New chat did not focus the home composer on a real click');
  await shot('real-home-light');
  const start = named(main, 'button', 'Start chat');
  if (!start.disabled) throw Error('Start chat is on with an empty composer');
  // The model comes from Pi (e523861): the picker's provider groups and models are what the engine reports from Pi's
  // get_available_models right now, never a fixed GPT/Claude pair, each model labelled with Pi's own name for it. Since 0.2
  // the picker is a themed menu: a button named "Model: ..." that opens a menu with one group per provider.
  const catalog = await (await fetch('/api/settings/pi/models')).json();
  const familiar = { 'openai-codex': 'ChatGPT', 'claude-code-cli': 'Claude' };
  const expected = [['openai-codex', catalog.gpt], ['claude-code-cli', catalog.claude]].filter(([, ids]) => ids && ids.length)
    .map(([p, ids]) => [familiar[p], ['Pi default', ...ids.map(id => catalog.available?.find(r => r.provider === p && r.id === id)?.name?.trim() || id)]]);
  const trigger = () => main.querySelector('button[aria-label^="Model: "]');
  if (expected.length) {
    await realClick(await waitFor(trigger, 'The chats home shows no model picker though Pi lists models'), 'the model picker');
    const menu = await waitFor(() => document.querySelector('[role="menu"][aria-label="Model"]'), 'The model picker did not open on a real click');
    const shown = [...menu.querySelectorAll('[role="group"]')].map((g) => [g.getAttribute('aria-label'), [...g.querySelectorAll('[role="menuitem"]')].map((o) => o.textContent.trim())]);
    for (const [group, options] of shown) {
      const want = expected.find(([name]) => name === group);
      if (!want) throw Error(`The model picker shows a provider Pi does not list: ${group}`);
      const stray = options.filter((o) => !want[1].includes(o));
      if (stray.length) throw Error(`The model picker shows models Pi does not list under ${group}: ${JSON.stringify(stray)}`);
    }
    const missing = expected.filter(([name]) => !shown.some(([group]) => group === name)).map(([name]) => name);
    if (missing.length) throw Error(`The model picker leaves out providers Pi lists: ${JSON.stringify(missing)}`);
    trace(`The model picker lists Pi's models: ${JSON.stringify(shown)}`);
    await realClick(trigger(), 'the model picker, to close it');
    await waitFor(() => !document.querySelector('[role="menu"][aria-label="Model"]'), 'The model picker did not close on a second click');
  } else {
    // A machine with no sign-in: Pi lists no models, so the home must not offer a picker with nothing in it.
    await new Promise((done) => setTimeout(done, 1000));
    if (trigger()) throw Error('The chats home offers a model picker though Pi lists no models');
    trace('Pi lists no models here, and the home offers none');
  }
  let dialog;
  // The bell, at its centre and at its left edge; then its neighbour, the theme toggle.
  const bell = () => document.querySelector('button[aria-label$="need you"]');
  for (const at of ['centre', 'left-edge']) {
    await realClick(bell(), 'the bell', at);
    dialog = await waitFor(() => sheet('Needs you'), 'The bell did not open Needs you on a real click (' + at + ')');
    if (!dialog.textContent.includes('Nothing needs you right now.')) throw Error('Needs you is not empty with no tasks');
    // Needs you is a popover under the bell (0.2): the bell closes it again.
    await realClick(bell(), 'the bell, to close Needs you', at);
    await waitFor(() => !sheet('Needs you'), 'The bell did not close Needs you');
  }
  const theme = () => document.querySelector('button[aria-label^="Switch to"]');
  await realClick(theme(), 'the theme toggle', 'right-edge');
  await waitFor(() => document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark', 'The theme toggle did not switch to dark on a real click');
  await realClick(theme(), 'the theme toggle');
  await waitFor(() => document.documentElement.getAttribute('data-mantine-color-scheme') === 'light', 'The theme toggle did not switch back to light');
  // The project chip opens its menu; a real click outside it dismisses it.
  await realClick(chip(), 'the project chip');
  await waitFor(() => document.querySelector('[role="menu"][aria-label="Projects"]'), 'The chip did not open the Projects menu on a real click');
  window.ipc.postMessage(`POINT ${Math.round(main.getBoundingClientRect().left + 300)} ${Math.round(main.getBoundingClientRect().bottom - 60)}`);
  await waitFor(() => !document.querySelector('[role="menu"][aria-label="Projects"]'), 'A real click outside did not dismiss the Projects menu');
  // A rail button and Settings.
  await realClick(panelButton('Files'), 'the Files rail button');
  await waitFor(() => panelButton('Files').getAttribute('aria-pressed') === 'true', 'The Files rail button did not open Files on a real click');
  // Resting on a rail icon must not raise a native tooltip window over the next icon; the next icon takes the click.
  const filesRect = panelButton('Files').getBoundingClientRect();
  window.ipc.postMessage(`HOVER ${Math.round(filesRect.left + filesRect.width / 2)} ${Math.round(filesRect.top + filesRect.height / 2)}`);
  await pause(1500);
  window.ipc.postMessage('NOTOOLTIP resting on the Files rail icon');
  await realClick(panelButton('Search'), 'the Search rail button after resting on Files');
  await waitFor(() => panelButton('Search').getAttribute('aria-pressed') === 'true', 'Search did not open after resting on Files');
  await realClick(settingsButton(), 'Settings');
  dialog = await waitFor(() => sheet('Settings'), 'Settings did not open on a real click');
  for (const section of ['Pi launch', 'Compaction and retries', 'Project overrides', 'Project resources', 'Packages', 'Diagnostics', 'MCP servers', 'Harness', 'Operations', 'Background tasks', 'Schedules', 'Workspace backup']) {
    const tab = named(dialog, '[role="tab"]', section);
    if (!tab) throw Error('Missing Settings section: ' + section);
    tab.scrollIntoView({ block: 'nearest' });
    await pause(100);
    await realClick(tab, 'Settings ' + section);
    await waitFor(() => dialog.querySelector(`[role="tabpanel"][aria-label="${section}"]`), section + ' did not open');
    await shot('settings-' + section.toLowerCase().replace(/[^a-z0-9]+/g, '-')); 
  }
  const closeSettings = named(dialog, 'button', 'Close');
  closeSettings.scrollIntoView({ block: 'nearest' });
  await realClick(closeSettings, 'Close on Settings');
  await waitFor(() => !sheet('Settings'), 'Close did not close Settings');
  trace('Real pointer input: New task, its Close, the bell (centre and edge), the theme toggle (edge and centre), the chip and an outside dismiss, the Files rail button and Settings all reacted');
}

// Elroy, 8 Dec, on the preview (1360x860): "its message box is bigger than sidebar". The composer and every control in it
// stay inside PA's panel: the 1360 column, that column dragged to its narrowest, and the drawer below 1000 px. Called with
// PA open in the side panel; leaves it open at 1360. Shared by the smoke and the PA walk (TILLER_VERIFY_PA).
async function paComposerFits(tag = 'composer', expect = null) {
  const paPanel = () => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(a => a.querySelector('textarea[aria-label="Message PA"]'));
  const paFits = async (why, name) => {
    const panel = await waitFor(paPanel, `${why}: PA is not open in the side panel`, 100);
    await pause(400);
    // The panel's own room: the side panel (or its drawer) up to the icon rail beside it, which is not PA's space.
    const area = (panel.querySelector('[data-drawer="true"]') ?? panel).getBoundingClientRect();
    const rail = panel.querySelector('[role="toolbar"][aria-label="Panels"]')?.getBoundingClientRect();
    const edge = { left: area.left, right: rail && rail.left > area.left + 100 ? Math.min(area.right, rail.left) : area.right };
    const form = panel.querySelector('form.c-pa-box'), box = form.getBoundingClientRect();
    const name_ = el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : '')
      + (el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : el.textContent.trim() ? ` "${el.textContent.trim().slice(0, 20)}"` : '');
    // Every element PA draws in its panel, not only the composer (Manager, 8 Dec): chips, the model choice, the log rows.
    // An element inside a scroller counts at its own width, since a row wider than the panel scrolls sideways. The icon
    // rail is not PA's, and a screen-reader-only span has no box a person sees.
    const pick = panel.querySelector('button[aria-label^="Model: "]');
    const pickWidth = pick ? Math.round(pick.getBoundingClientRect().width) : null;
    const drawn = [...(panel.querySelector('[data-drawer="true"]') ?? panel).querySelectorAll('*')]
      .filter(el => !el.closest('[role="toolbar"][aria-label="Panels"]') && !el.closest('.c-sr'));
    const outside = drawn.map(el => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width > 1 && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5));
    // Text that runs past its own box (a long unbroken path in a log row) leaves the box's rectangle unchanged, so the
    // content is measured too: wider than its box and not cut short on purpose (overflow hidden, as an ellipsis is).
    const spills = drawn.filter(el => el.tagName !== 'SELECT' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden');
    const detail = `window ${innerWidth}x${innerHeight}, panel ${Math.round(edge.left)} to ${Math.round(edge.right)} (${Math.round(edge.right - edge.left)} px), composer ${Math.round(box.left)} to ${Math.round(box.right)}, model choice ${pickWidth} px`;
    await shot(name);
    const found = [];
    if (edge.right > innerWidth + 0.5) found.push(`PA's panel ends past the window`);
    if (outside.length) found.push(`${outside.length} element(s) go past the panel: ` + outside.slice(0, 6).map(([el, r]) => `${name_(el)} ${Math.round(r.left)} to ${Math.round(r.right)}`).join(', '));
    if (spills.length) found.push(`${spills.length} element(s) hold content wider than themselves: ` + spills.slice(0, 6).map(el => `${name_(el)} ${el.scrollWidth} in ${el.clientWidth}`).join(', '));
    // PA's composer is the one every chat has (Elroy, 8 Dec): the model as a chip and the round arrow send.
    const send = form.querySelector('button[type="submit"]');
    if (!send?.classList.contains('c-send') || send.getAttribute('aria-label') !== 'Send') found.push(`the send is not the chats' round arrow (c-send) but ${send?.className.split(' ').find(c => c.includes('Button')) ?? send?.className}`);
    if (pick && !pick.classList.contains('c-chip')) found.push(`the model choice is a field, not the chats' chip: ${pick.className}`);
    if (pick && send) {
      const a = pick.getBoundingClientRect(), b = send.getBoundingClientRect();
      if (Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 6) found.push(`the send wraps onto its own row below the model chip (chip ${Math.round(a.top)} to ${Math.round(a.bottom)}, send ${Math.round(b.top)} to ${Math.round(b.bottom)})`);
    }
    // The working row while PA replies stays one line (Elroy, 8 Dec: "Thinking · Pi default (claude-code-cli)" wrapped).
    const line = panel.querySelector('[role="status"][aria-label="Agent working"] .c-working-line');
    if (line) {
      const lh = parseFloat(getComputedStyle(line).lineHeight) || 20, h = line.getBoundingClientRect().height;
      if (h > lh * 1.5) found.push(`the working row wraps onto ${Math.round(h / lh)} lines (${Math.round(h)} px): "${line.textContent.trim()}"`);
    }
    // The conversation fills the panel down to the composer and shows its newest row (the working row while PA replies),
    // as every chat follows its newest row (Elroy, 7 Dec: "it doesnt scroll auto to the most recent").
    const log = panel.querySelector('[role="log"][aria-label="PA conversation"]');
    if (log) {
      const lr = log.getBoundingClientRect();
      if (box.top - lr.bottom > 40) found.push(`the conversation stops ${Math.round(box.top - lr.bottom)} px above the composer, leaving a blank gap`);
      const newest = log.querySelector('[role="status"][aria-label="Agent working"]') ?? log.lastElementChild;
      const nr = newest?.getBoundingClientRect();
      if (nr && nr.height > 0 && (nr.top < lr.top - 1 || nr.bottom > lr.bottom + 1)) found.push(`the newest row ("${newest.textContent.trim().slice(0, 30)}") is scrolled out of view (${Math.round(nr.top)} to ${Math.round(nr.bottom)} in a log ${Math.round(lr.top)} to ${Math.round(lr.bottom)})`);
    }
    if (expect) found.push(...expect(panel));
    if (found.length) { problems.push(`${why} (${detail}): ${found.join('; ')}`); trace(`FAIL ${why} (${detail}): ${found.join('; ')}`); return; }
    trace(`${why}: ${detail}; every one of the ${drawn.length} elements in PA's panel and its content is inside it; send is the round arrow`);
  };
  const problems = [];
  await paFits(`PA (${tag}) at 1360, side panel column`, `pa-${tag}-1360`);
  const sideDivider = document.querySelector('[role="separator"][aria-label="Resize the side panel"]');
  const sideKey = 'react-resizable-panels:tiller.panes:side:main:right', keptLayout = localStorage.getItem(sideKey);
  if (sideDivider) {
    const r = sideDivider.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    let released = false; const up = e => { if (e.isTrusted) released = true; };
    window.addEventListener('pointerup', up, true);
    window.ipc.postMessage(`DRAG ${x} ${y} ${x + 600} ${y}`);
    try { await waitFor(() => released, 'The side panel divider drag was never released', 60); } finally { window.removeEventListener('pointerup', up, true); }
    await paFits(`PA (${tag}) at 1360, side panel dragged to its narrowest`, `pa-${tag}-1360-narrowest`);
    window.ipc.postMessage(`DRAG ${x + 600} ${y} ${x} ${y}`);
    await pause(1200);
  }
  window.ipc.postMessage('RESIZE 900 860');
  await waitFor(() => Math.abs(innerWidth - 900) < 4, 'The window did not resize to 900 wide', 80);
  await pause(600);
  // Below 1000 px other panels become a drawer, but PA stays a column (0.2): open it from its button only if it closed.
  if (!paPanel())
    await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar at 900 wide');
  await paFits(`PA (${tag}) at 900, narrow window`, `pa-${tag}-900`);
  // Elroy's screen is 1920x1080 and Tiller may be maximised there; the private Xvfb screen is 1920x1080 and has no
  // window manager, so the window sized to the whole screen is that maximised window.
  window.ipc.postMessage('RESIZE 1920 1080');
  await waitFor(() => Math.abs(innerWidth - 1920) < 4, 'The window did not resize to 1920 wide', 80);
  await pause(800);
  if (!paPanel()) await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar at 1920 wide');
  await paFits(`PA (${tag}) at 1920x1080 (maximised), side panel column`, `pa-${tag}-1920`);
  window.ipc.postMessage('RESIZE 1360 860');
  await waitFor(() => Math.abs(innerWidth - 1360) < 4, 'The window did not resize back to 1360 wide', 80);
  if (keptLayout !== null) localStorage.setItem(sideKey, keptLayout);
  await pause(800);
  if (!paPanel()) await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar, back at 1360');
  await waitFor(paPanel, 'PA did not come back in the side panel at 1360', 100);
  if (problems.length) throw Error(`PA's panel does not fit at ${problems.length} of the sizes: ` + problems.join(' | '));
}

// Row 4: PA is the engine's own chat (GET /api/pa). A real message is sent from its composer and the engine records it on
// the PA chat; a recommendation (a labelled smoke fixture written where the engine keeps PA's) pops up as a card and stays
// in Needs you, with the engine's own choices. It is left unanswered: only a real PA session can receive the decision.
// PA opens in the side panel beside the open task (Elroy, 7 Dec: "PA should open on the sidebar instead of like a chat on
// its own"); the task stays in the main pane.
async function paSmoke() {
  const taskTitle = document.querySelector('main h1')?.textContent ?? null;
  await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar');
  const main = await waitFor(() => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(a => a.querySelector('textarea[aria-label="Message PA"]')), 'PA did not open in the side panel', 200);
  if (document.querySelector('main textarea[aria-label="Message PA"]')) throw Error('PA opened in the main pane');
  if ((document.querySelector('main h1')?.textContent ?? null) !== taskTitle) throw Error('Opening PA replaced the open task: ' + taskTitle + ' became ' + document.querySelector('main h1')?.textContent);
  const box = await waitFor(() => { const b = main.querySelector('textarea[aria-label="Message PA"]'); return b && (!b.disabled || main.querySelector('#c-pa-why')?.textContent !== 'Opening PA…') && b; }, 'PA did not open', 200);
  if (box.disabled) throw Error('PA could not be opened: ' + (main.querySelector('#c-pa-why')?.textContent ?? 'no reason shown'));
  const pa = await (await fetch('/api/pa')).json();
  const text = 'Smoke: which teams are working?';
  inputValue(box, text);
  named(main, 'button', 'Send').scrollIntoView({ block: 'nearest' });
  await pause(100);
  await shot('pa-before-send');
  await realClick(named(main, 'button', 'Send'), 'Send to PA');
  const chatOf = async () => (await (await fetch('/api/state')).json()).chats.find(c => c.id === pa.chatId);
  let chat = null;
  for (let i = 0; i < 60 && !chat?.messages.some(m => m.text === text); i++) { chat = await chatOf(); if (!chat?.messages.some(m => m.text === text)) await pause(250); }
  if (!chat?.messages.some(m => m.text === text)) throw Error('The engine did not record the message on the PA chat: ' + (main.querySelector('[role="alert"]')?.textContent ?? JSON.stringify(chat?.messages ?? null)));
  await waitFor(() => main.querySelector('[role="log"][aria-label="PA conversation"]')?.textContent.includes(text), 'The PA conversation does not show the sent message', 100);
  trace(`PA chat ${pa.chatId} (${chat.model}): the engine recorded "${text}"; ${chat.messages.length} messages, busy ${chat.busy}; PA is in the side panel beside the task "${taskTitle}"`);
  await shot('pa-chat');
  const projectId = new URLSearchParams(location.search).get('project');
  window.ipc.postMessage('PARECOMMEND ' + projectId);
  const popup = await waitFor(() => { const d = document.querySelector('[role="dialog"][aria-label="A decision for you"]'); return d?.querySelector('article[aria-label="Create Smoke fixture team?"]') && d; }, 'The PA recommendation did not pop up as a card', 150);
  if (!/PA asks/.test(popup.textContent) || !named(popup, 'button', 'Create team') || !named(popup, 'button', 'Do not create')) throw Error('The PA card lacks its asker or the engine\'s choices: ' + popup.textContent);
  await shot('pa-recommendation-card');
  await realClick(named(popup, 'button', 'Later'), 'Later on the PA card');
  await realClick(document.querySelector('button[aria-label$="need you"]'), 'the bell');
  const needs = await waitFor(() => sheet('Needs you')?.querySelector('article[aria-label="Create Smoke fixture team?"]') && sheet('Needs you'), 'Needs you does not list the PA recommendation');
  await shot('pa-needs-you');
  await realClick(document.querySelector('button[aria-label$="need you"]'), 'the bell, to close Needs you');
  await waitFor(() => !sheet('Needs you'), 'The bell did not close Needs you');
  trace('PA recommendation (smoke fixture) popped up from PA with Create team / Do not create and stays in Needs you');
  // The recommendation also waits on top of PA's side panel, above its conversation.
  await waitFor(() => main.querySelector('article[aria-label="Create Smoke fixture team?"]'), 'PA\'s side panel does not show the waiting recommendation');
  await shot('pa-side-recommendation');
  await paComposerFits();
  await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar, to close it');
  await waitFor(() => !document.querySelector('textarea[aria-label="Message PA"]'), 'The PA button did not close PA');
  // PA has one way in, its panel (Manager, 7 Dec): its chat, which now has messages, is not a row in the task list.
  await pause(2500);
  if (document.querySelector(`nav[aria-label="Tasks"] [data-task="chat:${CSS.escape(pa.chatId)}"]`)) throw Error('PA\'s chat is listed as a task');
  trace(`PA's chat ${pa.chatId} is not listed among the tasks`);
}

const menuItem = (menu, start) => [...menu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent.startsWith(start));

async function addProject(path, browse) {
  const dialog = await waitFor(() => sheet('Add project'), 'The Add project sheet did not open');
  const field = dialog.querySelector('#c-project-folder');
  if (browse) {
    const pick = named(dialog, 'button', 'Browse');
    if (!pick) throw Error('Add project offers no Browse in the desktop');
    pick.click();
    await waitFor(() => field.value === path, 'The native folder chooser did not fill the project folder', 200);
    trace('Add project: the native folder chooser filled ' + path);
  } else {
    inputValue(field, path);
  }
  return dialog;
}

async function calmSmoke() {
  await waitFor(settingsButton, 'The app did not open');
  const main = document.querySelector('main');
  await waitFor(() => main.querySelector('h1')?.textContent.includes('No project yet'), 'With no project the app did not show its empty state');
  if (/workspace/i.test(main.textContent)) throw Error('The empty state still offers the old workspace');
  trace('The app opens at / on the empty state with Add project');
  await shot('empty-light');

  named(main, 'button', 'Add project').click();
  let dialog = await addProject(window.testProject, true);
  await shot('add-project-light');
  named(dialog, 'button', 'Add project').click();
  await waitFor(() => !sheet('Add project') && chip()?.getAttribute('aria-label') === 'Project repo', 'The added project did not open in place')
    .catch(error => {
      trace('After Add project: sheet ' + (sheet('Add project') ? 'open, alert: ' + (sheet('Add project').querySelector('[role="alert"]')?.textContent ?? 'none') : 'closed')
        + '; chip ' + chip()?.getAttribute('aria-label') + '; main ' + document.querySelector('main')?.textContent.slice(0, 200) + '; at ' + location.pathname + location.search);
      throw error;
    });
  if (new URLSearchParams(location.search).get('project') === null) throw Error('The open project is not in ?project=');
  if (location.pathname !== '/' && location.pathname !== '/index.html') throw Error('Adding a project left the page: ' + location.pathname);
  trace('Add project registered the folder and opened it in place (' + location.search + ')');
  await realInput();

  let panel = await openPanel('Files');
  const files = await waitFor(() => panel.querySelector('ul[aria-label="Project files"]'), 'Files did not list the project');
  await waitFor(() => named(files, 'button', 'README.md'), 'Files does not list README.md');
  await shot('files-light');
  const filesBefore = sideState('Files');
  await realClick(named(files, 'button', 'README.md'), 'README.md in the Files panel');
  await editorShows('README.md', 'Desktop Markdown', 'A click on README.md in Files did not open it in the Code view');
  const filesAfter = sideKept('Files', filesBefore, 'Opening README.md from Files');
  trace(`Files listed the project and opened README.md in the Code view; Files stayed open at ${filesAfter.width}px with the rail on screen`);
  await shot('file-view-light');

  panel = await openPanel('Search');
  inputValue(panel.querySelector('input[aria-label="Search file contents"]'), 'Lavender');
  await waitFor(() => !named(panel, 'button', 'Search').disabled, 'Search stayed disabled');
  named(panel, 'button', 'Search').click();
  const hit = await waitFor(() => [...panel.querySelectorAll('ul[aria-label="Matches"] button')].find(b => b.textContent.startsWith('course.md:1')), 'Search found no hit in course.md', 200);
  await shot('search-light');
  const searchBefore = sideState('Search');
  hit.click();
  await editorShows('course.md', 'Lavender grows', 'A search hit did not open its file in the Code view');
  const searchAfter = sideKept('Search', searchBefore, 'Opening a search hit');
  trace(`Search found course.md:1 and the hit opened the file in the Code view; Search stayed open at ${searchAfter.width}px`);

  panel = await openPanel('Terminal');
  // The terminal is a real shell in the project folder (Elroy, 7 Dec: "an actual terminal, not a place to run shit"): it
  // opens one by itself, takes typing, runs an interactive program and stops it with Ctrl-C.
  await waitFor(() => panel.querySelector('[role="tab"][aria-selected="true"]'), 'The terminal opened no shell by itself', 200);
  const termTabs = panel.querySelectorAll('[role="tablist"][aria-label="Terminal tabs"] [role="tab"]').length;
  if (termTabs !== 1) throw Error('Opening the terminal made ' + termTabs + ' shells');
  const screenOf = () => panel.querySelector('[aria-label="Terminal"]');
  await waitFor(() => screenOf()?.querySelector('.xterm-screen, canvas, .xterm-rows'), 'The terminal drew no screen', 200);
  const termBg = getComputedStyle(screenOf()).backgroundColor;
  await realClick(screenOf(), 'the terminal screen');
  window.ipc.postMessage('TYPE cat course.md');
  await waitFor(() => (screenOf()?.textContent ?? '').includes('Lavender grows best'), 'The terminal command produced no output', 300)
    .catch(error => { trace('Terminal screen reads: ' + (screenOf()?.textContent ?? 'nothing').slice(-200)); throw error; });
  trace('Terminal ran a command in the project folder and showed its output');
  // An interactive program: cat with no file echoes each typed line until Ctrl-C.
  window.ipc.postMessage('TYPE cat');
  await pause(400);
  window.ipc.postMessage('TYPE typed into cat');
  const count = (text, part) => text.split(part).length - 1;
  await waitFor(() => count(screenOf()?.textContent ?? '', 'typed into cat') >= 2, 'cat did not echo the typed line back', 300)
    .catch(error => { trace('Terminal screen reads: ' + (screenOf()?.textContent ?? 'nothing').slice(-200)); throw error; });
  await shot('terminal-cat');
  window.ipc.postMessage('KEY ctrl+c');
  await waitFor(() => /\^C/.test(screenOf()?.textContent ?? ''), 'Ctrl-C did not reach cat', 300)
    .catch(error => { trace('Terminal screen reads: ' + (screenOf()?.textContent ?? 'nothing').slice(-200)); throw error; });
  window.ipc.postMessage('TYPE echo back-at-the-prompt');
  await waitFor(() => count(screenOf()?.textContent ?? '', 'back-at-the-prompt') >= 2, 'The shell did not come back after Ctrl-C', 300)
    .catch(error => { trace('Terminal screen reads: ' + (screenOf()?.textContent ?? 'nothing').slice(-200)); throw error; });
  trace(`Terminal: one shell opened by itself; cat echoed a typed line, Ctrl-C stopped it and the shell answered again; screen background ${termBg}`);
  await shot('terminal-light');
  // The Code view's bottom pane opens on the same real terminal, not a one-command runner.
  const bottom = document.querySelector('section[aria-label="Bottom pane"]');
  if (bottom) {
    if (bottom.querySelector('input[aria-label="Command"]')) throw Error('The bottom pane still has the one-command runner');
    const bottomScreen = await waitFor(() => bottom.querySelector('[aria-label="Terminal"] .xterm-rows'), 'The bottom pane shows no terminal screen', 200);
    await waitFor(() => (bottomScreen.textContent ?? '').includes('back-at-the-prompt'), 'The bottom pane terminal is not the project shell', 200);
    await shot('bottom-terminal');
    trace('Bottom pane: the same project shell, drawn by xterm');
  } else trace('Bottom pane: not on screen in this view');

  await openPanel('Changes');
  await shot('changes-light');

  // Every panel is real now (Preview took the last slot): each must show its own content, never "Coming in this build."
  const real = [];
  for (const label of ['Preview', 'Comments', 'History', 'Context', 'Usage']) {
    const opened = await openPanel(label);
    const body = await waitFor(() => { const t = opened.textContent.replace(label, '').trim(); return t.length > 0 ? t : null; }, label + ' opened empty');
    if (body.includes('Coming in this build.')) throw Error(label + ' still says it is coming in this build');
    real.push(`${label}: "${body.slice(0, 60)}"`);
  }
  trace('Real panels: ' + real.join('; '));
  // Panel names beside the rail icons: a real click shows them, and the choice is kept under tiller.railNames.
  await realClick(named(document, 'button', 'Show panel names'), 'Show panel names on the rail');
  await waitFor(() => named(document, 'button', 'Hide panel names') && panelButton('Usage')?.textContent === 'Usage', 'The rail did not show its panel names');
  if (localStorage.getItem('tiller.railNames') !== 'true') throw Error('The panel names choice was not kept: ' + localStorage.getItem('tiller.railNames'));
  await shot('rail-names-light');
  await realClick(named(document, 'button', 'Hide panel names'), 'Hide panel names on the rail');
  await waitFor(() => named(document, 'button', 'Show panel names') && panelButton('Usage')?.textContent === '', 'The rail did not hide its panel names');
  trace('Rail panel names shown and hidden with real clicks; the choice is kept under tiller.railNames');

  // Integrations moved from the rail to Settings (plan 3.7) and became Connectors (row 6): every account the engine
  // connects, in its order, with the script connectors, keys and ticket board shown disabled with their reasons.
  settingsButton().click();
  const intoSettings = await waitFor(() => sheet('Settings'), 'Settings did not open for Connectors');
  [...intoSettings.querySelectorAll('[role="tab"]')].find(t => t.textContent === 'Connectors').click();
  panel = await waitFor(() => intoSettings.querySelector('[role="tabpanel"][aria-label="Connectors"]'), 'Settings has no Connectors section');
  // 0.2: the services this build can connect are rows under Services, in the engine's order; the ones it cannot share
  // one "Not built in yet" line (Jira and Confluence come as ready connectors further down instead).
  const known = [['github', 'GitHub'], ['slack', 'Slack'], ['jira', 'Jira'], ['gmail', 'Gmail'], ['calendar', 'Google Calendar'],
    ['linear', 'Linear'], ['figma', 'Figma'], ['confluence', 'Confluence'], ['bitbucket', 'Bitbucket']];
  const integrations = await (await fetch('/api/integrations')).json();
  const wantRows = known.filter(([tool]) => integrations[tool]?.available).map(([, name]) => name);
  const wantUnbuilt = known.filter(([tool]) => integrations[tool] && !integrations[tool].available && tool !== 'jira' && tool !== 'confluence').map(([, name]) => name);
  const accounts = await waitFor(() => {
    const list = panel.querySelector('ul[aria-label="Services"]');
    return (list || !wantRows.length) && [...(list?.querySelectorAll(':scope > li') ?? [])].map(e => e.getAttribute('aria-label'));
  }, 'Connectors did not read the engine\'s services', 200);
  if (accounts.slice(0, wantRows.length).join() !== wantRows.join()) throw Error('Connectors listed ' + accounts.join() + ', the engine connects ' + wantRows.join());
  const unbuiltLine = panel.querySelector('[aria-label="Not available in this build"]')?.textContent ?? '';
  const notNamed = wantUnbuilt.filter(name => !unbuiltLine.includes(name));
  if (notNamed.length) throw Error('Connectors does not say these are not built in: ' + notNamed.join());
  trace(`Connectors: services ${JSON.stringify(accounts)}; not built in: ${JSON.stringify(wantUnbuilt)}`);
  // Row 6: a script connector and a key are added through the engine (POST /api/connectors/scripts, PUT /api/keys/{name});
  // the key's value is write-only and never shown. Without Jira the ticket board is an empty state with the reason.
  const region = name => [...panel.querySelectorAll('section')].find(x => x.querySelector('h3')?.textContent === name);
  const field = (sec, label) => [...sec.querySelectorAll('input')].find(i => i.labels?.[0]?.textContent === label || i.getAttribute('aria-label') === label);
  const scriptsSec = region('Your script connectors');
  inputValue(field(scriptsSec, 'Name'), 'smoke-script');
  inputValue(field(scriptsSec, 'Command'), '/usr/bin/true');
  inputValue(field(scriptsSec, 'Keys it needs'), 'TILLER_SMOKE_KEY');
  await reveal(named(scriptsSec, 'button', 'Add connector'));
  await pause(100);
  await realClick(named(scriptsSec, 'button', 'Add connector'), 'Add connector');
  await waitFor(() => scriptsSec.querySelector('ul[aria-label="Script connectors"]')?.textContent.includes('smoke-script') || scriptsSec.querySelector('[role="alert"]'), 'Add connector got no answer from the engine', 100);
  if (scriptsSec.querySelector('[role="alert"]')) throw Error('The engine refused the script connector: ' + scriptsSec.querySelector('[role="alert"]').textContent);
  const listed = (await (await fetch('/api/connectors/scripts')).json()).scripts;
  if (!listed.some(x => x.name === 'smoke-script' && x.command === '/usr/bin/true' && x.keys.join() === 'TILLER_SMOKE_KEY'))
    throw Error('The engine does not list the added script connector: ' + JSON.stringify(listed));
  trace('Script connector added through the engine: ' + JSON.stringify(listed));
  const keysSec = region('Keys');
  const fixtureValue = 'smoke-fixture-value-never-shown';
  // Every response the page reads from here to the end of the step is kept, so the check covers every route, not one.
  const seen = [];
  const pageFetch = window.fetch;
  window.fetch = async (...args) => { const r = await pageFetch(...args); seen.push([String(args[0]), await r.clone().text()]); return r; };
  try {
    inputValue(field(keysSec, 'Key name'), 'TILLER_SMOKE_KEY');
    inputValue(field(keysSec, 'Key value'), fixtureValue);
    await reveal(named(keysSec, 'button', 'Save key'));
    await pause(100);
    await realClick(named(keysSec, 'button', 'Save key'), 'Save key');
    const keyOutcome = await waitFor(() => keysSec.querySelector('ul[aria-label="Stored keys"]')?.textContent.includes('TILLER_SMOKE_KEY') ? 'stored'
      : keysSec.querySelector('[role="alert"]')?.textContent, 'Save key got no answer from the engine', 150);
    if (keyOutcome !== 'stored') throw Error('The engine did not store the key in the test keyring: ' + keyOutcome);
    const put = seen.find(([url]) => url === '/api/keys/TILLER_SMOKE_KEY');
    if (!put || JSON.stringify(JSON.parse(put[1])) !== JSON.stringify({ name: 'TILLER_SMOKE_KEY', stored: true })) throw Error('PUT /api/keys/TILLER_SMOKE_KEY answered ' + (put?.[1] ?? 'nothing'));
    const listedKeys = (await (await fetch('/api/keys')).json()).keys;
    if (!listedKeys.some(k => k.name === 'TILLER_SMOKE_KEY' && k.usedBy.includes('smoke-script'))) throw Error('GET /api/keys does not list the key with its script: ' + JSON.stringify(listedKeys));
    if (field(keysSec, 'Key value').value !== '') throw Error('The key value stayed in the field after the engine stored it');
    const leaks = [['the page text', document.body.innerText], ['the DOM', document.documentElement.outerHTML], ...seen.map(([url, body]) => ['the response of ' + url, body])]
      .filter(([, text]) => text.includes(fixtureValue)).map(([where]) => where);
    if (leaks.length) throw Error('The stored key value appears in ' + leaks.join(', '));
    trace(`Key TILLER_SMOKE_KEY stored in the test keyring (PUT answered ${put[1]}); GET /api/keys lists ${JSON.stringify(listedKeys)}; the value is in none of the page text, the DOM or ${seen.length} route responses (${[...new Set(seen.map(([u]) => u))].join(', ')})`);
  } finally { window.fetch = pageFetch; }
  const board = region('Ticket board');
  if (!/Jira is not connected, so there is no board to show\.|This build cannot show a Jira board yet\./.test(board.textContent)) throw Error('Ticket board without Jira: ' + board.textContent);
  trace('Ticket board without Jira: ' + board.textContent);
  await shot('connectors-light');
  // Phone access (row 7) reads the engine's own state through POST /api/phone {action:'status'}; it is never turned on here.
  [...intoSettings.querySelectorAll('[role="tab"]')].find(t => t.textContent === 'Phone access').click();
  const phone = await waitFor(() => intoSettings.querySelector('[role="tabpanel"][aria-label="Phone access"]'), 'Settings has no Phone access section');
  const phoneState = await waitFor(() => /Phone access is off\.|Open http:\/\/100\./.test(phone.textContent) && phone.textContent, 'Phone access did not read the engine\'s state', 100);
  if (!phone.querySelector('button[disabled][aria-describedby="c-ts-why"]')) throw Error('Phone access: the Tailscale sign-in is not shown disabled with its reason');
  trace('Phone access read the engine: ' + (/Phone access is off\./.test(phoneState) ? 'off' : 'on, with its tailnet address') + '; Tailscale sign-in disabled with the reason');
  await shot('phone-access-light');
  named(intoSettings, 'button', 'Close').click();
  await waitFor(() => !sheet('Settings'), 'Settings did not close after Connectors');

  settingsButton().click();
  const settings = await waitFor(() => sheet('Settings'), 'Settings did not open');
  const models = await waitFor(() => {
    const body = settings.querySelector('[role="tabpanel"][aria-label="Models"]');
    return body && !body.textContent.includes('Reading Pi') && body;
  }, 'Settings did not read Pi’s models', 300);
  if (models.querySelector('[role="alert"]')) throw Error('Pi models: ' + models.querySelector('[role="alert"]').textContent);
  trace('Settings read the bundled Pi models: ' + [...models.querySelectorAll('.c-palette-item')].map(r => r.textContent).join(' | '));
  await shot('settings-light');
  named(settings, 'button', 'Close').click();
  await waitFor(() => !sheet('Settings'), 'Settings did not close');

  menuItem(await projectsMenu(), 'Add project').click();
  dialog = await addProject(window.testTerminalProject, false);
  named(dialog, 'button', 'Add project').click();
  await waitFor(() => !sheet('Add project') && chip()?.getAttribute('aria-label') === 'Project terminal-fixture', 'A typed folder did not open as a second project');
  const menu = await projectsMenu();
  const items = [...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent);
  menuItem(menu, 'repo').click();
  await waitFor(() => chip()?.getAttribute('aria-label') === 'Project repo', 'Switching back to repo failed');
  if (JSON.parse(localStorage.getItem('tiller.selection') ?? '{}').project !== new URLSearchParams(location.search).get('project'))
    throw Error('The picked project was not remembered');
  trace('Switched projects from the chip (' + items.join(', ') + ') and the pick was remembered');

  await panes();
  await soloTask();
  await paSmoke();

  // Plan 2a: the theme is Mantine's colour scheme, kept under tiller.theme; switched with a real click.
  await realClick(named(document, 'button', 'Switch to Dark'), 'Switch to Dark in the title bar');
  await waitFor(() => named(document, 'button', 'Switch to Light') && document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark',
    'The dark theme did not apply through Mantine: ' + document.documentElement.getAttribute('data-mantine-color-scheme'));
  if (localStorage.getItem('tiller.theme') !== 'dark') throw Error('The dark theme was not kept under tiller.theme: ' + localStorage.getItem('tiller.theme'));
  trace('Switch to Dark (real click) set Mantine\'s colour scheme to dark and kept it under tiller.theme');
  for (const label of ['Files', 'Search', 'Changes', 'Comments', 'History', 'Terminal', 'Context', 'Usage', 'Preview']) {
    await openPanel(label);
    await shot(label.toLowerCase() + '-dark');
  }
  menuItem(await projectsMenu(), 'Add project').click();
  dialog = await waitFor(() => sheet('Add project'), 'Add project did not open in dark');
  await shot('add-project-dark');
  named(dialog, 'button', 'Cancel').click();
  await waitFor(() => !sheet('Add project'), 'Add project did not close');
  settingsButton().click();
  await waitFor(() => sheet('Settings')?.querySelector('[role="tabpanel"][aria-label="Models"] .c-palette-item'), 'Settings did not reopen in dark', 300);
  await shot('settings-dark');
  trace('Dark theme frames taken for every panel, Add project and Settings');
  window.ipc.postMessage('PASS');
}

// Plan 2a and 3.2: the task list, main pane and side panel resize by dragging their dividers, and the sizes are saved.
// A real pointer drag (XTest press, move, release) on the task list divider, then back.
async function panes() {
  const nav = document.querySelector('nav[aria-label="Tasks"]');
  const divider = await waitFor(() => document.querySelector('[role="separator"][aria-label="Resize the task list"]'), 'No divider beside the task list');
  // 0.2: the side panel, and its divider, are there only while a panel is open; the saved layout is keyed by the panes shown.
  // The side panel's aside always holds the rail; a panel column (and its divider) is there only while a panel is open.
  const sideOpen = !!document.querySelector('[role="separator"][aria-label="Resize the side panel"]');
  await shot('frame-light');
  const key = `react-resizable-panels:tiller.panes:side:main${sideOpen ? ':right' : ''}`;
  const drag = async (dx, why) => {
    const r = divider.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const before = nav.getBoundingClientRect().width;
    // The harness moves in ten steps and releases last; a width near the target can still be mid-drag with the button
    // held (native a42eec7: the next real click landed on the divider at 276px). So the step waits for the drag's own
    // trusted release, then for the width to hold still for half a second, before anything else is clicked.
    let released = false;
    const up = e => { if (e.isTrusted) released = true; };
    window.addEventListener('pointerup', up, true);
    window.ipc.postMessage(`DRAG ${x} ${y} ${x + dx} ${y}`);
    try {
      await waitFor(() => released, `${why}: the real drag of the task list divider was never released`, 60);
    } finally { window.removeEventListener('pointerup', up, true); }
    let after = nav.getBoundingClientRect().width, still = 0;
    for (let i = 0; i < 40 && still < 5; i++) { await pause(100); const w = nav.getBoundingClientRect().width; still = w === after ? still + 1 : 0; after = w; }
    if (still < 5) throw Error(`${why}: the task list width never settled after the drag (last ${after}px)`);
    if (Math.abs(after - before - dx) > 12) throw Error(`${why}: dragging the task list divider by ${dx}px moved it from ${before} to ${after}`);
    return [before, after];
  };
  const [w0, w1] = await drag(80, 'Widen');
  const saved = await waitFor(() => localStorage.getItem(key), 'The widened layout was not saved under ' + key);
  await shot('frame-panes-widened');
  const [, w2] = await drag(-80, 'Narrow back');
  trace(`Dragged the task list divider with the real pointer: ${Math.round(w0)}px to ${Math.round(w1)}px (saved ${saved}) and back to ${Math.round(w2)}px`);
}

// Audit #6: a solo task started from New task opens its own conversation with what you asked, and a follow-up reaches
// the engine, whose answer (accepted, or the reason it was not sent) shows where it was typed. Clicks are real pointer
// input; text is set as typing would set it.
async function soloTask() {
  const main = document.querySelector('main');
  const title = 'Write notes.txt with one line.';
  await realClick(sidebarNewChat(), 'New chat in the sidebar');
  const home = await waitFor(() => main.querySelector('#c-home-text'), 'New chat did not open the chats home');
  inputValue(home, title);
  // Spec row 1: the chat starts in the mode picked on the home, and the engine reports that mode on the run it started.
  await realClick(segment(main, 'Plan'), 'Plan mode on the chats home');
  await waitFor(() => segment(main, 'Plan')?.getAttribute('aria-checked') === 'true', 'A real click did not pick Plan mode for the new chat');
  // The model is chosen with real keys (Manager on b2626f7): Tab from the composer reaches the picker, ArrowDown moves it
  // off Pi's default to Pi's first listed model, and Enter in the composer starts the chat. The proof is the model id the
  // engine recorded on the chat it started, read back from /api/state, not the request the page sent.
  await realClick(home, 'the chats home composer');
  // 0.2: the picker is a themed menu. Tab reaches its button, Enter opens it, Down moves past Pi's default to a model,
  // Enter takes it. The button names the model; Pi's catalog maps that name back to the id the engine must record.
  const picker = () => main.querySelector('button[aria-label^="Model: "]');
  for (let i = 0; i < 12 && document.activeElement !== picker(); i++) { window.ipc.postMessage('KEY Tab'); await pause(150); }
  if (document.activeElement !== picker()) throw Error('Real Tab presses from the composer never reached the model picker; focus is on ' + describeEl(document.activeElement));
  const before = picker().getAttribute('aria-label');
  window.ipc.postMessage('KEY Return');
  const menu = await waitFor(() => document.querySelector('[role="menu"][aria-label="Model"]'), 'Enter on the focused model picker did not open it', 30);
  const item = () => document.activeElement?.closest?.('[role="menuitem"]');
  for (let i = 0; i < 8 && !(item() && menu.contains(item()) && item().closest('[role="group"]') && item().textContent.trim() !== 'Pi default'); i++) {
    window.ipc.postMessage('KEY Down'); await pause(150);
  }
  const picked = item();
  if (!picked || picked.textContent.trim() === 'Pi default') throw Error('ArrowDown in the open model menu never reached a model; focus is on ' + describeEl(document.activeElement));
  const pickedName = picked.textContent.trim();
  const pickedGroup = picked.closest('[role="group"]').getAttribute('aria-label');
  window.ipc.postMessage('KEY Return');
  await waitFor(() => picker()?.getAttribute('aria-label') !== before && picker().getAttribute('aria-label').endsWith(pickedName), `Enter on ${pickedName} did not choose it (the picker still reads ${picker()?.getAttribute('aria-label')})`, 30);
  const providerOf = { ChatGPT: 'openai-codex', Claude: 'claude-code-cli' };
  const chosenProvider = providerOf[pickedGroup] ?? pickedGroup;
  const catalogNow = await (await fetch('/api/settings/pi/models')).json();
  const chosenModel = catalogNow.available?.find(r => r.provider === chosenProvider && (r.name?.trim() || r.id) === pickedName)?.id ?? pickedName;
  trace(`Real keys chose ${chosenProvider}/${chosenModel} in the model picker (was ${before})`);
  await shot('solo-model-chosen');
  await realClick(home, 'the chats home composer');
  window.ipc.postMessage('KEY Return');
  await waitFor(() => !main.querySelector('#c-home-text') || main.querySelector('#c-home-text').value === '', 'Enter in the composer did not start the solo chat: ' + (main.querySelector('.c-home [role="alert"]')?.textContent ?? 'no reason shown'));
  const row = await waitFor(() => [...document.querySelectorAll('nav[aria-label="Tasks"] [data-task]')].find(b => b.textContent.includes(title)), 'The solo task did not appear in the task list');
  await realClick(row, 'the solo task in the task list');
  const log = await waitFor(() => main.querySelector('[role="log"][aria-label="Conversation"]'), 'The solo task did not open its own conversation');
  await waitFor(() => log.textContent.includes(title), 'The solo conversation does not show the task you started: ' + log.textContent.slice(0, 200));
  await shot('solo-conversation');
  // The engine applied Plan to this run, and the open chat's own mode switch changes the chat's mode in the engine.
  const state = await (await fetch('/api/state')).json();
  const started = state.runs.find(r => r.id === row.getAttribute('data-task'));
  if (started?.permission !== 'plan_first') throw Error(`The engine started the chat in ${started?.permission ?? 'no reported mode'}, not plan_first`);
  const recordedId = state.chats.find(c => c.id === started.chat_id)?.model_id ?? null;
  if (recordedId !== chosenModel) throw Error(`The engine recorded model id ${recordedId} on the chat, not the ${chosenModel} chosen by keyboard`);
  trace(`The engine recorded model id ${recordedId} on chat ${started.chat_id} (run ${started.id}, model ${started.model})`);
  const chip = await waitFor(() => main.querySelector('button[aria-label^="Permission mode for this chat: Plan"]'), 'The open chat shows no mode switch reading Plan');
  await realClick(chip, 'the open chat mode switch');
  const chatMode = async () => (await (await fetch('/api/state')).json()).chats.find(c => c.id === started.chat_id)?.mode;
  let mode = null;
  for (let i = 0; i < 40 && mode !== 'allow_all'; i++) { mode = await chatMode(); if (mode !== 'allow_all') await new Promise(r => setTimeout(r, 250)); }
  if (mode !== 'allow_all') throw Error(`The mode switch did not change the chat in the engine: it reports ${mode}`);
  await waitFor(() => main.querySelector('button[aria-label^="Permission mode for this chat: Full auto"]'), 'The open chat does not show the mode the engine applied');
  trace(`Started in Plan (run permission ${started.permission}); the open chat switch moved the engine chat to ${mode}`);
  // Audit #13: the model chip names the model the engine recorded on this run, never a frame-wide default.
  const runId = row.getAttribute('data-task');
  const recorded = (await (await fetch('/api/state')).json()).runs.find(r => r.id === runId)?.model;
  if (!recorded) throw Error('The engine state has no run ' + runId);
  // 0.2: the chip names the chat's own model by Pi's name for it (the model recorded above), not the run's provider family.
  const names = [pickedName, recorded];
  await waitFor(() => [...main.querySelectorAll('.c-crow .c-chip')].some(c => names.some(n => c.textContent === n || c.textContent.startsWith(n + ', handed over from'))),
    `The solo conversation does not name the chat's model ${pickedName}: ${[...main.querySelectorAll('.c-crow .c-chip')].map(c => c.textContent).join(' | ')}`);
  trace(`Solo conversation names the chat's own model "${pickedName}" (run model ${recorded})`);
  // Step 4 fold-ins: the header chip names the run's model, the sidebar footer counts the tasks and names the Pi version
  // the engine reports, and the side panel divider is one 1px line with no pane border beside it.
  const details = main.querySelector('[role="group"][aria-label="Task details"]');
  // 0.2: the header names the chat's model by its id (or name); 0.1 named the run's provider family.
  await waitFor(() => [...details.children].some(c => [recorded, chosenModel, pickedName].some(n => c.textContent.endsWith(n))), `The task header has no chip naming ${chosenModel}: ${details.textContent}`);
  const foot = document.querySelector('nav[aria-label="Tasks"] [role="note"][aria-label="Task totals"]');
  const rows = document.querySelectorAll('nav[aria-label="Tasks"] [data-task]').length;
  const pi = (await (await fetch('/api/settings/pi')).json()).version ?? null;
  await waitFor(() => new RegExp(`^(?:\\d+ running · )?${rows} tasks?${pi ? 'Pi ' + pi.replace(/\./g, '\\.') : ''}$`).test(foot.textContent),
    `The sidebar footer does not count ${rows} tasks${pi ? ' and name Pi ' + pi : ''}: ${foot.textContent}`);
  const sideDivider = document.querySelector('[role="separator"][aria-label="Resize the side panel"]');
  const aside = document.querySelector('aside[aria-label="Side panel"]');
  if (Math.round(sideDivider.getBoundingClientRect().width) !== 1 || getComputedStyle(aside).borderLeftWidth !== '0px')
    throw Error(`The side panel divider is not a single 1px line: separator ${sideDivider.getBoundingClientRect().width}px, panel border ${getComputedStyle(aside).borderLeftWidth}`);
  trace(`Header chip names ${chosenModel}; footer reads "${foot.textContent}" (Pi version from the engine: ${pi ?? 'none'}); side divider is one 1px line`);
  const box = main.querySelector('textarea[aria-label="Message"]');
  const feed = main.querySelector('[role="log"][aria-label="Conversation"]');
  const claudeFailure = /Tiller could not start Claude Code|Claude needs a subscription sign-in/g;
  const failuresBefore = (feed.textContent.match(claudeFailure) ?? []).length;
  inputValue(box, 'Also add a title line.');
  await realClick(named(main, 'button', 'Send'), 'Send in the solo conversation');
  // Elroy, 7 Dec: a sign of life between Send and the reply. The agent row must be on screen within 1 s of the send,
  // before any reply arrives; its frame is saved the moment it shows (FRAME working-row).
  const sentAt = performance.now();
  const working = await waitFor(() => main.querySelector('[role="status"][aria-label="Agent working"]') ??
    ((feed.textContent.match(claudeFailure) ?? []).length > failuresBefore ? 'failed' : null),
    'Neither agent row nor the new engine error appeared within 1 s of Send', 10);
  window.ipc.postMessage('FRAME working-row');
  if (working === 'failed') trace(`The engine error appeared ${Math.round(performance.now() - sentAt)} ms after Send`);
  else {
    trace(`Agent row ${Math.round(performance.now() - sentAt)} ms after Send: "${working.textContent.trim()}" (dots ${working.querySelector('.c-typing') ? 'shown' : 'missing'})`);
    if (!working.querySelector('.c-typing')) throw Error('The agent row has no working dots');
  }
  const outcome = await waitFor(() => (box.value === '' ? 'accepted by the engine' : main.querySelector('.c-composer [role="alert"]')?.textContent), 'The follow-up got no answer from the engine', 150);
  trace(`Solo task "${title}" started from New task, opened its own conversation (${row.getAttribute('data-task')}); the follow-up was ${outcome}`);
  // Manager, 7 Dec: on a chat the engine cannot run (this one is blocked without a Claude subscription), the agent row must give
  // way to what the engine reports, not spin to the 2-minute stall. Measured: how long the row stays and what follows it.
  const feedBefore = main.querySelectorAll('[role="log"][aria-label="Conversation"] > *').length;
  const rowGone = await waitFor(() => !main.querySelector('[role="status"][aria-label="Agent working"]') && Math.round(performance.now() - sentAt), 'The agent row was still up 15 s after a follow-up to a blocked chat', 150).catch(e => { trace(e.message); return null; });
  const blockedFeed = main.querySelector('[role="log"][aria-label="Conversation"]');
  const feedTail = [...blockedFeed.children].slice(Math.max(0, feedBefore - 2)).map(c => c.textContent.trim().slice(0, 90)).join(' | ');
  window.ipc.postMessage('FRAME working-row-gone');
  trace(`Blocked chat: the agent row ${rowGone == null ? 'stayed past 15 s' : 'went ' + rowGone + ' ms after Send'}; the feed ends: ${feedTail}`);
  if (rowGone == null) throw Error('The agent row stayed over a chat the engine could not run');
  // Audit #11: Code opens a file the task changed or, with none, the project's file chooser; a pick opens that file.
  const tabs = main.querySelector('[role="tablist"][aria-label="Task views"]');
  await realClick([...tabs.querySelectorAll('[role="tab"]')].find(t => t.textContent.startsWith('Code')), 'the Code tab');
  const code = await waitFor(() => main.querySelector('[role="tabpanel"][aria-label="Code"]'), 'The Code tab did not open');
  // A file shows as an editor labelled "Editor <path>"; the "Code workspace" section around it is not a file.
  const opened = await waitFor(() => code.querySelector('section[aria-label^="Editor "]') ?? code.querySelector('ul[aria-label="Project files"] button'), 'Code shows neither a file nor the file chooser', 150);
  if (opened.tagName === 'BUTTON') {
    // With no file open the chooser shows the tree open and ready (Manager, 7 Dec): no folded section to open first.
    if (code.querySelector('details:not([open]) ul[aria-label="Project files"]')) throw Error('The Code tab hides its file tree in a closed section while no file is open');
    named(code, 'button', 'README.md')?.scrollIntoView({ block: 'center' });
    await realClick(named(code, 'button', 'README.md'), 'README.md in the Code tab chooser');
    await editorShows('README.md', 'Desktop Markdown', 'Code did not open README.md from its chooser');
  }
  const file = code.querySelector('section[aria-label^="Editor "]').getAttribute('aria-label').slice('Editor '.length);
  await shot('code-tab');
  trace(`Code tab opened ${file} ${opened.tagName === 'BUTTON' ? 'from its chooser (the task changed no file)' : 'as the file the task changed'}`);
  await realClick([...tabs.querySelectorAll('[role="tab"]')].find(t => t.textContent.startsWith('Conversation')), 'the Conversation tab');
}

window.addEventListener('DOMContentLoaded', async () => {
  try {
    if (window.verifyTeams) await teamsWalk();
    else await calmSmoke();
  } catch (error) { window.ipc.postMessage(String(error)); }
});
