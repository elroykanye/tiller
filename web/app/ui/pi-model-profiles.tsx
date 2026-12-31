'use client';
// Models (prototype settings-models): a row per kind of work with its ChatGPT and Claude model and thinking level, the
// fallback note, then Save closing the rows it saves. Models show under Pi's display name; the page title and intro
// come from Settings, so there is no second heading or "global" tag here (sweep c5363ff S10, S11).
import { useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { Actions, Choice, modelName, providerName, type Catalog } from './settings-parts';
import { usePiSettingsDraft } from './pi-settings-draft';
import { PiDraftNotice, PiDraftStatus } from './pi-draft-notice';
import { useTrackedSettingsSave } from './tracked-settings-save';
import { boundedSettingsRead } from './settings-read';

type Profile = { gpt_model?: string | null; claude_model?: string | null; thinking: string };
type PiSettings = Record<string, unknown> & { profiles: Record<'chat' | 'build' | 'review', Profile> };
const roles = ['chat', 'build', 'review'] as const;
const PI_DEFAULT = '__pi_default__';
const THINKING = ['inherit', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function PiModelProfiles({ catalog }: { catalog?: Catalog } = {}) {
  const draft = usePiSettingsDraft('models');
  const settings = draft.value as PiSettings | null;
  const [models, setModels] = useState<Catalog | null>(catalog ?? null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const tracked = useTrackedSettingsSave('model-profiles', () => { setRefreshing(true); setRound((value) => value + 1); });
  const busy = tracked.operation.pending || refreshing || checking || refreshFailed;
  const load = draft.load;
  useEffect(() => {
    let active = true;
    setError(null);
    void Promise.all([boundedSettingsRead<{ settings: PiSettings }>('settings/pi'), catalog ? Promise.resolve(catalog) : boundedSettingsRead<Catalog>('settings/pi/models')])
      .then(([data, list]) => { if (active) { load(data.settings); setModels(list); setRefreshFailed(false); } })
      .catch((problem: unknown) => { if (active) { setError(problem instanceof Error ? problem.message : String(problem)); if (refreshing || checking) setRefreshFailed(true); } })
      .finally(() => { if (active) { setRefreshing(false); setChecking(false); } });
    return () => { active = false; };
  }, [catalog, load, round]);
  const change = (role: typeof roles[number], field: keyof Profile, value: string) => {
    tracked.clear(); setError(null);
    const next = value === PI_DEFAULT ? null : value || null;
    draft.change(['profiles', role, field], next);
  };
  const save = async () => {
    if (!settings || busy || !draft.dirty || draft.conflicts.length) return;
    setError(null); await tracked.run(draft.save);
  };
  if (!settings || !models) return <div>{busy && <p role="status" className="c-meta">Saving model profiles…</p>}<p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading model profiles…'}</p>
    {error && <Button variant="default" type="button" onClick={() => setRound((n) => n + 1)}>Retry model profiles</Button>}</div>;
  return <section className="c-controls" aria-label="Model profiles">
    <PiDraftStatus dirty={draft.dirty} conflicts={draft.conflicts} />
    <p className="c-meta">The model each kind of work starts with, in every project. Only ChatGPT and Claude can be a default; pick any other model in the chat or lane itself. A team lane uses its own Team settings.</p>
    {roles.map((role) => {
      const title = role[0].toUpperCase() + role.slice(1);
      const profile = settings.profiles[role];
      return <div key={role} className="c-srow c-profile-row" role="group" aria-label={title}>
        <b className="c-srow-l">{title}</b>
        {(['gpt', 'claude'] as const).map((family) => {
          const name = providerName(family);
          const field = family === 'gpt' ? 'gpt_model' : 'claude_model';
          const selected = profile[field] ?? '';
          const data = [{ value: PI_DEFAULT, label: `${name}: Pi default` },
            ...(selected && !models[family].includes(selected) ? [{ value: selected, label: `${selected} (not in current catalog)` }] : []),
            ...models[family].map((id) => ({ value: id, label: modelName(models, family, id) }))];
          return <Choice key={family} label={`${title} ${name} model`} value={selected || PI_DEFAULT} data={data} disabled={busy} onChange={(v) => change(role, field, v)} />;
        })}
        <Choice label={`${title} thinking`} value={profile.thinking} disabled={busy} onChange={(v) => change(role, 'thinking', v)}
          data={THINKING.map((level) => ({ value: level, label: level === 'inherit' ? 'Thinking: Pi default' : `Thinking: ${level}` }))} />
      </div>;
    })}
    {/* The engine keeps the fallback per team (limits.exhaustion and smallerModels), so this row says where it is set. */}
    <div className="c-srow" role="group" aria-label="Fallback">
      <div><b>Fallback when a subscription limit is hit</b>
        <p className="c-meta">Automatic switching to a smaller model is not available yet. Local team budget limits are set in Team settings.</p></div>
    </div>
    {(error || tracked.operation.error) && <p className="c-meta" role="alert">{refreshFailed ? `${tracked.operation.error ? `The save returned an error: ${tracked.operation.error}. ` : tracked.operation.outcome === 'saved' ? 'The save was accepted. ' : ''}Current model profiles could not be checked: ${error}. Retry before changing them.` : error ?? tracked.operation.error}</p>}
    {refreshFailed && <Button variant="default" type="button" onClick={() => { setRefreshing(true); setRound((value) => value + 1); }}>Retry model profiles</Button>}
    {tracked.operation.pending ? <p className="c-meta" role="status">Saving model profiles…</p> : refreshing || checking ? <p className="c-meta" role="status">Refreshing model profiles…</p> : tracked.operation.outcome === 'saved' && <p className="c-meta" role="status">Model profiles saved.</p>}
    <PiDraftNotice dirty={draft.dirty} conflicts={draft.conflicts} busy={busy} onDiscard={() => { tracked.clear(); draft.discard(); setError(null); }} onRebase={() => { tracked.clear(); draft.rebase(); }} onCheck={() => { tracked.clear(); setError(null); setChecking(true); setRound((value) => value + 1); }} />
    <Actions><Button variant="filled" type="button" disabled={busy || !draft.dirty || draft.conflicts.length > 0} onClick={() => void save()}>{tracked.operation.pending ? 'Saving…' : 'Save model profiles'}</Button></Actions>
  </section>;
}
