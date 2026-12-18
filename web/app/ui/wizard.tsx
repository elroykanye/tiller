// New team and Team settings (prototype.html: newTeam, saveTeam, authTable, deleteTeam). The sheet collects a TeamSpec and
// submits `create`; in settings it submits only what changed (configure, remove_lane, add_lane, edit_lane). Templates
// come from the engine snapshot, its own starters marked built in; Start empty is offered once, so nothing here is sample data.
import { useEffect, useRef, useState } from 'react';
import type { Authority, Command, Job, LaneSpec, Model, ModelChoice, Rules, Source, Team, TeamSpec, Template, TemplateSpec } from '../../lib/teams-api';
import { Icon } from './team-icons';
import { ConfirmSheet } from './team-overlays';
import { AUTH, AUTH_DEFAULT, ENVS, JOBS, MODES, WHO, modelLabel, openInbox, setAuth, type Dispatch } from './team-model';
import { providerName } from './run-model';
import { Button, Select, type ComboboxItem, type ComboboxParsedItem, type OptionsFilter } from '@mantine/core';

export interface TeamWizardProps {
  mode: 'create' | 'edit';
  /** The team being edited (mode "edit"). */
  team?: Team;
  /** snapshot.templates. */
  templates: Template[];
  /** The exact models the user can pick (from the provider settings). */
  models: Model[];
  /** Pi's display names; a provider's is under "provider/" (run-model.tsx namesOf). */
  modelNames?: Record<string, string>;
  modelsProblem?: string | null;
  /** Submits each command; in edit mode the caller sends them in order against the team's latest revision. */
  dispatch: Dispatch;
  onClose: () => void;
  /** Time zone for a new team's budget day; defaults to this computer's zone. */
  timeZone?: string;
}

type SourceKind = Source['kind'];
interface WLane extends LaneSpec { id?: string }
interface WState {
  step: number; tpl: string | null; name: string; managerModel: Model | null;
  source: SourceKind; query: string; goal: string; picked: string[];
  jobs: Job[]; rules: Rules; lanes: WLane[];
  slots?: number; dailyTokens: number; exhaustion: 'pause' | 'smaller'; smallerModels: Record<string, Model>; timezone: string;
}

const STEPS = ['Start from', 'Manager', 'Lanes', 'Who decides', 'Limits'];
const BUDGETS = [500_000, 1_000_000, 2_000_000, 5_000_000];
const mkey = (m: ModelChoice) => ('strategy' in m ? 'opposite' : `${m.provider}/${m.id}`);
/** The engine leaves a starter's model id blank when it cannot name one; a blank is never a choice. */
const blank = (m: ModelChoice) => 'provider' in m && !m.id;
const tokens = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1000}k`);
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a == null || b == null) return (a ?? null) === (b ?? null);
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};
const LANE_FIELDS: (keyof LaneSpec)[] = ['name', 'model', 'scope', 'environment', 'dockerImage', 'mode', 'dailyTokens', 'deadline', 'showStatus'];
const laneSpec = (l: WLane): LaneSpec => ({
  name: l.name.trim(), model: l.model, scope: l.scope, environment: l.environment, dockerImage: l.dockerImage ?? null,
  mode: l.mode, dailyTokens: l.dailyTokens, deadline: l.deadline, showStatus: l.showStatus,
});

function fromSpec(spec: TemplateSpec): Partial<WState> {
  return {
    name: spec.name, managerModel: spec.managerModel, source: spec.source.kind,
    query: spec.source.kind === 'jira' ? spec.source.query : '', goal: spec.source.kind === 'goal' ? spec.source.text : '',
    picked: spec.source.kind === 'picked' ? spec.source.taskIds : [], jobs: [...spec.jobs], rules: { ...spec.rules },
    lanes: spec.lanes.map((l) => ({ ...l, dockerImage: l.dockerImage ?? null, dailyTokens: l.dailyTokens ?? 0 })), slots: spec.limits.slots, dailyTokens: spec.limits.dailyTokens ?? 0,
    exhaustion: spec.limits.exhaustion, smallerModels: { ...spec.limits.smallerModels }, timezone: spec.limits.timezone,
  };
}

function initial(p: TeamWizardProps): WState {
  const base: WState = {
    step: 0, tpl: null, name: 'New team', managerModel: p.models[0] ?? null, source: 'jira',
    query: 'sprint in openSprints() AND assignee = currentUser()', goal: '', picked: [], jobs: ['hourly', 'idle', 'handover'],
    // No budget until you choose one (MGR 7 Dec: a budget nobody set is an invented number); 0 means not chosen.
    rules: { ...AUTH_DEFAULT }, lanes: [], dailyTokens: 0, exhaustion: 'pause', smallerModels: {},
    timezone: p.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  if (p.mode === 'edit' && p.team) {
    const t = p.team;
    return { ...base, ...fromSpec({ ...t, lanes: [] }), step: 1, lanes: t.lanes.map((l) => ({ ...laneSpec({ ...l }), id: l.id })) };
  }
  return base;
}

export function TeamWizard(props: TeamWizardProps) {
  const { mode, team, templates, models, modelNames, modelsProblem, dispatch, onClose } = props;
  const edit = mode === 'edit' && !!team;
  const [w, setW] = useState<WState>(() => initial(props));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Lanes this sheet already added, so a retry after a later refusal does not add them again.
  const added = useRef(new Set<string>());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const up = (patch: Partial<WState>) => setW((x) => ({ ...x, ...patch }));
  // The models load after the sheet can open: until one is chosen, the manager takes the first that arrives.
  const firstModel = props.models[0];
  useEffect(() => { if (firstModel) setW((x) => (x.managerModel && !blank(x.managerModel) ? x : { ...x, managerModel: firstModel })); }, [firstModel, w.managerModel]);
  const upLane = (n: number, patch: Partial<WLane>) => setW((x) => ({ ...x, lanes: x.lanes.map((l, i) => (i === n ? { ...l, ...patch } : l)) }));
  const go = (step: number) => { setError(null); up({ step }); };
  const ask = Object.values(w.rules).filter((v) => v === 'ask').length;
  const providersInUse = [...new Set([...w.lanes, { model: w.managerModel ?? { strategy: 'opposite_vendor' as const } }]
    .flatMap((l) => ('provider' in l.model ? [l.model.provider] : [])))];

  const source = (): Source => w.source === 'jira' ? { kind: 'jira', query: w.query }
    : w.source === 'goal' ? { kind: 'goal', text: w.goal }
    : w.source === 'conversation' ? { kind: 'conversation' } : { kind: 'picked', taskIds: w.picked };
  const limits = () => ({
    // Every lane runs at once (spec: no slot limits); an existing team keeps its stored value so a save changes nothing else.
    ...(edit && w.slots !== undefined ? { slots: w.slots } : {}), dailyTokens: w.dailyTokens, exhaustion: w.exhaustion,
    smallerModels: w.exhaustion === 'smaller' ? Object.fromEntries(providersInUse.map((p) => [p, w.smallerModels[p]])) : (edit ? w.smallerModels : {}),
    timezone: w.timezone,
  });

  /** Sends the commands in order and closes only once the engine took them all; a refusal stays here, with its reason. */
  const submit = async (commands: Command[]) => {
    setError(null); setBusy(true);
    try {
      for (const c of commands) {
        await dispatch(c);
        if (c.kind === 'add_lane') added.current.add(c.spec.name);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  };

  // The budget is asked for on the page you are on when it has the picker: the first page of a starter without one, or Limits.
  // Pure, so the sheet can tell when the problem it showed has been fixed (below).
  const problem = (budgetStep = 4): { text: string; step: number } | null => {
    if (!w.managerModel || blank(w.managerModel)) return { text: modelsProblem ?? 'Pick a manager model. No models are available until a provider is signed in.', step: 1 };
    const names = w.lanes.map((l) => l.name.trim());
    const low = names.map((n) => n.toLowerCase());
    const dup = names.find((n, i) => !n || low.indexOf(n.toLowerCase()) !== i || n.toLowerCase() === 'manager');
    if (dup !== undefined) return { text: dup ? `Lane names must be unique: “${dup}” is used twice, or is reserved.` : 'Lane names must be unique: one lane has no name.', step: 2 };
    const unnamed = w.lanes.filter((l) => blank(l.model)).map((l) => l.name);
    if (unnamed.length) return { text: `Pick a model for ${unnamed.join(', ')}.`, step: 2 };
    if (!w.dailyTokens) return { text: 'Choose a daily token budget for the team.', step: budgetStep };
    if (w.exhaustion === 'smaller') {
      const missing = providersInUse.filter((p) => !w.smallerModels[p]);
      if (missing.length) return { text: `Pick the smaller model for ${missing.join(', ')}.`, step: 4 };
    }
    return null;
  };
  const checked = useRef<string | null>(null);
  const check = (budgetStep = 4): boolean => {
    const found = problem(budgetStep);
    if (!found) return true;
    checked.current = found.text; setError(found.text); up({ step: found.step }); return false;
  };
  // A form problem goes as soon as it is fixed: "Pick a model for Build." stayed red after Build had one (on-screen check, 18 Dec).
  const current = problem()?.text ?? null;
  useEffect(() => {
    if (checked.current !== null && error === checked.current && current !== error) { checked.current = null; setError(null); }
  }, [current, error]);

  const spec = (): TeamSpec => ({
    name: w.name.trim() || 'New team', managerModel: w.managerModel!, source: source(), jobs: w.jobs, rules: w.rules,
    // A lane with no limit of its own gets the team's, as the engine does (inherit_lane_budgets).
    limits: limits(), lanes: w.lanes.map((l) => ({ ...laneSpec(l), dailyTokens: l.dailyTokens || w.dailyTokens })),
  });

  const start = (next: TeamSpec) => {
    const selected = [next.managerModel, ...next.lanes.map((lane) => lane.model)];
    if (modelsProblem && selected.some((model) => 'provider' in model && !models.some((available) => available.provider === model.provider))) {
      setError(modelsProblem);
      return;
    }
    void submit([{ kind: 'create', spec: next }]);
  };

  const picked = templates.find((t) => t.id === w.tpl && t.spec.lanes.length > 0) ?? null;

  // A complete saved template is sent exactly as saved; a starter without a budget takes the one picked beside it.
  const complete = (t: TemplateSpec): t is TeamSpec => !!t.limits.dailyTokens && t.lanes.every((l) => !!l.dailyTokens)
    && ![t.managerModel, ...t.lanes.map((l) => l.model)].some(blank);
  const startNow = () => {
    if (!picked) return;
    if (complete(picked.spec)) start(picked.spec);
    else if (check(0)) start(spec());
  };

  const create = () => {
    if (check()) start(spec());
  };

  const save = () => {
    if (!team || !check()) return;
    const lanes = w.lanes.map((l) => (l.id || !added.current.has(l.name.trim()) ? l
      : { ...l, id: team.lanes.find((x) => x.name === l.name.trim())?.id }));
    const gone = team.lanes.filter((l) => !lanes.some((x) => x.id === l.id));
    const blocked = gone.filter((l) => l.taskId || l.mailSlot || openInbox(team).some((i) => i.laneId === l.id)
      || team.tasks.some((t) => t.laneId === l.id && t.state === 'running'));
    if (blocked.length) {
      setError(`Stop those lanes first: ${blocked.map((l) => l.name).join(', ')} still ${blocked.length === 1 ? 'has' : 'have'} a running task or an open question. Finish, move or answer it, then remove the lane.`);
      up({ step: 2 }); return;
    }
    const out: Command[] = [];
    const next = { name: w.name.trim() || team.name, managerModel: w.managerModel!, source: source(), jobs: w.jobs, rules: w.rules, limits: limits() };
    const changes = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, (team as unknown as Record<string, unknown>)[k])));
    if (Object.keys(changes).length) out.push({ kind: 'configure', changes });
    for (const l of gone) out.push({ kind: 'remove_lane', laneId: l.id });
    for (const l of lanes.filter((x) => !x.id)) out.push({ kind: 'add_lane', spec: laneSpec(l) });
    for (const l of lanes.filter((x) => x.id)) {
      const old = team.lanes.find((x) => x.id === l.id)!;
      const now = laneSpec(l);
      const diff = Object.fromEntries(LANE_FIELDS.filter((f) => !same(now[f], old[f])).map((f) => [f, now[f]])) as Partial<LaneSpec>;
      if (Object.keys(diff).length) out.push({ kind: 'edit_lane', laneId: l.id!, changes: diff });
    }
    void submit(out);
  };

  const addLane = () => setW((x) => {
    let n = 1;
    while (x.lanes.some((l) => l.name === `Lane ${n}`)) n++;
    const last = x.lanes[x.lanes.length - 1];
    const model: ModelChoice = last?.model ?? models[0] ?? x.managerModel ?? { strategy: 'opposite_vendor' };
    return { ...x, lanes: [...x.lanes, { name: `Lane ${n}`, model, scope: '', environment: 'worktree', dockerImage: null, mode: 'ask_edits',
      dailyTokens: last?.dailyTokens ?? 400_000, deadline: null, showStatus: false }] };
  });

  const modelSelect = (value: ModelChoice, onChange: (m: ModelChoice) => void, label: string, opposite: boolean) => {
    const opts = [...models];
    if ('provider' in value && !blank(value) && !opts.some((m) => mkey(m) === mkey(value))) opts.unshift(value);
    return (
      <WzPick label={label} value={blank(value) ? null : mkey(value)} placeholder="Pick a model"
        data={[...(opposite ? [{ value: 'opposite', label: 'Opposite vendor' }] : []), ...[...new Set(opts.map((m) => m.provider))].map((p) => (
          { group: providerName(p, modelNames), items: opts.filter((m) => m.provider === p).map((m) => ({ value: mkey(m), label: modelLabel(m) })) }))]}
        onPick={(v) => onChange(v === 'opposite' ? { strategy: 'opposite_vendor' } : opts.find((m) => mkey(m) === v)!)} />
    );
  };

  const authTable = () => (
    <>
      {/* Laid out as a grid (look-team.css), so the roles keep the table semantics the display change would drop. */}
      <table className="c-au" role="table" aria-label="Who decides"><tbody role="rowgroup">
        {AUTH.map((r) => (
          <tr key={r.k} role="row">
            <td role="cell"><span>{r.label}</span>{r.detail && <small>{r.detail}</small>}</td>
            <td role="cell">
              <div className="c-seg" role="radiogroup" aria-label={r.label}>
                {(['manager', 'ask', 'never'] as Authority[]).map((v) => (
                  <button key={v} type="button" role="radio" className="c-seg-opt" data-auth={v} aria-checked={w.rules[r.k] === v}
                    disabled={r.lock?.includes(v)} data-tip={r.lock?.includes(v) ? (v === 'manager' ? 'Tiller never lets an agent approve this' : 'Fixed for every agent') : undefined}
                    onClick={() => { const next = setAuth(w.rules, r.k, v); if (next) up({ rules: next }); }}>{WHO[v]}</button>
                ))}
              </div>
            </td>
          </tr>
        ))}
      </tbody></table>
      <div className="c-enf"><b>Enforced by Tiller, not by the manager’s prompt.</b> Every lane and the manager act only through Tiller’s tools. Before a tool runs, Tiller checks this table: “Ask me” waits for your click, “Never” is refused. Live writes and messages to people can never be handed to the manager.</div>
    </>
  );

  const budgetPick = () => (
    <div className="c-fld"><div className="c-label">Daily token budget for the team</div>
      <WzPick label="Daily token budget" value={w.dailyTokens ? String(w.dailyTokens) : null} placeholder="Choose a budget"
        data={(BUDGETS.includes(w.dailyTokens) || !w.dailyTokens ? BUDGETS : [...BUDGETS, w.dailyTokens].sort((a, b) => a - b)).map((c) => ({ value: String(c), label: `${tokens(c)} tokens` }))}
        onPick={(v) => up({ dailyTokens: Number(v) })} /></div>
  );

  const body = () => {
    switch (w.step) {
      case 0: return (<>
        <h3>Start from</h3><p>Pick a card. Start now creates the team from it as it is; Next lets you change it first.</p>
        <div className="c-tpl" role="radiogroup" aria-label="Start from">
          {/* The engine's empty starter is the same choice as Start empty below, which configures; it is shown once. */}
          {templates.filter((t) => !(t.builtin && t.spec.lanes.length === 0)).map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={w.tpl === t.id}
              onClick={() => { setError(null); setW((x) => ({ ...x, ...fromSpec(t.spec), dailyTokens: x.dailyTokens,
                ...(t.builtin ? { timezone: x.timezone } : {}), tpl: t.id })); }}>
              <b>{t.name}</b>{t.builtin ? 'Built-in starter' : 'Saved template'} · {t.spec.lanes.length} lane{t.spec.lanes.length === 1 ? '' : 's'}
              <span className="c-pills"><span data-manager="true">Manager</span>{t.spec.lanes.map((l) => <span key={l.name}>{l.name}</span>)}</span>
            </button>
          ))}
          <button type="button" role="radio" aria-checked={w.tpl === 'empty'} onClick={() => { setError(null); up({ tpl: 'empty', lanes: [] }); }}>
            <b>Start empty</b>Just the manager. Add lanes yourself.
            <span className="c-pills"><span data-manager="true">Manager</span></span>
          </button>
        </div>
        {picked && !picked.spec.limits.dailyTokens && <div style={{ marginTop: 16 }}>{budgetPick()}</div>}
      </>);
      case 1: return (<>
        <h3>Manager</h3><p>The manager plans, hands out work, answers lanes and comes to you for what you keep.</p>
        <div className="c-fld"><label className="c-label" htmlFor="wz-name">Team name</label>
          <input id="wz-name" type="text" className="c-field" value={w.name} onChange={(e) => up({ name: e.target.value })} /></div>
        <div className="c-fld"><div className="c-label">Manager model</div>
          {w.managerModel
            ? modelSelect(w.managerModel, (m) => up({ managerModel: m as Model }), 'Manager model', false)
            : null}
          {(modelsProblem || !w.managerModel) && <div className="c-lnote" role="note">{modelsProblem ?? 'No models are available until a provider is signed in.'}</div>}</div>
        <div className="c-fld"><div className="c-label">Where the work comes from</div>
          <div className="c-opts" role="radiogroup" aria-label="Where the work comes from">
            {([['conversation', 'What I tell it in chat'], ['jira', 'A Jira query'], ['goal', 'A goal in words'], ['picked', 'Tasks I pick']] as const).map(([k, l]) => (
              <button key={k} type="button" role="radio" className="c-opt" aria-checked={w.source === k} onClick={() => up({ source: k })}>{l}</button>
            ))}
          </div></div>
        {w.source === 'jira' && <div className="c-fld"><textarea className="c-field" aria-label="Jira query" value={w.query} onChange={(e) => up({ query: e.target.value })} /></div>}
        {w.source === 'goal' && <div className="c-fld"><textarea className="c-field" aria-label="Goal" placeholder="e.g. Ship the restore fix and its tests, then clear the review notes" value={w.goal} onChange={(e) => up({ goal: e.target.value })} /></div>}
        {w.source === 'picked' && <div className="c-lnote" style={{ margin: '-6px 0 12px' }}>Drag tasks from the sidebar onto the board after creating the team.</div>}
        <div className="c-fld"><div className="c-label">Standing jobs</div>
          {JOBS.map((j) => (
            <button key={j.id} type="button" role="checkbox" aria-checked={w.jobs.includes(j.id)} className="c-chk"
              onClick={() => up({ jobs: w.jobs.includes(j.id) ? w.jobs.filter((x) => x !== j.id) : [...w.jobs, j.id] })}>
              <i /><span>{j.label}<small>{j.detail}</small></span>
            </button>
          ))}</div>
      </>);
      case 2: return (<>
        <h3>Lanes</h3><p>Each lane is its own agent session with its own model, worktree and permissions.</p>
        {w.lanes.map((l, n) => (
          <fieldset className="c-wz-lane" key={l.id ?? `new-${n}`} aria-label={l.name.trim() || `Lane ${n + 1}`}>
            <label><span className="c-label">Name</span>
              <input className="c-field" aria-label="Lane name" value={l.name} onChange={(e) => upLane(n, { name: e.target.value })} /></label>
            <label className="c-wz-lane-scope"><span className="c-label">What it owns</span>
              <input className="c-field" aria-label="What it owns" placeholder="repos, folders, labels" value={l.scope} onChange={(e) => upLane(n, { scope: e.target.value })} /></label>
            <button type="button" className="c-ib" aria-label={`Remove ${l.name}`} onClick={() => setW((x) => ({ ...x, lanes: x.lanes.filter((_, i) => i !== n) }))}><Icon name="x" /></button>
            <label><span className="c-label">Model</span>
              {modelSelect(l.model, (m) => upLane(n, { model: m }), 'Model', true)}</label>
            <label><span className="c-label">Runs in</span>
              <WzPick label="Runs in" value={l.environment} data={ENVS.map((x) => ({ value: x.id, label: x.label }))}
                onPick={(v) => upLane(n, { environment: v as LaneSpec['environment'] })} /></label>
            <label><span className="c-label">Permissions</span>
              <WzPick label="Permissions" value={l.mode} data={MODES.map((x) => ({ value: x.id, label: x.label }))}
                onPick={(v) => upLane(n, { mode: v as LaneSpec['mode'] })} /></label>
          </fieldset>
        ))}
        {!w.lanes.length && <div className="c-lnote">No lanes yet. The manager can plan, but nothing runs until you add one.</div>}
        <Button variant="default" type="button" style={{ marginTop: 10 }} onClick={addLane}><Icon name="plus" /> Add lane</Button>
      </>);
      case 3: return (<><h3>Who decides</h3><p>For each kind of action: the manager decides, it asks you, or nobody may do it.</p>{authTable()}</>);
      default: return (<>
        <h3>Limits</h3>
        {budgetPick()}
        <div className="c-fld"><div className="c-label">When the budget runs out</div>
          <div className="c-opts" role="radiogroup" aria-label="When the budget runs out">
            {([['pause', 'Pause lanes and ask me'], ['smaller', 'Move lanes to a smaller model, and say so']] as const).map(([k, l]) => (
              <button key={k} type="button" role="radio" className="c-opt" aria-checked={w.exhaustion === k} onClick={() => up({ exhaustion: k })}>{l}</button>
            ))}
          </div></div>
        {w.exhaustion === 'smaller' && providersInUse.map((p) => {
          const opts = models.filter((m) => m.provider === p);
          return (
            <div key={p} className="c-fld"><div className="c-label">Smaller model for {providerName(p, modelNames)}</div>
              <WzPick label={`Smaller model for ${p}`} value={w.smallerModels[p] ? mkey(w.smallerModels[p]) : null} placeholder="Pick a model"
                data={opts.map((m) => ({ value: mkey(m), label: modelLabel(m) }))}
                onPick={(v) => { const m = opts.find((x) => mkey(x) === v); setW((x) => { const s = { ...x.smallerModels }; if (m) s[p] = m; else delete s[p]; return { ...x, smallerModels: s }; }); }} /></div>
          );
        })}
        <button type="button" role="checkbox" aria-checked="true" aria-disabled="true" className="c-chk" style={{ cursor: 'default' }}>
          <i /><span>The manager proposes a plan first<small>No lane starts until you approve which lane gets what. Tiller asks for every new team.</small></span>
        </button>
      </>);
    }
  };

  const first = edit ? 1 : 0;
  const title = edit ? `Team settings · ${w.name}` : 'New team';
  const running = team ? team.tasks.filter((t) => t.state === 'running').length : 0;
  return (
    <div className="c-scrim" style={{ paddingTop: '7vh' }} onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="c-sheet c-sheet-wide" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="c-sheet-head">
          <h2 className="c-title">{title}</h2>
          <button type="button" className="c-ib" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="c-wz">
          <nav className="c-wz-nav" aria-label="Steps">
            {STEPS.map((s, n) => n < first ? null : (
              <button key={s} type="button" aria-current={w.step === n ? 'step' : undefined} data-done={n < w.step} onClick={() => go(n)}>
                <i>{n < w.step ? <Icon name="check" size={11} /> : n + (edit ? 0 : 1)}</i>{s}
              </button>
            ))}
          </nav>
          <div className="c-wzb">
            {error && <div className="c-chan-err" role="alert" style={{ padding: '0 0 10px' }}>{error}</div>}
            {body()}
          </div>
        </div>
        <div className="c-sheet-foot">
          {edit && <>
            <Button variant="light" color="red" type="button" onClick={() => setConfirmDelete(true)}>Delete team</Button>
            <Button variant="subtle" type="button" data-tip="Saves this team’s current settings" onClick={() => dispatch({ kind: 'save_template', name: w.name.trim() || team!.name })}>Save as a template</Button>
          </>}
          {/* Sweep B19: no "Manager + 0 lanes" before anything is chosen. B18: says what the rules do in words. */}
          <span className="c-wz-sum">{edit || w.step > 0 || w.tpl
            ? `Manager and ${w.lanes.length} lane${w.lanes.length === 1 ? '' : 's'} · asks you before ${ask} kind${ask === 1 ? '' : 's'} of action`
            : ''}</span>
          {/* Sweep B18: Team settings moves between pages with the step list, so its only footer action is Save changes.
              B19: New team has one Start now, here, for the picked template, beside Next to change it first. */}
          {!edit && w.step > first && <Button variant="default" type="button" onClick={() => go(w.step - 1)}>Back</Button>}
          {!edit && w.step === 0 && picked && <Button variant="default" type="button" leftSection={<Icon name="play" />} disabled={busy} onClick={startNow}>Start now</Button>}
          {!edit && w.step < 4 && <Button variant="filled" type="button" onClick={() => go(w.step + 1)}>Next</Button>}
          {(w.step === 4 || edit) && <Button variant="filled" type="button" disabled={busy} onClick={edit ? save : create}>{edit ? 'Save changes' : 'Create team'}</Button>}
        </div>
      </div>
      {confirmDelete && team && (
        <ConfirmSheet title={`Delete ${team.name}?`} onClose={() => setConfirmDelete(false)}
          actions={[{ label: 'Delete team', primary: true, onClick: () => void submit([{ kind: 'delete_team' }]) }]}>
          The manager and its {team.lanes.length} lane sessions end{running ? `, and ${running} running task${running === 1 ? ' is' : 's are'} stopped` : ''}. Tasks, branches and worktrees stay in the sidebar as ordinary tasks.
        </ConfirmSheet>
      )}
    </div>
  );
}

type Option = { value: string; label: string };
/** Every typed word must be in the option or its group, so "openrouter gemini" finds that provider's Gemini models. */
const byWords: OptionsFilter = ({ options, search, limit }) => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (o: ComboboxItem, group = '') => words.every((w) => `${group} ${o.value} ${o.label}`.toLowerCase().includes(w));
  let room = limit;
  const take = (items: ComboboxItem[], group?: string) => { const kept = items.filter((o) => has(o, group)).slice(0, room); room -= kept.length; return kept; };
  return options.flatMap((o): ComboboxParsedItem[] => ('items' in o ? [{ group: o.group, items: take(o.items as ComboboxItem[], String(o.group)) }] : take([o as ComboboxItem])));
};
/** A Mantine select named by its aria-label; a long list is searched by typing (sweep B18: no native GTK popups in the team sheet). */
function WzPick({ label, value, data, onPick, placeholder }: {
  label: string; value: string | null; data: (Option | { group: string; items: Option[] })[]; onPick: (v: string) => void; placeholder?: string;
}) {
  const long = data.reduce((n, d) => n + ('items' in d ? d.items.length : 1), 0) > 25;
  return (
    <Select aria-label={label} searchable={long} limit={long ? 60 : undefined} nothingFoundMessage={long ? 'Nothing matches' : undefined}
      filter={long ? byWords : undefined} onClick={long ? (e) => (e.target as HTMLInputElement).select?.() : undefined} value={value} data={data} placeholder={placeholder} allowDeselect={false} checkIconPosition="right"
      comboboxProps={{ withinPortal: true }} onChange={(v) => { if (v !== null && v !== value) onPick(v); }} />
  );
}
