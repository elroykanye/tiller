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
  // On a copy of Elroy's runtime, his own project, as he opens it (native.rs TILLER_PA_RUNTIME_COPY).
  if (!project && window.paCopyProject) { location.assign('/?project=' + encodeURIComponent(window.paCopyProject)); return; }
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
  if (window.verifyTeamMcp) return teamsMcp(project, teams);
  if (window.verifyTeamsParked) return teamsParked(project, teams);
  if (window.verifyTeamsSteps) return teamsSteps(project);
  if (window.verifyPa) return teamsPa();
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
  // Audit #1 and #17: neutral starters only, and one Start empty.
  if (options.filter(o => o === 'Start empty').length !== 1) throw Error('Start from offers Start empty ' + options.filter(o => o === 'Start empty').length + ' times');
  if (options.some(o => /elivo|\bivo\b/i.test(o))) throw Error('Start from offers a branded starter: ' + options.join(', '));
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
  const choose = async (input, label) => {
    input.click();
    const option = await walkWait(() => [...document.querySelectorAll('[role="option"]')].find(item => item.textContent.trim() === label), `Missing option ${label}`);
    option.click();
    await walkWait(() => input.value === label, `Choice ${label} did not take effect`);
  };
  const laneChoices = [...wizard.querySelectorAll('input[aria-label="Model"], input[aria-label="Runs in"], input[aria-label="Permissions"]')];
  if (laneChoices.length !== 9) throw Error('The lanes do not show all their model, environment and permissions choices');
  for (const [width, height] of [[1360, 860], [900, 860], [1920, 1080]]) {
    window.ipc.postMessage(`RESIZE ${width} ${height}`);
    await walkWait(() => innerWidth === width && innerHeight === height, `The lanes window did not resize to ${width}×${height}`);
    await frame(`c4-lane-labels-${width}`);
    for (const input of laneChoices) {
      if (input.value && input.scrollWidth > input.clientWidth + 1) throw Error(`Lane ${input.getAttribute('aria-label')} is clipped at ${width}px: ${input.value}`);
    }
  }
  window.ipc.postMessage('RESIZE 1360 860');
  await walkWait(() => innerWidth === 1360 && innerHeight === 860, 'The lanes window did not return to 1360×860');
  let names = wizard.querySelectorAll('input[aria-label="Lane name"]');
  walkSet(names[0], 'Builder');
  walkSet(names[1], 'Checker');
  walkSet(names[2], 'Extra');
  walkSet(wizard.querySelectorAll('input[aria-label="What it owns"]')[0], 'src/');
  await choose(wizard.querySelector('input[aria-label="Runs in"]'), 'This folder');
  await choose(wizard.querySelector('input[aria-label="Permissions"]'), 'Full auto');
  const environment = 'project', mode = 'allow_all';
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

  // C6: limits: every lane runs at once (no slot choice since 373ee7c); the budget is chosen, never a default.
  if (wizard.querySelector('[aria-label="Lanes running at once"]')) throw Error('The wizard still offers a running-at-once limit');
  const budgetC6 = await walkWait(() => wizard.querySelector('input[aria-label="Daily token budget"]'), 'No budget choice on Limits');
  await choose(budgetC6, '25M tokens');
  await choose(budgetC6, 'Enter an amount');
  const customBudget = await walkWait(() => wizard.querySelector('input[aria-label="Tokens per day"]'), 'No custom token budget input');
  walkSet(customBudget, '12,000,000');
  await walkWait(() => customBudget.value === '12,000,000', 'Custom budget did not take the formatted amount');
  await choose(budgetC6, 'No local limit');
  await frame('c6-limits');
  const gptExplanation = await walkWait(() => [...wizard.querySelectorAll('p')].find(element => element.textContent.includes("Tiller's local count for ChatGPT")), 'ChatGPT budget explanation missing');
  if (!gptExplanation.textContent.includes('not your subscription allowance') || !gptExplanation.textContent.includes('team and lane limits still apply')) throw Error('ChatGPT budget scope is not explained');
  gptExplanation.scrollIntoView({block:'center'});
  await frame('c6-chatgpt-budget-explanation');
  const why = await walkWait(() => [...wizard.querySelectorAll('summary')].find(element => element.textContent.includes('Why can the token count rise quickly?')), 'Token counting explanation missing');
  why.click();
  if (!wizard.textContent.includes('50 replies each reporting 100,000 cached tokens')) throw Error('Token counting example missing');
  await frame('c6-token-counting');
  why.click();
  const hasModels = !wizard.textContent.includes('No models are available');
  const createFetch = window.fetch;
  let releaseCreate, createRequests = 0;
  if (hasModels) window.fetch = function(input, init) {
    if (typeof input === 'string' && input.endsWith('/teams/commands') && init?.body && JSON.parse(init.body).command?.kind === 'create') {
      createRequests++;
      const args = arguments;
      return new Promise((resolve, reject) => { releaseCreate = () => createFetch.apply(this, args).then(resolve, reject); });
    }
    return createFetch.apply(this, arguments);
  };
  await realClick(walkButton('Create team', wizard), 'Create disposable team');
  if (!hasModels) {
    const alert = await walkWait(() => wizard.querySelector('[role="alert"]'), 'Create team with no models showed no reason');
    if (!alert.textContent.includes('Pick a manager model')) throw Error('Create team with no models said: ' + alert.textContent);
    if ((await teams()).teams.length !== first.teams.length) throw Error('Create team with no models still reached the engine');
    trace('C3 with no signed-in model, Create team refuses with "' + alert.textContent + '" and the engine has no new team');
    await frame('c3-no-model-refusal');
    window.ipc.postMessage('PASS');
    return;
  }
  await walkWait(() => releaseCreate && wizard.textContent.includes('Creating team…'), 'Team creation did not show progress');
  if (!walkButton('Close', wizard).disabled || !walkButton('Create team', wizard).disabled || !budgetC6.matches(':disabled')) throw Error('The team form stayed editable while creation was pending');
  walkKey('Escape');
  await new Promise(resolve => setTimeout(resolve, 250));
  if (!document.querySelector('[role="dialog"][aria-label="New team"]')) throw Error('Escape closed the form during team creation');
  await frame('team-creation-pending');
  releaseCreate();
  window.fetch = createFetch;
  if (createRequests !== 1) throw Error('Team creation was submitted more than once');

  const created = await walkWait(async () => (await teams()).teams.find(t => t.name === 'Walk team'), 'The created team did not reach the engine');
  const laneNames = created.lanes.map(l => l.name);
  if (created.source?.kind !== 'goal' || created.source.text !== 'Write hello.txt with one line.') throw Error('The persisted source differs: ' + JSON.stringify(created.source));
  if (laneNames.join(',') !== 'Builder,Checker') throw Error('The persisted lanes differ: ' + laneNames.join(','));
  if (created.limits?.dailyTokens !== 0 || created.lanes.some(l => l.dailyTokens !== 0)) throw Error('The team or lane limits differ: ' + JSON.stringify(created.limits));
  const builder = created.lanes[0];
  if (builder.scope !== 'src/' || builder.environment !== environment || builder.mode !== mode)
    throw Error('The persisted Builder differs: ' + JSON.stringify({ scope: builder.scope, environment: builder.environment, mode: builder.mode, wanted: { environment, mode } }));
  trace(`C3 C4 C6 the engine persisted Walk team: goal source, lanes ${laneNames.join(' and ')} (Extra removed; Builder owns src/, runs in ${environment}, permissions ${mode}), no local budget, manager ${JSON.stringify(created.managerModel)}`);
  await walkWait(() => document.querySelector('section[aria-label="Lane Builder"]'), 'The board did not show the created team');
  trace('C7 creating the team opens its board');
  await frame('c7-board-after-create');

  // Apply one disposable setting, then simulate losing its response. The form must not offer a blind retry.
  await realClick(walkButton('Team settings'), 'Open team settings for interrupted save');
  let interruptedSheet = await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(item => item.getAttribute('aria-label')?.startsWith('Team settings ·')), 'Team settings did not open');
  const rename = await walkWait(() => interruptedSheet.querySelector('#wz-name'), 'Team name field missing');
  walkSet(rename, 'Walk team updated');
  const beforeInterruptedSave = window.fetch;
  let interruptedWrites = 0;
  window.fetch = function(input, init) {
    if (typeof input === 'string' && input.endsWith('/teams/commands') && init?.body && JSON.parse(init.body).command?.kind === 'configure') {
      interruptedWrites++;
      return beforeInterruptedSave.apply(this, arguments).then(() => Promise.reject(new Error('Fixture response interrupted')));
    }
    return beforeInterruptedSave.apply(this, arguments);
  };
  await realClick(walkButton('Save changes', interruptedSheet), 'Save team setting with interrupted response');
  await walkWait(() => interruptedSheet.querySelector('[role="alert"]')?.textContent.includes('The action may still have been applied'), 'Interrupted save did not explain the uncertain outcome');
  if (!walkButton('Save changes', interruptedSheet).disabled || !walkButton('Delete team', interruptedSheet).disabled || !walkButton('Save as a template', interruptedSheet).disabled || !rename.matches(':disabled') || walkButton('Close', interruptedSheet).disabled) throw Error('Interrupted team save did not provide a safe exit');
  if (interruptedWrites !== 1) throw Error('Interrupted team save was submitted more than once');
  await frame('team-save-outcome-unknown');
  window.fetch = beforeInterruptedSave;
  await realClick(walkButton('Close', interruptedSheet), 'Close interrupted team settings');
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id)?.name === 'Walk team updated', 'The board could not verify the applied team setting');
  trace('An interrupted team save warned that it may have applied, blocked a duplicate and allowed checking the board');

  await realClick(walkButton('Team settings'), 'Open team settings for template');
  const templateSheet = await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(item => item.getAttribute('aria-label')?.startsWith('Team settings ·')), 'Team settings did not open for template');
  const templateNameDraft = await walkWait(() => templateSheet.querySelector('#wz-name'), 'Team name missing for template');
  walkSet(templateNameDraft, 'Unsaved template draft');
  if (!templateSheet.textContent.includes('Saving a template uses the team’s saved settings')) throw Error('Template save does not explain unsaved edits');
  await realClick(walkButton('Save as a template', templateSheet), 'Save disposable team template');
  await walkWait(() => templateSheet.textContent.includes('Template “Walk team updated” saved from the team’s saved settings.'), 'Template save did not confirm its result');
  if (templateNameDraft.value !== 'Unsaved template draft') throw Error('Saving a template lost the unsaved team draft');
  await walkWait(async () => (await teams()).templates.some(t => t.name === 'Walk team updated'), 'Saved team template did not reach the service');
  await frame('team-template-saved');
  await realClick(walkButton('Close', templateSheet), 'Close team template settings');
  const discardTeamDraft = await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(item => item.textContent.includes('Discard unsaved team changes?')), 'Unsaved team draft was closed without a warning');
  await frame('team-draft-discard-confirm');
  await realClick(walkButton('Cancel', discardTeamDraft), 'Keep team settings draft');
  if (templateNameDraft.value !== 'Unsaved template draft') throw Error('Cancelling discard lost the team draft');
  await realClick(walkButton('Close', templateSheet), 'Close team settings again');
  const confirmDiscard = await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(item => item.textContent.includes('Discard unsaved team changes?')), 'Discard confirmation did not return');
  await realClick(walkButton('Discard changes', confirmDiscard), 'Discard disposable team draft');
  await walkWait(() => !document.querySelector('[data-team-wizard="true"]'), 'Team settings did not close after discard');
  trace('The saved team became a template, its result was visible and the unsaved draft stayed intact');

  // Keep an uncommon exact budget readable both on the board and after reopening settings.
  const openLimits = async () => {
    await realClick(walkButton('Team settings'), 'Open team settings for exact budget');
    const sheet = await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(item => item.getAttribute('aria-label')?.startsWith('Team settings ·')), 'Team settings did not open');
    const limits = [...sheet.querySelectorAll('nav[aria-label="Steps"] button')].find(button => button.textContent.trim().endsWith('Limits'));
    await realClick(limits, 'Open team budget settings');
    return sheet;
  };
  let budgetSheet = await openLimits();
  let exactPick = await walkWait(() => budgetSheet.querySelector('input[aria-label="Daily token budget"]'), 'Team budget picker missing');
  await reveal(exactPick); await realClick(exactPick, 'Choose an exact team budget');
  let exactOption = await walkWait(() => [...document.querySelectorAll('[role="option"]')].find(option => { const r = option.getBoundingClientRect(); return option.textContent.trim() === 'Enter an amount' && r.width > 0 && r.height > 0; }), 'Custom budget choice missing');
  await reveal(exactOption); await realClick(exactOption, 'Enter an exact budget');
  const exactField = await walkWait(() => budgetSheet.querySelector('input[aria-label="Tokens per day"]'), 'Exact budget input missing');
  walkSet(exactField, '1,000,001');
  await realClick(walkButton('Save changes', budgetSheet), 'Save exact budget');
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id)?.limits.dailyTokens === 1000001, 'Exact budget was not saved');
  const budgetLabel = await walkWait(() => { const item = document.querySelector('.c-team-bud em'); return item?.textContent.includes('1,000,001') && item; }, 'Board rounded the exact budget');
  if (budgetLabel.scrollWidth > budgetLabel.clientWidth + 1) throw Error('Exact budget is clipped on the board');
  await frame('c7-exact-team-budget');
  budgetSheet = await openLimits();
  exactPick = await walkWait(() => budgetSheet.querySelector('input[aria-label="Daily token budget"]'), 'Team budget picker missing after reopen');
  if (exactPick.value !== '1,000,001 tokens') throw Error('Reopened budget is not exact: ' + exactPick.value);
  const currentBudget = (await teams()).teams.find(t => t.id === created.id).budget;
  const usageSummary = await walkWait(() => [...budgetSheet.querySelectorAll('p')].find(p => p.textContent.includes('team tokens.') && p.textContent.includes('With the selected limit')), 'Team budget usage summary missing');
  if (!usageSummary.textContent.includes(currentBudget.used.toLocaleString('en-US')) || !usageSummary.textContent.includes(Math.max(0, 1000001 - currentBudget.used).toLocaleString('en-US'))) throw Error('Team budget summary does not match the recorded usage');
  const providerSummary = [...budgetSheet.querySelectorAll('p')].find(p => p.textContent.includes('tokens attributed to ChatGPT.'));
  if (!providerSummary || !providerSummary.textContent.includes((currentBudget.providerUsage?.providers?.['openai-codex'] ?? 0).toLocaleString('en-US'))) throw Error('ChatGPT attributed usage is not shown');
  await reveal(usageSummary); await frame('team-local-budget-usage');
  const zoneField = await walkWait(() => budgetSheet.querySelector('input[aria-label="Team time zone"]'), 'Team time zone field missing');
  const targetZone = zoneField.value === 'Africa/Douala' ? 'America/New_York' : 'Africa/Douala';
  await reveal(zoneField); walkSet(zoneField, targetZone);
  await walkWait(() => budgetSheet.textContent.includes('Saving will recalculate the current day'), 'Time zone change did not explain usage recalculation');
  if (usageSummary.textContent.includes('tokens remain')) throw Error('Old time zone usage was presented as the new remaining balance');
  await frame('team-time-zone-draft');
  await reveal(exactPick); await realClick(exactPick, 'Change exact budget back');
  exactOption = await walkWait(() => [...document.querySelectorAll('[role="option"]')].find(option => { const r = option.getBoundingClientRect(); return option.textContent.trim() === 'No local limit' && r.width > 0 && r.height > 0; }), 'No local limit choice missing');
  await reveal(exactOption); await realClick(exactOption, 'Remove disposable team budget');
  await realClick(walkButton('Save changes', budgetSheet), 'Save unlimited team budget');
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id)?.limits.dailyTokens === 0, 'Removing the budget did not save');
  if ((await teams()).teams.find(t => t.id === created.id)?.limits.timezone !== targetZone) throw Error('Team time zone did not save');
  trace('Exact custom budget saved, remained readable on the board, and reopened without rounding');

  // Audit #12: Message in a lane's details opens the board's composer addressed to that lane, by real pointer clicks.
  const builderCard = document.querySelector('section[aria-label="Lane Builder"]');
  await realClick([...builderCard.querySelectorAll('button')].find(b => b.textContent.trim() === 'Builder'), 'the Builder lane name');
  let details = await walkWait(() => document.querySelector('aside[aria-label="Lane Builder settings"]'), 'Picking Builder did not open its lane details');
  const originalLaneFetch = window.fetch;
  let releaseLaneChoice, laneChoiceWrites = 0;
  window.fetch = function(input, init) {
    if (typeof input === 'string' && input.endsWith('/teams/commands') && init?.body && JSON.parse(init.body).command?.kind === 'edit_lane') {
      laneChoiceWrites++;
      const args = arguments;
      return new Promise((resolve, reject) => { releaseLaneChoice = () => originalLaneFetch.apply(this, args).then(resolve, reject); });
    }
    return originalLaneFetch.apply(this, arguments);
  };
  const permissionInput = (panel) => { const label = [...panel.querySelectorAll('label')].find(item => item.textContent.trim() === 'Permissions'); return label && document.getElementById(label.htmlFor); };
  const lanePermission = await walkWait(() => permissionInput(details), 'Lane permissions input missing');
  await reveal(lanePermission); await realClick(lanePermission, 'Choose lane permissions');
  const askEdits = await walkWait(() => [...document.querySelectorAll('[role="option"]')].find(item => item.textContent.trim() === 'Ask before edits'), 'Lane permission option missing');
  await realClick(askEdits, 'Save disposable lane permission');
  await walkWait(() => releaseLaneChoice && details.textContent.includes('Saving lane setting…'), 'Lane setting did not show progress');
  await realClick(walkButton('Close', details), 'Close lane settings while saving');
  await realClick([...builderCard.querySelectorAll('button')].find(b => b.textContent.trim() === 'Builder'), 'Reopen lane settings while saving');
  details = await walkWait(() => document.querySelector('aside[aria-label="Lane Builder settings"]'), 'Lane settings did not reopen');
  await walkWait(() => details.textContent.includes('Saving lane setting…') && permissionInput(details)?.disabled, 'Lane save was lost after reopening');
  const capLabel = [...details.querySelectorAll('label')].find(item => item.textContent.trim() === 'Daily token cap');
  if (!capLabel || !document.getElementById(capLabel.htmlFor)?.disabled) throw Error('Lane budget stayed editable during another lane save');
  await frame('lane-setting-save-pending');
  releaseLaneChoice(); window.fetch = originalLaneFetch;
  await walkWait(() => details.textContent.includes('Lane setting saved.'), 'Lane setting result did not appear');
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id)?.lanes.find(l => l.name === 'Builder')?.mode === 'ask_edits', 'Lane setting did not reach the service');
  if (laneChoiceWrites !== 1) throw Error('Lane setting was submitted more than once');
  trace('An immediate lane setting stayed visible and locked across closing and reopening');
  const originalTextFetch = window.fetch;
  let releaseLaneText, laneTextWrites = 0;
  window.fetch = function(input, init) {
    if (typeof input === 'string' && input.endsWith('/teams/commands') && init?.body && JSON.parse(init.body).command?.changes?.scope === 'src/updated') {
      laneTextWrites++;
      const args = arguments;
      return new Promise((resolve, reject) => { releaseLaneText = () => originalTextFetch.apply(this, args).then(resolve, reject); });
    }
    return originalTextFetch.apply(this, arguments);
  };
  const laneScope = details.querySelector('#lp-scope');
  await reveal(laneScope); await realClick(laneScope, 'Edit lane scope'); walkSet(laneScope, 'src/updated');
  await realClick(walkButton('Close', details), 'Close lane settings while scope saves');
  await walkWait(() => releaseLaneText, 'Lane scope save did not start');
  await realClick([...builderCard.querySelectorAll('button')].find(b => b.textContent.trim() === 'Builder'), 'Reopen lane settings while scope saves');
  details = await walkWait(() => document.querySelector('aside[aria-label="Lane Builder settings"]'), 'Lane settings did not reopen for scope');
  await walkWait(() => details.textContent.includes('Saving lane text…') && details.querySelector('#lp-scope')?.value === 'src/updated', 'Lane text save or draft was lost');
  await frame('lane-text-save-pending');
  releaseLaneText(); window.fetch = originalTextFetch;
  await walkWait(async () => (await teams()).teams.find(t => t.id === created.id)?.lanes.find(l => l.name === 'Builder')?.scope === 'src/updated', 'Lane scope did not reach the service');
  if (laneTextWrites !== 1) throw Error('Lane text was submitted more than once');
  trace('Lane text progress and draft survived closing and reopening');
  await realClick([...details.querySelectorAll('button')].find(b => b.textContent.trim() === 'Message'), 'Message in the Builder lane details');
  const composer = await walkWait(() => {
    const box = document.querySelector('textarea[aria-label="Message the team"]');
    return box && box.value === '@Builder ' && document.activeElement === box && box;
  }, 'Message in the lane details did not open the composer addressed to Builder: ' + document.querySelector('textarea[aria-label="Message the team"]')?.value);
  await frame('c12-message-from-lane-details');
  walkSet(composer, '');
  trace('C12 Message in the Builder lane details opened the team composer with "@Builder " and focus');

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
  // Audit #8: the card claims a handover only if the engine holds one for the lane; an idle lane wrote none.
  const checker = (await teams()).teams.find(t => t.id === created.id).lanes.find(l => l.name === 'Checker');
  const card = await walkWait(() => document.querySelector('section[aria-label="Lane Checker"]'), 'No Checker lane on the board');
  const expected = checker.handover?.trim() ? 'Stopped. Its last handover: ' + checker.handover.trim() : checker.taskId ? 'Stopped mid-task, so it wrote no handover.' : 'Stopped. It had nothing in progress to hand over.';
  await walkWait(() => card.textContent.includes(expected), 'The stopped Checker card does not say "' + expected + '"; it says: ' + card.textContent.slice(0, 200));
  if (card.textContent.includes('handover is in the channel')) throw Error('The stopped Checker card still claims a handover in the channel');
  await frame('c8-checker-handed-over');
  trace(`C8 Checker "Hand over and stop" from its menu: "${beforeHandover}" became "${await stateOf()}" (no turn was running, so it stopped at once); its card says "${expected}"`);
  const beforeStop = await stateOf();
  await walkClick('Stop');
  (await menuItem('Stop every lane', 'The Stop menu has no Stop every lane')).click();
  const confirm = await walkWait(() => [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find(b => b.textContent.trim() === 'Stop every lane'), 'Stop every lane asked for no confirmation');
  await frame('c9-stop-confirm');
  confirm.click();
  const afterStop = await walkWait(async () => { const now = await stateOf(); return now !== beforeStop && now; }, 'Stop every lane did not reach the engine');
  await frame('c9-team-stopped');
  trace(`C9 Stop every lane, after its confirmation: "${beforeStop}" became "${afterStop}"`);

  // Elroy, 7 Dec (his team channel): a message nothing will pick up says so instead of "waiting for Manager to pick it up",
  // and Enter twice sends it once (the double "E"). Here the engine has stopped the team (and holds no Manager session,
  // since no model runs in this walk), so the line names the team. Both read back from the engine's own channel.
  const box = document.querySelector('textarea[aria-label="Message the team"]');
  walkSet(box, 'E');
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const line = await walkWait(() => [...document.querySelectorAll('li')].find(li => /The team is stopped, so nothing will pick this up/.test(li.textContent)), 'A message to the stopped team did not say it is stopped')
    .catch(async (e) => {
      const t = (await teams()).teams.find(x => x.id === created.id);
      const panel = document.querySelector('section[aria-label="Team channel"]') ?? document.body;
      throw Error(e.message + '. Engine: team ' + t.state + ', manager ' + JSON.stringify(t.manager && { status: t.manager.status, name: t.manager.name }) + ', channel tail ' + JSON.stringify((t.channel ?? []).slice(-3).map(l => [l.from, l.to, l.text.slice(0, 60)])) + '; the box holds "' + box.value + '"; the channel shows: ' + panel.textContent.slice(-300));
    });
  await new Promise(r => setTimeout(r, 1500));
  const mine = ((await teams()).teams.find(t => t.id === created.id).channel ?? []).filter(l => l.from === 'human' && l.text === 'E');
  if (mine.length !== 1) throw Error('Enter twice reached the engine ' + mine.length + ' times');
  if (/waiting for Manager to pick it up/.test(document.body.textContent)) throw Error('The channel still says it waits for the stopped Manager');
  await frame('c9-message-to-stopped');
  trace(`C9 a message to the stopped team reads "${line.textContent.trim().slice(0, 120)}"; Enter twice reached the engine once`);

  // Elroy, 8 Dec: "why cant i resize the team channel upwards?" A real pointer presses on the channel's top edge and drags
  // 160 px up; the channel must grow by that much, its top moving up, with the board above it still on screen.
  const chan = document.querySelector('section[aria-label="Team channel"]');
  const grip = chan.querySelector('[role="separator"][aria-label="Resize the team channel"]');
  if (!grip) throw Error('The team channel has no resize edge');
  const chanBefore = chan.getBoundingClientRect();
  const maximum = Math.max(120, chan.parentElement.getBoundingClientRect().height - 300);
  const expectedHeight = Math.min(chanBefore.height + 160, maximum);
  const g = grip.getBoundingClientRect();
  const gx = Math.round(g.left + g.width / 2), gy = Math.round(g.top + g.height / 2);
  const chanUnder = document.elementFromPoint(gx, gy);
  trace(`Channel resize: before ${Math.round(chanBefore.height)} px high, top ${Math.round(chanBefore.top)} of ${innerHeight}; under the pointer at ${gx},${gy}: ${chanUnder?.tagName.toLowerCase()}.${[...(chanUnder?.classList ?? [])].join('.')}`);
  window.ipc.postMessage(`DRAG ${gx} ${gy} ${gx} ${gy - 160}`);
  const chanGrown = await walkWait(() => { const r = chan.getBoundingClientRect(); return r.height >= expectedHeight - 5 && r; }, 'no growth', 40).catch(() => null);
  const chanAfter = chan.getBoundingClientRect();
  const chanBoard = document.querySelector('.c-lanes')?.getBoundingClientRect();
  trace(`Channel resize: after a 160 px drag up, ${Math.round(chanAfter.height)} px high, top ${Math.round(chanAfter.top)}, bottom ${Math.round(chanAfter.bottom)} of ${innerHeight}; the lanes above ${chanBoard ? Math.round(chanBoard.height) : '?'} px; stored ${localStorage.getItem('tiller.channelHeight')}`);
  await frame('channel-resized-up');
  if (!chanGrown) throw Error(`Dragging the channel's top edge should grow it to ${Math.round(expectedHeight)} px, but it is ${Math.round(chanAfter.height)} px`);
  if (chanAfter.top > chanBefore.top - (expectedHeight - chanBefore.height) + 5) throw Error(`The channel grew but its top did not move up (${Math.round(chanBefore.top)} to ${Math.round(chanAfter.top)}): it grew off the bottom of the window`);
  if (chanAfter.bottom > innerHeight + 1) throw Error(`The channel runs past the window: bottom ${Math.round(chanAfter.bottom)} of ${innerHeight}`);

  window.ipc.postMessage('PASS');
}

// A local model drives the actual Pi Manager and lane. A local MCP server records the tool call;
// the only approval is clicked in the real Settings UI on this isolated display.
async function teamsMcp(project, teams) {
  const added = await fetch('/api/connectors', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'localfixture',type:'http',url:`http://127.0.0.1:${window.fixtureMcpPort}/mcp`})});
  if (!added.ok) throw Error('Could not configure the local MCP fixture: ' + await added.text());
  const spec = structuredClone((await teams()).templates.find(t => t.id === 'review').spec);
  spec.limits.dailyTokens = 0;
  spec.lanes = spec.lanes.slice(0,1);
  Object.assign(spec.lanes[0], {dailyTokens:0,model:{provider:'openai-codex',id:'fixture-chat'},mode:'allow_edits',environment:window.fixtureWorktree ? 'worktree' : 'project'});
  spec.managerModel = {provider:'openai-codex',id:'fixture-chat'};
  spec.source = {kind:'goal',text:'Build a hello world page'};
  spec.jobs = ['idle'];
  const created = await fetch(`/api/v1/projects/${project}/teams/commands`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:'mcp-fixture-team',teamId:null,revision:null,command:{kind:'create',spec}})});
  if (!created.ok) throw Error('Could not create the fixture team: ' + await created.text());
  const {teamId} = await created.json();
  const now = async () => (await teams()).teams.find(t => t.id === teamId);
  const board = await walkWait(() => walkButton('Board: manager and lanes'), 'Board button missing');
  board.click();
  const planned = await walkWait(async () => {const t=await now(); return t?.plan?.proposedTasks?.[0]?.id && t;}, 'Fixture Manager did not propose a plan', 900);
  const taskId = planned.plan.proposedTasks[0].id;
  window.ipc.postMessage('FIXTURETASK ' + taskId);
  const configureGptLimit = async amount => {
    await realClick(walkButton('Team settings'), 'Open team settings for ChatGPT limit');
    const wizard=await walkWait(() => [...document.querySelectorAll('[role="dialog"]')].find(d => d.getAttribute('aria-label')?.startsWith('Team settings ·')), 'Team settings did not open');
    const limits=[...wizard.querySelectorAll('nav[aria-label="Steps"] button')].find(b=>b.textContent.trim().endsWith('Limits'));
    await realClick(limits, 'Open team limits');
    const pick=wizard.querySelector('input[aria-label="ChatGPT daily limit"]');
    await reveal(pick);await realClick(pick,'Open ChatGPT limit choices');
    const label=amount!==null?'Enter an amount':'No separate ChatGPT limit';
    const option=await walkWait(()=>[...document.querySelectorAll('[role="option"]')].find(o=>{const r=o.getBoundingClientRect();return o.textContent.trim()===label && r.width>0 && r.height>0;}),`Missing visible ${label}`);
    await realClick(option,`Choose ${label}`);
    if(amount!==null){const field=wizard.querySelector('input[aria-label="ChatGPT tokens per day"]');walkSet(field,String(amount));await new Promise(resolve=>setTimeout(resolve,400));}
    await realClick(walkButton('Save changes',wizard),'Save ChatGPT limit');
    try { await walkWait(()=>!wizard.isConnected,'Team settings did not close after saving',300); }
    catch (error) { await frame('gpt-limit-save-stuck'); throw Error(error.message+': '+wizard.textContent.trim().slice(0,1800)); }
    await walkWait(async()=>((await now())?.limits?.dailyGptTokens??0)===(amount??0),'The ChatGPT limit was not saved');
  };
  if(window.verifyTeamGptBudget){
    await walkWait(async()=>((await now())?.budget?.providerUsage?.providers?.['openai-codex']??0)>0,'The fixture Manager did not report GPT usage',900);
    await configureGptLimit(1);
    await walkWait(()=>document.body.textContent.includes('ChatGPT daily limit reached'),'The board did not explain the GPT limit');
    await frame('gpt-limit-held');
  }
  const approve = await walkWait(() => walkButton('Approve plan'), 'The fixture plan has no approval button');
  await reveal(approve); await realClick(approve, 'Approve the fixture team plan');
  if(window.verifyTeamGptBudget){
    await walkWait(async()=>(await now())?.plan?.approved===true,'The fixture plan was not approved');
    await new Promise(resolve=>setTimeout(resolve,1500));
    const held=await now();
    if(held.lanes[0].taskId || held.tasks.find(t=>t.id===taskId)?.state==='running')throw Error('The GPT lane started despite its exhausted limit');
    await realClick(walkButton('Build settings'),'Open lane settings for draft check');
    const lanePanel=await walkWait(()=>document.querySelector('aside[aria-label="Lane Build settings"]'),'Lane settings did not open');
    const scope=lanePanel.querySelector('#lp-scope');
    await reveal(scope);await realClick(scope,'Edit lane scope');walkSet(scope,'Fixture draft scope');
    await new Promise(resolve=>setTimeout(resolve,300));
    const before=await now();
    const changed=await fetch(`/api/v1/projects/${project}/teams/commands`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:'fixture-other-lane-setting',teamId,revision:before.revision,command:{kind:'edit_lane',laneId:before.lanes[0].id,changes:{showStatus:true},expected:{showStatus:before.lanes[0].showStatus}}})});
    if(!changed.ok)throw Error('Could not simulate the other lane setting: '+await changed.text());
    await walkWait(()=>lanePanel.querySelector('[role="checkbox"][aria-checked="true"]'),'The other lane setting did not refresh');
    if(scope.value!=='Fixture draft scope')throw Error('An unrelated lane setting erased the scope draft: '+scope.value);
    await frame('lane-draft-preserved');
    await realClick(lanePanel.querySelector('h2'),'Save the lane scope by leaving the field');
    await walkWait(async()=>{const t=await now();return t.lanes[0].scope==='Fixture draft scope' && t.lanes[0].showStatus===true;},'The lane scope was not saved with the unrelated change');
    await realClick(lanePanel.querySelector('button[aria-label="Close"]'),'Close lane settings');
    await frame('gpt-limit-held-approved');
    await configureGptLimit(null);
    await walkWait(()=>!document.body.textContent.includes('ChatGPT daily limit reached'),'The board did not clear the GPT limit notice');
    await frame('gpt-limit-removed');
    trace('The fixture Manager used GPT tokens; the limit held its lane, and removing it let the same task continue.');
  }
  const pending = await walkWait(async () => {
    const r=await fetch('/api/connectors/approvals');
    const data=await r.json();
    return data.approvals?.find(item => item.project === project && item.request.tool.startsWith('mcp__'));
  }, 'The lane did not request MCP approval', 900);
  let runningLimit = null;
  if(window.verifyTeamGptBudget){
    const usage=(await now())?.budget?.providerUsage?.providers?.['openai-codex']??0;
    runningLimit=usage+1;
    await configureGptLimit(runningLimit);
  }
  await realClick(settingsButton(), 'Settings for MCP approval');
  const settings = await walkWait(() => sheet('Settings'), 'Settings did not open');
  const tools = named(settings, '[role="tab"]', 'Tools & connections');
  await reveal(tools); await realClick(tools, 'Tools & connections for MCP approval');
  const panel = await walkWait(() => settings.querySelector('[role="tabpanel"][aria-label="Tools & connections"]'), 'Tools & connections did not open');
  const manage = await walkWait(() => named(panel, 'button', 'Add or manage MCP servers'), 'MCP setup button missing');
  await reveal(manage); await realClick(manage, 'Open MCP approvals');
  const request = await walkWait(() => [...panel.querySelectorAll('section')].find(item => item.getAttribute('aria-label') === `Request ${pending.request.tool}`), 'The lane approval is not shown in Settings');
  if (!request.textContent.includes('repo') || !request.textContent.includes('Build') || request.textContent.includes(pending.owner)) throw Error('The MCP request does not identify its project and lane clearly: ' + request.textContent);
  const allow = named(request, 'button', 'Allow once');
  await reveal(allow); await frame('mcp-lane-approval'); await realClick(allow, 'Allow the fixture MCP call once');
  await walkWait(async () => !(await (await fetch('/api/connectors/approvals')).json()).approvals?.some(item => item.id === pending.id), 'MCP approval did not settle');
  await walkWait(() => ![...document.querySelectorAll('.c-popup .c-decision')].some(item => item.textContent.includes('localfixture')), 'The answered MCP approval remained in the popup', 30);
  named(settings, 'button', 'Close').click();
  if(runningLimit!==null){
    const capped=await walkWait(async()=>{const t=await now();return (t?.budget?.providerUsage?.providers?.['openai-codex']??0)>=runningLimit && t;},'The running lane did not reach the GPT limit',900);
    if(capped.tasks.find(t=>t.id===taskId)?.state==='ready_for_review')throw Error('The task completed before the running-limit hold could be checked');
    await frame('gpt-limit-running');
    trace('Running limit reached: '+JSON.stringify({task:capped.tasks.find(t=>t.id===taskId),lane:capped.lanes[0]}));
    await walkWait(async()=>{const t=await now();return t?.tasks?.find(task=>task.id===taskId && task.state==='queued') && t;},'The capped task did not save its checkpoint and queue',450);
    await configureGptLimit(null);
    const renewed = await walkWait(() => [...document.querySelectorAll('.c-popup .c-decision')].find(item => item.textContent.includes('localfixture')), 'The resumed fixture did not request its new one-time MCP approval', 450);
    await frame('gpt-resumed-mcp-approval');
    await realClick(named(renewed, 'button', 'Allow'), 'Allow the resumed fixture MCP call once');
  }
  let finished;
  try { finished = await walkWait(async () => {const t=await now(); return t?.tasks?.find(task => task.id === taskId && task.state === 'ready_for_review') && t;}, 'The lane did not finish after MCP approval', 900); }
  catch(error){const t=await now();await frame('gpt-limit-recovery-stuck');throw Error(error.message+': '+JSON.stringify({task:t?.tasks?.find(task=>task.id===taskId),lane:t?.lanes?.[0]}));}
  if (!finished.lanes[0].session?.id) throw Error('The MCP task finished without a lane session');
  const lane = finished.lanes[0].session;
  const history = await (await fetch(`/api/v1/projects/${lane.projectId ?? project}/sessions/${lane.id}`)).json();
  const toolResult = history.entries?.find(entry => entry.role === 'toolResult' && entry.tool?.startsWith('mcp__'));
  if (!toolResult || toolResult.error) throw Error('The lane MCP call failed: ' + JSON.stringify(toolResult ?? history.entries?.slice(-12)));
  await frame('mcp-lane-api-ready');
  await walkWait(()=>document.body.textContent.includes('Ready to review'), 'The board did not show the completed lane task as ready to review', 200);
  await frame('mcp-lane-complete');
  trace('Fixture Manager proposed a plan; after human approval, its real Pi lane requested an MCP call, received the human decision and completed the task');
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
    'Three tasks, one file each: hello.txt containing the word hello, notes.txt containing the word notes, and todo.txt containing the word todo. Two lanes, so one task waits in a queue. Nothing else.');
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
  // A team has no budget until one is chosen (no invented default): the walk chooses 2M, as a person would.
  const budget = await walkWait(() => wizard.querySelector('select[aria-label="Daily token budget"]'), 'No budget choice on Limits');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(budget, '2000000');
  budget.dispatchEvent(new Event('change', { bubbles: true }));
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
  const input = await walkWait(() => document.querySelector('textarea[aria-label="Message the team"]'), 'No channel composer');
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

  // C14: leave a task unassigned (move the queued one to Backlog) and watch the manager assign it again.
  let unassigned = null;
  {
    const t = await walkWait(async () => { const x = await now(); return x.tasks.some(k => k.state === 'queued' && k.laneId) && x; }, 'No task was queued after approval', minutes(2)).catch(() => null);
    const task = t?.tasks.find(k => k.state === 'queued' && k.laneId);
    if (task) {
      await walkClick('Move ' + task.title);
      (await walkWait(() => [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'Backlog'), 'No Backlog in the card menu')).click();
      await walkWait(async () => (await now()).tasks.find(k => k.id === task.id).laneId == null, 'Moving the task to Backlog did not reach the engine');
      unassigned = { id: task.id, title: task.title, at: new Date().toISOString() };
      await frame('live-c14-backlog');
      trace('C14 live: "' + task.title + '" moved to Backlog, unassigned');
    } else trace('C14 live: no queued task to move to Backlog (both started at once)');
  }

  // C15: a deadline one minute ahead on a lane that holds a task.
  let deadline = null;
  const setDeadline = async (lane, tz) => {
    const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() + 60000));
    await walkClick(lane.name + ' settings');
    const field = await walkWait(() => document.querySelector('#lp-dl'), 'No deadline field in the lane panel');
    walkSet(field, hhmm);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await walkWait(async () => (await now()).lanes.find(l => l.id === lane.id).deadline, 'The deadline did not reach the engine');
    await frame('live-c15-deadline');
    const close = [...document.querySelectorAll('aside.c-lp button')].find(b => b.getAttribute('aria-label') === 'Close');
    close?.click();
    return { lane: lane.name, hhmm, set: new Date().toISOString(), due: (await now()).lanes.find(l => l.id === lane.id).deadline };
  };

  // C13, C11, C12 replies: watch the board for up to eight minutes; answer each request card. An edit card is allowed from
  // the board (C11: the lane's file must land); for other cards the first is denied and the rest take their first choice.
  const seen = { queuedWhileRunning: false, budgetMoved: false, cards: [], replies: new Set(), states: new Set(), reassigned: null, overdue: [] };
  const answered = new Set();
  const start = (await now()).budget?.used ?? 0;
  let last = null;
  for (let i = 0; i < 96; i++) {
    const t = await now();
    last = t;
    t.lanes.forEach(l => seen.states.add(l.name + ' ' + l.state));
    if (t.lanes.some(l => l.state === 'running') && t.lanes.some(l => l.state === 'queued')) seen.queuedWhileRunning = true;
    if ((t.budget?.used ?? 0) > start) seen.budgetMoved = true;
    t.channel.filter(m => m.from !== 'human' && m.at >= sent.at).forEach(m => seen.replies.add(m.from + ': ' + m.text.slice(0, 100)));
    if (!deadline) {
      const busy = t.lanes.find(l => l.taskId && l.state === 'running');
      if (busy) { deadline = await setDeadline(busy, t.limits.timezone); trace('C15 live: deadline ' + deadline.hhmm + ' set on ' + deadline.lane + ' (due ' + deadline.due + ')'); }
    } else if (Date.parse(deadline.due) <= Date.now()) {
      t.channel.filter(m => m.at >= deadline.due && m.from !== 'human').forEach(m => { const x = m.from + ': ' + m.text.slice(0, 140); if (!seen.overdue.includes(x)) seen.overdue.push(x); });
    }
    if (unassigned && !seen.reassigned) {
      const k = t.tasks.find(x => x.id === unassigned.id);
      if (k?.laneId) seen.reassigned = { lane: t.lanes.find(l => l.id === k.laneId)?.name, notice: t.channel.filter(m => m.at >= unassigned.at && /assign/i.test(m.text)).map(m => m.from + ': ' + m.text.slice(0, 100)).join(' | ') || 'none' };
    }
    for (const card of [...document.querySelectorAll('article.c-inb')]) {
      const label = card.getAttribute('aria-label');
      if (label === 'Approve the plan?' || card.dataset.done === 'true' || answered.has(card)) continue;
      const buttons = [...card.querySelectorAll('.c-inb-acts button')];
      if (!buttons.length) continue;
      const deny = buttons.find(b => /^(no|deny|not)/i.test(b.textContent.trim()));
      const allow = label?.startsWith('Apply edit to') ? buttons.find(b => b.textContent.trim() === 'Allow') : null;
      const pick = allow ?? (seen.cards.length === 0 && deny ? deny : buttons[0]);
      seen.cards.push({ title: label, text: card.innerText.replace(/\s+/g, ' ').slice(0, 300), choices: buttons.map(b => b.textContent.trim()), picked: pick.textContent.trim() });
      await frame('live-c11-card-' + seen.cards.length);
      answered.add(card);
      pick.click();
      const confirm = await walkWait(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === pick.textContent.trim()), 'no confirm', 10).catch(() => null);
      confirm?.click();
    }
    if (seen.queuedWhileRunning && i % 8 === 0) await frame('live-c13-queued');
    const settled = t.tasks.length && t.tasks.every(task => ['complete', 'ready_for_review', 'stopped'].includes(task.state));
    const deadlineDone = !deadline || seen.overdue.length || Date.parse(deadline.due) + minutes(3) < Date.now();
    if (settled && seen.replies.size && deadlineDone && (!unassigned || seen.reassigned)) break;
    // Stop is proved on a lane that is still running: once the deadline is observed, stop while work is live.
    if (deadlineDone && seen.cards.length && t.lanes.some(l => l.state === 'running')) { seen.stopWhileRunning = true; break; }
    await new Promise(r => setTimeout(r, 5000));
  }
  await frame('live-board-after-run');
  const inbox = (last.inbox ?? []).map(x => x.title + ' -> ' + x.status + (x.answer ? ' (' + (x.choices?.find(c => c.id === x.answer)?.label ?? x.answer) + ')' : ''));
  trace(`C13 live: one running while another queued: ${seen.queuedWhileRunning}; budget moved: ${seen.budgetMoved} (${start} -> ${last.budget?.used}); lane states seen: ${[...seen.states].join(', ')}`);
  trace(`C11 live: ${seen.cards.length} request cards answered: ${JSON.stringify(seen.cards)}; engine inbox: ${inbox.join(' | ') || 'empty'}`);
  trace(`C12 live: replies in the channel after the message: ${[...seen.replies].join(' | ') || 'none'}`);
  trace(`C14 live: ${unassigned ? 'reassigned: ' + JSON.stringify(seen.reassigned) : 'not exercised'}`);
  trace(`C15 live: ${deadline ? 'after the deadline the channel shows: ' + (seen.overdue.join(' | ') || 'nothing') : 'no lane held a running task to set a deadline on'}`);
  trace(`Tasks at the end: ${last.tasks.map(t => t.title + ' ' + t.state).join('; ')}`);

  // Stop every lane so nothing keeps spending.
  const lanesBrief = x => x.lanes.map(l => ({ name: l.name, state: l.state, taskId: l.taskId ?? null, stopRequested: l.stopRequested ?? null, status: (l.status ?? '').slice(0, 120) }));
  const beforeStop = await now();
  trace('Before Stop: team ' + beforeStop.state + ' ' + JSON.stringify(lanesBrief(beforeStop)) + (seen.stopWhileRunning ? '' : '; NOTE: no lane was running at Stop'));
  await walkClick('Stop');
  (await walkWait(() => [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(b => b.textContent.includes('Stop every lane')), 'No Stop every lane')).click();
  (await walkWait(() => [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find(b => b.textContent.trim() === 'Stop every lane'), 'No stop confirmation')).click();
  const stopAt = new Date().toISOString();
  await walkWait(async () => (await now()).lanes.every(l => ['stopped', 'pausing'].includes(l.state)), 'Stop every lane did not stop the live team', minutes(2)).catch(async (failure) => {
    const x = await now();
    await frame('live-stop-failed');
    trace('Stop failed. Team ' + x.state + ' ' + JSON.stringify(lanesBrief(x)) + ' status line: ' + (document.querySelector('[role="status"]')?.textContent || 'none')
      + ' channel since Stop: ' + x.channel.filter(m => m.at >= stopAt).map(m => m.from + ': ' + m.text.slice(0, 120)).join(' | '));
    throw failure;
  });
  // Stopped lanes must stay stopped: watch a further minute.
  const settledStop = await now();
  await new Promise(r => setTimeout(r, minutes(1)));
  const after = await now();
  trace('Live team stopped: ' + settledStop.state + ' ' + JSON.stringify(lanesBrief(settledStop)) + '; one minute later: ' + after.state + ' ' + JSON.stringify(lanesBrief(after)));
  if (!after.lanes.every(l => ['stopped', 'pausing'].includes(l.state))) throw Error('A stopped lane came back: ' + JSON.stringify(lanesBrief(after)));
  window.ipc.postMessage('PASS');
}

// The parked walk (TILLER_VERIFY_TEAMS_PARKED, Manager 7 Dec): the Manager runs for real in the bundled Pi against the
// fixture model of workspace_delivery.rs (common/fixture_pi.rs), which answers the planning request without a plan, so the
// engine parks it (planningStopped, 699bb00). The walk frames the banner, clicks Request a new plan with the real pointer,
// frames the banner gone while the new plan is being made, and frames a Manager reply row with the time Pi wrote it.
async function teamsParked(project, teams) {
  const board = await walkWait(() => { const b = walkButton('Board: manager and lanes'); return b && !b.disabled && b; }, 'Calm did not read the engine for the project');
  const spec = structuredClone((await teams()).templates.find(t => t.id === 'review').spec);
  spec.limits.dailyTokens = 1000000;
  spec.lanes = spec.lanes.slice(0, 1);
  Object.assign(spec.lanes[0], { dailyTokens: 200000, model: { provider: 'openai-codex', id: 'fixture-chat' }, mode: 'allow_edits', environment: 'project' });
  spec.managerModel = { provider: 'openai-codex', id: 'fixture-chat' };
  spec.source = { kind: 'goal', text: 'Build a hello world page' };
  spec.jobs = ['idle'];
  const reply = await fetch(`/api/v1/projects/${project}/teams/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'parked-walk', teamId: null, revision: null, command: { kind: 'create', spec } }) });
  if (!reply.ok) throw Error('Creating the parked team returned ' + reply.status + ': ' + await reply.text());
  const { teamId } = await reply.json();
  const now = async () => (await teams()).teams.find(t => t.id === teamId);
  const brief = t => JSON.stringify({ state: t.state, planningStopped: t.planningStopped, plan: !!t.plan, manager: t.manager && { status: t.manager.status, wakePending: t.manager.wakePending },
    channel: (t.channel ?? []).slice(-4).map(l => [l.from, l.to, l.at, l.text.slice(0, 80)]) });
  board.click();
  const parked = await walkWait(async () => { const t = await now(); return t.planningStopped === true && t.manager?.status === 'stopped' && t; },
    'The Manager did not park the plan within 90 seconds', 900).catch(async e => { throw Error(e.message + '. Engine: ' + brief(await now())); });
  const stoppedBanner = () => document.querySelector('[role="alert"][aria-label="Planning stopped"]');
  let banner = await walkWait(stoppedBanner, 'The board showed no Planning stopped banner for the parked team');
  if (!/The Manager stopped before proposing a plan/.test(banner.textContent)) throw Error('The banner reads: ' + banner.textContent);
  // The banner is one line above the letters; the letters keep the channel's free height (it once took the 1fr row).
  const bannerHeight = Math.round(banner.getBoundingClientRect().height);
  const letters = Math.round(document.querySelector('section[aria-label="Team channel"] .c-msgs').getBoundingClientRect().height);
  trace(`Parked banner ${bannerHeight} px high; the letters below it ${letters} px`);
  if (bannerHeight > 64) throw Error('The Planning stopped banner is ' + bannerHeight + ' px high, taking the letters\' room (' + letters + ' px)');
  // MGR 7 Dec: the Manager column says what the banner says while the plan is parked.
  const chip = () => document.querySelector('section[aria-label="Manager"] .c-lmeta-r')?.textContent.trim() ?? '';
  if (!chip().includes('stopped · no plan')) throw Error('The Manager column reads "' + chip() + '" while the banner says the Manager stopped');
  trace(`Parked Manager column: "${chip()}"`);
  await frame('parked-banner');
  trace(`Parked: the engine reports planningStopped ${parked.planningStopped}, Manager ${parked.manager.status}; the banner reads "${banner.textContent.trim()}"`);

  for (const [width, height] of [[1360, 860], [900, 860], [1920, 1080]]) {
    window.ipc.postMessage(`RESIZE ${width} ${height}`);
    await walkWait(() => innerWidth === width && innerHeight === height, `The Manager window did not resize to ${width}×${height}`);
    await walkClick('1 need you');
    const needs = await walkWait(() => sheet('Needs you'), 'Needs you did not open');
    const item = await walkWait(() => [...needs.querySelectorAll('button')].find(b => b.textContent.includes('Manager stopped without a plan')), 'Needs you omitted the stopped Manager');
    await frame(`parked-needs-${width}`);
    item.click();
    banner = await walkWait(stoppedBanner, 'Opening the stopped Manager did not return to its Board banner');
    await walkClick('Open Manager conversation', banner);
    await walkWait(() => [...document.querySelectorAll('section[aria-label="Pi session"] .c-meta')].some(node => !node.closest('[hidden]') && node.textContent.includes('Stopped before proposing a plan')), 'The Manager conversation did not explain why planning stopped');
    await frame(`parked-manager-${width}`);
    board.click();
    banner = await walkWait(stoppedBanner, 'The stopped banner disappeared after opening the Manager conversation');
  }
  window.ipc.postMessage('RESIZE 1360 860');
  await walkWait(() => innerWidth === 1360 && innerHeight === 860, 'The Manager window did not return to 1360×860');

  // Elroy's path (8 Dec): on the parked team he sent "Hello" to the Manager without pressing Request a new plan, and nothing
  // came back. A message to a Manager goes straight to its Pi session, so a reply row must start within a few seconds.
  const hello = await walkWait(() => document.querySelector('textarea[aria-label="Message the team"]'), 'No channel composer on the parked team');
  const helloSent = Date.now();
  walkSet(hello, 'Hello');
  hello.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const helloRow = await walkWait(() => [...document.querySelectorAll('li.c-msg')].find(li => li.textContent.includes('Manager fixture reply: noted.')),
    'The parked Manager did not answer "Hello" within 15 seconds (no retry pressed)', 150).catch(async e => {
      await frame('parked-hello-no-reply');
      throw Error(e.message + '. Engine: ' + brief(await now()));
    });
  helloRow.scrollIntoView({ block: 'center' });
  await frame('parked-hello-reply');
  // The answer does not unpark the plan: the team stays parked until Request a new plan (MGR, 8 Dec).
  const afterHello = await now();
  if (afterHello.planningStopped !== true || !document.querySelector('[role="alert"][aria-label="Planning stopped"]'))
    throw Error('Answering "Hello" changed the parked state. Engine: ' + brief(afterHello));
  trace(`After the Hello reply the engine still reports planningStopped ${afterHello.planningStopped}; the Planning stopped banner is still shown`);
  trace(`Parked Manager answered "Hello" ${Math.round((Date.now() - helloSent) / 100) / 10} s after send, no retry: "${helloRow.textContent.trim().slice(0, 120)}"`);

  // retry_plan through the real pointer; the fixture holds the next planning answer until RELEASEPLAN, so the banner's
  // absence is framed while the new plan is being made, not after the fixture parks it again.
  const retry = [...banner.querySelectorAll('button')].find(b => b.textContent.trim() === 'Request a new plan');
  await realClick(retry, 'Request a new plan on the Planning stopped banner');
  const retried = await walkWait(async () => { const t = await now(); return t.planningStopped !== true && t; }, 'Request a new plan did not reach the engine')
    .catch(async e => { await frame('parked-retry-failed'); throw Error(e.message + '. Engine: ' + brief(await now()) + '; alert: ' + (document.querySelector('.c-chan-err')?.textContent ?? document.querySelector('[role="status"]')?.textContent ?? 'none')); });
  await walkWait(() => !document.querySelector('[aria-label="Planning stopped"]'), 'The banner stayed after Request a new plan');
  if (chip().includes('stopped · no plan')) throw Error('The Manager column still reads "' + chip() + '" after Request a new plan');
  trace(`After Request a new plan the Manager column reads "${chip()}"`);
  await frame('parked-banner-cleared');
  trace(`Request a new plan: the engine reports planningStopped ${retried.planningStopped}, plan generation ${retried.planGeneration}, Manager ${retried.manager?.status}; the banner is gone`);

  // A message to the Manager while the new plan is being made; once the fixture lets the plan through, the Manager answers
  // it, and the reply sits under the message with the time Pi wrote it.
  const box = await walkWait(() => document.querySelector('textarea[aria-label="Message the team"]'), 'No channel composer');
  walkSet(box, 'Status in one line, please.');
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await walkWait(async () => (await now()).channel.some(l => l.from === 'human' && l.text === 'Status in one line, please.'), 'The message did not reach the engine');
  window.ipc.postMessage('RELEASEPLAN');
  // The answer shows either as a reply under the message (the Manager's session entry, with the engine's `at`) or, when the
  // engine has already posted the same text as a Manager letter, as that letter (channel-thread.ts drops the repeat). Both
  // carry the time; the trace says which one this run showed.
  // The Hello reply above carries the same fixture words, so this must be a different row.
  const row = await walkWait(() => { const rows = [...document.querySelectorAll('li.c-msg')].filter(li => li.querySelector('time[datetime]') && li.textContent.includes('Manager fixture reply: noted.'));
    return rows.length >= 2 && rows.at(-1); },
    'No Manager reply row with a time within 90 seconds', 900).catch(async e => {
      const panel = document.querySelector('section[aria-label="Team channel"]') ?? document.body;
      await frame('parked-no-reply');
      throw Error(e.message + '. Engine: ' + brief(await now()) + '; the channel shows: ' + panel.textContent.slice(-300));
    });
  const time = row.querySelector('time[datetime]');
  row.scrollIntoView({ block: 'center' });
  await frame('parked-manager-reply-at');
  trace(`Manager reply row (${row.dataset.reply === 'true' ? 'a reply under the message, from the session entry' : 'a Manager letter in the channel'}): "${row.textContent.trim().slice(0, 140)}" with <time datetime="${time.getAttribute('datetime')}"> shown as "${time.textContent}"; engine: ${brief(await now())}`);
  const planned = await walkWait(async () => { const t = await now(); return t.plan?.proposedTasks?.[0]?.id && t; }, 'The fixture Manager did not propose its task', 900);
  const taskId = planned.plan.proposedTasks[0].id;
  window.ipc.postMessage('FIXTURETASK ' + taskId);
  const approve = await walkWait(() => walkButton('Approve plan'), 'The proposed plan has no approval button');
  await reveal(approve);
  await realClick(approve, 'Approve the fixture Manager plan');
  const finished = await walkWait(async () => { const t = await now(); return t.tasks?.find(task => task.id === taskId && task.state === 'ready_for_review') && t; }, 'The lane did not finish the approved fixture task', 900)
    .catch(async e => { await frame('fixture-lane-failed'); const t=await now(); throw Error(e.message + ': ' + JSON.stringify({state:t.state,tasks:t.tasks,lanes:t.lanes,channel:t.channel?.slice(-5)})); });
  if (!finished.lanes[0].session?.id) throw Error('The fixture task finished without a lane session');
  await frame('fixture-manager-lane-complete');
  trace('Fixture Manager proposed a plan, the human approved it, and its real Pi lane finished the task for review');
  window.ipc.postMessage('PASS');
}

// PA's composer in its panel with Pi listing models (TILLER_VERIFY_PA, Elroy 8 Dec: "its message box is bigger than
// sidebar"): opened from the title bar as he did, then measured at 1360, at its narrowest and in the 900 drawer.
async function teamsPa() {
  await walkWait(() => document.querySelector('button[aria-label="PA: oversight of every team"]'), 'No PA button in the title bar');
  // The title bar settles once the engine's first read lands; wait for the board button as the other walks do.
  await walkWait(() => { const b = walkButton('Board: manager and lanes'); return b && !b.disabled && b; }, 'Calm did not read the engine for the project');
  await new Promise(r => setTimeout(r, 1000));
  await realClick(document.querySelector('button[aria-label="PA: oversight of every team"]'), 'PA in the title bar');
  const panel = await walkWait(() => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(a => a.querySelector('textarea[aria-label="Message PA"]')), 'PA did not open in the side panel', 200);
  await walkWait(() => panel.querySelector('select[aria-label="Model"], [aria-label="Model"]'), 'PA shows no model choice, so this walk would not measure it', 200)
    .catch(async e => {
      const models = await fetch('/api/settings/pi/models').then(async r => r.status + ' ' + (await r.text()).slice(0, 300));
      const pa = await (await fetch('/api/pa')).json();
      const chat = (await (await fetch('/api/state')).json()).chats.find(c => c.id === pa.chatId);
      throw Error(e.message + '. Composer: ' + panel.querySelector('form.c-pa-box')?.textContent + '; models: ' + models + '; PA chat model ' + JSON.stringify([chat?.model, chat?.model_id]));
    });
  // A long log row as people paste them, one unbroken path, sent through the composer so the measure covers the log too.
  const long = 'Check /home/elroy/Dev/pi-workbench-ui-hp/crates/desktop/tests/fixtures/a-very-long-folder-name-without-any-break/' + 'x'.repeat(120) + '.log';
  const box = panel.querySelector('textarea[aria-label="Message PA"]');
  await walkWait(() => !box.disabled && box, 'PA could not be messaged: ' + (panel.querySelector('#c-pa-why')?.textContent ?? ''), 200);
  inputValue(box, long);
  await new Promise(r => setTimeout(r, 100));
  await realClick(panel.querySelector('form.c-pa-box button[type="submit"]'), 'Send to PA');
  await walkWait(() => panel.querySelector('[role="log"][aria-label="PA conversation"]')?.textContent.includes(long.slice(0, 60)), 'The long message did not show in the PA conversation', 200);
  await paComposerFits();
  // A PA reply is spoken by PA, never the model or provider it ran on (Manager, 8 Dec: not "openai-codex").
  const paLog = [...document.querySelectorAll('aside[aria-label="Side panel"] [role="log"][aria-label="PA conversation"]')][0];
  const speakers = [...(paLog?.querySelectorAll('article > b') ?? [])].map(b => b.textContent);
  const odd = speakers.filter(s => !['You', 'PA', 'Tiller'].includes(s));
  if (!speakers.includes('PA') || odd.length) throw Error(`PA's conversation names its speakers ${JSON.stringify(speakers)}; a reply must read "PA"`);
  trace(`PA conversation speakers: ${speakers.length} rows, ${[...new Set(speakers)].join(', ')}${window.paCopyProject ? ' (a copy of Elroy\'s runtime, his PA history)' : ''}`);
  // PA mid-reply (Elroy, 8 Dec: he sent "yo" and the Thinking row wrapped): the fixture model holds a message with the
  // marker for 25 s (native.rs PA_THINK_MARK), and every size is measured while PA's working row is on screen.
  const pa = () => [...document.querySelectorAll('aside[aria-label="Side panel"]')].find(a => a.querySelector('textarea[aria-label="Message PA"]'));
  const yo = pa().querySelector('textarea[aria-label="Message PA"]');
  await walkWait(() => !yo.disabled && yo, 'PA could not be messaged for the thinking check', 200);
  inputValue(yo, 'yo (fixture: think for a while)');
  await new Promise(r => setTimeout(r, 100));
  await realClick(pa().querySelector('form.c-pa-box button[type="submit"]'), 'Send "yo" to PA');
  await walkWait(() => pa()?.querySelector('[role="status"][aria-label="Agent working"]'), 'PA showed no working row after "yo"', 200);
  trace(`PA working row: "${pa().querySelector('[role="status"][aria-label="Agent working"]').textContent.trim()}"`);
  await paComposerFits('thinking', panel => panel.querySelector('[role="status"][aria-label="Agent working"]') ? [] : ['PA finished before this size was measured, so its working row was not on screen']);
  // Every PA state, measured and framed at every size (Manager, 8 Dec: idle and thinking above; a tool step while its
  // command runs, a failed reply, a long reply and a code block here). The fixture model answers each marker its way.
  const idle = () => { const p = pa(); return p && !p.querySelector('[role="status"][aria-label="Agent working"], [role="log"] > ol.c-steps') && !p.querySelector('textarea[aria-label="Message PA"]').disabled && p; };
  const ask = async (text, why) => {
    await walkWait(idle, `PA did not settle before ${why}`, 600);
    const box = pa().querySelector('textarea[aria-label="Message PA"]');
    inputValue(box, text);
    await new Promise(r => setTimeout(r, 100));
    await realClick(pa().querySelector('form.c-pa-box button[type="submit"]'), `Send to PA: ${why}`);
  };
  const logText = () => pa()?.querySelector('[role="log"][aria-label="PA conversation"]')?.textContent ?? '';
  await ask('Which lane is reading the status report? (fixture: run a tool)', 'tool step');
  // PA's turn runs without a live Pi session today, so the engine reports no live steps for PA's chat (its /live is empty
  // through the whole turn, 8 Dec): recorded as a gap, not measured, until the engine streams PA's steps.
  const stepShown = await walkWait(() => [...(pa()?.querySelectorAll('[role="log"] > ol.c-steps > li') ?? [])].find(li => !li.querySelector('.c-step-think')), 'no live step', 60).catch(() => null);
  const liveTool = stepShown ? stepShown.textContent.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  if (stepShown) trace(`PA live tool step on screen during the turn: "${liveTool}" (${stepShown.querySelector('[aria-label]')?.getAttribute('aria-label') ?? stepShown.className})`);
  if (stepShown) await paComposerFits('tool-step', panel => panel.querySelector('[role="log"] > ol.c-steps') ? [] : ['the tool step finished before this size was measured']);
  else {
    const id = (await (await fetch('/api/pa')).json()).chatId;
    const live = await (await fetch(`/api/chats/${encodeURIComponent(id)}/live`)).json();
    const kinds = (live.steps ?? []).map(st => `${st.kind}${st.tool ? ' ' + st.tool : ''}${st.status ? ' (' + st.status + ')' : ''}`).join(', ') || 'none';
    trace(`GAP PA shows no live tool step: the engine's live report for PA's chat has steps [${kinds}], steering ${live.steering}, activity ${JSON.stringify(live.activity)}; on screen: ${[...(pa()?.querySelectorAll('[role="log"] > ol.c-steps > li') ?? [])].map(li => li.textContent.trim().slice(0, 60)).join(' | ') || 'no step rows'}`);
    await paComposerFits('tool-step-no-live');
  }
  // The steps stay with the reply once the turn ends (Elroy, 8 Dec: live while working, kept after): read from the
  // engine's saved chat, with each tool's status and the start of its output.
  await walkWait(idle, 'PA did not settle after the tool turn', 600);
  {
    const id = (await (await fetch('/api/pa')).json()).chatId;
    const chat = (await (await fetch('/api/state')).json()).chats.find(c => c.id === id);
    const saved = [...(chat?.messages ?? [])].reverse().find(m => Array.isArray(m.steps) && m.steps.length)?.steps ?? [];
    trace(`PA saved steps after the tool turn: ${saved.map(st => `${st.kind}${st.tool ? ' ' + st.tool : ''} (${st.status}${st.output ? ': ' + String(st.output).replace(/\s+/g, ' ').slice(0, 160) : ''})`).join('; ') || 'none'}`);
    if (stepShown && !saved.some(st => st.kind === 'tool')) throw Error('PA showed its tool step live but did not keep it with the reply');
    // With the engine's service socket up (TILLER_PA_SERVICE), PA's own tool must answer: ok live and ok once saved.
    if (window.paService) {
      const tool = saved.find(st => st.kind === 'tool' && st.tool === 'pa_status');
      if (!stepShown || !tool || tool.status !== 'ok') throw Error(`PA's pa_status did not run cleanly with the service socket up: live ${stepShown ? 'shown' : 'not shown'}, saved ${tool ? tool.status + ' ' + String(tool.output ?? '').slice(0, 160) : 'missing'}`);
      trace(`PA pa_status ran with the engine's service socket: live "${liveTool}", saved ok`);
    }
  }
  const before = logText().length;
  await ask('Summarise the teams (fixture: fail this reply)', 'failed reply');
  await walkWait(() => idle() && logText().length > before + 10 && idle(), 'PA did not settle after the failed reply', 1200);
  trace(`PA after the failed reply: "${logText().slice(-160)}"; alert: "${pa().parentElement?.querySelector('[role="alert"]')?.textContent ?? ''}"`);
  await paComposerFits('error');
  await ask('Where does every team stand? (fixture: a long reply)', 'long reply');
  await walkWait(() => logText().includes('Here is where every team stands') && idle(), 'The long reply did not show, or PA did not settle after it', 600);
  await paComposerFits('long-reply');
  await ask('How do I see the lane branches? (fixture: a code block)', 'code block');
  await walkWait(() => logText().includes('Each line is one lane') && idle(), 'The code block reply did not show, or PA did not settle after it', 600);
  // The command shows as a code block, never with its ``` marks (8 Dec sweep).
  const code = [...pa().querySelectorAll('[role="log"] article pre code')].find(c => c.textContent.includes('git for-each-ref'));
  if (!code || logText().includes('```')) throw Error(`PA shows the command ${code ? 'as a code block but also the fence marks' : 'without a code block'}: "${logText().slice(-200)}"`);
  trace(`PA code block: <pre><code> ${code.getBoundingClientRect().width.toFixed(0)} px wide, no fence marks`);
  await paComposerFits('code-block');
  // A reply measured while it is being written (Elroy, 9 Dec: see the reply as it is written; Manager: PA at 254 px while
  // it streams). The fixture model sends PA_LONG_REPLY a word every 250 ms (native.rs streamed_reply), so the text on
  // screen grows inside PA's working row; every size is measured with part of it there and the rest still to come.
  await ask('Where does every team stand? (fixture: stream the reply)', 'streaming reply');
  const growing = () => pa()?.querySelector('[role="status"][aria-label="Agent working"] .c-working-text')?.textContent ?? '';
  await walkWait(() => growing().includes('Here is where every team stands'), 'The reply did not start to show while it was written', 300);
  const firstSeen = growing().length;
  await new Promise(r => setTimeout(r, 1200));
  if (growing().length <= firstSeen) throw Error(`PA's streaming reply did not grow on screen (${firstSeen} characters, then ${growing().length})`);
  trace(`PA streaming reply on screen: ${firstSeen} then ${growing().length} characters of ${'Here is where every team stands'.length}+, still being written`);
  await paComposerFits('streaming', panel => {
    const text = panel.querySelector('[role="status"][aria-label="Agent working"] .c-working-text')?.textContent ?? '';
    return text && !text.includes('the same model has now failed to plan twice') ? [] : ['the reply was not mid-stream when this size was measured'];
  });
  await walkWait(() => logText().includes('failed to plan twice') && idle(), 'The streamed reply did not settle as one message', 600);
  {
    const text = logText();
    const count = text.split('Here is where every team stands').length - 1;
    // Once from the long reply above, once from this one: the streamed text is kept once, never doubled by the saved reply.
    if (count !== 2) throw Error(`After the streamed reply settled, its opening appears ${count} times in PA's conversation, not 2`);
    trace('PA streamed reply settled as one message: its opening appears twice in the log, once for the long reply above and once for it');
  }
  trace('PA walk passed');
  window.ipc.postMessage('PASS');
}

// The agent's work shown live (Manager, 8 Dec): a chat turn runs for real against the fixture model of native.rs, which
// thinks and then makes a slow Bash call. The walk reads the steps on screen while the call runs (steps-live), then the
// folded line above the reply once the turn ends (steps-folded), and opens it (steps-folded-open). Every check is read
// from the window and set beside the engine's own /live report and saved chat.
async function teamsSteps(project) {
  // A project task, as New task starts one (teams-client startRun): a chat without a folder has no Bash tool.
  const prompt = 'Check the three readme links.';
  const started = await fetch(`/api/projects/${encodeURIComponent(project)}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: prompt, model: 'GPT', permission: 'allow_all' }) });
  if (!started.ok) throw Error('Starting the steps task returned ' + started.status + ': ' + await started.text());
  const { chatId } = await started.json();
  const live = async () => (await fetch(`/api/chats/${encodeURIComponent(chatId)}/live`)).json();
  // The saved turn as Pi's session holds it (native_sessions.rs): the reply entry carries the turn's steps.
  const saved = async () => { const s = await (await fetch(`/api/v1/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(chatId)}`)).json();
    return { messages: (s.entries ?? []).filter(e => e.role === 'assistant' && e.text) }; };
  const brief = steps => JSON.stringify((steps ?? []).map(s => [s.kind, s.tool, (s.summary ?? s.text ?? '').slice(0, 60), s.status, s.startedAt, s.endedAt]));
  const nav = await walkWait(() => document.querySelector('nav[aria-label="Tasks"]'), 'No Tasks navigation');
  (await walkWait(() => [...nav.querySelectorAll('button')].find(b => b.textContent.includes(prompt)), 'The steps chat is not in the task list')).click();
  const feed = await walkWait(() => document.querySelector('[role="log"][aria-label="Conversation"]'), 'The steps chat did not open');

  // Live: the thinking, then the Bash call running with its spinner, above where the reply will come.
  const running = await walkWait(() => {
    const list = feed.querySelector('ol[aria-label="Agent steps"]');
    const row = list && [...list.querySelectorAll('li')].find(li => li.querySelector('b')?.textContent === 'Run' && li.querySelector('[aria-label="running"]'));
    return row && list.querySelector('.c-step-think')?.textContent.includes('Fixture thinking') && { list, row };
  }, 'No live steps (thinking, then Run running) within 30 seconds', 300).catch(async e => { const last = (await saved())?.messages?.at(-1);
    throw Error(e.message + '. /live: ' + brief((await live()).steps) + '; saved: ' + JSON.stringify(last?.steps?.map(s => [s.tool, s.status, s.output, s.startedAt, s.endedAt])) + '; feed: ' + feed.textContent.slice(-300)); });
  const engine = await live();
  if (!engine.steps?.some(s => s.kind === 'tool' && s.tool === 'bash' && s.status === 'running')) throw Error('The window shows a running Run row but /live reports ' + brief(engine.steps));
  trace(`Steps live: the window shows "${running.list.textContent.slice(0, 200)}"; /live reports ${brief(engine.steps)}`);
  await frame('steps-live');
  running.row.querySelector('button')?.click();
  const partial = await walkWait(() => running.row.querySelector('pre')?.textContent, 'no partial output', 30).catch(() => null);
  trace(`Steps live, Run row opened: output so far ${JSON.stringify(partial)}`);

  // Folded: one line above the reply once the turn ends; the reply appears once.
  const reply = 'Fixture reply: all 3 links answer.';
  const fold = await walkWait(() => {
    const sum = feed.querySelector('.c-steps-sum');
    return sum && /^Thought for \d+ s · 1 tool$/.test(sum.textContent.trim()) && sum;
  }, 'The finished turn shows no folded steps line within 40 seconds', 400).catch(async e => { throw Error(e.message + '. Saved: ' + brief((await saved())?.messages?.at(-1)?.steps) + '; feed: ' + feed.textContent.slice(-300)); });
  // A New task is a Build run, whose closing message puts its verdict ahead of Pi's reply; the reply must still show once.
  const replies = [...feed.querySelectorAll('.c-say p')].filter(p => p.textContent.includes(reply));
  if (replies.length !== 1) throw Error('The reply shows ' + replies.length + ' times');
  if (!(fold.compareDocumentPosition(replies[0]) & Node.DOCUMENT_POSITION_FOLLOWING)) throw Error('The folded line is not above the reply');
  if (feed.querySelector('ol[aria-label="Agent steps"]')) throw Error('The steps are still open after the turn ended');
  const message = (await saved()).messages.find(m => m.text === reply);
  trace(`Steps folded: "${fold.textContent.trim()}" above the reply, shown once; saved message steps ${brief(message?.steps)}`);
  await frame('steps-folded');
  fold.click();
  const open = await walkWait(() => feed.querySelector('ol[aria-label="Agent steps"]'), 'The folded line did not open the steps');
  const done = [...open.querySelectorAll('li')].find(li => li.querySelector('b')?.textContent === 'Run' && li.querySelector('[aria-label="done"]'));
  if (!done) throw Error('The opened steps show no finished Run row: ' + open.textContent);
  done.querySelector('button')?.click();
  const output = await walkWait(() => done.querySelector('pre')?.textContent, 'The finished Run row did not open to its output');
  if (!output.includes('all 3 links answer')) throw Error('The Run output reads ' + JSON.stringify(output));
  trace(`Steps opened: ${open.querySelectorAll('li').length} steps; Run output ${JSON.stringify(output)}`);
  await frame('steps-folded-open');
  trace('Steps walk passed');
  window.ipc.postMessage('PASS');
}

