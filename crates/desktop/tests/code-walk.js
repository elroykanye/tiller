const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(read, message, attempts = 200) {
  for (let i = 0; i < attempts; i++) { const value = read(); if (value) return value; await pause(100); }
  throw Error(message);
}
const named = (root, selector, name) => [...root.querySelectorAll(selector)].find(el => (el.getAttribute('aria-label') ?? el.textContent.trim()) === name);
async function click(el, name) {
  if (!el) throw Error(`Missing ${name}`);
  el.scrollIntoView({ block: 'nearest' }); await pause(100);
  const box = el.getBoundingClientRect(); let observed = null;
  const listener = event => { if (event.isTrusted) observed = event.target; };
  window.addEventListener('click', listener, true);
  window.ipc.postMessage(`POINT ${Math.round(box.left + box.width / 2)} ${Math.round(box.top + box.height / 2)}`);
  try { await waitFor(() => observed, `No native click for ${name}`, 40); }
  finally { window.removeEventListener('click', listener, true); }
  if (!el.contains(observed)) throw Error(`Native click for ${name} hit another control`);
}
function inputValue(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
async function walk() {
  let main = await waitFor(() => document.querySelector('main'), 'Main view missing');
  await click(await waitFor(() => named(main, 'button', 'Add project'), 'Add project missing'), 'Add project');
  const dialog = await waitFor(() => document.querySelector('[role="dialog"][aria-label="Add project"]'), 'Project chooser missing');
  inputValue(dialog.querySelector('#c-project-folder'), window.testProject);
  await click(named(dialog, 'button', 'Add project'), 'confirm project');
  await waitFor(() => !document.contains(dialog), 'Project chooser stayed open');
  const projectId = new URLSearchParams(location.search).get('project');
  if (!projectId || !window.testNativeSession) throw Error('Native history fixture is unavailable');
  const historyPath = `/api/v1/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(window.testNativeSession)}/history`;
  const historyRequest = async body => {
    const response = await fetch(historyPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const value = await response.json();
    if (!response.ok) throw Error(`Native history request failed: ${value.error || response.status}`);
    return value;
  };
  const before = await historyRequest({ action: 'tree', retained_offset: 0 });
  if (!before.rows?.some(row => row.id === 'abc123' && row.text === 'History fixture')) throw Error('Pi native history fixture was not read');
  await historyRequest({ action: 'label', entry: 'abc123', label: 'Checkpoint' });
  const after = await historyRequest({ action: 'tree', retained_offset: 0 });
  if (!after.rows?.some(row => row.id === 'abc123' && row.label === 'Checkpoint')) throw Error('Pi native history label was not saved');
  await click(await waitFor(() => named(document, 'button', 'Sessions'), 'Sessions navigation missing'), 'Sessions navigation');
  await waitFor(() => document.querySelector('[aria-label="Session directory"] h1')?.textContent === 'Sessions', 'Sessions workspace missing');
  await click(named(document, 'button', 'Sessions'), 'return from Sessions');
  const workspace = await waitFor(() => document.querySelector('select[aria-label="Workspace"]'), 'Workspace switcher missing');
  const selectDesk = value => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(workspace, value); workspace.dispatchEvent(new Event('change', { bubbles: true })); };
  selectDesk('student');
  await waitFor(() => document.querySelector('[aria-label="Student workspace"] h1')?.textContent === 'Study', 'Student desk missing');
  selectDesk('researcher');
  await waitFor(() => document.querySelector('[aria-label="Research workspace"] h1')?.textContent === 'Research', 'Research desk missing');
  selectDesk('developer');
  main = await waitFor(() => document.querySelector('main'), 'Project main view missing');
  await click(await waitFor(() => named(main, 'button', 'Open project files'), 'Open project files missing'), 'Open project files');
  const code = await waitFor(() => document.querySelector('[role="tabpanel"][aria-label="Code"]:not([hidden])'), 'Code workspace missing');
  await click(code.querySelector('summary'), 'Browse folders');
  await click(await waitFor(() => named(code, 'button', 'README.md'), 'README missing'), 'README');
  await waitFor(() => code.querySelector('h1')?.textContent === 'Desktop Markdown', 'Markdown preview missing');
  await click(await waitFor(() => named(code, 'button', 'Edit Markdown'), 'Edit Markdown missing'), 'Edit Markdown');
  const editor = await waitFor(() => code.querySelector('[contenteditable="true"][aria-label="Editing README.md"]'), 'Editor missing');
  editor.focus(); document.execCommand('selectAll', false); document.execCommand('insertText', false, '# Native GUI proof\n');
  const save = await waitFor(() => { const button = named(code, 'button', 'Save'); return button && !button.disabled && button; }, 'Editor did not become dirty');
  await click(save, 'Save');
  await waitFor(() => named(code, 'button', 'Save')?.disabled, 'Save did not complete');
  const searchButton = await waitFor(() => document.querySelector('[role="toolbar"][aria-label="Panels"] button[aria-label="Search"]'), 'Search panel missing');
  await click(searchButton, 'Search panel');
  const searchPanel = await waitFor(() => document.querySelector('aside[aria-label="Side panel"]'), 'Search side panel missing');
  inputValue(await waitFor(() => searchPanel.querySelector('input[aria-label="Search file contents"]'), 'Search field missing'), 'Lavender');
  await click(named(searchPanel.querySelector('form'), 'button', 'Search'), 'Search');
  const searchHit = await waitFor(() => [...searchPanel.querySelectorAll('ul[aria-label="Matches"] button')].find(button => button.textContent.includes('course.md:1')), 'Search hit missing');
  await click(searchHit, 'Search result');
  await waitFor(() => code.textContent.includes('Lavender grows best'), 'Search result did not open in Code');
  const terminalButton = await waitFor(() => document.querySelector('[role="toolbar"][aria-label="Panels"] button[aria-label="Terminal"]'), 'Terminal panel missing');
  await click(terminalButton, 'Terminal panel');
  const side = await waitFor(() => document.querySelector('aside[aria-label="Side panel"]'), 'Side panel missing');
  await click(await waitFor(() => named(side, 'button', 'New terminal'), 'New terminal missing'), 'New terminal');
  await waitFor(() => side.textContent.includes(`Working folder: ${window.testProject}`), 'Terminal did not show its project folder', 300);
  await click(await waitFor(() => side.querySelector('.xterm-screen'), 'Terminal screen missing'), 'terminal screen');
  window.ipc.postMessage('TYPE cd src');
  await waitFor(() => side.textContent.includes(`Working folder: ${window.testProject}/src`), 'Terminal cwd did not follow cd', 300);
  window.ipc.postMessage('TYPE pwd');
  await waitFor(() => side.querySelector('.xterm-rows')?.textContent.includes(`${window.testProject}/src`), 'Terminal did not show pwd output', 300);
  await click(document.querySelector('[role="toolbar"][aria-label="Panels"] button[aria-label="History"]'), 'History panel');
  await waitFor(() => side.textContent.includes('Pi history is unavailable for this task in this view.'), 'History did not explain its unavailable session');
  await click(document.querySelector('[role="toolbar"][aria-label="Panels"] button[aria-label="Context"]'), 'Context panel');
  await waitFor(() => side.textContent.includes('This task has no Pi session reported for context inspection.'), 'Context did not explain its unavailable session');
  await click(document.querySelector('[role="toolbar"][aria-label="Panels"] button[aria-label="Usage"]'), 'Usage panel');
  await waitFor(() => side.textContent.includes('Subscription spend is not reported by Pi.'), 'Usage did not explain subscription spend');
  await waitFor(() => side.textContent.includes('No Pi sessions reported.'), 'Usage did not load its session data');
  window.ipc.postMessage('PASS');
}
window.addEventListener('DOMContentLoaded', () => { walk().catch(error => { window.ipc.postMessage(`TRACE Main at failure: ${document.querySelector('main')?.innerText}`); window.ipc.postMessage(`FRAME code-failure`); window.ipc.postMessage(`FAIL ${error.message}`); }); });
