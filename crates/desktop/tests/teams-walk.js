// The Calm teams walk (TILLER_VERIFY_TEAMS): drives the real Calm UI in the desktop window against the in-process
// engine, in the harness's disposable project, and reads every result back from the teams endpoint. No model runs.
const walkWait = async (read, description, attempts = 150) => {
  for (let i = 0; i < attempts; i++) {
    const result = await read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(description);
};
const walkButton = (name, root = document) => [...root.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === name);
const walkSet = (el, value) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const walkKey = (key, init = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const trace = text => window.ipc.postMessage('TRACE ' + text);
const walkClick = async (name, root) => (await walkWait(() => walkButton(name, root), 'No ' + name + ' button')).click();
const frame = async name => { await new Promise(r => setTimeout(r, 400)); window.ipc.postMessage('FRAME ' + name); };

async function teamsWalk() {
  const project = new URLSearchParams(location.search).get('project');
  if (!project) {
    const reply = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: window.testProject }) });
    if (!reply.ok) throw Error('Registering the disposable project returned ' + reply.status);
    const { id } = await reply.json();
    location.assign('/?project=' + encodeURIComponent(id));
    return;
  }
  const teams = async () => {
    const reply = await fetch(`/api/v1/projects/${project}/teams`);
    if (!reply.ok) throw Error('The teams endpoint returned ' + reply.status + ': ' + await reply.text());
    return reply.json();
  };
  const first = await teams();
  trace(`C17 (desktop side, docs/TEAMS-API.md) Calm reads the registered project's teams endpoint (cursor ${first.cursor}, ${first.teams.length} teams, ${first.templates.length} templates)`);

  // C16: a live project is not labelled as sample data.
  const board = await walkWait(() => { const b = walkButton('Board: manager and lanes'); return b && !b.disabled && b; }, 'Calm did not read the engine for the project');
  if (document.body.textContent.includes('Sample data')) throw Error('A live project is labelled as sample data');
  trace('C16 (live side) a real project carries no Sample data label');
  await frame('c16-live-calm');

  // C1: New team from the empty board and from the command menu.
  board.click();
  const emptyNew = await walkWait(() => walkButton('New team'), 'The empty board has no New team');
  await frame('c1-empty-board');
  walkKey('k', { ctrlKey: true });
  const search = await walkWait(() => document.querySelector('input[aria-label="Search files, tasks and commands"]'), 'Ctrl K did not open the command menu');
  walkSet(search, 'New team');
  await walkWait(() => [...document.querySelectorAll('[role="listbox"] [role="option"], [role="listbox"] li')].some(o => o.textContent.includes('New team')), 'The command menu has no New team');
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  let wizard = await walkWait(() => document.querySelector('[role="dialog"][aria-label="New team"]'), 'Ctrl K New team did not open the wizard');
  trace('C1 New team opens from the command menu and the empty board offers it');
  walkButton('Close', wizard).click();
  await walkWait(() => !document.querySelector('[role="dialog"][aria-label="New team"]'), 'The wizard did not close');
  emptyNew.click();
  wizard = await walkWait(() => document.querySelector('[role="dialog"][aria-label="New team"]'), 'The empty board New team did not open the wizard');

  // C2: templates come from the engine.
  const options = [...wizard.querySelectorAll('[aria-label="Start from"] [role="radio"]')].map(r => r.querySelector('b')?.textContent);
  trace('C2 Start from offers: ' + options.join(', '));
  await frame('c2-start-from');
  [...wizard.querySelectorAll('[aria-label="Start from"] [role="radio"]')].find(r => r.textContent.includes('Just the manager')).click();
  await walkClick('Next', wizard);

  // C3: manager settings with a written goal.
  const name = await walkWait(() => wizard.querySelector('#wz-name'), 'No team name field');
  walkSet(name, 'Walk team');
  await walkClick('A goal in words', wizard);
  const goal = await walkWait(() => wizard.querySelector('textarea[aria-label="Goal"]'), 'No goal field');
  walkSet(goal, 'Write hello.txt with one line.');
  await frame('c3-manager');
  await walkClick('Next', wizard);

  // C4: lanes: add two, rename one.
  const before = (await walkWait(() => walkButton('Add lane', wizard), 'No Add lane on the Lanes step')) && wizard.querySelectorAll('input[aria-label="Lane name"]').length;
  for (let i = 1; i <= 3; i++) {
    await walkClick('Add lane', wizard);
    await walkWait(() => wizard.querySelectorAll('input[aria-label="Lane name"]').length === before + i, 'Add lane did not add a lane');
  }
  if (before !== 0) throw Error('Start empty began with ' + before + ' lanes');
  const pick = (el, index) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, el.options[index].value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.options[index].value;
  };
  let names = wizard.querySelectorAll('input[aria-label="Lane name"]');
  walkSet(names[0], 'Builder');
  walkSet(names[1], 'Checker');
  walkSet(names[2], 'Extra');
  walkSet(wizard.querySelectorAll('input[aria-label="What it owns"]')[0], 'src/');
  const runsIn = wizard.querySelectorAll('select[aria-label="Runs in"]')[0];
  const permissions = wizard.querySelectorAll('select[aria-label="Permissions"]')[0];
  const environment = pick(runsIn, runsIn.options.length - 1);
  const mode = pick(permissions, permissions.options.length - 1);
  await walkClick('Remove Extra', wizard);
  names = await walkWait(() => { const n = wizard.querySelectorAll('input[aria-label="Lane name"]'); return n.length === 2 && n; }, 'Remove Extra did not remove the lane');
  await frame('c4-lanes');
  await walkClick('Next', wizard);

  // C5: who decides: every kind of action shows Manager / Ask me / Never.
  const groups = await walkWait(() => { const g = wizard.querySelectorAll('[role="radiogroup"]'); return g.length && g; }, 'No Who decides choices');
  const kinds = [...groups].filter(g => [...g.querySelectorAll('[role="radio"]')].map(r => r.textContent.trim()).join('|').match(/Manager.*Ask me.*Never/));
  if (!kinds.length) throw Error('Who decides does not offer Manager, Ask me and Never');
  trace(`C5 Who decides offers Manager, Ask me and Never for ${kinds.length} kinds of action`);
  await frame('c5-who-decides');
  await walkClick('Next', wizard);

  // C6: limits: one lane at once.
  const one = await walkWait(() => [...wizard.querySelectorAll('[aria-label="Lanes running at once"] [role="radio"]')].find(r => r.textContent.trim() === '1'), 'No running-at-once choice');
  one.click();
  await frame('c6-limits');
  const hasModels = !wizard.textContent.includes('No models are available');
  await walkClick('Create team', wizard);
  if (!hasModels) {
    const alert = await walkWait(() => wizard.querySelector('[role="alert"]'), 'Create team with no models showed no reason');
    if (!alert.textContent.includes('Pick a manager model')) throw Error('Create team with no models said: ' + alert.textContent);
    if ((await teams()).teams.length !== first.teams.length) throw Error('Create team with no models still reached the engine');
    trace('C3 with no signed-in model, Create team refuses with "' + alert.textContent + '" and the engine has no new team');
    await frame('c3-no-model-refusal');
    window.ipc.postMessage('PASS');
    return;
  }

  const created = await walkWait(async () => (await teams()).teams.find(t => t.name === 'Walk team'), 'The created team did not reach the engine');
  const laneNames = created.lanes.map(l => l.name);
  if (created.source?.kind !== 'goal' || created.source.text !== 'Write hello.txt with one line.') throw Error('The persisted source differs: ' + JSON.stringify(created.source));
  if (laneNames.join(',') !== 'Builder,Checker') throw Error('The persisted lanes differ: ' + laneNames.join(','));
  if (created.limits?.slots !== 1) throw Error('The persisted slot limit differs: ' + JSON.stringify(created.limits));
  const builder = created.lanes[0];
  if (builder.scope !== 'src/' || builder.environment !== environment || builder.mode !== mode)
    throw Error('The persisted Builder differs: ' + JSON.stringify({ scope: builder.scope, environment: builder.environment, mode: builder.mode, wanted: { environment, mode } }));
  trace(`C3 C4 C6 the engine persisted Walk team: goal source, lanes ${laneNames.join(' and ')} (Extra removed; Builder owns src/, runs in ${environment}, permissions ${mode}), 1 at once, manager ${JSON.stringify(created.managerModel)}`);
  await walkWait(() => document.querySelector('section[aria-label="Lane Builder"]'), 'The board did not show the created team');
  trace('C7 creating the team opens its board');
  await frame('c7-board-after-create');

  // C8: pause and resume a lane from the board.
  walkButton('Pause Builder').click();
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id).lanes.find(l => l.name === 'Builder').state.startsWith('paus'), 'Pause Builder did not reach the engine');
  await frame('c8-lane-paused');
  await walkWait(() => walkButton('Resume Builder'), 'The board did not offer Resume Builder');
  const teamState = (await teams()).teams.find(t => t.id === created.id).state;
  walkButton('Resume Builder').click();
  const resumed = await walkWait(async () => {
    const lane = (await teams()).teams.find(t => t.id === created.id).lanes.find(l => l.name === 'Builder');
    if (!lane.state.startsWith('paus')) return 'resumed';
    const status = document.querySelector('[role="status"]')?.textContent || '';
    return status.includes('approve its plan first') && 'refused: ' + status;
  }, 'Resume Builder neither reached the engine nor showed why');
  await frame('c8-lane-resume');
  trace(`C8 Pause Builder reached the engine; Resume Builder with the team ${teamState}: ${resumed}`);

  // C9: pause all and resume all.
  walkButton('Pause all').click();
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id).state === 'paused', 'Pause all did not reach the engine');
  await frame('c9-team-paused');
  await walkWait(() => walkButton('Resume all'), 'The board did not offer Resume all');
  walkButton('Resume all').click();
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id).state !== 'paused', 'Resume all did not reach the engine');
  trace('C9 the team pauses and resumes, read back from the engine');
  const stateOf = async () => { const t = (await teams()).teams.find(t => t.id === created.id); return t.state + ' / ' + t.lanes.map(l => l.name + ' ' + l.state).join(', '); };
  const menuItem = (text, description) => walkWait(() => [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(b => b.textContent.includes(text)), description);

  // C8 and C9: one lane hands over from its menu, then Stop every lane stops the rest.
  const beforeHandover = await stateOf();
  await walkClick('Checker menu');
  (await menuItem('Hand over and stop', 'The Checker menu has no Hand over and stop')).click();
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id).lanes.find(l => l.name === 'Checker').state === 'stopped', 'Hand over and stop did not reach the engine');
  await frame('c8-checker-handed-over');
  trace(`C8 Checker "Hand over and stop" from its menu: "${beforeHandover}" became "${await stateOf()}" (no turn was running, so it stopped at once)`);
  const beforeStop = await stateOf();
  await walkClick('Stop');
  (await menuItem('Stop every lane', 'The Stop menu has no Stop every lane')).click();
  const confirm = await walkWait(() => [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find(b => b.textContent.trim() === 'Stop every lane'), 'Stop every lane asked for no confirmation');
  await frame('c9-stop-confirm');
  confirm.click();
  const afterStop = await walkWait(async () => { const now = await stateOf(); return now !== beforeStop && now; }, 'Stop every lane did not reach the engine');
  await frame('c9-team-stopped');
  trace(`C9 Stop every lane, after its confirmation: "${beforeStop}" became "${afterStop}"`);

  window.ipc.postMessage('PASS');
}
