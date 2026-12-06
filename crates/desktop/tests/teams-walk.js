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
  if (window.verifyTeamsLive) return teamsLive(teams);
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

// TILLER_VERIFY_TEAMS_LIVE: the same window with the signed-in subscriptions. The manager plans a small goal for real; the
// walk approves the plan, writes in the channel and records what the board shows. Every lane is stopped at the end.
async function teamsLive(teams) {
  const minutes = n => n * 600;
  const board = await walkWait(() => { const b = walkButton('Board: manager and lanes'); return b && !b.disabled && b; }, 'Calm did not read the engine for the project');
  board.click();
  await walkClick('New team');
  const wizard = await walkWait(() => document.querySelector('[role="dialog"][aria-label="New team"]'), 'New team did not open the wizard');
  [...wizard.querySelectorAll('[aria-label="Start from"] [role="radio"]')].find(r => r.textContent.includes('Just the manager')).click();
  await walkClick('Next', wizard);
  walkSet(await walkWait(() => wizard.querySelector('#wz-name'), 'No team name field'), 'Live team');
  const waited = Date.now();
  const model = await walkWait(() => wizard.querySelector('select[aria-label="Manager model"]'), 'The signed-in models did not arrive within 90 seconds', 900);
  trace(`Models arrived ${Math.round((Date.now() - waited) / 1000)} s after the Manager step opened: ${[...model.options].map(o => o.textContent).join(', ')}`);
  await walkClick('A goal in words', wizard);
  walkSet(await walkWait(() => wizard.querySelector('textarea[aria-label="Goal"]'), 'No goal field'),
    'Create hello.txt containing the word hello, and notes.txt containing the word notes. One file per lane, nothing else.');
  await frame('live-c3-manager');
  await walkClick('Next', wizard);
  for (let i = 1; i <= 2; i++) {
    await walkClick('Add lane', wizard);
    await walkWait(() => wizard.querySelectorAll('input[aria-label="Lane name"]').length === i, 'Add lane did not add a lane');
  }
  const names = wizard.querySelectorAll('input[aria-label="Lane name"]');
  walkSet(names[0], 'Builder');
  walkSet(names[1], 'Writer');
  await walkClick('Next', wizard);
  await walkClick('Next', wizard);
  (await walkWait(() => [...wizard.querySelectorAll('[aria-label="Lanes running at once"] [role="radio"]')].find(r => r.textContent.trim() === '1'), 'No running-at-once choice')).click();
  await walkClick('Create team', wizard);
  const made = await walkWait(async () => {
    const found = (await teams()).teams.find(t => t.name === 'Live team');
    if (found) return { team: found };
    const alert = document.querySelector('[role="dialog"] [role="alert"], [role="status"]');
    return alert && alert.textContent.trim() && { alert: alert.textContent.trim() };
  }, 'The live team did not reach the engine');
  if (made.alert) { await frame('live-create-refused'); throw Error('Create team refused: ' + made.alert); }
  const team = made.team;
  const now = async () => (await teams()).teams.find(t => t.id === team.id);
  trace(`C3 live: Live team created with manager ${JSON.stringify(team.managerModel)} (picker offered ${model ? model.options.length : 0} models), goal source, lanes ${team.lanes.map(l => l.name + ' ' + JSON.stringify(l.model)).join(' and ')}`);

  // C7: the manager proposes a plan and no lane starts before approval.
  let runningEarly = false;
  const planned = await walkWait(async () => {
    const t = await now();
    if (t.lanes.some(l => l.state === 'running')) runningEarly = true;
    return t.plan && !t.plan.approved && t;
  }, 'The manager proposed no plan within 6 minutes', minutes(6)).catch(async (failure) => {
    const t = await now();
    await frame('live-c7-no-plan');
    const brief = { state: t.state, manager: t.manager, plan: t.plan, error: t.error ?? t.problem ?? null, channel: (t.channel ?? []).slice(-5), lanes: t.lanes.map(l => ({ name: l.name, state: l.state, error: l.error ?? null })) };
    trace('No plan. Team: ' + JSON.stringify(brief).slice(0, 1500) + ' Status line: ' + (document.querySelector('[role="status"]')?.textContent || 'none'));
    throw failure;
  });
  await walkWait(() => document.querySelector('article[aria-label="Approve the plan?"]'), 'The board did not show the plan card');
  await frame('live-c7-plan');
  if (runningEarly) throw Error('A lane ran before the plan was approved');
  trace(`C7 live: plan revision ${planned.plan.revision} proposed in state ${planned.state}; no lane ran before approval; tasks ${planned.tasks.map(t => t.title + ' -> ' + (planned.lanes.find(l => l.id === t.laneId)?.name ?? 'unassigned')).join('; ')}`);
  await walkClick('Approve plan');
  await walkWait(async () => (await now()).plan?.approved, 'Approve plan did not reach the engine').catch(async (failure) => {
    const t = await now();
    await frame('live-c7-approve-refused');
    trace('Approve refused. Team state ' + t.state + ', plan ' + JSON.stringify({ revision: t.plan?.revision, approved: t.plan?.approved, keys: Object.keys(t.plan ?? {}) })
      + ', Approve buttons ' + [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Approve plan').length
      + ', alerts ' + [...document.querySelectorAll('[role="alert"],[role="status"]')].map(e => e.textContent.trim()).filter(Boolean).join(' | '));
    throw failure;
  });
  trace(`C7 live: Approve plan reached the engine; team state ${(await now()).state}`);

  // C12: write to the manager, then to a lane with @Name.
  const input = await walkWait(() => document.querySelector('input[aria-label="Message the team"]'), 'No channel composer');
  trace('C12 composer placeholder: ' + input.placeholder);
  walkSet(input, 'Status in one short sentence, please.');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const sent = await walkWait(async () => (await now()).channel.find(m => m.from === 'human' && m.text.includes('Status in one short sentence')), 'The channel message did not reach the engine');
  walkSet(input, '@Writer reply with the single word ok.');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const direct = await walkWait(async () => (await now()).channel.find(m => m.from === 'human' && m.text.includes('single word ok')), 'The @Writer message did not reach the engine');
  const writer = team.lanes.find(l => l.name === 'Writer');
  if (direct.to !== writer.id) throw Error('@Writer went to ' + direct.to);
  trace(`C12 live: the manager message reached the channel (to ${sent.to}); @Writer went to the Writer lane only`);

  // C13, C11, C12 replies: watch the board for up to six minutes and record what it shows.
  const seen = { queuedWhileRunning: false, budgetMoved: false, needs: 0, replies: new Set(), states: new Set() };
  const start = (await now()).budget?.used ?? 0;
  let last = null;
  for (let i = 0; i < 72; i++) {
    const t = await now();
    last = t;
    t.lanes.forEach(l => seen.states.add(l.name + ' ' + l.state));
    if (t.lanes.some(l => l.state === 'running') && t.lanes.some(l => l.state === 'queued')) seen.queuedWhileRunning = true;
    if ((t.budget?.used ?? 0) > start) seen.budgetMoved = true;
    seen.needs = Math.max(seen.needs, document.querySelectorAll('article.c-inb').length);
    t.channel.filter(m => m.from !== 'human' && m.at >= sent.at).forEach(m => seen.replies.add(m.from + ': ' + m.text.slice(0, 80)));
    if (seen.queuedWhileRunning && i % 6 === 0) await frame('live-c13-queued');
    if (t.tasks.length && t.tasks.every(task => ['complete', 'ready_for_review', 'stopped'].includes(task.state)) && seen.replies.size) break;
    await new Promise(r => setTimeout(r, 5000));
  }
  await frame('live-board-after-run');
  trace(`C13 live: one running while another queued: ${seen.queuedWhileRunning}; budget moved: ${seen.budgetMoved} (${start} -> ${last.budget?.used}); lane states seen: ${[...seen.states].join(', ')}`);
  trace(`C11 live: most Needs-you cards on the board at once: ${seen.needs}`);
  trace(`C12 live: replies in the channel after the message: ${[...seen.replies].join(' | ') || 'none'}`);
  trace(`Tasks at the end: ${last.tasks.map(t => t.title + ' ' + t.state).join('; ')}`);

  // Stop every lane so nothing keeps spending.
  await walkClick('Stop');
  (await walkWait(() => [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(b => b.textContent.includes('Stop every lane')), 'No Stop every lane')).click();
  (await walkWait(() => [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find(b => b.textContent.trim() === 'Stop every lane'), 'No stop confirmation')).click();
  await walkWait(async () => (await now()).lanes.every(l => ['stopped', 'pausing'].includes(l.state)), 'Stop every lane did not stop the live team', minutes(2));
  trace('Live team stopped: ' + (await now()).lanes.map(l => l.name + ' ' + l.state).join(', '));
  window.ipc.postMessage('PASS');
}
