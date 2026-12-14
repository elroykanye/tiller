// The lane panel (prototype.html: lanePanel and bindLanePanel). Every change submits edit_lane with that one field;
// the controls submit lane commands. It draws the lane from the snapshot, so a refused change simply does not show.
import { useEffect, useState, type KeyboardEvent } from 'react';
import type { LaneSpec, LocalDockerImage, Model, ModelChoice, Team } from '../../lib/teams-api';
import { teamClock } from './channel';
import { Icon } from './team-icons';
import { ConfirmSheet } from './team-overlays';
import { Button, Select } from '@mantine/core';
import {
  ENVS, MODES, budgetHot, budgetSteps, budgetText, laneDisplayState, modelLabel, removable, removeBlockedReason, type Dispatch,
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

const CAPS = [200_000, 400_000, 800_000, 1_600_000];
const modelKey = (m: ModelChoice) => ('strategy' in m ? 'opposite' : `${m.provider}/${m.id}`);

/** Today's HH:MM in the team's time zone as an ISO time with that zone's offset; null for a malformed time. */
export function deadlineAt(hhmm: string, timeZone: string, now = Date.now()): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const guess = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +m[1], +m[2]);
  // The zone's offset at that wall time: format the guess in the zone and compare.
  const z = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const offsetMin = Math.round((Date.UTC(+z.year, +z.month - 1, +z.day, +z.hour, +z.minute) - guess) / 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parts.year}-${parts.month}-${parts.day}T${pad(+m[1])}:${m[2]}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function LanePanel({ team, laneId, dispatch, onClose, onMessage, models, dockerImages, onOpenSession, now }: LanePanelProps) {
  const lane = team.lanes.find((l) => l.id === laneId);
  const [name, setName] = useState(lane?.name ?? '');
  const [scope, setScope] = useState(lane?.scope ?? '');
  const deadlineText = lane?.deadline ? teamClock(lane.deadline, team.limits.timezone) : '';
  const [deadline, setDeadline] = useState(deadlineText);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setName(lane?.name ?? ''); setScope(lane?.scope ?? ''); setDeadline(deadlineText); setError(null); },
    [laneId, lane?.name, lane?.scope, deadlineText]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!lane) return null;

  const edit = (changes: Partial<LaneSpec>) => dispatch({ kind: 'edit_lane', laneId: lane.id, changes });
  const ds = laneDisplayState(lane, team);
  const held = ds === 'paused' || ds === 'stopped';
  const stopped = ds === 'stopped';
  const canRemove = removable(team, lane);

  const commitName = () => {
    const nv = name.trim();
    if (nv === lane.name) return;
    const taken = team.lanes.some((l) => l.id !== lane.id && l.name.toLowerCase() === nv.toLowerCase()) || nv.toLowerCase() === 'manager';
    if (!nv || taken) {
      setError(nv ? `Pick another name: “${nv}” is already taken.` : 'Pick another name: a lane needs a name.');
      setName(lane.name);
      return;
    }
    setError(null);
    edit({ name: nv });
  };
  const commitScope = () => { if (scope !== lane.scope) edit({ scope }); };
  const commitDeadline = () => {
    if (deadline === deadlineText) return;
    if (!deadline.trim()) { edit({ deadline: null }); return; }
    const iso = deadlineAt(deadline, team.limits.timezone, now);
    if (!iso) { setError('Write the deadline as HH:MM, for example 16:00.'); setDeadline(deadlineText); return; }
    setError(null);
    edit({ deadline: iso });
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
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-name">Name</label>
          <input id="lp-name" type="text" className="c-field" value={name} onChange={(e) => setName(e.target.value)} onBlur={commitName} onKeyDown={enter(commitName)} /></div>
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-scope">What it owns</label>
          <textarea id="lp-scope" className="c-field" placeholder="repos, folders or labels" value={scope} onChange={(e) => setScope(e.target.value)} onBlur={commitScope} /></div>
        <Pick label="Model" value={modelKey(lane.model)}
          data={[...modelOptions.map((m) => ({ value: modelKey(m), label: modelLabel(m) })), { value: 'opposite', label: 'Opposite vendor' }]}
          onPick={(v) => edit({ model: v === 'opposite' ? { strategy: 'opposite_vendor' } : modelOptions.find((m) => modelKey(m) === v)! })} />
        <Pick label="Where it runs" value={lane.environment} data={ENVS.map((x) => ({ value: x.id, label: x.label }))}
          onPick={(v) => edit({ environment: v as LaneSpec['environment'] })} />
        {lane.environment === 'docker' && (
          dockerImages === undefined ? <div className="c-lp-f c-lnote">Loading local Docker images…</div>
            : dockerImages.length === 0 ? <div className="c-lp-f c-lnote">No local Docker images found.</div>
              : <Pick label="Docker image" value={lane.dockerImage ?? null} placeholder="Pick an image"
                  data={dockerImages.map((img) => ({ value: img.id, label: `${img.repository}:${img.tag}` }))} onPick={(v) => edit({ dockerImage: v || null })} />
        )}
        <Pick label="Permissions" value={lane.mode} data={MODES.map((m) => ({ value: m.id, label: m.label }))}
          onPick={(v) => edit({ mode: v as LaneSpec['mode'] })} />
        <div className="c-lp-f"><label className="c-label" htmlFor="lp-dl">Deadline today</label>
          <input id="lp-dl" type="text" inputMode="numeric" className="c-field" placeholder="HH:MM, 24-hour" aria-describedby="lp-dl-hint" value={deadline} onChange={(e) => setDeadline(e.target.value)} onBlur={commitDeadline} onKeyDown={enter(commitDeadline)} />
          <div id="lp-dl-hint" className="c-lnote">Today, {team.limits.timezone} time. Leave empty for no deadline.</div></div>
        <button type="button" role="checkbox" aria-checked={lane.showStatus} className="c-chk" onClick={() => edit({ showStatus: !lane.showStatus })}>
          <i /><span>Status line required at the deadline</span>
        </button>
        <Pick label="Daily token cap" value={String(lane.dailyTokens)} data={caps.map((c) => ({ value: String(c), label: `${c / 1000}k tokens` }))}
          onPick={(v) => edit({ dailyTokens: Number(v) })} />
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
function Pick({ label, value, data, onPick, placeholder }: {
  label: string; value: string | null; data: { value: string; label: string }[]; onPick: (v: string) => void; placeholder?: string;
}) {
  return (
    <Select className="c-lp-f" classNames={{ label: "c-label" }} label={label} value={value} data={data} placeholder={placeholder} allowDeselect={false}
      checkIconPosition="right" comboboxProps={{ withinPortal: true }} onChange={(v) => { if (v !== null && v !== value) onPick(v); }} />
  );
}
