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
  const inside = () => {
    const r = element.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) return false;
    for (let e = element.parentElement; e; e = e.parentElement) {
      if (!/auto|scroll|hidden|clip/.test(getComputedStyle(e).overflowY)) continue;
      const box = e.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) return false;
    }
    return true;
  };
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
async function realClick(el, label, at = 'centre', sameTarget = () => false) {
  if (!el) throw Error('Real click: no ' + label + ' on screen');
  const r = el.getBoundingClientRect();
  const x = Math.round(at === 'left-edge' ? r.left + 2 : at === 'right-edge' ? r.right - 3 : r.left + r.width / 2);
  const y = Math.round(r.top + r.height / 2);
  const under = document.elementFromPoint(x, y);
  let received = null, inside = false;
  // Containment is read when the click arrives: a control may swap its own icon in response.
  const seen = e => { if (e.isTrusted && received === null) { received = e.target; inside = el.contains(e.target) || sameTarget(e.target); } };
  window.addEventListener('click', seen, true);
  window.ipc.postMessage(`POINT ${x} ${y}`);
  await waitFor(() => received, `A real pointer click on ${label} (${at}, ${x},${y}) reached nothing; under the pointer: ${describeEl(under)}`, 40);
  window.removeEventListener('click', seen, true);
  if (!inside) throw Error(`A real pointer click on ${label} (${at}, ${x},${y}) went to ${describeEl(received)} instead; initially under pointer: ${describeEl(under)}`);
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
  if (window.verifyMcpSettings) {
    trace('The local MCP test uses a fixture model provider');
  } else if (expected.length) {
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
  const openSettingsSection = async name => {
    const tab = named(dialog, '[role="tab"]', name);
    tab.scrollIntoView({ block: 'nearest' });
    await realClick(tab, 'Settings ' + name);
    return waitFor(() => dialog.querySelector(`[role="tabpanel"][aria-label="${name}"]`), name + ' did not open');
  };
  const verifyVariableSave = async () => {
    let tools, mcp;
        const addVariableServer = await fetch('/api/connectors', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'fixturevars',type:'stdio',command:'/usr/bin/true',args:[],trusted:true})});
        if (!addVariableServer.ok) throw Error('Could not create disposable variable server: ' + await addVariableServer.text());
        const reopenVariableServer = async () => {
          await openSettingsSection('Appearance');
          tools = await openSettingsSection('Tools & connections');
          const manageServers = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing for variable test');
          await reveal(manageServers); await realClick(manageServers, 'Open MCP setup for variable draft');
          mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen for variable draft');
          const servers = await waitFor(() => named(mcp, 'summary', 'Configured servers'), 'Configured servers missing for variable draft');
          if (!servers.parentElement.open) { await reveal(servers); await realClick(servers, 'Open configured servers for variable draft'); }
          return waitFor(() => mcp.querySelector('section[aria-label="fixturevars"]'), 'Disposable variable server missing');
        };
        let variableCard = await reopenVariableServer();
        const addVariable = named(variableCard, 'button', 'Add variable to fixturevars');
        await reveal(addVariable); await realClick(addVariable, 'Start disposable variable draft');
        inputValue(variableCard.querySelector('input[aria-label="New variable name"]'), 'FIXTURE_TOKEN');
        inputValue(variableCard.querySelector('input[aria-label="New variable value"]'), 'fixture-variable-value');
        variableCard = await reopenVariableServer();
        const resumeVariable = await waitFor(() => named(variableCard, 'button', 'Resume variable to fixturevars'), 'Variable draft was not offered after navigation');
        await reveal(resumeVariable); await realClick(resumeVariable, 'Resume disposable variable draft');
        if (variableCard.querySelector('input[aria-label="New variable value"]')?.value !== 'fixture-variable-value') throw Error('Variable draft was lost');
        const variableFetch = window.fetch;
        let releaseVariable;
        window.fetch = function(input, init) {
          if (input === '/api/connectors/server/fixturevars' && init?.body && JSON.parse(init.body).action === 'add_variable') return variableFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseVariable = () => resolve(response); }));
          return variableFetch.apply(this, arguments);
        };
        const saveVariable = named(variableCard, 'button', 'Save variable');
        await reveal(saveVariable); await realClick(saveVariable, 'Save disposable variable');
        await waitFor(() => releaseVariable && variableCard.textContent.includes('Saving variable change for fixturevars'), 'Variable save did not stay pending');
        variableCard = await reopenVariableServer();
        trace('Reopened the variable server while its save response is held');
        await waitFor(() => variableCard.textContent.includes('Saving variable change for fixturevars') && named(variableCard, 'button', 'Resume variable to fixturevars')?.disabled, 'Variable save was lost after navigation');
        trace('The variable save and its disabled draft control remain visible');
        await reveal(variableCard); await shot('mcp-variable-save-pending');
        trace('Captured the pending variable save; releasing its response');
        releaseVariable(); window.fetch = variableFetch;
        variableCard = await waitFor(() => {
          const current = document.querySelector('section[aria-label="MCP servers"] section[aria-label="fixturevars"]');
          const add = current && named(current, 'button', 'Add variable to fixturevars');
          return current?.textContent.includes('FIXTURE_TOKEN') && add && !add.disabled ? current : null;
        }, 'Saved variable did not appear after the server list refreshed');
        mcp = variableCard.closest('section[aria-label="MCP servers"]');
        const serverList = variableCard.closest('details');
        if (serverList && !serverList.open) {
          const summary = serverList.querySelector('summary');
          await reveal(summary); await realClick(summary, 'Reopen configured servers after the variable save');
        }
        if (document.body.innerHTML.includes('fixture-variable-value')) throw Error('Saved variable value remained visible');
        const removeVariableServer = named(variableCard, 'button', 'Remove');
        await reveal(removeVariableServer); await realClick(removeVariableServer, 'Remove disposable variable server');
        const confirmVariableRemoval = await waitFor(() => variableCard.querySelector('[role="dialog"][aria-label="Remove MCP server"]'), 'Variable server removal confirmation missing');
        await reveal(confirmVariableRemoval); await realClick(named(confirmVariableRemoval, 'button', 'Remove server'), 'Confirm variable server removal');
        try {
          await waitFor(() => !mcp.querySelector('section[aria-label="fixturevars"]'), 'Disposable variable server was not removed');
        } catch (error) {
          await shot('mcp-variable-removal-failed');
          throw Error(`${error.message}: ${mcp.textContent.replace(/\s+/g, ' ').slice(-1600)}`);
        }
        const openServers = named(mcp, 'summary', 'Configured servers');
        if (openServers.parentElement.open) { await reveal(openServers); await realClick(openServers, 'Close fixture variable server list'); }
        trace('A variable draft and pending save survived navigation; its saved secret stayed hidden');
  };
  if (window.verifyVariableOnly) { await verifyVariableSave(); return; }
  if (!window.verifySettings) {
  for (const section of ['Models', 'Accounts', 'Permissions', 'Phone access', 'Pi launch', 'Compaction and retries', 'Project overrides', 'Diagnostics', 'Tools & connections', 'Project resources', 'Packages', 'Harness', 'Operations', 'Background tasks', 'Schedules', 'Appearance', 'Keyboard', 'Gaming mode', 'Workspace backup']) {
    const tab = named(dialog, '[role="tab"]', section);
    if (!tab) throw Error('Missing Settings section: ' + section);
    tab.scrollIntoView({ block: 'nearest' });
    await pause(100);
    await realClick(tab, 'Settings ' + section);
    await waitFor(() => dialog.querySelector(`[role="tabpanel"][aria-label="${section}"]`), section + ' did not open');
    await shot('settings-' + section.toLowerCase().replace(/[^a-z0-9]+/g, '-')); 
  }
  let overrides = await openSettingsSection('Project overrides');
  const overrideValue = () => overrides.querySelector('input[aria-label="Value"]');
  inputValue(await waitFor(overrideValue, 'Project override did not load'), '2345');
  await waitFor(() => overrides.textContent.includes('Unsaved changes'), 'The project override did not become an unsaved draft');
  await openSettingsSection('Pi launch');
  overrides = await openSettingsSection('Project overrides');
  await waitFor(() => overrideValue()?.value.replace(/\s/g, '') === '2345', 'Changing settings pages lost the project override draft');
  await shot('project-override-unsaved');
  const closeSettings = named(dialog, 'button', 'Close');
  closeSettings.scrollIntoView({ block: 'nearest' });
  await realClick(closeSettings, 'Close on Settings');
  await waitFor(() => !sheet('Settings'), 'Close did not close Settings');
  await realClick(settingsButton(), 'Reopen Settings');
  dialog = await waitFor(() => sheet('Settings'), 'Settings did not reopen');
  overrides = await openSettingsSection('Project overrides');
  await waitFor(() => overrideValue()?.value.replace(/\s/g, '') === '2345', 'Closing Settings lost the project override draft');
  const discardOverride = named(overrides, 'button', 'Discard unsaved change');
  await reveal(discardOverride); await realClick(discardOverride, 'Discard project override draft');
  await waitFor(() => !overrides.textContent.includes('Unsaved changes'), 'The project override draft was not discarded');
  const beforePi = (await (await fetch('/api/settings/pi')).json()).settings;
  let launch = await openSettingsSection('Pi launch');
  let skills = await waitFor(() => launch.querySelector('input[role="switch"][aria-label="Skills"]'), 'Pi launch did not show Skills');
  const track = skills.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
  await reveal(track);
  await realClick(track, 'Change Pi Skills');
  await waitFor(() => launch.textContent.includes('Unsaved changes'), 'Pi launch did not show an unsaved edit');
  const models = await openSettingsSection('Models');
  const thinking = await waitFor(() => models.querySelector('input[aria-label="Build thinking"]'), 'Model profiles did not load');
  await reveal(thinking);
  await realClick(thinking, 'Build thinking choice');
  const nextThinking = beforePi.profiles.build.thinking === 'low' ? 'high' : 'low';
  await shot('build-thinking-menu');
  const choice = await waitFor(() => [...document.querySelectorAll('[role="listbox"][aria-label="Build thinking"] [role="option"]')].find(o => {
    const r = o.getBoundingClientRect();
    return o.textContent.trim() === `Thinking: ${nextThinking}` && r.width > 0 && r.height > 0 && o.contains(document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)));
  }), 'Visible Build thinking choice did not open');
  await realClick(choice, 'Select build thinking');
  const saveModels = named(models, 'button', 'Save model profiles');
  await reveal(saveModels);
  await realClick(saveModels, 'Save model profiles');
  await waitFor(() => models.textContent.includes('Model profiles saved.'), 'Model profile save did not finish');
  let savedPi = (await (await fetch('/api/settings/pi')).json()).settings;
  if (savedPi.profiles.build.thinking !== nextThinking || savedPi.skills !== beforePi.skills) throw Error('Saving models changed the unsaved launch setting or failed to save thinking');
  launch = await openSettingsSection('Pi launch');
  skills = await waitFor(() => launch.querySelector('input[role="switch"][aria-label="Skills"]'), 'Pi launch did not reopen');
  if (skills.checked === beforePi.skills) throw Error('Changing settings pages lost the Skills draft');
  await shot('pi-launch-draft');
  await realClick(named(dialog, 'button', 'Close'), 'Close Settings with Pi launch draft');
  await waitFor(() => !sheet('Settings'), 'Settings did not close with a Pi launch draft');
  await realClick(settingsButton(), 'Reopen Settings with Pi launch draft');
  dialog = await waitFor(() => sheet('Settings'), 'Settings did not reopen with a Pi launch draft');
  launch = await openSettingsSection('Pi launch');
  skills = await waitFor(() => launch.querySelector('input[role="switch"][aria-label="Skills"]'), 'Pi launch did not reload');
  if (skills.checked === beforePi.skills) throw Error('Closing Settings lost the Skills draft');
  const saveLaunch = named(launch, 'button', 'Save Pi launch settings');
  await reveal(saveLaunch);
  await realClick(saveLaunch, 'Save Pi launch settings');
  await waitFor(() => launch.textContent.includes('Pi launch settings saved.'), 'Pi launch save did not finish');
  savedPi = (await (await fetch('/api/settings/pi')).json()).settings;
  if (savedPi.profiles.build.thinking !== nextThinking || savedPi.skills === beforePi.skills) throw Error('Saving Pi launch reverted the model or failed to save Skills');
  let runtime = await openSettingsSection('Compaction and retries');
  const retryInput = () => runtime.querySelector('input[aria-label="Maximum retries"]');
  const beforeRuntime = (await (await fetch('/api/settings/pi/runtime')).json()).overrides;
  const nextRetries = beforeRuntime.retry?.maxRetries === 3 ? 4 : 3;
  inputValue(await waitFor(retryInput, 'Runtime settings did not load'), String(nextRetries));
  await waitFor(() => runtime.textContent.includes('Unsaved changes.'), 'Runtime edit did not become a draft');
  await openSettingsSection('Pi launch');
  runtime = await openSettingsSection('Compaction and retries');
  await waitFor(() => retryInput()?.value === String(nextRetries), 'Changing pages lost the runtime draft');
  await shot('pi-runtime-draft');
  await realClick(named(dialog, 'button', 'Close'), 'Close Settings with runtime draft');
  await waitFor(() => !sheet('Settings'), 'Settings did not close with runtime draft');
  await realClick(settingsButton(), 'Reopen Settings with runtime draft');
  dialog = await waitFor(() => sheet('Settings'), 'Settings did not reopen with runtime draft');
  runtime = await openSettingsSection('Compaction and retries');
  await waitFor(() => retryInput()?.value === String(nextRetries), 'Closing Settings lost the runtime draft');
  let saveRuntime = named(runtime, 'button', 'Save Pi runtime settings');
  await reveal(saveRuntime);
  await realClick(saveRuntime, 'Save Pi runtime settings');
  await waitFor(() => runtime.textContent.includes('Pi runtime settings saved.'), 'Runtime save did not finish');
  let savedRuntime = (await (await fetch('/api/settings/pi/runtime')).json()).overrides;
  if (savedRuntime.retry?.maxRetries !== nextRetries || JSON.stringify(savedRuntime.compaction) !== JSON.stringify(beforeRuntime.compaction)) throw Error('Runtime save lost another option or failed to save retries');
  await reveal(retryInput());
  inputValue(retryInput(), '');
  saveRuntime = named(runtime, 'button', 'Save Pi runtime settings');
  await reveal(saveRuntime);
  await realClick(saveRuntime, 'Reset Pi retry limit to default');
  await waitFor(() => runtime.textContent.includes('Pi runtime settings saved.'), 'Runtime reset did not finish');
  savedRuntime = (await (await fetch('/api/settings/pi/runtime')).json()).overrides;
  if (savedRuntime.retry?.maxRetries !== undefined) throw Error('Runtime retry limit did not reset to Pi default');
  const beforeHarness = (await (await fetch('/api/settings/harness')).json()).settings;
  let harness = await openSettingsSection('Harness');
  const managerPrompt = () => harness.querySelector('textarea[aria-label="Manager instructions"]');
  const instruction = 'Coordinate this disposable test team carefully.';
  inputValue(await waitFor(managerPrompt, 'Harness instructions did not load'), instruction);
  await waitFor(() => harness.textContent.includes('Unsaved changes.'), 'Harness edit did not become a draft');
  await openSettingsSection('Pi launch');
  harness = await openSettingsSection('Harness');
  await waitFor(() => managerPrompt()?.value === instruction, 'Changing pages lost the harness draft');
  await shot('harness-draft');
  await realClick(named(dialog, 'button', 'Close'), 'Close Settings with harness draft');
  await waitFor(() => !sheet('Settings'), 'Settings did not close with harness draft');
  await realClick(settingsButton(), 'Reopen Settings with harness draft');
  dialog = await waitFor(() => sheet('Settings'), 'Settings did not reopen with harness draft');
  harness = await openSettingsSection('Harness');
  await waitFor(() => managerPrompt()?.value === instruction, 'Closing Settings lost the harness draft');
  const saveHarness = named(harness, 'button', 'Save harness settings');
  await reveal(saveHarness);
  await realClick(saveHarness, 'Save harness settings');
  await waitFor(() => harness.textContent.includes('Harness settings saved.'), 'Harness save did not finish');
  const savedHarness = (await (await fetch('/api/settings/harness')).json()).settings;
  if (savedHarness.manager_prompt !== instruction || savedHarness.system_prompt !== beforeHarness.system_prompt) throw Error('Harness save lost another instruction or failed to save the manager instruction');
  let operations = await openSettingsSection('Operations');
  await waitFor(() => operations.querySelector('input[aria-label="Start"]'), 'Operations did not load');
  const pickTime = async (label, value) => {
    const input = operations.querySelector(`input[aria-label="${label}"]`);
    await reveal(input);
    inputValue(input, value);
    return input.value;
  };
  const startTime = await pickTime('Start', '00:15');
  const endTime = await pickTime('End', '00:45');
  const reason = operations.querySelector('input[aria-label="Reason"]');
  inputValue(reason, 'Disposable pause draft');
  const notification = operations.querySelector('input[aria-label="Desktop notifications"]');
  const notificationTrack = notification.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
  await reveal(notificationTrack);
  await realClick(notificationTrack, 'Toggle desktop notifications');
  await waitFor(() => !notification.disabled, 'Desktop notifications did not finish saving');
  if (operations.querySelector('input[aria-label="Start"]').value !== startTime || operations.querySelector('input[aria-label="End"]').value !== endTime) throw Error('Changing notifications erased quiet hours');
  await openSettingsSection('Appearance');
  operations = await openSettingsSection('Operations');
  await waitFor(() => operations.querySelector('input[aria-label="Start"]')?.value === startTime, 'Changing pages erased the quiet hours draft');
  if (operations.querySelector('input[aria-label="End"]').value !== endTime || operations.querySelector('input[aria-label="Reason"]').value !== 'Disposable pause draft') throw Error('Changing pages erased an Operations draft');
  await reveal(named(operations, 'button', 'Save quiet hours'));
  await shot('operations-draft');
  await realClick(named(operations, 'button', 'Save quiet hours'), 'Save quiet hours');
  await waitFor(() => !operations.textContent.includes('Quiet hours have unsaved changes.'), 'Quiet hours did not save');
  const savedOperations = await (await fetch('/api/operations')).json();
  if (JSON.stringify(savedOperations.policy.quiet) !== JSON.stringify(['00:15', '00:45'])) throw Error('Quiet hours did not reach the service');
  const clearQuiet = named(operations, 'button', 'Clear quiet hours');
  await reveal(clearQuiet);
  await realClick(clearQuiet, 'Clear quiet hours');
  await waitFor(() => !named(operations, 'button', 'Clear quiet hours'), 'Quiet hours did not clear');
  const backup = await openSettingsSection('Workspace backup');
  if (!backup.textContent.includes('teams, workspace settings')) throw Error('Backup exclusions are not shown');
  await shot('workspace-backup');
  trace('Operations drafts survived notifications and page changes; quiet hours saved and cleared against the service');
  let packages = await openSettingsSection('Packages');
  const packageSource = () => packages.querySelector('input[aria-label="Package source"]');
  inputValue(await waitFor(packageSource, 'Package source did not load'), 'npm:disposable-draft');
  await openSettingsSection('Appearance');
  packages = await openSettingsSection('Packages');
  await waitFor(() => packageSource()?.value === 'npm:disposable-draft', 'Changing pages lost the package draft');
  await reveal(packageSource());
  await shot('package-draft');
  const phone = await openSettingsSection('Phone access');
  await waitFor(() => phone.textContent.includes('Phone access is off.'), 'Phone access status did not load');
  if (!phone.textContent.includes('bundled Tailscale when available') || named(phone, 'button', 'Sign in to Tailscale')) throw Error('Phone access guidance is outdated');
  await shot('phone-access');
  trace('Package source draft survived switching settings pages; phone access reported the disposable profile status');
  }
  if (window.verifySettings) {
    await realClick(named(dialog, 'button', 'Close'), 'Close Settings to check workspace recovery');
    await waitFor(() => !sheet('Settings'), 'Settings did not close for workspace recovery');
    const originalScopeFetch = window.fetch;
    let failScopeRead = true;
    window.fetch = function(input, init) {
      if (failScopeRead && input === '/api/state' && !init?.body) return Promise.resolve(new Response(JSON.stringify({error:'Fixture workspace unavailable'}), {status:503, headers:{'Content-Type':'application/json'}}));
      return originalScopeFetch.apply(this, arguments);
    };
    await realClick(settingsButton(), 'Reopen Settings with workspace unavailable');
    dialog = await waitFor(() => sheet('Settings'), 'Settings did not reopen for workspace recovery');
    const failedBackgroundScope = await openSettingsSection('Background tasks');
    await waitFor(() => failedBackgroundScope.textContent.includes('Could not load projects and chats: Fixture workspace unavailable'), 'Background tasks hid the workspace error');
    let failedScheduleScope = await openSettingsSection('Schedules');
    await waitFor(() => failedScheduleScope.textContent.includes('Could not load projects and chats: Fixture workspace unavailable'), 'Schedules hid the workspace error');
    const retryScope = named(failedScheduleScope, 'button', 'Retry loading projects and chats');
    await reveal(retryScope); await shot('settings-workspace-retry');
    failScopeRead = false;
    await realClick(retryScope, 'Retry workspace for chat settings');
    await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Schedules"] input[aria-label="Chat"]'), 'Chat picker did not recover after workspace retry');
    failedScheduleScope = dialog.querySelector('[role="tabpanel"][aria-label="Schedules"]');
    window.fetch = originalScopeFetch;
    trace('Background tasks and Schedules showed the shared workspace failure; retry restored the chat picker');
    const visibleRefresh = () => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Refresh projects and chats' && button.getBoundingClientRect().width > 0 && button.isConnected);
    const refreshBefore = await waitFor(() => { const button = visibleRefresh(); return button && !button.disabled && button; }, 'Visible workspace refresh button not ready');
    await reveal(refreshBefore); await shot('settings-visible-workspace-refresh');
    trace('Workspace refresh candidates: ' + JSON.stringify([...document.querySelectorAll('button')].filter(button => button.textContent.trim() === 'Refresh projects and chats').map(button => ({ connected:button.isConnected, rect:button.getBoundingClientRect().toJSON(), disabled:button.disabled, hidden:button.closest('[hidden]') !== null }))));
    let workspaceRefreshRequests = 0;
    window.fetch = function(input, init) { if (input === '/api/state' && !init?.body) workspaceRefreshRequests++; return originalScopeFetch.apply(this, arguments); };
    const refreshClick = await waitFor(() => { const button = visibleRefresh(); return button && !button.disabled && button; }, 'Visible workspace refresh button disappeared');
    await realClick(refreshClick, 'Refresh the visible workspace list');
    await waitFor(() => { const button = visibleRefresh(); return workspaceRefreshRequests > 0 && button && !button.disabled; }, 'Workspace refresh did not complete');
    window.fetch = originalScopeFetch;
    await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Schedules"] input[aria-label="Chat"]'), 'Chat picker was lost after refresh');
    trace('The visible workspace refresh responded to a real click');
    const settingsSearch = dialog.querySelector('input[aria-label="Search settings"]');
    inputValue(settingsSearch, 'claude model');
    const modelsResult = await waitFor(() => named(dialog, '[role="tab"]', 'Models'), 'Settings search did not find Models from reversed words');
    await realClick(modelsResult, 'Open Models from settings search');
    await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Models"]'), 'Settings search opened the wrong page');
    inputValue(settingsSearch, '');
    const keyboard = await openSettingsSection('Keyboard');
    await waitFor(() => keyboard.textContent.includes('when available') && keyboard.textContent.includes('Open a file in Code view'), 'Keyboard settings omitted the shortcut context');
    await shot('keyboard-settings');
    trace('Settings search found Models with reversed words; keyboard shortcuts explained where they apply');
    let permissions = await openSettingsSection('Permissions');
    await reveal(named(permissions, 'button', 'Open project folder access')); await shot('permissions-access-links');
    await realClick(named(permissions, 'button', 'Open project folder access'), 'Open project folder access from Permissions');
    await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Project overrides"]'), 'Folder access link opened the wrong settings page');
    permissions = await openSettingsSection('Permissions');
    await reveal(named(permissions, 'button', 'Open tools and connections')); await realClick(named(permissions, 'button', 'Open tools and connections'), 'Open tool access from Permissions');
    await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Tools & connections"]'), 'Tool access link opened the wrong settings page');
    trace('Permissions links opened project folder and tool access settings');
    let operationPage = await openSettingsSection('Operations');
    await waitFor(() => operationPage.querySelector('input[aria-label="Desktop notifications"]'), 'Operations did not load for recovery check');
    const operationFetch = window.fetch;
    let operationFailed = false, operationWrites = 0, releaseOperationCheck;
    window.fetch = function(input, init) {
      if (input === '/api/operations' && init?.body) {
        operationWrites++; operationFailed = true;
        return Promise.resolve(new Response(JSON.stringify({error:'Fixture action response interrupted'}), {status:503,headers:{'Content-Type':'application/json'}}));
      }
      if (input === '/api/operations' && !init?.body && operationFailed) return Promise.reject(new Error('Fixture state unavailable'));
      if (input === '/api/operations' && !init?.body && !releaseOperationCheck) return operationFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseOperationCheck = () => resolve(response); }));
      return operationFetch.apply(this, arguments);
    };
    const operationSwitch = operationPage.querySelector('input[aria-label="Desktop notifications"]');
    const operationTrack = operationSwitch.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
    await reveal(operationTrack); await realClick(operationTrack, 'Simulate interrupted workspace change');
    await waitFor(() => operationPage.textContent.includes('Fixture action response interrupted') && operationPage.textContent.includes('Fixture state unavailable'), 'Interrupted operation recovery was not explained');
    if (!operationPage.textContent.includes('Unknown until checked')) throw Error('A stale workspace status was presented as current');
    if (!operationSwitch.disabled || named(operationPage, 'button', 'Stop all')?.disabled) throw Error('Stale operation controls did not preserve Stop all and lock ordinary changes');
    await reveal(named(operationPage, 'button', 'Check current settings')); await shot('operations-interrupted-recovery');
    operationFailed = false;
    await realClick(named(operationPage, 'button', 'Check current settings'), 'Check workspace state after interrupted change');
    await waitFor(() => releaseOperationCheck && operationPage.textContent.includes('Checking workspace operations…'), 'Workspace status check did not show progress');
    if (!named(operationPage, 'button', 'Check current settings').disabled) throw Error('Workspace check allowed a duplicate retry');
    await shot('operations-check-pending'); releaseOperationCheck();
    await waitFor(() => !operationSwitch.disabled && !operationPage.textContent.includes('Fixture state unavailable'), 'Workspace operation state did not recover');
    window.fetch = operationFetch;
    if (operationWrites !== 1) throw Error('Workspace operation was sent more than once');
    trace('A simulated interrupted workspace change locked stale controls, kept Stop all available and recovered after checking state');
    const originalHarnessFetch = window.fetch;
    let failHarnessRead = true;
    window.fetch = function(input, init) {
      if (failHarnessRead && input === '/api/settings/harness' && !init?.body) return Promise.reject(new Error('Fixture harness unavailable'));
      return originalHarnessFetch.apply(this, arguments);
    };
    const harnessPanel = await openSettingsSection('Harness');
    await waitFor(() => harnessPanel.textContent.includes('Could not load harness settings: Fixture harness unavailable'), 'Harness read failure was hidden');
    const retryHarness = named(harnessPanel, 'button', 'Retry harness settings');
    await reveal(retryHarness); await shot('harness-settings-retry');
    failHarnessRead = false;
    await realClick(retryHarness, 'Retry harness settings');
    await waitFor(() => harnessPanel.querySelector('input[aria-label="Routing mode"]'), 'Harness settings did not recover');
    window.fetch = originalHarnessFetch;
    trace('Harness settings explained and recovered from an initial read failure');
    let launchPendingPanel = await openSettingsSection('Pi launch');
    const launchSkills = await waitFor(() => launchPendingPanel.querySelector('input[aria-label="Skills"]'), 'Skills switch missing for pending-save test');
    const beforeLaunch = (await (await fetch('/api/settings/pi')).json()).settings;
    const nextSkills = !beforeLaunch.skills;
    await reveal(launchSkills.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track'));
    await realClick(launchSkills.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track'), 'Change fixture Pi skills');
    const originalLaunchFetch = window.fetch;
    let releaseLaunchSave, launchSaved = false, launchWrites = 0, failLaunchRefresh = true;
    window.fetch = function(input, init) {
      if (input === '/api/settings/pi/patch' && init?.body) {
        launchWrites++;
        return new Promise(resolve => { releaseLaunchSave = () => { launchSaved = true; resolve(new Response(JSON.stringify({settings:{...beforeLaunch, skills:nextSkills}}), {status:200, headers:{'Content-Type':'application/json'}})); }; });
      }
      if (launchSaved && input === '/api/settings/pi' && !init?.body) {
        if (failLaunchRefresh) return Promise.reject(new Error('Fixture launch refresh unavailable'));
        return Promise.resolve(new Response(JSON.stringify({settings:{...beforeLaunch, skills:nextSkills}, version:'fixture'}), {status:200, headers:{'Content-Type':'application/json'}}));
      }
      return originalLaunchFetch.apply(this, arguments);
    };
    const saveLaunch = named(launchPendingPanel, 'button', 'Save Pi launch settings');
    await reveal(saveLaunch); await realClick(saveLaunch, 'Save fixture Pi launch setting');
    await waitFor(() => releaseLaunchSave && launchPendingPanel.textContent.includes('Saving Pi launch settings…'), 'Pi launch save did not stay pending');
    await openSettingsSection('Appearance');
    launchPendingPanel = await openSettingsSection('Pi launch');
    await waitFor(() => launchPendingPanel.textContent.includes('Saving Pi launch settings…'), 'Pending Pi launch save disappeared');
    const pendingLaunchButton = await waitFor(() => named(launchPendingPanel, 'button', 'Save Pi launch settings'), 'Pi launch controls did not reopen');
    if (!pendingLaunchButton.disabled) throw Error('A duplicate Pi launch save was allowed');
    await reveal(pendingLaunchButton); await shot('pi-launch-save-pending');
    releaseLaunchSave();
    await waitFor(() => launchPendingPanel.textContent.includes('The save was accepted.') && launchPendingPanel.textContent.includes('Fixture launch refresh unavailable'), 'Accepted save and failed refresh were not distinguished');
    if (!launchPendingPanel.querySelector('input[aria-label="Skills"]')?.disabled) throw Error('Pi launch controls remained enabled with unchecked settings');
    const retryLaunch = named(launchPendingPanel, 'button', 'Retry Pi launch settings');
    await reveal(retryLaunch); await shot('pi-launch-save-refresh-error');
    failLaunchRefresh = false;
    await realClick(retryLaunch, 'Retry Pi launch settings after save');
    await waitFor(() => launchPendingPanel.textContent.includes('Pi launch settings saved.'), 'Pi launch save result disappeared');
    await waitFor(() => { const skills = launchPendingPanel.querySelector('input[aria-label="Skills"]'); return skills?.checked === nextSkills && !skills.disabled; }, 'Pi launch saved value did not reload');
    if (launchWrites !== 1) throw Error('Pi launch setting was saved more than once');
    window.fetch = originalLaunchFetch;
    await openSettingsSection('Appearance');
    trace('A simulated Pi launch save stayed pending across navigation and completed once');
    const originalFetch = window.fetch;
    let failPhoneStatus = true;
    window.fetch = function(input, init) {
      if (failPhoneStatus && input === '/api/phone' && init?.body && JSON.parse(init.body).action === 'status') {
        failPhoneStatus = false;
        return Promise.resolve(new Response(JSON.stringify({error:'Fixture status unavailable'}), {status:503, headers:{'Content-Type':'application/json'}}));
      }
      return originalFetch.apply(this, arguments);
    };
    const phone = await openSettingsSection('Phone access');
    await waitFor(() => phone.textContent.includes('Fixture status unavailable'), 'Phone access did not show the status error');
    await shot('phone-status-error');
    const retryPhone = named(phone, 'button', 'Retry');
    await reveal(retryPhone); await realClick(retryPhone, 'Retry phone access status');
    await waitFor(() => phone.textContent.includes('Phone access is off.'), 'Phone access status did not load');
    window.fetch = originalFetch;
    if (!phone.textContent.includes('bundled Tailscale when available') || named(phone, 'button', 'Sign in to Tailscale')) throw Error('Phone access guidance is outdated');
    await shot('phone-access');
    let finishPhoneEnable;
    window.fetch = function(input, init) {
      if (input === '/api/phone' && init?.body) {
        const action = JSON.parse(init.body).action;
        if (action === 'enable') return new Promise(resolve => { finishPhoneEnable = () => resolve(new Response(JSON.stringify({error:'Fixture Tailscale unavailable'}), {status:503, headers:{'Content-Type':'application/json'}})); });
        if (action === 'status') return Promise.resolve(new Response(JSON.stringify({enabled:false}), {status:200, headers:{'Content-Type':'application/json'}}));
      }
      return originalFetch.apply(this, arguments);
    };
    await realClick(named(phone, 'button', 'Turn on phone access'), 'Start fixture phone access');
    await waitFor(() => finishPhoneEnable && phone.textContent.includes('Turning on phone access'), 'Phone action did not start');
    await openSettingsSection('Appearance');
    const phoneAgain = await openSettingsSection('Phone access');
    await waitFor(() => phoneAgain.textContent.includes('Turning on phone access'), 'Phone action was lost after navigation');
    await shot('phone-action-pending-after-navigation');
    finishPhoneEnable();
    await waitFor(() => phoneAgain.textContent.includes('The request to turn on phone access returned an error: Fixture Tailscale unavailable') && named(phoneAgain, 'button', 'Turn on phone access'), 'Phone action failure was lost after navigation');
    await shot('phone-action-failed-after-navigation');
    await realClick(named(phoneAgain, 'button', 'Dismiss action error'), 'Dismiss fixture phone action error');
    let fixturePhoneChecks = 0;
    window.fetch = function(input, init) {
      if (input === '/api/phone' && init?.body && JSON.parse(init.body).action === 'status') {
        fixturePhoneChecks++;
        if (fixturePhoneChecks === 2) return Promise.reject(new Error('Fixture phone status unavailable'));
        return Promise.resolve(new Response(JSON.stringify({enabled:true,url:'http://100.101.1.2:41234',paired:false,code:'fixture-code',expires:Date.now()+240000}), {status:200,headers:{'Content-Type':'application/json'}}));
      }
      return originalFetch.apply(this, arguments);
    };
    await openSettingsSection('Appearance');
    const stalePhone = await openSettingsSection('Phone access');
    await waitFor(() => stalePhone.querySelector('[aria-label="Pairing code"]'), 'Fixture pairing code missing');
    await waitFor(() => stalePhone.textContent.includes('Fixture phone status unavailable'), 'Phone status failure was not shown', 100);
    if (stalePhone.querySelector('[aria-label="Pairing code"]') || stalePhone.querySelector('a[href="http://100.101.1.2:41234"]') || stalePhone.textContent.includes('pairing code has expired') || !stalePhone.textContent.includes('Phone access status is unknown until checked.')) throw Error('Unverified phone details were presented as current or expired');
    await reveal(named(stalePhone, 'button', 'Check phone access again')); await shot('phone-status-stale-code-hidden');
    await realClick(named(stalePhone, 'button', 'Check phone access again'), 'Retry fixture phone status');
    await waitFor(() => stalePhone.querySelector('[aria-label="Pairing code"]'), 'Pairing code did not recover');
    await openSettingsSection('Appearance'); window.fetch = originalFetch;
    trace('A pending phone action and its failure survived settings navigation');
    const fetchForAccounts = window.fetch;
    window.fetch = function(input, init) {
      if (input === '/api/connect/GPT' && !init?.method) return Promise.resolve(new Response(JSON.stringify({pending:true,url:'https://auth.openai.com/fixture'}), {status:200,headers:{'Content-Type':'application/json'}}));
      return fetchForAccounts.apply(this, arguments);
    };
    let accounts = await openSettingsSection('Accounts');
    await waitFor(() => named(accounts, 'a', 'Continue signing in to ChatGPT in your browser'), 'In-progress sign-in was not recovered');
    await openSettingsSection('Appearance');
    accounts = await openSettingsSection('Accounts');
    await waitFor(() => named(accounts, 'a', 'Continue signing in to ChatGPT in your browser'), 'In-progress sign-in was lost after navigation');
    await shot('account-signin-resumed');
    await realClick(named(accounts, 'button', 'Stop waiting for ChatGPT'), 'Stop waiting for fixture sign-in');
    window.fetch = fetchForAccounts;
    trace('An existing fixture sign-in and its link returned after switching settings pages; no provider login was started');
    let releaseSignIn, simulatedSignInPending = false, simulatedSignInPosts = 0;
    window.fetch = function(input, init) {
      if (input === '/api/connections') return Promise.resolve(new Response(JSON.stringify({gpt:false,claude:false}), {status:200,headers:{'Content-Type':'application/json'}}));
      if (input === '/api/connect/GPT' && init?.method === 'POST') { simulatedSignInPosts++; return new Promise(resolve => { releaseSignIn = () => { simulatedSignInPending = true; resolve(new Response(JSON.stringify({pending:true,url:'https://auth.openai.com/fixture'}), {status:200,headers:{'Content-Type':'application/json'}})); }; }); }
      if (input === '/api/connect/GPT') return Promise.resolve(new Response(JSON.stringify(simulatedSignInPending ? {pending:true,url:'https://auth.openai.com/fixture'} : {}), {status:200,headers:{'Content-Type':'application/json'}}));
      if (input === '/api/connect/Claude') return Promise.resolve(new Response('{}', {status:200,headers:{'Content-Type':'application/json'}}));
      return fetchForAccounts.apply(this, arguments);
    };
    await openSettingsSection('Appearance');
    accounts = await openSettingsSection('Accounts');
    const fixtureSignIn = await waitFor(() => { const button = named(accounts, 'button', 'Sign in to ChatGPT'); return button && !button.disabled ? button : null; }, 'Fixture sign-in did not become available');
    await reveal(fixtureSignIn); await realClick(fixtureSignIn, 'Start simulated subscription sign-in');
    await waitFor(() => releaseSignIn && named(accounts, 'button', 'Signing in…'), 'Sign-in start did not remain pending');
    await openSettingsSection('Appearance');
    accounts = await openSettingsSection('Accounts');
    await waitFor(() => named(accounts, 'button', 'Signing in…')?.disabled && named(accounts, 'button', 'Sign in to Claude')?.disabled, 'Pending sign-in start was lost');
    await reveal(named(accounts, 'button', 'Signing in…')); await shot('account-start-pending');
    releaseSignIn();
    await waitFor(() => named(accounts, 'a', 'Continue signing in to ChatGPT in your browser'), 'Sign-in link was not recovered after starting');
    await waitFor(() => named(accounts, 'button', 'Sign in to Claude') && !named(accounts, 'button', 'Sign in to Claude').disabled, 'A pending ChatGPT sign-in blocked Claude');
    await shot('account-independent-signins');
    if (simulatedSignInPosts !== 1) throw Error('Subscription sign-in was started more than once');
    await realClick(named(accounts, 'button', 'Stop waiting for ChatGPT'), 'Stop waiting for simulated sign-in');
    window.fetch = fetchForAccounts;
    trace('A simulated sign-in start stayed locked across navigation and recovered its link');
    let modelSettings = await openSettingsSection('Models');
    const providerSearch = await waitFor(() => modelSettings.querySelector('input[aria-label="Find a provider"]'), 'Provider search missing');
    await reveal(providerSearch); inputValue(providerSearch, 'bedrock');
    const addBedrock = await waitFor(() => named(modelSettings, 'button', 'Add Amazon Bedrock key'), 'Search did not find Amazon Bedrock');
    await reveal(addBedrock); await realClick(addBedrock, 'Open a disposable provider key draft');
    const draftKey = await waitFor(() => modelSettings.querySelector('input[aria-label="Amazon Bedrock API key"]'), 'Provider key field missing');
    inputValue(draftKey, 'fixture-not-a-credential');
    accounts = await openSettingsSection('Accounts');
    const accountSearch = await waitFor(() => accounts.querySelector('input[aria-label="Find a provider"]'), 'Accounts provider search missing');
    await reveal(accountSearch); inputValue(accountSearch, 'bedrock');
    const resumeKey = await waitFor(() => named(accounts, 'button', 'Resume Amazon Bedrock key'), 'Unfinished provider key was lost');
    await reveal(resumeKey); await realClick(resumeKey, 'Resume disposable provider key draft');
    await waitFor(() => accounts.querySelector('input[aria-label="Amazon Bedrock API key"]')?.value === 'fixture-not-a-credential', 'Provider key draft did not return');
    await shot('provider-key-draft');
    await realClick(named(accounts, 'button', 'Cancel'), 'Discard disposable provider key draft');
    const providerRows = await (await fetch('/api/providers')).json();
    if (providerRows.providers?.find(item => item.id === 'amazon-bedrock')?.keyed) throw Error('The discarded fixture key was saved');
    trace('Models search found an unexpanded provider; its unsaved key survived moving to Accounts and was discarded');
    const originalProviderFetch = window.fetch;
    let releaseProviderSave, releaseOldProviderList, holdProviderList = false, fixtureProviderSaved = false, providerWrites = 0;
    window.fetch = function(input, init) {
      if (input === '/api/providers/amazon-bedrock/key' && init?.method === 'PUT') {
        providerWrites++;
        return new Promise(resolve => { releaseProviderSave = () => { fixtureProviderSaved = true; resolve(new Response('{}', {status:200, headers:{'Content-Type':'application/json'}})); }; });
      }
      if (holdProviderList && input === '/api/providers' && !init?.body) {
        holdProviderList = false;
        return originalProviderFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseOldProviderList = () => resolve(response); }));
      }
      if (fixtureProviderSaved && input === '/api/providers' && !init?.body) return originalProviderFetch.apply(this, arguments).then(async response => {
        const data = await response.json(); data.providers = data.providers.map(row => row.id === 'amazon-bedrock' ? {...row, keyed:true} : row);
        return new Response(JSON.stringify(data), {status:200, headers:{'Content-Type':'application/json'}});
      });
      return originalProviderFetch.apply(this, arguments);
    };
    const addFixtureProvider = named(accounts, 'button', 'Add Amazon Bedrock key');
    await reveal(addFixtureProvider); await realClick(addFixtureProvider, 'Start fixture provider key save');
    inputValue(await waitFor(() => accounts.querySelector('input[aria-label="Amazon Bedrock API key"]'), 'Fixture provider key input missing'), 'fixture-pending-key');
    const saveFixtureProvider = named(accounts, 'button', 'Save');
    await reveal(saveFixtureProvider); await realClick(saveFixtureProvider, 'Save fixture provider key');
    await waitFor(() => releaseProviderSave && accounts.textContent.includes('Updating provider key…'), 'Provider key save did not remain pending');
    await openSettingsSection('Appearance');
    accounts = await openSettingsSection('Accounts');
    await waitFor(() => accounts.textContent.includes('Updating provider key…'), 'Pending provider key save was lost on navigation');
    const pendingProviderSearch = await waitFor(() => accounts.querySelector('input[aria-label="Find a provider"]'), 'Provider search missing after navigation');
    inputValue(pendingProviderSearch, 'bedrock');
    const pendingProviderButton = await waitFor(() => named(accounts, 'button', 'Resume Amazon Bedrock key'), 'Pending provider draft missing');
    if (!pendingProviderButton.disabled) throw Error('A second provider key save was allowed while the first was pending');
    await reveal(pendingProviderButton); await shot('provider-key-save-pending');
    await openSettingsSection('Appearance');
    holdProviderList = true;
    accounts = await openSettingsSection('Accounts');
    await waitFor(() => releaseOldProviderList && accounts.textContent.includes('Updating provider key…'), 'Old provider read was not held during the save');
    releaseProviderSave();
    await waitFor(() => accounts.textContent.includes('Amazon Bedrock key saved. Pi has not verified the key.'), 'Provider key save result was lost after navigation');
    const refreshedProviderSearch = await waitFor(() => accounts.querySelector('input[aria-label="Find a provider"]'), 'Provider search did not recover after save');
    inputValue(refreshedProviderSearch, 'bedrock');
    await waitFor(() => { const button = named(accounts, 'button', 'Replace Amazon Bedrock key'); return button && !button.disabled; }, 'Provider list did not refresh after the save');
    releaseOldProviderList(); await pause(500);
    if (!named(accounts, 'button', 'Replace Amazon Bedrock key') || named(accounts, 'button', 'Add Amazon Bedrock key')) throw Error('An older provider list replaced the saved key status');
    if (providerWrites !== 1) throw Error('Provider key was submitted more than once');
    const removeProvider = named(accounts, 'button', 'Remove Amazon Bedrock key');
    await reveal(removeProvider); await realClick(removeProvider, 'Review removal of fixture provider key');
    const providerConfirmation = await waitFor(() => accounts.querySelector('[role="dialog"][aria-label="Remove Amazon Bedrock key"]'), 'Provider key removal confirmation missing');
    await reveal(providerConfirmation); await shot('provider-key-remove-confirmation');
    await realClick(named(providerConfirmation, 'button', 'Cancel'), 'Cancel fixture provider key removal');
    if (!named(accounts, 'button', 'Replace Amazon Bedrock key')) throw Error('Cancelling provider key removal changed its status');
    window.fetch = originalProviderFetch;
    trace('A pending fixture provider key save survived navigation and completed once');
    const backup = await openSettingsSection('Workspace backup');
    const pickBackup = async () => {
      await realClick(named(backup, 'button', 'Choose backup'), 'Choose disposable workspace backup');
      await pause(700);
      window.ipc.postMessage('KEY ctrl+l'); await pause(200); window.ipc.postMessage('KEY ctrl+a'); await pause(100);
      window.ipc.postMessage('PASTE ' + window.testProject.replace(/\/repo$/, '') + '/fixture-backup.json');
      await pause(700); window.ipc.postMessage('KEY Return');
      await waitFor(() => backup.textContent.includes('1 chat,'), 'Native backup picker did not preview the fixture: ' + backup.textContent, 150);
      if (!backup.textContent.includes('Selected backup: fixture-backup.json')) throw Error('Native backup preview did not name the chosen file');
    };
    await pickBackup();
    await realClick(named(backup, 'button', 'Choose backup'), 'Replace selected backup');
    await pause(700); window.ipc.postMessage('KEY Escape');
    await waitFor(() => backup.textContent.includes('The previous preview is still available.'), 'Cancelling the native picker did not preserve the preview');
    if (!named(backup, 'button', 'Import backup') || !backup.textContent.includes('Selected backup: fixture-backup.json')) throw Error('Cancelling the picker lost the previous reviewed backup');
    await shot('backup-preview');
    await realClick(named(backup, 'button', 'Import backup'), 'Import disposable workspace backup');
    await waitFor(() => backup.textContent.includes('Import finished.'), 'Backup import did not finish');
    const imported = await (await fetch('/api/state')).json();
    if (imported.chats.filter(chat => chat.title === 'Imported fixture chat').length !== 1) throw Error('The fixture chat was not imported exactly once');
    trace('Native backup chooser preserves the reviewed preview on cancel and imports the disposable chat');
    {
      let runtime = await openSettingsSection('Compaction and retries');
      await waitFor(() => runtime.textContent.includes('Project settings take precedence'), 'Runtime inheritance explanation missing');
      const retry = () => runtime.querySelector('input[aria-label="Maximum retries"]');
      inputValue(await waitFor(retry, 'Runtime retry setting missing'), '3');
      await shot('runtime-inheritance-draft');
      await realClick(named(runtime, 'button', 'Open project overrides'), 'Open project overrides from runtime settings');
      let overrides = await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Project overrides"]'), 'Project overrides link did not open its page');
      const overrideValue = () => overrides.querySelector('input[aria-label="Value"]');
      inputValue(await waitFor(overrideValue, 'Project override value did not load'), '2345');
      await waitFor(() => overrides.textContent.includes('Unsaved'), 'Project override did not become a draft');
      const trustLink = named(overrides, 'button', 'Review project trust');
      await reveal(trustLink);
      await shot('project-trust-link');
      await realClick(trustLink, 'Review project trust');
      const resources = await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Project resources"]'), 'Trust link opened the wrong page');
      if (!resources.textContent.includes(window.testProject)) throw Error('Trust link opened the wrong project');
      await waitFor(() => resources.querySelector('input[aria-label="Project resource trust"]'), 'Trust control did not load');
      overrides = await openSettingsSection('Project overrides');
      await waitFor(() => overrideValue()?.value.replace(/\s/g, '') === '2345', 'Reviewing project trust lost the override draft');
      const discardAfterTrust = named(overrides, 'button', 'Discard unsaved change');
      await reveal(discardAfterTrust); await realClick(discardAfterTrust, 'Discard project override draft after reviewing trust');
      runtime = await openSettingsSection('Compaction and retries');
      await waitFor(() => retry()?.value === '3', 'Runtime draft was lost after opening project overrides');
      await realClick(named(runtime, 'button', 'View settings observed on the last run'), 'Open observed runtime settings');
      let diagnostics = await waitFor(() => dialog.querySelector('[role="tabpanel"][aria-label="Diagnostics"]'), 'Runtime diagnostics link did not open its page');
      const diagnosticsFetch = window.fetch;
      let finishDiagnostics, diagnosticsExports = 0, failDiagnosticsRead = false;
      window.fetch = function(input, init) {
        if (input === '/api/settings/pi/diagnostics' && !init?.body && failDiagnosticsRead) return Promise.reject(new Error('Fixture diagnostics unavailable'));
        if (input === '/api/desktop/export-pi-diagnostics') {
          diagnosticsExports++;
          return new Promise(resolve => { finishDiagnostics = () => resolve(new Response(JSON.stringify({saved:false}), {status:200,headers:{'Content-Type':'application/json'}})); });
        }
        return diagnosticsFetch.apply(this, arguments);
      };
      const exportDiagnostics = await waitFor(() => { const button = named(diagnostics, 'button', 'Export diagnostics'); return button && !button.disabled ? button : null; }, 'Diagnostics export did not become available');
      failDiagnosticsRead = true;
      await reveal(named(diagnostics, 'button', 'Refresh diagnostics')); await realClick(named(diagnostics, 'button', 'Refresh diagnostics'), 'Simulate failed diagnostics refresh');
      await waitFor(() => diagnostics.textContent.includes('Fixture diagnostics unavailable') && diagnostics.textContent.includes('displayed diagnostics may be out of date'), 'Diagnostics did not mark the old result stale');
      failDiagnosticsRead = false;
      await reveal(exportDiagnostics); await realClick(exportDiagnostics, 'Start simulated diagnostics export');
      await waitFor(() => finishDiagnostics && diagnostics.textContent.includes('Exporting diagnostics'), 'Diagnostics export did not show progress');
      if (!diagnostics.textContent.includes('Fixture diagnostics unavailable')) throw Error('Starting export hid the diagnostics refresh failure');
      await shot('diagnostics-stale-during-export');
      await openSettingsSection('Appearance');
      diagnostics = await openSettingsSection('Diagnostics');
      await waitFor(() => diagnostics.textContent.includes('Exporting diagnostics') && named(diagnostics, 'button', 'Export diagnostics')?.disabled, 'Diagnostics export was lost after navigation');
      await shot('diagnostics-export-pending');
      finishDiagnostics();
      await waitFor(() => diagnostics.textContent.includes('Diagnostics export cancelled.'), 'Diagnostics export result was lost after navigation');
      if (diagnosticsExports !== 1) throw Error('Diagnostics export was started more than once');
      window.fetch = diagnosticsFetch;
      runtime = await openSettingsSection('Compaction and retries');
      await waitFor(() => retry()?.value === '3', 'Runtime draft was lost after opening diagnostics');
      const runtimeCheckFetch = window.fetch;
      let finishRuntimeCheck;
      window.fetch = function(input, init) {
        if (input === '/api/settings/pi/runtime' && !init?.body) return runtimeCheckFetch.apply(this, arguments).then(response => new Promise(resolve => { finishRuntimeCheck = () => resolve(response); }));
        return runtimeCheckFetch.apply(this, arguments);
      };
      const checkRuntime = named(runtime, 'button', 'Check current Pi settings');
      await reveal(checkRuntime); await realClick(checkRuntime, 'Check current runtime settings');
      await waitFor(() => finishRuntimeCheck && runtime.textContent.includes('Refreshing Pi runtime settings'), 'Runtime check did not show progress');
      if (!retry()?.disabled || !named(runtime, 'button', 'Save Pi runtime settings')?.disabled || !checkRuntime.disabled) throw Error('Runtime controls stayed enabled while checking');
      await shot('runtime-manual-check-pending');
      finishRuntimeCheck(); window.fetch = runtimeCheckFetch;
      await waitFor(() => !retry()?.disabled && retry()?.value === '3', 'Runtime draft did not recover after checking');
      window.fetch = function(input, init) {
        if (input === '/api/settings/pi/runtime' && !init?.body) return Promise.reject(new Error('Fixture runtime check unavailable'));
        return runtimeCheckFetch.apply(this, arguments);
      };
      await reveal(checkRuntime); await realClick(checkRuntime, 'Simulate failed runtime settings check');
      await waitFor(() => runtime.textContent.includes('Current Pi runtime settings could not be checked') && runtime.textContent.includes('Fixture runtime check unavailable'), 'Failed runtime check was not explained');
      if (!retry()?.disabled || !named(runtime, 'button', 'Save Pi runtime settings')?.disabled) throw Error('Failed runtime check left stale settings editable');
      const retryRuntimeCheck = named(runtime, 'button', 'Retry Pi runtime settings');
      await reveal(retryRuntimeCheck); await shot('runtime-manual-check-failed'); window.fetch = runtimeCheckFetch;
      await realClick(retryRuntimeCheck, 'Retry failed runtime check');
      await waitFor(() => !retry()?.disabled && retry()?.value === '3', 'Runtime draft did not recover after retry');
      const discardRuntime = named(runtime, 'button', 'Discard unsaved changes');
      await reveal(discardRuntime);
      await realClick(discardRuntime, 'Discard runtime draft');
      inputValue(await waitFor(retry, 'Runtime retry field missing'), '3');
      const runtimeModel = runtime.querySelector('input[aria-label="Provider and model"]');
      await reveal(runtimeModel); inputValue(runtimeModel, 'openai-codex/gpt-pending');
      const saveRuntime = named(runtime, 'button', 'Save Pi runtime settings');
      if (!saveRuntime.disabled || !runtime.textContent.includes('Select Add model or clear this field')) throw Error('Unadded runtime model did not block saving');
      await reveal(runtimeModel); await shot('runtime-unadded-model');
      const discardModel = named(runtime, 'button', 'Discard unsaved changes');
      await reveal(discardModel); await realClick(discardModel, 'Discard runtime model draft');
      if (runtimeModel.value) throw Error('Discard left the typed runtime model behind');
      trace('Runtime inheritance links and unadded model drafts survive and discard correctly');
    }
    {
      let optionPanel = await openSettingsSection('Project overrides');
      const optionValue = () => optionPanel.querySelector('input[aria-label="Value"]');
      inputValue(await waitFor(optionValue, 'Project override value missing for pending-save test'), '3456');
      const originalOptionFetch = window.fetch;
      let releaseOptionSave, releaseOptionRead, optionSaved = false, optionWrites = 0;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/setting') && init?.body) {
          const body = JSON.parse(init.body);
          if (body.key === 'compaction.reserveTokens' && Object.hasOwn(body, 'version')) {
            optionWrites++;
            return new Promise(resolve => { releaseOptionSave = () => { optionSaved = true; resolve(new Response(JSON.stringify({value:3456, version:'fixture-version'}), {status:200, headers:{'Content-Type':'application/json'}})); }; });
          }
          if (body.key === 'compaction.reserveTokens' && optionSaved) return new Promise(resolve => { releaseOptionRead = () => resolve(new Response(JSON.stringify({value:3456, version:'fixture-version'}), {status:200, headers:{'Content-Type':'application/json'}})); });
        }
        return originalOptionFetch.apply(this, arguments);
      };
      const saveOption = named(optionPanel, 'button', 'Save project override');
      await reveal(saveOption); await realClick(saveOption, 'Save fixture project override');
      await waitFor(() => releaseOptionSave && optionPanel.textContent.includes('Saving project setting…'), 'Project override did not remain pending');
      await openSettingsSection('Appearance');
      optionPanel = await openSettingsSection('Project overrides');
      await waitFor(() => optionPanel.textContent.includes('Saving project setting…'), 'Pending project override save disappeared after navigation');
      const pendingOptionSave = await waitFor(() => named(optionPanel, 'button', 'Save project override'), 'Project override controls did not reload');
      if (!pendingOptionSave.disabled) throw Error('A duplicate project override save was allowed');
      if (!optionValue()?.disabled) throw Error('The project override value was editable while saving');
      await reveal(pendingOptionSave); await shot('project-override-save-pending');
      releaseOptionSave();
      await waitFor(() => optionPanel.textContent.includes('Project setting saved.'), 'Project override save outcome disappeared after navigation');
      await waitFor(() => releaseOptionRead && optionPanel.textContent.includes('Reading the project setting…'), 'Project override did not wait for the refreshed value');
      if (optionValue() || named(optionPanel, 'button', 'Save project override')) throw Error('The old project override remained editable during refresh');
      await shot('project-override-refresh-pending');
      releaseOptionRead();
      await waitFor(() => optionValue()?.value.replace(/\s/g, '') === '3456', 'Saved project override did not reload');
      if (optionWrites !== 1) throw Error('Project override was submitted more than once');
      window.fetch = originalOptionFetch;
      await openSettingsSection('Appearance');
      trace('A simulated project override save stayed pending across navigation and completed once');
    }
    {
      let resources = await openSettingsSection('Project resources');
      if (!resources.textContent.includes('Project folder:') || !resources.textContent.includes(window.testProject)) throw Error('Project resources did not show the selected project folder');
      let trust = await waitFor(() => resources.querySelector('input[aria-label="Project resource trust"]'), 'Project resource trust did not load');
      if (!resources.textContent.includes('Pi launch settings may also disable project resources')) throw Error('Project resource trust did not explain Pi launch settings');
      await reveal(trust); await realClick(trust, 'Choose project resource trust');
      const deny = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(item => item.textContent.trim() === 'Deny project resources'), 'Project resource trust choice missing');
      const originalTrustFetch = window.fetch;
      let releaseTrust, failTrustRefresh = false, trustWrites = 0, testCacheRecovery = false, cacheRecoveryReads = 0;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/trust') && init?.body) {
          trustWrites++;
          return originalTrustFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseTrust = () => resolve(response); }));
        }
        if (failTrustRefresh && typeof input === 'string' && input.endsWith('/pi/resources') && !init?.body) { failTrustRefresh = false; return Promise.reject(new Error('Fixture resources unavailable')); }
        if (testCacheRecovery && typeof input === 'string' && input.endsWith('/pi/cache') && !init?.body) {
          if (++cacheRecoveryReads === 1) return Promise.reject(new Error('Fixture cache unavailable'));
          return Promise.resolve(new Response(JSON.stringify({cache:{provider:'Fixture cache provider'}}), {status:200, headers:{'Content-Type':'application/json'}}));
        }
        return originalTrustFetch.apply(this, arguments);
      };
      await realClick(deny, 'Deny resources in disposable project');
      await waitFor(() => releaseTrust && resources.textContent.includes('Saving project resource trust'), 'Project resource trust did not stay pending');
      await openSettingsSection('Appearance');
      resources = await openSettingsSection('Project resources');
      await waitFor(() => resources.textContent.includes('Saving project resource trust'), 'Pending trust save was lost after navigation');
      if (resources.querySelector('input[aria-label="Project resource trust"]')) throw Error('Trust could be changed again while its save was pending');
      await shot('project-trust-pending');
      failTrustRefresh = true; releaseTrust();
      await waitFor(() => resources.textContent.includes('Project resource trust saved.'), 'Project resource trust save was not confirmed');
      await waitFor(() => resources.textContent.includes('Trust was saved, but resources could not refresh: Fixture resources unavailable'), 'The successful trust save and failed refresh were not distinguished');
      testCacheRecovery = true;
      const inspectWhileFailed = named(resources, 'button', 'Inspect cache activity');
      await reveal(inspectWhileFailed); await realClick(inspectWhileFailed, 'Inspect cache while resources are unavailable');
      await waitFor(() => resources.textContent.includes('Could not inspect cache activity: Fixture cache unavailable'), 'Cache failure was not explained');
      if (!resources.textContent.includes('Trust was saved, but resources could not refresh')) throw Error('Cache failure hid the resource failure');
      await realClick(inspectWhileFailed, 'Retry cache while resources are unavailable');
      await waitFor(() => resources.textContent.includes('Fixture cache provider'), 'Cache result was hidden when resources were unavailable');
      if (!resources.textContent.includes('Trust was saved, but resources could not refresh') || resources.textContent.includes('Could not inspect cache activity:')) throw Error('Cache recovery hid the resource error or left a stale cache error');
      await shot('project-cache-independent-recovery');
      testCacheRecovery = false;
      const retryResources = named(resources, 'button', 'Refresh resources');
      await reveal(retryResources); await shot('project-trust-refresh-error');
      await realClick(retryResources, 'Refresh resources after trust save');
      trust = await waitFor(() => resources.querySelector('input[aria-label="Project resource trust"]'), 'Project trust did not reload after saving');
      await waitFor(() => trust.value === 'Deny project resources', 'Saved project trust value did not reload');
      if (trustWrites !== 1) throw Error('Retrying resources repeated the trust save');
      window.fetch = originalTrustFetch;
      await shot('project-resource-trust-saved');
      await realClick(trust, 'Restore disposable project resource trust');
      const inherit = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(item => item.textContent.trim() === 'Pi default'), 'Default project resource trust choice missing');
      await realClick(inherit, 'Use default resource trust');
      await waitFor(() => resources.textContent.includes('Project resource trust saved.'), 'Restoring project resource trust was not confirmed');
      await waitFor(() => resources.querySelector('input[aria-label="Project resource trust"]')?.value === 'Pi default', 'Default trust did not reload');
      trust = resources.querySelector('input[aria-label="Project resource trust"]');
      const trustErrorFetch = window.fetch;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/trust') && init?.body) return Promise.reject(new Error('Fixture trust request interrupted'));
        return trustErrorFetch.apply(this, arguments);
      };
      await reveal(trust); await realClick(trust, 'Choose trust for interrupted request');
      const failTrustOption = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(item => item.textContent.trim() === 'Deny project resources'), 'Trust choice missing for interrupted request');
      await realClick(failTrustOption, 'Simulate interrupted trust change');
      const dismissTrust = await waitFor(() => named(resources, 'button', 'Dismiss trust error'), 'Trust error could not be dismissed');
      await waitFor(() => resources.textContent.includes('Fixture trust request interrupted') && resources.querySelector('input[aria-label="Project resource trust"]')?.value === 'Pi default', 'Failed trust change did not reload current setting');
      await reveal(dismissTrust); await shot('project-trust-error-dismiss');
      await realClick(dismissTrust, 'Dismiss fixture trust error');
      await waitFor(() => !resources.textContent.includes('Fixture trust request interrupted'), 'Trust error did not dismiss');
      window.fetch = trustErrorFetch;
      const originalCacheFetch = window.fetch;
      let releaseCache;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/cache') && !init?.body) return originalCacheFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseCache = () => resolve(response); }));
        return originalCacheFetch.apply(this, arguments);
      };
      const inspectCache = named(resources, 'button', 'Inspect cache activity');
      await reveal(inspectCache); await realClick(inspectCache, 'Inspect disposable project cache');
      await waitFor(() => releaseCache && resources.textContent.includes('Reading cache activity…'), 'Cache inspection showed no progress');
      await shot('project-cache-loading');
      await reveal(named(resources, 'button', 'Refresh resources')); await realClick(named(resources, 'button', 'Refresh resources'), 'Refresh resources during cache inspection');
      await waitFor(() => resources.querySelector('input[aria-label="Project resource trust"]'), 'Resources did not refresh during cache inspection');
      if (!resources.textContent.includes('Reading cache activity…')) throw Error('Refreshing resources cancelled the cache inspection');
      releaseCache(); window.fetch = originalCacheFetch;
      await waitFor(() => !resources.textContent.includes('Reading cache activity…') && (resources.textContent.includes('Pi has not reported cache activity') || resources.querySelector('section[aria-label="Pi cache activity"]')), 'Cache inspection did not finish');
      trace('Project resource trust showed when it applies and confirmed the save');
    }
    {
      const original = window.fetch;
      let finishPackage, releasePackageList, packageFinished = false;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/packages') && init?.body && JSON.parse(init.body).action === 'install') {
          return new Promise(resolve => { finishPackage = () => { packageFinished = true; resolve(new Response(JSON.stringify({packages: [], message: 'Fixture package installed.'}), {status:200, headers:{'Content-Type':'application/json'}})); }; });
        }
        if (typeof input === 'string' && input.endsWith('/pi/packages') && init?.body && JSON.parse(init.body).action === 'list' && packageFinished) return original.apply(this, arguments).then(response => new Promise(resolve => { releasePackageList = () => resolve(response); }));
        return original.apply(this, arguments);
      };
      let packages = await openSettingsSection('Packages');
      const packageInput = await waitFor(() => packages.querySelector('input[aria-label="Package source"]'), 'Package source missing');
      await waitFor(() => !packages.textContent.includes('Reading packages…'), 'Package list did not load');
      inputValue(packageInput, 'npm:fixture');
      await realClick(named(packages, 'button', 'Install'), 'Start fixture package install');
      await waitFor(() => packages.textContent.includes('Installing npm:fixture'), 'Package progress missing');
      await openSettingsSection('Appearance');
      packages = await openSettingsSection('Packages');
      await waitFor(() => packages.textContent.includes('Installing npm:fixture'), 'Package progress was lost after leaving Settings page');
      finishPackage();
      await waitFor(() => packages.textContent.includes('Fixture package installed.'), 'Package result missing after returning');
      await waitFor(() => releasePackageList && packages.textContent.includes('Reading packages…'), 'Package list did not refresh after the action');
      if (!named(packages, 'button', 'Install')?.disabled) throw Error('Package install was enabled before the refreshed list arrived');
      await shot('package-list-refresh-pending');
      packageFinished = false; releasePackageList();
      await waitFor(() => !packages.textContent.includes('Reading packages…'), 'Package refresh did not finish');
      await shot('package-operation-result');
      await realClick(named(packages, 'button', 'Dismiss package result'), 'Dismiss fixture package result');
      window.fetch = original;
      trace('A simulated package install stayed visible across settings navigation and showed its result');
    }
    {
      let projectOptions = await openSettingsSection('Project overrides');
      const selectSetting = async (label) => {
        const picker = await waitFor(() => projectOptions.querySelector('input[aria-label="Setting"]'), 'Project setting selector missing');
        await reveal(picker); await realClick(picker, 'Choose project setting');
        const option = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(item => item.textContent.trim() === label), 'Project setting choice missing: ' + label);
        await reveal(option); await realClick(option, 'Select ' + label);
      };
      await selectSetting('Recent compaction tokens');
      const model = await waitFor(() => projectOptions.querySelector('input[aria-label="Model override"]'), 'Model override missing');
      await waitFor(() => named(projectOptions, 'button', 'Save project override'), 'Project setting did not load');
      await reveal(model); inputValue(model, 'openai-codex/gpt-draft');
      if (!named(projectOptions, 'button', 'Save project override').disabled || !named(projectOptions, 'button', 'Reset override').disabled) throw Error('An unapplied model choice can change the previous project setting');
      await shot('project-override-unapplied-model');
      await realClick(named(projectOptions, 'button', 'Open model setting'), 'Open model-specific project setting');
      await waitFor(() => projectOptions.textContent.includes('Model override: openai-codex/gpt-draft'), 'Model override did not open');
      await waitFor(() => named(projectOptions, 'button', 'Save project override') && !named(projectOptions, 'button', 'Save project override').disabled, 'Model setting did not load');
      inputValue(model, 'openai-codex/another-model');
      if (!named(projectOptions, 'button', 'Save project override').disabled || !named(projectOptions, 'button', 'Reset override').disabled || !projectOptions.textContent.includes('apply this model choice')) throw Error('Changing the model left the old setting writable');
      inputValue(model, 'openai-codex/gpt-draft');
      const projectValue = () => projectOptions.querySelector('input[aria-label="Value"]');
      await waitFor(projectValue, 'Model-specific override did not load'); inputValue(projectValue(), '2345');
      await selectSetting('Maximum retries');
      const draftName = 'Edit Recent compaction tokens · openai-codex/gpt-draft';
      await waitFor(() => named(projectOptions, 'button', draftName), 'Model-specific draft was not listed');
      await openSettingsSection('Appearance');
      projectOptions = await openSettingsSection('Project overrides');
      await waitFor(() => projectOptions.querySelector('input[aria-label="Setting"]')?.value === 'Maximum retries', 'Selected project setting was lost on navigation');
      const returnToDraft = await waitFor(() => named(projectOptions, 'button', draftName), 'Model-specific draft disappeared after navigation');
      await reveal(returnToDraft); await shot('project-override-draft-list'); await realClick(returnToDraft, 'Return to model-specific override draft');
      await waitFor(() => projectValue()?.value.replace(/\s/g, '') === '2345', 'Model-specific override draft was not restored');
      if (projectOptions.querySelector('input[aria-label="Model override"]')?.value !== 'openai-codex/gpt-draft') throw Error('The model selection was lost');
      const projectCheckFetch = window.fetch;
      let releaseProjectCheck;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/pi/setting') && init?.body && !Object.hasOwn(JSON.parse(init.body), 'version')) {
          return projectCheckFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseProjectCheck = () => resolve(response); }));
        }
        return projectCheckFetch.apply(this, arguments);
      };
      const checkProjectValue = named(projectOptions, 'button', 'Check current value');
      await reveal(checkProjectValue); await realClick(checkProjectValue, 'Check current project override');
      await waitFor(() => releaseProjectCheck && projectOptions.textContent.includes('Reading the project setting…'), 'Project value check did not show progress');
      if (projectValue() || named(projectOptions, 'button', 'Save project override')) throw Error('Old project value stayed editable during a check');
      await shot('project-override-check-pending'); releaseProjectCheck(); window.fetch = projectCheckFetch;
      await waitFor(() => projectValue()?.value.replace(/\s/g, '') === '2345', 'Project draft did not return after checking current value');
      const discardProjectDraft = named(projectOptions, 'button', 'Discard unsaved change');
      await reveal(discardProjectDraft);
      await realClick(discardProjectDraft, 'Discard disposable project override draft');
      trace('Project override navigation retained a model-specific draft and returned to it');
    }
    if (window.verifyMcpSettings) {
      let tools = await openSettingsSection('Tools & connections');
      await realClick(named(tools, 'button', 'Project settings'), 'Open project connector settings');
      const scriptRow = await waitFor(() => tools.querySelector('[role="group"][aria-label="Jira and Confluence connector"]'), 'Jira connector summary missing');
      await waitFor(() => scriptRow.textContent.includes('Uses general default: Requests approval'), 'Jira connector default did not load');
      const externalScript = await fetch('/api/connectors/scripts/atlassian/access', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'default', enabled:false}) });
      if (!externalScript.ok) throw Error('Could not simulate another script settings window: ' + await externalScript.text());
      await reveal(named(scriptRow, 'button', 'Disable for project')); await realClick(named(scriptRow, 'button', 'Disable for project'), 'Change stale project connector access');
      await waitFor(() => tools.textContent.includes('Connector access changed elsewhere') && scriptRow.textContent.includes('Uses general default: Disabled'), 'Changed connector access was not refreshed');
      await shot('script-access-conflict');
      await reveal(named(scriptRow, 'button', 'Enable for project')); await realClick(named(scriptRow, 'button', 'Enable for project'), 'Enable the reviewed project connector');
      await waitFor(() => scriptRow.textContent.includes('Project override: Requests approval'), 'Reviewed project connector access was not saved');
      await reveal(named(scriptRow, 'button', 'Use general default')); await realClick(named(scriptRow, 'button', 'Use general default'), 'Restore inherited connector access');
      const restoreScript = await fetch('/api/connectors/scripts/atlassian/access', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'default', enabled:true}) });
      if (!restoreScript.ok) throw Error('Could not restore fixture connector default');
      await realClick(named(tools, 'button', 'General defaults'), 'Return to general connector settings');
      await realClick(named(tools, 'button', 'Refresh'), 'Refresh restored connector defaults');
      await waitFor(() => !named(tools, 'button', 'Refresh').disabled, 'Restored connector refresh did not finish');
      const manualAccessFetch = window.fetch;
      let releaseManualAccess;
      window.fetch = function(input, init) {
        if (input === '/api/connectors' && !init?.body) return manualAccessFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseManualAccess = () => resolve(response); }));
        return manualAccessFetch.apply(this, arguments);
      };
      await realClick(named(tools, 'button', 'Refresh'), 'Refresh tools with delayed response');
      await waitFor(() => releaseManualAccess && tools.textContent.includes('Refreshing tools and connections…'), 'Manual tool refresh did not show progress');
      const manualScript = await waitFor(() => tools.querySelector('[role="group"][aria-label="Jira and Confluence connector"]'), 'Connector row missing during manual refresh');
      if (!named(tools, 'button', 'Refresh').disabled || !named(manualScript, 'button', 'Disable')?.disabled) throw Error('Tool access was editable during manual refresh');
      await reveal(manualScript); await shot('tools-manual-refresh-pending');
      releaseManualAccess(); window.fetch = manualAccessFetch;
      await waitFor(() => !named(tools, 'button', 'Refresh').disabled, 'Manual tool refresh did not finish');
      let releaseAccess, accessSaved = false, accessReadsAfterSave = 0, holdAccessRefresh = true;
      const releaseAccessRefresh = [];
      const accessFetch = window.fetch;
      window.fetch = function(input, init) {
        if (input === '/api/connectors/scripts/atlassian/access' && init?.body && JSON.parse(init.body).action === 'default') return accessFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseAccess = () => { accessSaved = true; resolve(response); }; }));
        if (input === '/api/connectors' && !init?.body && accessSaved && ++accessReadsAfterSave >= 2 && holdAccessRefresh) {
          const gate = new Promise(resolve => releaseAccessRefresh.push(resolve));
          return Promise.all([accessFetch.apply(this, arguments), gate]).then(([response]) => response);
        }
        return accessFetch.apply(this, arguments);
      };
      let readyScript = await waitFor(() => tools.querySelector('[role="group"][aria-label="Jira and Confluence connector"]'), 'Connector summary missing for pending save');
      const disableScript = await waitFor(() => { const button = named(readyScript, 'button', 'Disable'); return button && !button.disabled && button; }, 'Connector default did not refresh');
      await reveal(disableScript); await realClick(disableScript, 'Start fixture connector access change');
      await waitFor(() => releaseAccess && tools.textContent.includes('Saving access for atlassian'), 'Connector access change did not remain pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      readyScript = await waitFor(() => tools.querySelector('[role="group"][aria-label="Jira and Confluence connector"]'), 'Connector summary missing after navigation');
      await waitFor(() => tools.textContent.includes('Saving access for atlassian') && named(readyScript, 'button', 'Enable')?.disabled, 'Pending connector access change was lost');
      await reveal(readyScript); await shot('connector-access-pending-after-navigation');
      releaseAccess();
      await waitFor(() => releaseAccessRefresh.length && tools.textContent.includes('Refreshing tool settings…'), 'Tool refresh did not remain pending');
      if (!named(readyScript, 'button', 'Enable')?.disabled || !named(tools, 'button', 'Project settings')?.disabled) throw Error('Tool controls were enabled before the refreshed list arrived');
      await reveal(readyScript); await shot('connector-access-refresh-pending');
      holdAccessRefresh = false; releaseAccessRefresh.forEach(release => release()); window.fetch = accessFetch;
      await waitFor(() => tools.textContent.includes('Access for atlassian · general defaults saved') && !named(readyScript, 'button', 'Enable').disabled, 'Connector access did not settle after navigation');
      await reveal(named(readyScript, 'button', 'Enable')); await realClick(named(readyScript, 'button', 'Enable'), 'Restore fixture connector access');
      await waitFor(() => readyScript.textContent.includes('Requests approval') && !named(readyScript, 'button', 'Disable').disabled, 'Connector access did not restore');
      trace('A stale project connector toggle was refused, and an in-flight general change survived navigation');
      {
      await reveal(named(readyScript, 'button', 'Set up connector')); await realClick(named(readyScript, 'button', 'Set up connector'), 'Open Jira connector setup');
      const readyForm = await waitFor(() => tools.querySelector('form[aria-label="Set up Jira and Confluence"]'), 'Ready connector setup missing');
      const readyToken = readyForm.querySelector('input[aria-label="API token"]');
      inputValue(readyToken, 'fixture-only-token');
      const readyCheckFetch = window.fetch;
      let failReadyKeyStatus = false;
      window.fetch = function(input, init) {
        if (input === '/api/keys/ATLASSIAN_API_TOKEN' && init?.method === 'PUT') {
          failReadyKeyStatus = true;
          return Promise.resolve(new Response(JSON.stringify({error:'Fixture key write interrupted'}), {status:503,headers:{'Content-Type':'application/json'}}));
        }
        if (input === '/api/keys' && !init?.body && failReadyKeyStatus) return Promise.reject(new Error('Fixture key status unavailable'));
        return readyCheckFetch.apply(this, arguments);
      };
      await reveal(named(readyForm, 'button', 'Save details')); await realClick(named(readyForm, 'button', 'Save details'), 'Simulate interrupted Jira setup');
      await waitFor(() => tools.textContent.includes('Could not check ready connectors: Fixture key status unavailable') && readyForm.textContent.includes('Saved status unavailable'), 'Ready connector did not explain the unavailable key status');
      if (!named(readyForm, 'button', 'Save details').disabled || readyToken.value !== 'fixture-only-token') throw Error('Ready connector did not preserve and lock its draft');
      const retryReady = named(tools, 'button', 'Retry ready connectors');
      await reveal(retryReady); await shot('ready-connector-status-unavailable');
      failReadyKeyStatus = false;
      await realClick(retryReady, 'Retry ready connector status');
      await waitFor(() => !named(readyForm, 'button', 'Save details').disabled, 'Ready connector did not recover after status retry');
      inputValue(readyToken, ''); window.fetch = readyCheckFetch;
      await reveal(named(tools, 'button', 'Hide connector setup')); await realClick(named(tools, 'button', 'Hide connector setup'), 'Close Jira connector setup');
      const openScripts = async () => {
        const manageConnectors = named(tools, 'button', 'Manage connectors and keys');
        await reveal(manageConnectors); await realClick(manageConnectors, 'Open connector setup');
        const summary = await waitFor(() => named(tools, 'summary', 'Your script connectors'), 'Script connector setup missing');
        if (!summary.parentElement.open) { await reveal(summary); await realClick(summary, 'Open script connector setup'); }
        return waitFor(() => tools.querySelector('section[aria-labelledby="c-conn-scripts-h"]'), 'Script connector form missing');
      };
      let custom = await openScripts();
      await waitFor(() => custom.textContent.includes('No script connectors yet.'), 'Script connector list did not load');
      inputValue(custom.querySelector('input[aria-label="Name"]'), 'fixture_nav_script');
      inputValue(custom.querySelector('input[aria-label="Command"]'), '/usr/bin/true');
      const customFetch = window.fetch;
      let releaseCustom;
      window.fetch = function(input, init) {
        if (input === '/api/connectors/scripts' && init?.method === 'POST') return customFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseCustom = () => resolve(response); }));
        return customFetch.apply(this, arguments);
      };
      const addCustom = named(custom, 'button', 'Add connector');
      await reveal(addCustom); await realClick(addCustom, 'Add disposable script connector');
      await waitFor(() => releaseCustom && custom.textContent.includes('Adding connector fixture_nav_script'), 'Script connector add did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      custom = await openScripts();
      await waitFor(() => custom.textContent.includes('Adding connector fixture_nav_script') && named(custom, 'button', 'Add connector').disabled, 'Script connector add was lost after navigation');
      if (custom.querySelector('input[aria-label="Name"]').value !== 'fixture_nav_script') throw Error('Script connector draft was lost');
      await reveal(custom.querySelector('input[aria-label="Name"]')); await shot('script-connector-pending-after-navigation');
      releaseCustom(); window.fetch = customFetch;
      await waitFor(() => named(custom, 'button', 'Remove fixture_nav_script') && custom.textContent.includes('Connector change saved.'), 'Script connector did not finish after navigation');
      inputValue(custom.querySelector('input[aria-label="Name"]'), 'fixture_nav_script');
      inputValue(custom.querySelector('input[aria-label="Command"]'), '/usr/bin/false');
      await reveal(named(custom, 'button', 'Add connector')); await realClick(named(custom, 'button', 'Add connector'), 'Review replacement of disposable connector');
      const replaceDialog = await waitFor(() => custom.querySelector('[role="dialog"][aria-label="Replace script connector"]'), 'Existing connector replacement was not confirmed');
      await reveal(replaceDialog); await shot('script-connector-replacement-confirmation');
      await realClick(named(replaceDialog, 'button', 'Cancel'), 'Cancel connector replacement');
      await reveal(named(custom, 'button', 'Discard connector draft')); await realClick(named(custom, 'button', 'Discard connector draft'), 'Discard connector replacement draft');
      await reveal(named(custom, 'button', 'Remove fixture_nav_script')); await realClick(named(custom, 'button', 'Remove fixture_nav_script'), 'Review removal of disposable connector');
      const removeScriptDialog = await waitFor(() => custom.querySelector('[role="dialog"][aria-label="Remove script connector"]'), 'Script connector removal confirmation missing');
      await reveal(removeScriptDialog); await shot('script-connector-removal-confirmation');
      await realClick(named(removeScriptDialog, 'button', 'Remove connector'), 'Confirm removal of disposable connector');
      await waitFor(() => !named(custom, 'button', 'Remove fixture_nav_script'), 'Disposable connector was not removed');
      const openKeys = async () => {
        const summary = await waitFor(() => named(tools, 'summary', 'Manage keys'), 'Key setup missing');
        if (!summary.parentElement.open) { await reveal(summary); await realClick(summary, 'Open key setup'); }
        return waitFor(() => tools.querySelector('section[aria-labelledby="c-conn-keys-h"]'), 'Key form missing');
      };
      let keySettings = await openKeys();
      inputValue(keySettings.querySelector('input[aria-label="Key name"]'), 'TILLER_FIXTURE_NAV_KEY');
      inputValue(keySettings.querySelector('input[aria-label="Key value"]'), 'fixture-only-value');
      const keyFetch = window.fetch;
      let releaseKey;
      window.fetch = function(input, init) {
        if (input === '/api/keys/TILLER_FIXTURE_NAV_KEY' && init?.method === 'PUT') return keyFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseKey = () => resolve(response); }));
        return keyFetch.apply(this, arguments);
      };
      const saveKey = await waitFor(() => { const button = named(keySettings, 'button', 'Save key'); return button && !button.disabled && button; }, 'Key list did not load');
      await reveal(saveKey); await realClick(saveKey, 'Save disposable key');
      await waitFor(() => releaseKey && keySettings.textContent.includes('Saving key TILLER_FIXTURE_NAV_KEY'), 'Key save did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      const manageKeysSetup = named(tools, 'button', 'Manage connectors and keys');
      await reveal(manageKeysSetup); await realClick(manageKeysSetup, 'Reopen connector setup during key save');
      keySettings = await openKeys();
      await waitFor(() => keySettings.textContent.includes('Saving key TILLER_FIXTURE_NAV_KEY') && named(keySettings, 'button', 'Replace key')?.disabled, 'Pending key save was lost');
      if (keySettings.querySelector('input[aria-label="Key value"]').value !== 'fixture-only-value') throw Error('Key draft was lost');
      await reveal(keySettings.querySelector('input[aria-label="Key name"]')); await shot('generic-key-save-pending');
      releaseKey(); window.fetch = keyFetch;
      await waitFor(() => keySettings.textContent.includes('Key change saved.') && keySettings.querySelector('input[aria-label="Key value"]').value === '', 'Key save did not finish');
      const removeKey = await waitFor(() => named(keySettings, 'button', 'Remove TILLER_FIXTURE_NAV_KEY'), 'Saved key was not listed');
      await reveal(removeKey); await realClick(removeKey, 'Review removal of disposable key');
      const removeKeyDialog = await waitFor(() => keySettings.querySelector('[role="dialog"][aria-label="Remove stored key"]'), 'Key removal confirmation missing');
      await reveal(removeKeyDialog); await shot('generic-key-remove-confirmation');
      await realClick(named(removeKeyDialog, 'button', 'Remove key'), 'Confirm disposable key removal');
      await waitFor(() => !named(keySettings, 'button', 'Remove TILLER_FIXTURE_NAV_KEY'), 'Disposable key was not removed');
      trace('A generic key draft survived navigation and its removal required confirmation');
      await reveal(named(tools, 'button', 'Hide connector setup')); await realClick(named(tools, 'button', 'Hide connector setup'), 'Close connector setup');
      const serviceFetch = window.fetch;
      let releaseService, fixtureConnected = false;
      window.fetch = function(input, init) {
        if (input === '/api/integrations' && !init?.method) return Promise.resolve(new Response(JSON.stringify({slack:{available:true,connected:fixtureConnected,pending:false}}), {status:200,headers:{'Content-Type':'application/json'}}));
        if (input === '/api/integrations/slack' && init?.method === 'POST') return new Promise(resolve => { releaseService = () => { fixtureConnected = true; resolve(new Response(JSON.stringify({status:{available:true,connected:true,pending:false}}), {status:200,headers:{'Content-Type':'application/json'}})); }; });
        return serviceFetch.apply(this, arguments);
      };
      await reveal(named(tools, 'button', 'Manage connectors and keys')); await realClick(named(tools, 'button', 'Manage connectors and keys'), 'Open fixture service settings');
      let serviceSettings = await waitFor(() => tools.querySelector('section[aria-labelledby="c-conn-acc-h"]'), 'Service settings missing');
      const connectSlack = await waitFor(() => named(serviceSettings, 'button', 'Connect Slack'), 'Fixture service did not load');
      await reveal(connectSlack); await realClick(connectSlack, 'Start fixture service connection');
      await waitFor(() => releaseService && serviceSettings.textContent.includes('Updating Slack connection'), 'Service action did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      await reveal(named(tools, 'button', 'Manage connectors and keys')); await realClick(named(tools, 'button', 'Manage connectors and keys'), 'Reopen fixture service settings');
      serviceSettings = await waitFor(() => tools.querySelector('section[aria-labelledby="c-conn-acc-h"]'), 'Service settings did not reopen');
      await waitFor(() => serviceSettings.textContent.includes('Updating Slack connection') && named(serviceSettings, 'button', 'Connect Slack')?.disabled, 'Pending service action was lost');
      await reveal(named(serviceSettings, 'button', 'Connect Slack')); await shot('service-connection-pending-after-navigation');
      releaseService();
      await waitFor(() => named(serviceSettings, 'button', 'Disconnect Slack') && tools.querySelector('[role="group"][aria-label="Slack service"]')?.textContent.includes('Connected'), 'Service and summary did not update');
      window.fetch = serviceFetch;
      await reveal(named(tools, 'button', 'Hide connector setup')); await realClick(named(tools, 'button', 'Hide connector setup'), 'Close fixture service settings');
      trace('A fixture service action survived navigation and updated the connection summary');
      trace('A custom connector draft and pending add survived navigation; replacement required confirmation');
      }
      const seed = await fetch('/api/connectors/server/localfixture', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'default_tools', tools:['look','retired']}) });
      if (!seed.ok) throw Error('Could not seed the previous MCP default: ' + await seed.text());
      await realClick(named(tools, 'button', 'Refresh'), 'Refresh MCP defaults');
      const hubCard = await waitFor(() => tools.querySelector('[role="group"][aria-label="localfixture"]'), 'MCP summary missing');
      await waitFor(() => hubCard.textContent.includes('2 tools in general defaults'), 'MCP defaults did not refresh');
      await reveal(named(hubCard, 'button', 'Choose tools')); await realClick(named(hubCard, 'button', 'Choose tools'), 'Choose general MCP tools');
      let retired = await waitFor(() => [...hubCard.querySelectorAll('label')].find(item => item.textContent.trim() === 'retired (not reported by server)'), 'Previously allowed tool was hidden', 300);
      let retiredInput = document.getElementById(retired.htmlFor);
      if (!retiredInput.checked) throw Error('Previously allowed tool is not marked as allowed');
      await reveal(retired); await shot('mcp-unreported-tool'); await realClick(retired, 'Remove unreported MCP tool');
      await reveal(named(tools, 'button', 'Project settings')); await realClick(named(tools, 'button', 'Project settings'), 'Switch to project MCP settings with a draft');
      await reveal(named(tools, 'button', 'General defaults')); await realClick(named(tools, 'button', 'General defaults'), 'Return to general MCP settings');
      const resumeTools = named(hubCard, 'button', 'Resume tool selection');
      await reveal(resumeTools); await realClick(resumeTools, 'Resume general MCP tool selection');
      retired = await waitFor(() => [...hubCard.querySelectorAll('label')].find(item => item.textContent.trim() === 'retired (not reported by server)'), 'MCP draft did not reopen', 300);
      retiredInput = document.getElementById(retired.htmlFor);
      if (retiredInput.checked) throw Error('Switching scope lost the staged tool removal');
      await reveal(retired); await shot('mcp-draft-resumed');
      const external = await fetch('/api/connectors/server/localfixture', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'default_tools', tools:['retired']}) });
      if (!external.ok) throw Error('Could not simulate another settings window: ' + await external.text());
      await reveal(named(hubCard, 'button', 'Save general defaults')); await realClick(named(hubCard, 'button', 'Save general defaults'), 'Save visible MCP tools');
      await waitFor(() => hubCard.textContent.includes('Your selection is still here.'), 'Concurrent MCP default change was not shown');
      if (retiredInput.checked) throw Error('The concurrent change erased the staged removal');
      const review = named(hubCard, 'button', 'Use my selection with current access');
      await reveal(review); await shot('mcp-concurrent-conflict'); await realClick(review, 'Review current MCP access');
      await reveal(named(hubCard, 'button', 'Save general defaults')); await realClick(named(hubCard, 'button', 'Save general defaults'), 'Save reviewed MCP tools');
      await waitFor(() => tools.textContent.includes('Saved localfixture general defaults.'), 'MCP defaults did not save');
      const afterMcpSave = await (await fetch('/api/connectors')).json();
      if (JSON.stringify(afterMcpSave.defaults?.localfixture) !== JSON.stringify(['look'])) throw Error('The unreported permission was not removed');
      await reveal(named(hubCard, 'button', 'Allow all tools')); await realClick(named(hubCard, 'button', 'Allow all tools'), 'Restore unrestricted fixture defaults');
      await waitFor(() => tools.textContent.includes('now allows all available tools by default'), 'Unrestricted MCP defaults did not save');
      trace('An unreported allowed MCP tool stayed visible; a concurrent default change was detected, and the reviewed selection saved');
      {
        const approvalFetch = window.fetch;
        let releaseApproval, approvalPending = true, approvalWrites = 0, failApproval = false;
        const fixtureApproval = {id:'fixture-approval',project:'fixture-project',owner:'fixture-chat',kind:'chat',request:{nonce:'fixture-nonce',tool:'mcp__fixture__read',input:{query:'disposable'}}};
        window.fetch = function(input, init) {
          if (input === '/api/connectors/approvals' && !init?.body) return Promise.resolve(new Response(JSON.stringify({approvals:approvalPending ? [fixtureApproval] : []}), {status:200,headers:{'Content-Type':'application/json'}}));
          if (input === '/api/connectors/approvals/fixture-approval' && init?.body) { approvalWrites++; if (failApproval) return Promise.reject(new Error('Fixture approval request interrupted')); return new Promise(resolve => { releaseApproval = () => { approvalPending = false; resolve(new Response('{}', {status:200,headers:{'Content-Type':'application/json'}})); }; }); }
          return approvalFetch.apply(this, arguments);
        };
        const openApprovalSetup = async () => {
          tools = await openSettingsSection('Tools & connections');
          const manageApprovals = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing for approval');
          await reveal(manageApprovals); await realClick(manageApprovals, 'Open MCP approval setup');
          return waitFor(() => tools.querySelector('section[aria-label="MCP approvals"]'), 'MCP approvals missing');
        };
        await openSettingsSection('Appearance');
        let approvals = await openApprovalSetup();
        const allowFixture = await waitFor(() => named(approvals, 'button', 'Allow once'), 'Fixture approval missing');
        await reveal(allowFixture); await realClick(allowFixture, 'Send fixture MCP approval');
        await waitFor(() => releaseApproval && approvals.textContent.includes('Sending decision for fixture · read'), 'Approval decision did not stay pending');
        await openSettingsSection('Appearance');
        approvals = await openApprovalSetup();
        await waitFor(() => approvals.textContent.includes('Sending decision for fixture · read') && named(approvals, 'button', 'Allow once')?.disabled && named(approvals, 'button', 'Deny')?.disabled, 'Pending approval was lost after navigation');
        const approvalPopup = document.querySelector('[role="dialog"][aria-label="A decision for you"]');
        if (approvalPopup && (!named(approvalPopup, 'button', 'Allow')?.disabled || !named(approvalPopup, 'button', 'Deny')?.disabled)) throw Error('The approval popup allowed a second decision while Settings was sending one');
        await reveal(named(approvals, 'button', 'Allow once')); await shot('mcp-approval-pending');
        releaseApproval();
        await waitFor(() => approvals.textContent.includes('No MCP calls are waiting for approval.'), 'Approval list did not refresh after the decision');
        if (approvalWrites !== 1) throw Error('Approval decision was sent more than once');
        approvalPending = true; failApproval = true;
        await openSettingsSection('Appearance'); approvals = await openApprovalSetup();
        const denyFixture = await waitFor(() => named(approvals, 'button', 'Deny'), 'Fixture approval missing for failure check');
        await reveal(denyFixture); await realClick(denyFixture, 'Simulate interrupted approval decision');
        const dismissApproval = await waitFor(() => named(approvals, 'button', 'Dismiss approval error'), 'Approval error could not be dismissed');
        await waitFor(() => approvals.textContent.includes('Fixture approval request interrupted'), 'Approval failure was not explained');
        await reveal(dismissApproval); await shot('mcp-approval-error-dismiss');
        await realClick(dismissApproval, 'Dismiss fixture approval error');
        await waitFor(() => !approvals.textContent.includes('Fixture approval request interrupted'), 'Approval error did not dismiss');
        window.fetch = approvalFetch;
        await openSettingsSection('Appearance');
        tools = await openSettingsSection('Tools & connections');
        trace('A simulated MCP approval stayed locked across navigation and refreshed after one decision');
      }
      let manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup was not available');
      const originalPiFetch = window.fetch;
      let failPiRead = true, piReadCount = 0, failKeysRead = true, keysReadCount = 0;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.startsWith('/api/connectors/pi?')) { piReadCount++; if (failPiRead) return Promise.reject(new Error('Fixture Pi list unavailable')); }
        if (input === '/api/keys' && !init?.body) { keysReadCount++; if (failKeysRead) return Promise.reject(new Error('Fixture keyring unavailable')); }
        return originalPiFetch.apply(this, arguments);
      };
      await reveal(manage); await realClick(manage, 'Open MCP setup');
      let mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not load');
      await waitFor(() => mcp.textContent.includes('Could not check saved keys: Fixture keyring unavailable'), 'Keyring status failure was hidden');
      const githubReady = await waitFor(() => mcp.querySelector('section[aria-label="GitHub with a token"]'), 'Ready token server missing');
      if (!githubReady.querySelector('input[aria-label="Use GitHub with a token"]').disabled) throw Error('Key-dependent setup stayed enabled with unknown key status');
      if (githubReady.textContent.includes('Save the GitHub')) throw Error('Unknown key status was shown as a missing key');
      const failedKeyDraft = githubReady.querySelector('input[aria-label="GitHub personal access token"]');
      if (!failedKeyDraft || failedKeyDraft.disabled) throw Error('Key setup cannot be edited when the first keyring read fails');
      inputValue(failedKeyDraft, 'fixture-unsaved-key');
      if (!named(githubReady, 'button', 'Save GitHub personal access token').disabled) throw Error('Key save stayed enabled with unknown status');
      const retryKeys = named(githubReady, 'button', 'Retry saved keys for GitHub with a token');
      await reveal(retryKeys); await shot('mcp-key-status-error');
      failKeysRead = false;
      await realClick(retryKeys, 'Retry saved key status');
      await waitFor(() => keysReadCount > 1 && !mcp.textContent.includes('Could not check saved keys:') && !mcp.textContent.includes('Checking saved keys…'), 'Saved key status did not recover');
      if (failedKeyDraft.value !== 'fixture-unsaved-key' || named(githubReady, 'button', 'Save GitHub personal access token').disabled) throw Error('Key draft did not recover after retry');
      inputValue(failedKeyDraft, '');
      trace('An unavailable keyring status was explained and recovered without assuming keys were absent');
      await waitFor(() => mcp.textContent.includes('Could not read Pi servers: Fixture Pi list unavailable'), 'Pi server read failure was hidden');
      const retryPi = named(mcp, 'button', 'Retry Pi server list');
      await reveal(retryPi); await shot('mcp-pi-list-error');
      failPiRead = false;
      await realClick(retryPi, 'Retry Pi server list');
      await waitFor(() => piReadCount > 1 && !mcp.textContent.includes('Could not read Pi servers:') && !mcp.textContent.includes('Reading Pi servers…') && named(mcp, 'summary', 'Servers from Pi'), 'Pi server read did not recover');
      window.fetch = originalPiFetch;
      trace('Pi server read failure was visible and retry recovered');
      const draftReady = named(mcp, 'summary', 'Ready servers');
      if (!draftReady.parentElement.open) { await reveal(draftReady); await realClick(draftReady, 'Open ready MCP servers'); }
      let draftRow = await waitFor(() => mcp.querySelector('section[aria-label="Bitbucket with a token"]'), 'Bitbucket setup missing');
      let draftEmail = draftRow.querySelector('input[aria-label="Atlassian account email"]');
      let draftToken = draftRow.querySelector('input[aria-label="Bitbucket API token"]');
      await reveal(draftEmail); inputValue(draftEmail, 'unfinished@example.invalid');
      await reveal(draftToken); inputValue(draftToken, 'fixture-draft-token');
      const originalDraftFetch = window.fetch;
      let holdDraftKeys = false, releaseDraftWrite;
      const releaseDraftKeys = [];
      window.fetch = function(input, init) {
        if (input === '/api/keys/BITBUCKET_API_TOKEN' && init?.method === 'PUT') return originalDraftFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseDraftWrite = () => { if (response.ok) holdDraftKeys = true; resolve(response); }; }));
        if (holdDraftKeys && input === '/api/keys' && !init?.body) {
          const gate = new Promise(resolve => releaseDraftKeys.push(resolve));
          return Promise.all([originalDraftFetch.apply(this, arguments), gate]).then(([response]) => response);
        }
        return originalDraftFetch.apply(this, arguments);
      };
      const saveDraftKey = named(draftRow, 'button', 'Save Bitbucket API token');
      await reveal(saveDraftKey); await realClick(saveDraftKey, 'Save fixture key');
      await waitFor(() => releaseDraftWrite && draftRow.textContent.includes('Saving Bitbucket API token'), 'Key save did not show pending status');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing during key save');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup during key save');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen during key save');
      const pendingReady = named(mcp, 'summary', 'Ready servers');
      if (!pendingReady.parentElement.open) { await reveal(pendingReady); await realClick(pendingReady, 'Reopen ready servers during key save'); }
      draftRow = await waitFor(() => mcp.querySelector('section[aria-label="Bitbucket with a token"]'), 'Bitbucket setup missing during key save');
      draftEmail = draftRow.querySelector('input[aria-label="Atlassian account email"]');
      draftToken = draftRow.querySelector('input[aria-label="Bitbucket API token"]');
      await waitFor(() => draftRow.textContent.includes('Saving Bitbucket API token') && named(draftRow, 'button', 'Save Bitbucket API token').disabled, 'Pending key save was lost after navigation');
      await reveal(draftToken); await shot('mcp-key-save-pending-after-navigation');
      releaseDraftWrite();
      await waitFor(() => releaseDraftKeys.length && named(draftRow, 'button', 'Save Atlassian account email').disabled, 'Key status refresh did not start');
      if (!draftEmail.isConnected || draftEmail.value !== 'unfinished@example.invalid') throw Error('Key refresh lost the unfinished email');
      await reveal(draftEmail); await shot('mcp-key-draft-refresh');
      inputValue(draftEmail, 'edited@example.invalid');
      holdDraftKeys = false; releaseDraftKeys.forEach(release => release()); window.fetch = originalDraftFetch;
      await waitFor(() => !named(draftRow, 'button', 'Save Atlassian account email').disabled, 'Key status refresh did not finish');
      if (draftEmail.value !== 'edited@example.invalid' || draftToken.value) throw Error('Key refresh changed another draft or retained the submitted key');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing after key navigation');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup after key save');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen after key save');
      const draftReadyAgain = named(mcp, 'summary', 'Ready servers');
      if (!draftReadyAgain.parentElement.open) { await reveal(draftReadyAgain); await realClick(draftReadyAgain, 'Reopen ready MCP servers'); }
      draftRow = await waitFor(() => mcp.querySelector('section[aria-label="Bitbucket with a token"]'), 'Bitbucket setup missing after navigation');
      draftEmail = draftRow.querySelector('input[aria-label="Atlassian account email"]');
      await waitFor(() => draftEmail?.value === 'edited@example.invalid', 'Unfinished key draft was lost after navigation');
      inputValue(draftEmail, '');
      trace('An unfinished key draft survived a delayed key status refresh and navigation');
      await verifyVariableSave();
      const configured = named(mcp, 'summary', 'Configured servers');
      await reveal(configured); await realClick(configured, 'Open configured MCP servers');
      let fixture = await waitFor(() => mcp.querySelector('section[aria-label="localfixture"]'), 'Fixture MCP server missing');
      const inspect = named(fixture, 'button', 'Inspect localfixture');
      await reveal(inspect); await realClick(inspect, 'Inspect local MCP fixture');
      const choose = await waitFor(() => named(fixture, 'button', 'Choose project tools'), 'MCP inspection did not report tools', 300);
      await reveal(choose); await realClick(choose, 'Choose project MCP tools');
      const editor = await waitFor(() => fixture.querySelector('[role="group"][aria-label="Project access for localfixture"]'), 'Project MCP editor missing');
      const tool = await waitFor(() => { const label = [...editor.querySelectorAll('label')].find(item => item.textContent.trim() === 'look'); return label?.htmlFor ? document.getElementById(label.htmlFor) : null; }, 'Fixture tool choice missing');
      if (!tool.checked) throw Error('Inherited unrestricted MCP access was shown as an empty selection');
      await shot('mcp-editor-opened');
      await waitFor(() => {
        const button = named(editor, 'button', 'Save tool access');
        const body = tools.getBoundingClientRect();
        const rect = button?.getBoundingClientRect();
        return rect && rect.top >= body.top && rect.bottom <= Math.min(body.bottom, window.innerHeight);
      }, 'Opening project tool access left Save out of view: ' + JSON.stringify({ button: named(editor, 'button', 'Save tool access')?.getBoundingClientRect().toJSON(), panel: tools.getBoundingClientRect().toJSON(), windowHeight: innerHeight }));
      await shot('mcp-inherited-tools');
      const toolFetch = window.fetch;
      let releaseToolSave, toolWrite;
      window.fetch = function(input, init) {
        if (input === '/api/connectors/server/localfixture' && init?.body && JSON.parse(init.body).action === 'tools') {
          toolWrite = JSON.parse(init.body);
          return toolFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseToolSave = () => resolve(response); }));
        }
        return toolFetch.apply(this, arguments);
      };
      await reveal(tool); await realClick(tool, 'Remove fixture project tool');
      const saveProjectTools = named(editor, 'button', 'Save tool access');
      await reveal(saveProjectTools); await realClick(saveProjectTools, 'Save fixture project tool access');
      await waitFor(() => releaseToolSave && mcp.textContent.includes('Saving tool access for localfixture in '), 'Project tool save did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing during project tool save');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup during project tool save');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen during project tool save');
      await waitFor(() => mcp.textContent.includes('Saving tool access for localfixture in '), 'Pending project tool save was lost');
      await reveal(mcp.querySelector('[role="status"]')); await shot('mcp-project-tools-pending');
      releaseToolSave(); window.fetch = toolFetch;
      await waitFor(() => mcp.textContent.includes('Saved tool access for localfixture'), 'Project tool save result was lost');
      const savedToolCatalog = await (await fetch('/api/connectors')).json();
      if (!toolWrite?.project || JSON.stringify(savedToolCatalog.projects?.[toolWrite.project]?.localfixture) !== JSON.stringify(toolWrite.tools)) throw Error('Project tool save did not persist the selected access');
      trace('Project tool access stayed pending across navigation and the selected access was saved');
      const custom = named(mcp, 'summary', 'Add a custom server');
      await reveal(custom); await realClick(custom, 'Open custom MCP setup');
      inputValue(await waitFor(() => mcp.querySelector('input[aria-label="Name"]'), 'Custom server form missing'), 'draft-fixture');
      inputValue(mcp.querySelector('input[aria-label="Server URL"]'), 'https://example.invalid/mcp');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup button missing after navigation');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen');
      const customAgain = named(mcp, 'summary', 'Add a custom server');
      await reveal(customAgain); await realClick(customAgain, 'Reopen custom MCP setup');
      await waitFor(() => mcp.querySelector('input[aria-label="Name"]')?.value === 'draft-fixture', 'MCP server draft was lost');
      if (mcp.querySelector('input[aria-label="Server URL"]').value !== 'https://example.invalid/mcp') throw Error('MCP URL draft was lost');
      await reveal(mcp.querySelector('input[aria-label="Server URL"]'));
      await shot('mcp-server-draft');
      const addServerFetch = window.fetch;
      let releaseServerAdd;
      window.fetch = function(input, init) {
        if (input === '/api/connectors' && init?.method === 'POST' && JSON.parse(init.body).name === 'draft-fixture') return addServerFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseServerAdd = () => resolve(response); }));
        return addServerFetch.apply(this, arguments);
      };
      const addDraftServer = named(mcp, 'button', 'Add server');
      await reveal(addDraftServer); await realClick(addDraftServer, 'Add disposable custom MCP server');
      await waitFor(() => releaseServerAdd && mcp.textContent.includes('Adding MCP server draft-fixture'), 'Custom server add did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing during server add');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup during server add');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen during server add');
      const pendingCustom = named(mcp, 'summary', 'Add a custom server');
      if (!pendingCustom.parentElement.open) { await reveal(pendingCustom); await realClick(pendingCustom, 'Open pending custom server form'); }
      await waitFor(() => mcp.textContent.includes('Adding MCP server draft-fixture') && named(mcp, 'button', 'Add server').disabled, 'Pending server add was lost');
      if (mcp.querySelector('input[aria-label="Name"]')?.value !== 'draft-fixture') throw Error('Pending server draft was lost');
      if (mcp.querySelector('input[aria-label="Transport"]')?.value !== 'Remote HTTP' || !mcp.querySelector('input[aria-label="Transport"]')?.readOnly) throw Error('Pending transport is not readable and locked');
      await reveal(mcp.querySelector('input[aria-label="Name"]')); await shot('mcp-server-add-pending');
      releaseServerAdd(); window.fetch = addServerFetch;
      await waitFor(() => mcp.textContent.includes('Added draft-fixture.') && mcp.querySelector('input[aria-label="Name"]')?.value === '', 'Custom server add did not complete');
      const removeDraftServer = await fetch('/api/connectors/server/draft-fixture', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'remove'})});
      if (!removeDraftServer.ok) throw Error('Could not remove disposable custom MCP server');
      trace('A local MCP server reported its tool; a custom server draft and pending add survived navigation');
      const configuredAgain = named(mcp, 'summary', 'Configured servers');
      await reveal(configuredAgain); await realClick(configuredAgain, 'Reopen configured MCP servers');
      fixture = await waitFor(() => mcp.querySelector('section[aria-label="localfixture"]'), 'Fixture server missing before removal');
      const originalRemovalFetch = window.fetch;
      let failRefresh = false, removalCount = 0;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.endsWith('/connectors/server/localfixture') && init?.body && JSON.parse(init.body).action === 'remove') {
          removalCount++;
          return originalRemovalFetch.apply(this, arguments).then(response => { if (response.ok) failRefresh = true; return response; });
        }
        if (failRefresh && input === '/api/connectors' && !init?.body) return Promise.reject(new Error('Fixture refresh unavailable'));
        return originalRemovalFetch.apply(this, arguments);
      };
      const removeFixture = named(fixture, 'button', 'Remove');
      await reveal(removeFixture); await realClick(removeFixture, 'Remove fixture MCP server');
      const confirmRemoval = await waitFor(() => named(fixture, 'button', 'Remove server'), 'MCP removal confirmation missing');
      await reveal(confirmRemoval); await realClick(confirmRemoval, 'Confirm fixture MCP removal');
      await waitFor(() => mcp.textContent.includes('accepted the removal, but could not refresh'), 'Accepted removal was reported as a failure');
      if (!named(fixture, 'button', 'Remove').disabled) throw Error('Stale MCP removal stayed enabled');
      await reveal(named(mcp, 'button', 'Refresh MCP servers')); await shot('mcp-removal-refresh-error');
      failRefresh = false;
      await realClick(named(mcp, 'button', 'Refresh MCP servers'), 'Refresh after accepted MCP removal');
      await waitFor(() => !mcp.querySelector('section[aria-label="localfixture"]'), 'Removed MCP server remained after refresh');
      window.fetch = originalRemovalFetch;
      if (removalCount !== 1) throw Error('MCP removal was sent more than once');
      trace('A completed MCP removal survived a failed refresh and recovered without a second removal');
      const originalPiAdoptFetch = window.fetch;
      let releasePiAdopt, piAdopted = false, piAdoptWrites = 0;
      window.fetch = function(input, init) {
        if (typeof input === 'string' && input.startsWith('/api/connectors/pi?')) return Promise.resolve(new Response(JSON.stringify({servers:[{name:'pi-fixture',transport:'http',host:'example.invalid',enabled:true,adopted:piAdopted}]}), {status:200,headers:{'Content-Type':'application/json'}}));
        if (input === '/api/connectors/pi/adopt' && init?.body) { piAdoptWrites++; return new Promise(resolve => { releasePiAdopt = () => { piAdopted = true; resolve(new Response(JSON.stringify({adopted:true}), {status:200,headers:{'Content-Type':'application/json'}})); }; }); }
        return originalPiAdoptFetch.apply(this, arguments);
      };
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing for Pi import');
      await reveal(manage); await realClick(manage, 'Open MCP setup for Pi import');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not open for Pi import');
      const piSummary = await waitFor(() => named(mcp, 'summary', 'Servers from Pi'), 'Pi servers missing for import');
      if (!piSummary.parentElement.open) { await reveal(piSummary); await realClick(piSummary, 'Open fixture Pi servers'); }
      let piSwitch = await waitFor(() => mcp.querySelector('input[aria-label="Use pi-fixture from Pi"]'), 'Fixture Pi server missing');
      let piTrack = piSwitch.closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
      await reveal(piTrack); await realClick(piTrack, 'Start fixture Pi import');
      await waitFor(() => releasePiAdopt && mcp.textContent.includes('Adding pi-fixture from Pi for '), 'Pi import did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing during Pi import');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup during Pi import');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen during Pi import');
      await waitFor(() => mcp.textContent.includes('Adding pi-fixture from Pi for '), 'Pending Pi import was lost');
      if (mcp.textContent.includes('Removed server localfixture') || mcp.textContent.includes('Saved tool access for localfixture') || mcp.textContent.includes('Added draft-fixture.')) throw Error('Old MCP success messages remained after starting a new action');
      await reveal([...mcp.querySelectorAll('[role="status"]')].find(item => item.textContent.includes('Adding pi-fixture'))); await shot('mcp-pi-import-pending');
      releasePiAdopt();
      await waitFor(() => mcp.textContent.includes('Added pi-fixture from Pi for '), 'Pi import result was lost');
      if (piAdoptWrites !== 1) throw Error('Pi import was sent more than once');
      window.fetch = originalPiAdoptFetch;
      trace('A simulated Pi import stayed pending across navigation and reported the affected project');
      const readySummary = named(mcp, 'summary', 'Ready servers');
      await reveal(readySummary); await realClick(readySummary, 'Open ready MCP servers');
      let slack = await waitFor(() => mcp.querySelector('section[aria-label="Slack"]'), 'Ready Slack server missing');
      const slackSwitch = () => slack.querySelector('input[aria-label="Use Slack"]');
      const originalReadyFetch = window.fetch;
      let readyAdds = 0, releaseReadyAdd;
      window.fetch = function(input, init) {
        if (input === '/api/connectors' && init?.body && JSON.parse(init.body).name === 'slack') {
          readyAdds++;
          return originalReadyFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseReadyAdd = () => resolve(response); }));
        }
        return originalReadyFetch.apply(this, arguments);
      };
      const slackTrack = slackSwitch().closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
      await reveal(slackTrack); await realClick(slackTrack, 'Add ready Slack fixture');
      await waitFor(() => releaseReadyAdd && mcp.textContent.includes('Adding Slack…'), 'Ready server add did not stay pending');
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing during ready-server add');
      await reveal(manage); await realClick(manage, 'Reopen MCP setup during ready-server add');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup did not reopen during ready-server add');
      const pendingReadySummary = named(mcp, 'summary', 'Ready servers');
      if (!pendingReadySummary.parentElement.open) { await reveal(pendingReadySummary); await realClick(pendingReadySummary, 'Open pending ready servers'); }
      slack = await waitFor(() => mcp.querySelector('section[aria-label="Slack"]'), 'Ready Slack missing during add');
      await waitFor(() => mcp.textContent.includes('Adding Slack…') && slackSwitch().disabled, 'Pending ready server add was lost');
      await reveal(slackSwitch()); await shot('mcp-ready-add-pending');
      releaseReadyAdd();
      await waitFor(() => slackSwitch()?.checked && !slackSwitch().disabled, 'Added ready server did not appear after navigation');
      window.fetch = originalReadyFetch;
      if (readyAdds !== 1) throw Error('Ready server was added more than once');
      trace('A ready MCP server stayed pending across navigation and was added once');
      let failReadyRefresh = false, githubAdds = 0;
      window.fetch = function(input, init) {
        if (input === '/api/connectors' && init?.body && JSON.parse(init.body).name === 'github') {
          githubAdds++;
          return originalReadyFetch.apply(this, arguments).then(response => { if (response.ok) failReadyRefresh = true; return response; });
        }
        if (failReadyRefresh && input === '/api/connectors' && !init?.body) return Promise.reject(new Error('Fixture verification unavailable'));
        return originalReadyFetch.apply(this, arguments);
      };
      const githubAccount = await waitFor(() => mcp.querySelector('section[aria-label="GitHub"]'), 'Ready GitHub server missing');
      const githubSwitch = () => githubAccount.querySelector('input[aria-label="Use GitHub"]');
      const githubTrack = githubSwitch().closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
      await reveal(githubTrack); await realClick(githubTrack, 'Add ready GitHub fixture with failed verification');
      await waitFor(() => mcp.textContent.includes('GitHub was added, but Tiller could not verify its saved setup'), 'Ready-server verification failure was unclear');
      if (!githubSwitch().disabled) throw Error('Ready server could be added again while its list was stale');
      const refreshReady = named(mcp, 'button', 'Refresh MCP servers');
      await reveal(refreshReady); await shot('mcp-ready-verification-error');
      failReadyRefresh = false;
      await realClick(refreshReady, 'Refresh ready MCP server');
      await waitFor(() => githubSwitch()?.checked && !githubSwitch().disabled, 'Added ready server did not appear after refresh');
      window.fetch = originalReadyFetch;
      if (githubAdds !== 1) throw Error('Ready server was added more than once after failed verification');
      trace('A ready MCP server was added once and recovered after its verification read failed');
      const originalPartialFetch = window.fetch;
      let unwantedRemoval = 0;
      window.fetch = async function(input, init) {
        if (typeof input === 'string' && input.endsWith('/connectors/server/github-token') && init?.body && JSON.parse(init.body).action === 'remove') unwantedRemoval++;
        const response = await originalPartialFetch.apply(this, arguments);
        if (input === '/api/connectors' && !init?.body && response.ok) {
          const catalog = await response.json();
          catalog.servers['github-token'] = { name:'github-token', type:'http', url:'https://example.invalid/mcp', headerKeyRefs:{ Authorization:{key:'WRONG_FIXTURE_KEY',prefix:'Bearer '} } };
          return new Response(JSON.stringify(catalog), { status:200, headers:{'Content-Type':'application/json'} });
        }
        return response;
      };
      await openSettingsSection('Appearance');
      tools = await openSettingsSection('Tools & connections');
      manage = await waitFor(() => named(tools, 'button', 'Add or manage MCP servers'), 'MCP setup missing after fixture response');
      await reveal(manage); await realClick(manage, 'Open MCP setup for partial-key fixture');
      mcp = await waitFor(() => tools.querySelector('section[aria-label="MCP servers"]'), 'MCP setup missing after fixture response');
      const readyAgain = named(mcp, 'summary', 'Ready servers');
      await reveal(readyAgain); await realClick(readyAgain, 'Open ready servers for partial-key fixture');
      const github = await waitFor(() => mcp.querySelector('section[aria-label="GitHub with a token"]'), 'GitHub token fixture missing');
      await waitFor(() => github.textContent.includes('missing or different key references'), 'Partial key references were not reported');
      await reveal(github.querySelector('[role="alert"]')); await shot('mcp-partial-key-warning');
      if (unwantedRemoval) throw Error('A partial key reference triggered an automatic removal');
      window.fetch = originalPartialFetch;
      trace('A simulated mismatched key reference was reported without deleting the server');
      await realClick(named(dialog, 'button', 'Close'), 'Close Settings after MCP checks');
      return;
    }
    let overrides = await openSettingsSection('Project overrides');
    let folderSection = await waitFor(() => overrides.querySelector('section[aria-label="Project folders"]'), 'Folder access did not load');
    const pathInput = await waitFor(() => folderSection.querySelector('input[aria-label="Folder path"]'), 'Folder path field missing');
    await reveal(pathInput);
    inputValue(pathInput, window.testTerminalProject);
    const addFolder = named(folderSection, 'button', 'Add folder');
    await reveal(addFolder); await realClick(addFolder, 'Add disposable folder draft');
    let folder = await waitFor(() => [...folderSection.querySelectorAll('[role="group"]')].find(element => element.getAttribute('aria-label') === window.testTerminalProject), 'Folder draft missing');
    if (!folder.textContent.includes('No folder access has been granted')) throw Error('Folder draft does not explain its status');
    await openSettingsSection('Appearance');
    overrides = await openSettingsSection('Project overrides');
    folderSection = await waitFor(() => overrides.querySelector('section[aria-label="Project folders"]'), 'Folder access did not reopen');
    folder = await waitFor(() => [...folderSection.querySelectorAll('[role="group"]')].find(element => element.getAttribute('aria-label') === window.testTerminalProject), 'Folder draft was lost on navigation');
    const readSwitch = () => folderSection.querySelector(`input[aria-label="Read ${window.testTerminalProject}"]`);
    const track = readSwitch().closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
    const folderStateBefore = await (await fetch('/api/state')).json();
    const originalFolderFetch = window.fetch;
    let releaseFolderGrant, releaseOldFolderRead, holdOldFolderRead = false, folderGrantWrites = 0;
    window.fetch = function(input, init) {
      if (holdOldFolderRead && input === '/api/state' && !init?.body) {
        holdOldFolderRead = false;
        return new Promise(resolve => { releaseOldFolderRead = () => resolve(new Response(JSON.stringify(folderStateBefore), {status:200, headers:{'Content-Type':'application/json'}})); });
      }
      if (typeof input === 'string' && input.startsWith('/api/projects/') && init?.body && JSON.parse(init.body).action === 'root_access') {
        folderGrantWrites++;
        return originalFolderFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseFolderGrant = () => resolve(response); }));
      }
      return originalFolderFetch.apply(this, arguments);
    };
    await reveal(track); await realClick(track, 'Grant read access to disposable folder');
    await waitFor(() => releaseFolderGrant && folderSection.textContent.includes('Updating folder access…'), 'Folder grant did not remain pending');
    await openSettingsSection('Appearance');
    overrides = await openSettingsSection('Project overrides');
    folderSection = await waitFor(() => overrides.querySelector('section[aria-label="Project folders"]'), 'Folder access did not reopen while saving');
    await waitFor(() => folderSection.textContent.includes('Updating folder access…'), 'Pending folder grant disappeared after navigation');
    await waitFor(() => readSwitch() && readSwitch().disabled, 'A second folder grant was allowed while saving');
    await reveal(readSwitch()); await shot('folder-grant-pending');
    await openSettingsSection('Appearance');
    holdOldFolderRead = true;
    overrides = await openSettingsSection('Project overrides');
    await waitFor(() => releaseOldFolderRead, 'Old folder list was not held during the pending grant');
    releaseFolderGrant();
    folderSection = await waitFor(() => overrides.querySelector('section[aria-label="Project folders"]'), 'Folder access did not reload after grant');
    await waitFor(() => readSwitch()?.checked, 'Read access did not save: ' + (folderSection.querySelector('[role="alert"]')?.textContent ?? 'no error shown'));
    releaseOldFolderRead(); await pause(500);
    if (!readSwitch()?.checked) throw Error('An older folder list replaced the saved access');
    window.fetch = originalFolderFetch;
    if (folderGrantWrites !== 1) throw Error('Folder grant was submitted more than once');
    const projectId = new URLSearchParams(location.search).get('project');
    const getGrant = async () => (await (await fetch('/api/state')).json()).projects.find(project => project.id === projectId)?.extra_roots?.find(root => root.path === window.testTerminalProject);
    const grant = await getGrant();
    if (!grant?.read || grant.edit || grant.command) throw Error('Read folder grant was not saved as requested');
    await shot('folder-read-granted');
    let folderResponseLost = false, failFolderCheck = false, revokeWrites = 0;
    window.fetch = function(input, init) {
      if (typeof input === 'string' && input.startsWith('/api/projects/') && init?.body && JSON.parse(init.body).action === 'root_access') {
        revokeWrites++;
        return originalFolderFetch.apply(this, arguments).then(response => {
          if (!response.ok) return response;
          folderResponseLost = true; failFolderCheck = true;
          throw new Error('Fixture grant response interrupted');
        });
      }
      if (input === '/api/state' && !init?.body && failFolderCheck) return Promise.reject(new Error('Fixture grant check unavailable'));
      return originalFolderFetch.apply(this, arguments);
    };
    const revoke = readSwitch().closest('.mantine-Switch-root').querySelector('.mantine-Switch-track');
    await reveal(revoke); await realClick(revoke, 'Remove folder access with interrupted response');
    await waitFor(() => folderResponseLost && folderSection.textContent.includes('Current access could not be checked'), 'Interrupted folder access was not reported as uncertain');
    if (!readSwitch()?.disabled) throw Error('Unverified folder access remained editable');
    await reveal(named(folderSection, 'button', 'Refresh folder access')); await shot('folder-access-uncertain');
    failFolderCheck = false;
    await realClick(named(folderSection, 'button', 'Refresh folder access'), 'Check folder access after interrupted response');
    await waitFor(() => ![...folderSection.querySelectorAll('[role="group"]')].some(element => element.getAttribute('aria-label') === window.testTerminalProject), 'Folder access did not disappear after removal');
    window.fetch = originalFolderFetch;
    if (revokeWrites !== 1) throw Error('Interrupted folder removal was sent more than once');
    if (await getGrant()) throw Error('The folder grant remained after removal');
    trace('Folder draft survived navigation; an interrupted removal was checked without a duplicate write');
    const pickChat = async (panel, name) => {
      const picker = await waitFor(() => panel.querySelector('input[aria-label="Chat"]'), 'Chat selector missing');
      await reveal(picker);
      await realClick(picker, 'Choose chat');
      const option = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(item => item.textContent.trim().startsWith(name + ' · ')), 'Chat choice missing: ' + name);
      await realClick(option, 'Select ' + name);
    };
    let background = await openSettingsSection('Background tasks');
    const chatPicker = await waitFor(() => background.querySelector('input[aria-label="Chat"]'), 'Chat selector missing');
    await reveal(chatPicker); await realClick(chatPicker, 'Inspect duplicate chat choices');
    const duplicates = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(item => item.textContent.trim()).filter(label => label.startsWith('Duplicate settings chat · repo · '));
    if (duplicates.length !== 2 || duplicates[0] === duplicates[1]) throw Error('Duplicate chat titles were not distinguishable: ' + JSON.stringify(duplicates));
    window.ipc.postMessage('KEY Escape'); await pause(300);
    if (!sheet('Settings')) throw Error('Escape closed Settings while dismissing chat choices');
    await waitFor(() => chatPicker.getAttribute('aria-expanded') === 'false', 'Escape did not dismiss chat choices');
    await pickChat(background, 'Settings chat A');
    await waitFor(() => background.textContent.includes('No background tasks for this chat.'), 'Background tasks did not load');
    inputValue(background.querySelector('input[aria-label="Command in this chat\'s project"]'), 'echo first-chat');
    await pickChat(background, 'Settings chat B');
    await waitFor(() => background.querySelector('input[aria-label="Command in this chat\'s project"]')?.value === '', 'The first chat command leaked into the second');
    inputValue(background.querySelector('input[aria-label="Command in this chat\'s project"]'), 'echo second-chat');
    await pickChat(background, 'Settings chat A');
    await waitFor(() => background.querySelector('input[aria-label="Command in this chat\'s project"]')?.value === 'echo first-chat', 'First chat command draft was lost');
    await shot('background-chat-draft');
    inputValue(background.querySelector('input[aria-label="Command in this chat\'s project"]'), 'printf tiller-fixture-output');
    const originalBackgroundFetch = window.fetch;
    let releaseBackground;
    window.fetch = function(input, init) {
      if (typeof input === 'string' && input.endsWith('/background') && init?.body && JSON.parse(init.body).action === 'start') {
        return originalBackgroundFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseBackground = () => resolve(response); }));
      }
      return originalBackgroundFetch.apply(this, arguments);
    };
    const startBackground = named(background, 'button', 'Start background task');
    await reveal(startBackground); await realClick(startBackground, 'Start disposable background task');
    await waitFor(() => typeof releaseBackground === 'function', 'Background start did not reach the disposable service');
    await openSettingsSection('Appearance');
    background = await openSettingsSection('Background tasks');
    await waitFor(() => background.textContent.includes('Starting background task…'), 'Pending background start was lost after navigation');
    if (!named(background, 'button', 'Start background task').disabled) throw Error('A duplicate background command could be started');
    releaseBackground(); window.fetch = originalBackgroundFetch;
    await waitFor(() => background.textContent.includes('Background task started.') || background.querySelector('[role="alert"]'), 'Background start did not finish');
    if (background.querySelector('[role="alert"]')) throw Error('Background start failed: ' + background.querySelector('[role="alert"]').textContent);
    await waitFor(() => background.querySelector('section[aria-label="printf tiller-fixture-output"]'), 'Started background task was not listed');
    const showOutput = named(background.querySelector('section[aria-label="printf tiller-fixture-output"]'), 'button', 'Show output');
    await reveal(showOutput); await realClick(showOutput, 'Show disposable background output');
    await waitFor(() => background.textContent.includes('Output is a snapshot'), 'Background output guidance missing');
    if (!background.querySelector('pre')?.textContent.includes('tiller-fixture-output')) {
      await pause(500);
      const refreshOutput = named(background, 'button', 'Refresh output');
      await reveal(refreshOutput); await realClick(refreshOutput, 'Refresh disposable background output');
      await waitFor(() => background.querySelector('pre')?.textContent.includes('tiller-fixture-output'), 'Background task output did not arrive');
    }
    await shot('background-output');
    const backgroundOutputFetch = window.fetch;
    window.fetch = function(input, init) {
      if (typeof input === 'string' && input.endsWith('/background') && init?.body && JSON.parse(init.body).action === 'output') return Promise.reject(new Error('Fixture output unavailable'));
      return backgroundOutputFetch.apply(this, arguments);
    };
    await reveal(named(background, 'button', 'Refresh output')); await realClick(named(background, 'button', 'Refresh output'), 'Simulate failed background output refresh');
    await waitFor(() => background.textContent.includes('Could not refresh task output: Fixture output unavailable'), 'Background output failure was not explained');
    await shot('background-output-refresh-error'); window.fetch = backgroundOutputFetch;
    await realClick(named(background, 'button', 'Refresh output'), 'Retry background output');
    await waitFor(() => !background.querySelector('[role="alert"]') && background.querySelector('pre')?.textContent.includes('tiller-fixture-output'), 'Background output did not recover');
    inputValue(background.querySelector('input[aria-label="Command in this chat\'s project"]'), 'sleep 60');
    const startSleeper = named(background, 'button', 'Start background task');
    await reveal(startSleeper); await realClick(startSleeper, 'Start a disposable long-running task');
    const sleeper = await waitFor(() => background.querySelector('section[aria-label="sleep 60"]'), 'Long-running background task was not listed');
    const stopSleeper = await waitFor(() => named(sleeper, 'button', 'Stop'), 'The running task has no Stop control');
    await reveal(stopSleeper); await realClick(stopSleeper, 'Stop disposable background task');
    const confirmStop = await waitFor(() => named(background, 'button', 'Stop task'), 'Stop confirmation missing');
    await reveal(confirmStop); await realClick(confirmStop, 'Confirm stopping the disposable task');
    await waitFor(() => background.querySelector('section[aria-label="sleep 60"]')?.textContent.includes('Stopped'), 'Background task did not stop');
    let schedules = await openSettingsSection('Schedules');
    await waitFor(() => schedules.textContent.includes('No schedules for this chat.'), 'Schedules did not load');
    inputValue(schedules.querySelector('textarea[aria-label="Prompt"]'), 'Check this disposable project');
    const hourly = named(schedules, 'button', 'Every hour');
    await reveal(hourly); await realClick(hourly, 'Choose an hourly schedule');
    if (schedules.querySelector('input[aria-label="Cron or interval"]').value !== '@every 3600s') throw Error('Hourly shortcut did not set the expected interval');
    await pickChat(schedules, 'Settings chat B');
    await waitFor(() => schedules.querySelector('textarea[aria-label="Prompt"]')?.value === '', 'Schedule draft leaked into second chat');
    await pickChat(schedules, 'Settings chat A');
    await waitFor(() => schedules.querySelector('textarea[aria-label="Prompt"]')?.value === 'Check this disposable project', 'Schedule draft was lost');
    const create = named(schedules, 'button', 'Create schedule');
    await reveal(create);
    await waitFor(() => !create.disabled, 'Create schedule stayed disabled');
    const originalScheduleFetch = window.fetch;
    let releaseSchedule;
    window.fetch = function(input, init) {
      if (typeof input === 'string' && input.endsWith('/schedules') && init?.body && JSON.parse(init.body).action === 'create') {
        return originalScheduleFetch.apply(this, arguments).then(response => new Promise(resolve => { releaseSchedule = () => resolve(response); }));
      }
      return originalScheduleFetch.apply(this, arguments);
    };
    await realClick(create, 'Create disposable schedule');
    await waitFor(() => typeof releaseSchedule === 'function', 'Schedule request did not reach the disposable service');
    await openSettingsSection('Appearance');
    schedules = await openSettingsSection('Schedules');
    await waitFor(() => schedules.textContent.includes('Creating schedule…'), 'Pending schedule was lost after leaving Settings');
    if (!named(schedules, 'button', 'Create schedule').disabled) throw Error('A duplicate schedule could be submitted while creation is pending');
    releaseSchedule(); window.fetch = originalScheduleFetch;
    await waitFor(() => schedules.querySelector('section[aria-label="Check this disposable project"]'), 'The schedule was not created');
    await waitFor(() => schedules.textContent.includes('Schedule created.'), 'Schedule creation was not confirmed');
    await shot('schedule-created');
    const showTimeline = named(schedules, 'button', 'Show next 24 hours');
    await reveal(showTimeline); await realClick(showTimeline, 'Show upcoming schedules');
    const upcoming = await waitFor(() => schedules.querySelector('section[aria-label="Upcoming schedules"]'), 'Upcoming schedules did not load');
    await waitFor(() => upcoming.textContent.includes('Check this disposable project'), 'Created schedule missing from upcoming deliveries');
    const scheduledJob = schedules.querySelector('section[aria-label="Check this disposable project"]');
    const pauseJob = named(scheduledJob, 'button', 'Pause');
    await reveal(pauseJob); await realClick(pauseJob, 'Pause disposable schedule');
    await waitFor(() => upcoming.textContent.includes('timeline may be out of date'), 'The old timeline was not marked out of date');
    await reveal(upcoming); await shot('schedule-timeline-stale');
    const refreshTimeline = named(schedules, 'button', 'Refresh next 24 hours');
    await waitFor(() => !refreshTimeline.disabled, 'Timeline refresh stayed disabled');
    await reveal(refreshTimeline); await realClick(refreshTimeline, 'Refresh upcoming schedules');
    await waitFor(() => !upcoming.textContent.includes('timeline may be out of date') && !upcoming.textContent.includes('Check this disposable project'), 'Timeline did not reflect the paused schedule');
    const timelineFetch = window.fetch;
    window.fetch = function(input, init) {
      if (input === '/api/schedules/timeline' && !init?.body) return Promise.reject(new Error('Fixture timeline unavailable'));
      return timelineFetch.apply(this, arguments);
    };
    await realClick(refreshTimeline, 'Simulate failed schedule timeline refresh');
    await waitFor(() => schedules.textContent.includes('Could not refresh the upcoming schedule timeline: Fixture timeline unavailable') && upcoming.textContent.includes('timeline may be out of date'), 'Failed timeline refresh was not marked stale');
    await reveal([...schedules.querySelectorAll('[role="alert"]')].find(item => item.textContent.includes('Fixture timeline unavailable'))); await shot('schedule-timeline-refresh-error'); window.fetch = timelineFetch;
    await realClick(refreshTimeline, 'Retry schedule timeline');
    await waitFor(() => !upcoming.textContent.includes('timeline may be out of date'), 'Timeline did not recover after retry');
    trace('The upcoming schedule list showed it was stale after pausing and refreshed correctly');
    const state = await (await fetch('/api/state')).json();
    const chatId = state.chats.find(chat => chat.title === 'Settings chat A')?.id;
    const jobs = await (await fetch(`/api/chats/${encodeURIComponent(chatId)}/schedules`)).json();
    if (!jobs.jobs?.some(job => job.prompt === 'Check this disposable project' && job.cron === '@every 3600s')) throw Error('The hourly schedule is missing from the selected chat service');
    trace('Background and schedule drafts stayed with their chats; a schedule was created in the correct disposable chat');
  }
  await realClick(named(dialog, 'button', 'Close'), 'Close Settings after checking draft');
  await waitFor(() => !sheet('Settings'), 'Settings did not close after checking draft');
  if (!window.verifySettings) {
    trace('Project override draft survived changing pages and closing Settings, then discarded cleanly');
    trace('A Pi launch draft survived Models and closing Settings; saving either page preserved the other page’s setting');
    trace('A runtime draft survived changing pages and closing Settings; saving and resetting retries preserved other options');
    trace('A harness instruction draft survived changing pages and closing Settings; its save preserved the other instructions');
  }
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

  if (window.verifySettings) {
    const registered = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: window.testProject }) });
    if (!registered.ok) throw Error('Could not register the disposable project: ' + await registered.text());
    await realClick(settingsButton(), 'Open Settings with no project open');
    const settings = await waitFor(() => sheet('Settings'), 'Settings did not open without a project');
    const packagesTab = named(settings, '[role="tab"]', 'Packages');
    await reveal(packagesTab); await realClick(packagesTab, 'Open Packages without an open project');
    const packages = await waitFor(() => settings.querySelector('[role="tabpanel"][aria-label="Packages"]'), 'Packages did not open');
    await waitFor(() => packages.textContent.includes('Choose a project to view or change its settings.'), 'No-project choice guidance missing');
    const picker = packages.querySelector('input[aria-label="Project"]');
    if (picker?.value) throw Error('Settings silently chose a project: ' + picker.value);
    await shot('project-choice-required');
    await realClick(named(settings, 'button', 'Close'), 'Close Settings without selecting a project');
    await waitFor(() => !sheet('Settings'), 'Settings did not close');
  }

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
  if (window.verifySettings) {
    const projectId = new URLSearchParams(location.search).get('project');
    for (const title of ['Settings chat A', 'Settings chat B', 'Duplicate settings chat', 'Duplicate settings chat']) {
      const created = await fetch('/api/chats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project_id: projectId, model: 'Claude' }) });
      if (!created.ok) throw Error('Could not create disposable settings chat: ' + await created.text());
      const chat = await created.json();
      const renamed = await fetch(`/api/chats/${encodeURIComponent(chat.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rename', title }) });
      if (!renamed.ok) throw Error('Could not name disposable settings chat: ' + await renamed.text());
    }
    if (window.verifyMcpSettings) {
      const added = await fetch('/api/connectors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'localfixture', type: 'http', url: `http://127.0.0.1:${window.fixtureMcpPort}/mcp` }) });
      if (!added.ok) throw Error('Could not add the local MCP fixture: ' + await added.text());
    }
  }
  await realInput();
  if (window.verifySettings) {
    trace('Private Settings walkthrough completed');
    window.ipc.postMessage('PASS');
    return;
  }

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

  // Current settings put general and per-project access together under Tools & connections.
  settingsButton().click();
  const intoSettings = await waitFor(() => sheet('Settings'), 'Settings did not open for Tools & connections');
  const toolsTab = named(intoSettings, '[role="tab"]', 'Tools & connections');
  await reveal(toolsTab);
  await realClick(toolsTab, 'Tools & connections');
  panel = await waitFor(() => intoSettings.querySelector('[role="tabpanel"][aria-label="Tools & connections"]'), 'Tools & connections did not open');
  await waitFor(() => named(panel, 'button', 'General defaults') && named(panel, 'button', 'Project settings'), 'Tools & connections does not offer general and project settings');
  await realClick(named(panel, 'button', 'Project settings'), 'Project settings');
  await waitFor(() => panel.textContent.includes('Project choices override the general default'), 'Project scope did not open');
  await realClick(named(panel, 'button', 'General defaults'), 'General defaults');
  await waitFor(() => panel.textContent.includes('Choose what projects inherit'), 'General scope did not open');
  const jira = await waitFor(() => panel.querySelector('[role="group"][aria-label="Jira and Confluence connector"]'), 'Jira connector not shown');
  const setup = named(jira, 'button', 'Set up connector');
  await reveal(setup);
  await realClick(setup, 'Set up Jira connector');
  const site = await waitFor(() => panel.querySelector('input[aria-label="Site address"]'), 'Jira site address field missing');
  inputValue(site, 'https://example.invalid');
  await shot('connectors-light');
  trace('Tools & connections: general and project scopes open; Jira setup accepts an unfinished draft');
  const region = name => [...panel.querySelectorAll('section')].find(x => x.querySelector('h3')?.textContent === name);
  const field = (sec, label) => [...sec.querySelectorAll('input')].find(i => i.labels?.[0]?.textContent === label || i.getAttribute('aria-label') === label);
  const scriptSummary = [...panel.querySelectorAll('summary')].find(item => item.textContent.trim() === 'Your script connectors');
  await reveal(scriptSummary);
  await realClick(scriptSummary, 'Your script connectors');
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
  const keySummary = [...panel.querySelectorAll('summary')].find(item => item.textContent.trim() === 'Manage keys');
  await reveal(keySummary);
  await realClick(keySummary, 'Manage keys');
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
  const boardSummary = [...panel.querySelectorAll('summary')].find(item => item.textContent.trim() === 'Ticket board');
  await reveal(boardSummary);
  await realClick(boardSummary, 'Ticket board');
  const board = region('Ticket board');
  if (!/Jira is not connected, so there is no board to show\.|This build cannot show a Jira board yet\./.test(board.textContent)) throw Error('Ticket board without Jira: ' + board.textContent);
  trace('Ticket board without Jira: ' + board.textContent);
  named(intoSettings, 'button', 'Close').click();
  await waitFor(() => !sheet('Settings'), 'Settings did not close after Tools & connections');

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
  const findRow = () => [...document.querySelectorAll('nav[aria-label="Tasks"] [data-task]')].find(b => b.textContent.includes(title));
  await waitFor(findRow, 'The solo task did not appear in the task list');
  await shot('solo-before-task-click');
  // The task can change from running to an error while the frame is captured,
  // replacing its DOM node. Click the current row, not the detached old node.
  const row = await waitFor(findRow, 'The solo task disappeared before its click');
  const taskId = row.dataset.task;
  if (!taskId) throw Error('The solo task has no identity for the pointer check');
  await realClick(row, 'the solo task in the task list', 'centre', target =>
    target.closest('nav[aria-label="Tasks"] [data-task]')?.dataset.task === taskId);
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
  const externalMode = await fetch(`/api/chats/${encodeURIComponent(started.chat_id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'mode', mode: 'plan_first' }) });
  if (!externalMode.ok) throw Error('Could not simulate an external chat permission change');
  const changedChip = await waitFor(() => main.querySelector('button[aria-label^="Permission mode for this chat: Plan"]'), 'A later external permission change was not shown');
  if (changedChip.disabled || changedChip.textContent.includes('Changing')) throw Error('An old permission request reappeared as pending');
  await shot('chat-permission-external-change');
  trace('A later external permission change was shown without reviving the old pending state');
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
  const originalModelFetch = window.fetch;
  let releaseModelChange, modelChanges = 0, modelFinished = false;
  window.fetch = function(input, init) {
    if (typeof input === 'string' && input === `/api/chats/${encodeURIComponent(started.chat_id)}` && init?.body && JSON.parse(init.body).action === 'model') {
      modelChanges++;
      const args = arguments;
      return new Promise((resolve, reject) => { releaseModelChange = () => originalModelFetch.apply(this, args).then(response => { modelFinished = true; resolve(response); }, reject); });
    }
    return originalModelFetch.apply(this, arguments);
  };
  const chatModel = await waitFor(() => main.querySelector('button[aria-label^="Model: "]'), 'Open chat model control missing');
  await reveal(chatModel); await realClick(chatModel, 'Open chat model choices');
  const chatMenu = await waitFor(() => document.querySelector('[role="menu"][aria-label="Model"]'), 'Chat model menu missing');
  const nextModel = await waitFor(() => [...chatMenu.querySelectorAll('[role="menuitem"]')].find(item => item.closest('[role="group"]') && item.textContent.trim() !== 'Pi default' && item.textContent.trim() !== pickedName), 'No second fixture model available');
  await reveal(nextModel); await realClick(nextModel, 'Change disposable chat model');
  await waitFor(() => releaseModelChange && document.body.textContent.includes('Changing model…') && chatModel.disabled, 'Chat model change did not show progress');
  await shot('chat-model-change-pending');
  await realClick(sidebarNewChat(), 'Switch away from chat during model change');
  releaseModelChange(); window.fetch = originalModelFetch;
  await waitFor(() => modelFinished, 'The delayed model change did not reach the service'); await pause(800);
  if (document.body.textContent.includes('The new model answers from the next message.')) throw Error('Model confirmation appeared on another screen');
  await realClick(await waitFor(findRow, 'Changed chat disappeared'), 'Return to changed chat');
  await waitFor(() => document.body.textContent.includes('The new model answers from the next message.'), 'Model confirmation was lost for its chat');
  if (modelChanges !== 1) throw Error('Chat model was changed more than once');
  await shot('chat-model-change-confirmed');
  trace('A delayed chat model change stayed with its own chat across navigation');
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
