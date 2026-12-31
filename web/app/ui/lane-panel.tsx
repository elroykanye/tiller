// The lane panel (prototype.html: lanePanel and bindLanePanel). Every change submits edit_lane with that one field;
// the controls submit lane commands. It draws the lane from the snapshot, so a refused change simply does not show.
import { useCallback, useEffect, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import type { LaneSpec, LocalDockerImage, Model, ModelChoice, Team } from '../../lib/teams-api';
import { teamClock } from './channel';
import { Icon } from './team-icons';
import { ConfirmSheet } from './team-overlays';
import { Button, Select } from '@mantine/core';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import {
  ENVS, MODES, budgetHot, budgetSteps, budgetText, laneCanResume, laneDisplayState, modelLabel, parseTokenAmount, removable, removeBlockedReason, type Dispatch,
} from './team-model';

export interface LanePanelProps {
  team: Team;
  laneId: string;
  dispatch: Dispatch;
  onClose: () => void;
  onMessage: (laneId: string) => void;
  /** The exact models the user can pick (from the provider settings). The lane's current model is always listed. */
  models: Model[];
  /** GET /api/v1/projects/{project}/docker-images; undefined while not loaded. */
  dockerImages?: LocalDockerImage[];
  /** Opens one of the lane's earlier conversations (lane.previousSessions). */
  onOpenSession?: (sessionId: string) => void;
  now?: number;
}

const CAPS = [200_000, 400_000, 800_000, 1_600_000, 5_000_000, 10_000_000, 25_000_000, 50_000_000];
const modelKey = (m: ModelChoice) => ('strategy' in m ? 'opposite' : `${m.provider}/${m.id}`);
type LaneChoiceOperation = { pending: boolean; error?: string; message?: string };
const laneChoiceOperations = new Map<string, LaneChoiceOperation>();
const laneChoiceListeners = new Set<() => void>();
const subscribeLaneChoices = (listener: () => void) => { laneChoiceListeners.add(listener); return () => { laneChoiceListeners.delete(listener); }; };
const setLaneChoiceOperation = (key: string, operation: LaneChoiceOperation) => { laneChoiceOperations.set(key, operation); laneChoiceListeners.forEach((listener) => listener()); };
type LaneTextOperations = Record<string, { pending: boolean; error?: string }>;
const laneTextOperations = new Map<string, LaneTextOperations>();
const setLaneTextOperation = (key: string, field: string, operation: { pending: boolean; error?: string } | null) => {
  const next = { ...laneTextOperations.get(key) };
  if (operation) next[field] = operation; else delete next[field];
  if (Object.keys(next).length) laneTextOperations.set(key, next); else laneTextOperations.delete(key);
  laneChoiceListeners.forEach((listener) => listener());
};
export function resetLaneChoiceOperationsForTests() { laneChoiceOperations.clear(); laneTextOperations.clear(); laneChoiceListeners.forEach((listener) => listener()); }

/** Resolve today's wall time, refusing skipped or repeated times rather than silently choosing another instant. */
function resolveDeadline(hhmm: string, timeZone: string, now = Date.now()): { value: string | null; error: string | null } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return { value: null, error: 'Write the deadline as HH:MM, for example 16:00.' };
  let formatter: Intl.DateTimeFormat;
  try { formatter = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { return { value: null, error: `The team time zone ${timeZone} is not available on this computer.` }; }
  const parts = (instant: number) => Object.fromEntries(formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
  const today = parts(now);
  const wall = Date.UTC(+today.year, +today.month - 1, +today.day, +m[1], +m[2]);
  const offsets = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 12) {
    const sample = wall + hours * 3_600_000;
    const local = parts(sample);
    offsets.add(Math.round((Date.UTC(+local.year, +local.month - 1, +local.day, +local.hour, +local.minute) - sample) / 60_000));
  }
  const matches = [...offsets].filter((offset) => {
    const local = parts(wall - offset * 60_000);
    return local.year === today.year && local.month === today.month && local.day === today.day && +local.hour === +m[1] && +local.minute === +m[2];
  });
  if (!matches.length) return { value: null, error: `That time does not occur today in ${timeZone} because the clocks change. Choose another time.` };
  if (matches.length > 1) return { value: null, error: `That time occurs twice today in ${timeZone} because the clocks change. Choose another time.` };
  const offsetMin = matches[0];
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { value: `${today.year}-${today.month}-${today.day}T${pad(+m[1])}:${m[2]}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`, error: null };
}
export function deadlineAt(hhmm: string, timeZone: string, now = Date.now()): string | null { return resolveDeadline(hhmm, timeZone, now).value; }

export function LanePanel({ team, laneId, dispatch, onClose, onMessage, models, dockerImages, onOpenSession, now }: LanePanelProps) {
  const lane = team.lanes.find((l) => l.id === laneId);
  const deadlineText = lane?.deadline ? teamClock(lane.deadline, team.limits.timezone) : '';
  const [textDraft, setTextDraft] = useSetupDraft('lane-text-drafts');
  const draftKey = (field: string, part: string) => JSON.stringify([team.id, laneId, field, part]);
  const value = (field: string, fallback: string) => textDraft[draftKey(field, 'value')] ?? fallback;
  const name = value('name', lane?.name ?? '');
  const scope = value('scope', lane?.scope ?? '');
  const deadline = value('deadline', deadlineText);
  const writeDraft = (field: string, next: string, base: unknown) => setTextDraft((current) => ({ ...current,
    [draftKey(field, 'base')]: current[draftKey(field, 'base')] ?? JSON.stringify(base), [draftKey(field, 'value')]: next,
    ...(field === 'deadline' ? { [draftKey(field, 'zone')]: current[draftKey(field, 'zone')] ?? team.limits.timezone } : {}) }));
  const [error, setError] = useState<string | null>(null);
  const [capDraft, setCapDraft] = useSetupDraft('lane-cap-drafts');
  const activeKey = JSON.stringify([team.id, laneId, 'active']);
  const amountKey = JSON.stringify([team.id, laneId, 'amount']);
  const capBaseKey = JSON.stringify([team.id, laneId, 'base']);
  const customCap = capDraft[activeKey] === 'true';
  const customAmount = capDraft[amountKey] ?? '';
  const setCustomAmount = (value: string) => setCapDraft((current) => ({ ...current, [amountKey]: value }));
  const choiceKey = JSON.stringify([team.id, laneId]);
  const choiceSnapshot = useCallback(() => laneChoiceOperations.get(choiceKey) ?? null, [choiceKey]);
  const choiceOperation = useSyncExternalStore(subscribeLaneChoices, choiceSnapshot, () => null);
  const textSnapshot = useCallback(() => laneTextOperations.get(choiceKey) ?? null, [choiceKey]);
  const textOperations = useSyncExternalStore(subscribeLaneChoices, textSnapshot, () => null);
  const savingCap = !!choiceOperation?.pending;
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setError(null); }, [team.id, laneId]);
  if (!lane) return null;

  const edit = (changes: Partial<LaneSpec>, expected?: Partial<LaneSpec>) => dispatch({ kind: 'edit_lane', laneId: lane.id, changes,
    expected: expected ?? Object.fromEntries(Object.keys(changes).map((key) => [key, (lane as unknown as Record<string, unknown>)[key] ?? null])) });
  const apply = async (changes: Partial<LaneSpec>) => {
    if (laneChoiceOperations.get(choiceKey)?.pending) return;
    setError(null); setLaneChoiceOperation(choiceKey, { pending: true });
    try { await edit(changes); setLaneChoiceOperation(choiceKey, { pending: false, message: 'Lane setting saved.' }); }
    catch (problem) { setLaneChoiceOperation(choiceKey, { pending: false, error: problem instanceof Error ? problem.message : String(problem) }); }
  };
  const commitText = async (field: 'name' | 'scope' | 'deadline', sent: string, next: string | null, current: string | null) => {
    const key = draftKey(field, 'value'), baseKey = draftKey(field, 'base');
    if (laneTextOperations.get(choiceKey)?.[field]?.pending) return;
    const base = textDraft[baseKey] === undefined ? current : JSON.parse(textDraft[baseKey]) as string | null;
    if (base !== current && current !== next) { setError(`${field === 'scope' ? 'Scope' : field === 'name' ? 'Name' : 'Deadline'} changed elsewhere. Your draft is still here; discard it to use the saved value.`); return; }
    if (field === 'deadline' && textDraft[draftKey(field, 'zone')] && textDraft[draftKey(field, 'zone')] !== team.limits.timezone) { setError('The team time zone changed. Your deadline draft is still here; discard it and enter the time again.'); return; }
    setError(null);
    if (!laneChoiceOperations.get(choiceKey)?.pending && laneChoiceOperations.get(choiceKey)?.message) setLaneChoiceOperation(choiceKey, { pending: false });
    setLaneTextOperation(choiceKey, field, { pending: true });
    try {
      if (next !== current) await edit({ [field]: next }, { [field]: base });
      setTextDraft((draft) => { if (draft[key] === undefined) return draft; const updated = { ...draft }; if (draft[key] === sent) { delete updated[key]; delete updated[baseKey]; delete updated[draftKey(field, 'zone')]; } else updated[baseKey] = JSON.stringify(next); return updated; });
      setLaneTextOperation(choiceKey, field, null);
    } catch (problem) { setLaneTextOperation(choiceKey, field, { pending: false, error: problem instanceof Error ? problem.message : String(problem) }); }
  };
  const saveCap = async () => {
    if (laneChoiceOperations.get(choiceKey)?.pending) return;
    setError(null); setLaneChoiceOperation(choiceKey, { pending: true });
    try {
      const baseline = capDraft[capBaseKey] === undefined ? lane.dailyTokens : Number(capDraft[capBaseKey]);
      if (baseline !== lane.dailyTokens) throw new Error('The lane limit changed elsewhere. Your amount is still here; reopen the choice to use the current limit.');
      const amount = parseTokenAmount(customAmount);
      if (amount === null) throw new Error('Enter a whole number of tokens greater than zero.');
      await edit({ dailyTokens: amount }, { dailyTokens: baseline });
      setCapDraft((current) => clearSubmittedDraft(current, capDraft, [activeKey, amountKey, capBaseKey]));
      setLaneChoiceOperation(choiceKey, { pending: false, message: 'Lane setting saved.' });
    } catch (problem) {
      setLaneChoiceOperation(choiceKey, { pending: false, error: problem instanceof Error ? problem.message : String(problem) });
    }
  };
  const saveChoiceCap = async (amount: number) => {
    if (laneChoiceOperations.get(choiceKey)?.pending) return;
    setError(null); setLaneChoiceOperation(choiceKey, { pending: true });
    try { await edit({dailyTokens:amount}); setCapDraft((current) => clearSubmittedDraft(current, capDraft, [activeKey, amountKey, capBaseKey])); setLaneChoiceOperation(choiceKey, { pending: false, message: 'Lane setting saved.' }); }
    catch (problem) { setLaneChoiceOperation(choiceKey, { pending: false, error: problem instanceof Error ? problem.message : String(problem) }); }
  };
  const ds = laneDisplayState(lane, team);
  const held = laneCanResume(lane, ds);
  const stopped = ds === 'stopped';
  const canRemove = removable(team, lane);

  const commitName = () => {
    const nv = name.trim();
    if (nv === lane.name) { void commitText('name', name, nv, lane.name); return; }
    const taken = team.lanes.some((l) => l.id !== lane.id && l.name.toLowerCase() === nv.toLowerCase()) || nv.toLowerCase() === 'manager';
    if (!nv || taken) {
      setError(nv ? `Pick another name: “${nv}” is already taken.` : 'Pick another name: a lane needs a name.');
      return;
    }
    setError(null);
    void commitText('name', name, nv, lane.name);
  };
  const commitScope = () => { void commitText('scope', scope, scope, lane.scope); };
  const commitDeadline = () => {
    if (deadline === deadlineText) { void commitText('deadline', deadline, lane.deadline, lane.deadline); return; }
    if (!deadline.trim()) { void commitText('deadline', deadline, null, lane.deadline); return; }
    const { value: iso, error: deadlineError } = resolveDeadline(deadline, team.limits.timezone, now);
    if (!iso) { setError(deadlineError); return; }
    setError(null);
    void commitText('deadline', deadline, iso, lane.deadline);
  };
  const enter = (fn: () => void) => (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); fn(); } };

  const modelOptions = [...models];
  if ('provider' in lane.model && !models.some((m) => modelKey(m) === modelKey(lane.model))) modelOptions.unshift(lane.model as Model);
  const caps = CAPS.includes(lane.dailyTokens) ? CAPS : [...CAPS, lane.dailyTokens].sort((a, b) => a - b);
  const steps = budgetSteps(lane.budget);

  return (
    <aside className="c-panel c-lp" aria-label={`Lane ${lane.name} settings`}>
      <div className="c-panel-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 className="c-panel-title">Lane · {lane.name}</h2>
        <button type="button" className="c-ib" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="c-panel-body">
        {error && <div className="c-chan-err" role="alert" style={{ padding: 0 }}>{error}</div>}
        {textOperations && Object.values(textOperations).some((item) => item.pending) && <div role="status" className="c-lnote">Saving lane text…</div>}
        {textOperations && Object.entries(textOperations).map(([field, item]) => item.error && <div key={field} className="c-chan-err" role="alert" style={{ padding: 0 }}>{field === 'scope' ? 'What it owns' : field === 'name' ? 'Name' : 'Deadline'}: {item.error}</div>)}
        {choiceOperation?.pending && <div role="status" className="c-lnote">Saving lane setting…</div>}
        {choiceOperation?.message && <div role="status" className="c-lnote">{choiceOperation.message}</div>}
        {choiceOperation?.error && <div className="c-chan-err" role="alert" style={{ padding: 0 }}>{choiceOperation.error}</div>}
        {['name','scope','deadline'].some((field) => textDraft[draftKey(field, 'value')] !== undefined) && <div className="c-lnote">Lane text has unsaved changes. <button type="button" disabled={!!textOperations && Object.values(textOperations).some((item) => item.pending)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setTextDraft((current) => { const next={...current}; for(const field of ['name','scope','deadline']) for(const part of ['value','base','zone']) delete next[draftKey(field, part)]; return next; }); for (const field of ['name','scope','deadline']) setLaneTextOperation(choiceKey, field, null); setError(null); }}>Discard lane text drafts</button></div>}
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-name">Name</label>
          <input id="lp-name" type="text" className="c-field" value={name} onChange={(e) => writeDraft('name', e.target.value, lane.name)} onBlur={commitName} onKeyDown={enter(commitName)} /></div>
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-scope">What it owns</label>
          <textarea id="lp-scope" className="c-field" placeholder="repos, folders or labels" value={scope} onChange={(e) => writeDraft('scope', e.target.value, lane.scope)} onBlur={commitScope} /></div>
        <Pick label="Model" disabled={!!choiceOperation?.pending} value={modelKey(lane.model)}
          data={[...modelOptions.map((m) => ({ value: modelKey(m), label: modelLabel(m) })), { value: 'opposite', label: 'Opposite vendor' }]}
          onPick={(v) => apply({ model: v === 'opposite' ? { strategy: 'opposite_vendor' } : modelOptions.find((m) => modelKey(m) === v)! })} />
        <Pick label="Where it runs" disabled={!!choiceOperation?.pending} value={lane.environment} data={ENVS.map((x) => ({ value: x.id, label: x.label }))}
          onPick={(v) => apply({ environment: v as LaneSpec['environment'] })} />
        {lane.environment === 'docker' && (
          dockerImages === undefined ? <div className="c-lp-f c-lnote">Loading local Docker images…</div>
            : dockerImages.length === 0 ? <div className="c-lp-f c-lnote">No local Docker images found.</div>
              : <Pick label="Docker image" disabled={!!choiceOperation?.pending} value={lane.dockerImage ?? null} placeholder="Pick an image"
                  data={dockerImages.map((img) => ({ value: img.id, label: `${img.repository}:${img.tag}` }))} onPick={(v) => apply({ dockerImage: v || null })} />
        )}
        <Pick label="Permissions" disabled={!!choiceOperation?.pending} value={lane.mode} data={MODES.map((m) => ({ value: m.id, label: m.label }))}
          onPick={(v) => apply({ mode: v as LaneSpec['mode'] })} />
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-dl">Deadline today</label>
          <input id="lp-dl" type="text" inputMode="numeric" className="c-field" placeholder="HH:MM, 24-hour" aria-describedby="lp-dl-hint" value={deadline} onChange={(e) => writeDraft('deadline', e.target.value, lane.deadline)} onBlur={commitDeadline} onKeyDown={enter(commitDeadline)} />
          <div id="lp-dl-hint" className="c-lnote">Today, {team.limits.timezone} time. Leave empty for no deadline.</div></div>
        <button type="button" role="checkbox" disabled={!!choiceOperation?.pending} aria-checked={lane.showStatus} className="c-chk" onClick={() => apply({ showStatus: !lane.showStatus })}>
          <i /><span>Status line required at the deadline</span>
        </button>
        <Pick label="Daily token cap" disabled={savingCap} value={customCap ? 'custom' : String(lane.dailyTokens)} data={[{ value: '0', label: 'No separate lane limit' }, ...caps.filter((c) => c > 0).map((c) => ({ value: String(c), label: `${c >= 1_000_000 && c % 1_000_000 === 0 ? `${c / 1_000_000}M` : c >= 1_000 && c % 1_000 === 0 ? `${c / 1_000}k` : c.toLocaleString()} tokens` })), { value: 'custom', label: 'Enter an amount' }]}
          onPick={(v) => { if (v === 'custom') { setLaneChoiceOperation(choiceKey, { pending: false }); setCapDraft((current) => ({...current,[activeKey]:'true',[amountKey]:'',[capBaseKey]:String(lane.dailyTokens)})); } else void saveChoiceCap(Number(v)); }} />
        {customCap && <div className="c-lp-f"><label className="c-label" htmlFor="lane-custom-cap">Tokens per day</label>
          <input id="lane-custom-cap" className="c-field" inputMode="numeric" value={customAmount} disabled={savingCap} onChange={(e) => setCustomAmount(e.target.value)} />
          <Button variant="default" type="button" disabled={savingCap || parseTokenAmount(customAmount) === null} onClick={() => void saveCap()}>{savingCap ? 'Saving…' : 'Save lane limit'}</Button>
          <Button variant="default" type="button" disabled={savingCap} onClick={() => {setCapDraft((current)=>({...current,[activeKey]:'',[amountKey]:'',[capBaseKey]:''}));setError(null);setLaneChoiceOperation(choiceKey, { pending: false });}}>Discard lane limit draft</Button></div>}
        <p className="c-lnote">The team limit still applies, even without a separate lane limit.</p>
        <div className="c-bud" data-hot={budgetHot(lane.budget)} style={{ marginTop: 6 }}>
          {steps && <i className="c-bud-scale" aria-hidden="true">{steps.map((on, k) => <s key={k} data-on={on} />)}</i>}
          <em>{budgetText(lane.budget)}</em>
        </div>
        {/* Sweep B12: one row of everyday controls of equal width, then the two that end work, in red. A stopped lane has
            nothing to hand over or stop, so those two are not offered as dead grey blocks. */}
        <div className="c-lp-ctl" data-cols={stopped ? 2 : 3}>
          <Button variant="default" type="button" onClick={() => dispatch({ kind: held ? 'resume_lane' : 'pause_lane', laneId: lane.id })}>
            {held ? <><Icon name="play" /> Resume</> : 'Pause'}</Button>
          <Button variant="default" type="button" onClick={() => onMessage(lane.id)}>Message</Button>
          {!stopped && <Button variant="default" type="button" onClick={() => dispatch({ kind: 'handover_lane', laneId: lane.id })}>Hand over</Button>}
        </div>
        <div className="c-lp-ctl c-lp-end">
          {!stopped && <Button variant="light" color="red" data-tone="danger" type="button" onClick={() => setConfirm(true)}>Stop now</Button>}
          <Button variant="light" color="red" data-tone="danger" type="button" aria-disabled={canRemove ? undefined : 'true'} data-disabled={canRemove ? undefined : true}
            onClick={() => { if (canRemove) dispatch({ kind: 'remove_lane', laneId: lane.id }); }}>Remove lane</Button>
        </div>
        {!canRemove && <div className="c-lnote">Remove lane: {removeBlockedReason(team, lane)}</div>}
        {!!lane.previousSessions?.length && (
          <div className="c-lp-f">
            <div className="c-label">Earlier conversations</div>
            {lane.previousSessions.map((s) => (
              <button key={s.id} type="button" className="c-bl" style={{ width: '100%' }} onClick={() => onOpenSession?.(s.id)}>
                <span>{modelLabel(s.model)}<em>{s.cwd}</em></span>
              </button>
            ))}
          </div>
        )}
      </div>
      {confirm && (
        <ConfirmSheet title={`Stop ${lane.name} now?`} onClose={() => setConfirm(false)} actions={[
          { label: 'Hand over and stop', onClick: () => dispatch({ kind: 'handover_lane', laneId: lane.id }) },
          { label: 'Stop now', primary: true, onClick: () => dispatch({ kind: 'stop_lane', laneId: lane.id }) },
        ]}>
          The current turn is cut off mid-way. Edits it already made stay in the worktree, uncommitted, and the lane writes no handover.
          <p>“Hand over and stop” is the gentler choice: the lane finishes its turn, commits, writes what is done and what is next, then stops.</p>
        </ConfirmSheet>
      )}
    </aside>
  );
}

/** A Mantine select with its label (sweep B12: no native GTK popups). */
function Pick({ label, value, data, onPick, placeholder, disabled }: {
  label: string; value: string | null; data: { value: string; label: string }[]; onPick: (v: string) => void; placeholder?: string; disabled?: boolean;
}) {
  return (
    <Select className="c-lp-f" classNames={{ label: "c-label" }} label={label} value={value} data={data} placeholder={placeholder} disabled={disabled} allowDeselect={false}
      checkIconPosition="right" comboboxProps={{ withinPortal: true }} onChange={(v) => { if (v !== null && v !== value) onPick(v); }} />
  );
}
