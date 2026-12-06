// Runs inside the desktop WebKit view against the real in-process routes. The app is one page at /: it opens with no
// project, adds one through the Add project sheet and the native folder chooser, then drives every side panel (Files,
// Search, Changes, Terminal, Integrations), Settings, a project switch and the dark theme. FRAME <name> saves a frame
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
const sheet = name => document.querySelector(`[role="dialog"][aria-label="${name}"]`);
const chip = () => document.querySelector('button.c-proj');
const settingsButton = () => document.querySelector('button[aria-label="Settings (Ctrl ,)"]');
const projectsMenu = async () => {
  chip().click();
  return waitFor(() => document.querySelector('[role="menu"][aria-label="Projects"]'), 'The project chip did not open the Projects menu');
};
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

  let panel = await openPanel('Files');
  const files = await waitFor(() => panel.querySelector('ul[aria-label="Project files"]'), 'Files did not list the project');
  await waitFor(() => named(files, 'button', 'README.md'), 'Files does not list README.md');
  await shot('files-light');
  named(files, 'button', 'README.md').click();
  await waitFor(() => panel.querySelector('section[aria-label="README.md"]')?.textContent.includes('# Desktop Markdown'), 'The file view did not show README.md');
  trace('Files listed the project and opened README.md');
  await shot('file-view-light');

  panel = await openPanel('Search');
  inputValue(panel.querySelector('input[aria-label="Search file contents"]'), 'Lavender');
  await waitFor(() => !named(panel, 'button', 'Search').disabled, 'Search stayed disabled');
  named(panel, 'button', 'Search').click();
  const hit = await waitFor(() => [...panel.querySelectorAll('ul[aria-label="Matches"] button')].find(b => b.textContent.startsWith('course.md:1')), 'Search found no hit in course.md', 200);
  await shot('search-light');
  hit.click();
  await waitFor(() => sidePanel()?.querySelector('section[aria-label="course.md"]')?.textContent.includes('Lavender grows'), 'A search hit did not open its file');
  trace('Search found course.md:1 and the hit opened the file');

  panel = await openPanel('Terminal');
  inputValue(panel.querySelector('input[aria-label="Command"]'), 'cat course.md');
  await waitFor(() => !named(panel, 'button', 'Run').disabled, 'Run stayed disabled');
  named(panel, 'button', 'Run').click();
  await waitFor(() => panel.querySelector('[role="log"]')?.textContent.includes('Lavender grows best'), 'The terminal command produced no output', 300);
  if (panel.querySelector('[role="log"]').textContent.includes('Exited with an error')) throw Error('cat course.md failed');
  trace('Terminal ran a command in the project folder and showed its output');
  await shot('terminal-light');

  await openPanel('Changes');
  await shot('changes-light');

  panel = await openPanel('Integrations');
  const groups = await waitFor(() => {
    const g = [...panel.querySelectorAll('[role="group"]')].map(e => e.getAttribute('aria-label'));
    return g.length === 4 && g;
  }, 'Integrations did not read GitHub, Slack, Jira and Gmail', 200);
  if (groups.join() !== 'GitHub,Slack,Jira,Gmail') throw Error('Integrations listed ' + groups.join());
  trace('Integrations read ' + [...panel.querySelectorAll('[role="group"]')].map(g => g.textContent).join(' | '));
  await shot('integrations-light');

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

  named(document, 'button', 'Switch to Dark').click();
  await waitFor(() => named(document, 'button', 'Switch to Light'), 'The dark theme did not apply');
  for (const label of ['Files', 'Search', 'Changes', 'Terminal', 'Integrations']) {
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

window.addEventListener('DOMContentLoaded', async () => {
  try {
    if (window.verifyTeams) await teamsWalk();
    else await calmSmoke();
  } catch (error) { window.ipc.postMessage(String(error)); }
});
