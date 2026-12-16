'use client';
// Models (prototype settings-models): a row per kind of work with its ChatGPT and Claude model and thinking level, the
// fallback note, then Save closing the rows it saves. Models show under Pi's display name; the page title and intro
// come from Settings, so there is no second heading or "global" tag here (sweep c5363ff S10, S11).
import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, modelName, providerName, type Catalog } from './settings-parts';

type Profile = { gpt_model?: string | null; claude_model?: string | null; thinking: string };
type PiSettings = Record<string, unknown> & { profiles: Record<'chat' | 'build' | 'review', Profile> };
const roles = ['chat', 'build', 'review'] as const;
const PI_DEFAULT = '__pi_default__';
const THINKING = ['inherit', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function PiModelProfiles({ catalog }: { catalog?: Catalog } = {}) {
  const [settings, setSettings] = useState<PiSettings | null>(null);
  const [models, setModels] = useState<Catalog | null>(catalog ?? null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.all([request<{ settings: PiSettings }>('settings/pi'), catalog ? Promise.resolve(catalog) : request<Catalog>('settings/pi/models')])
      .then(([data, list]) => { if (active) { setSettings(data.settings); setModels(list); } })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [catalog]);
  const change = (role: typeof roles[number], field: keyof Profile, value: string) => {
    setSaved(false);
    const next = value === PI_DEFAULT ? null : value || null;
    setSettings((current) => current && { ...current, profiles: { ...current.profiles, [role]: { ...current.profiles[role], [field]: next } } });
  };
  const save = async () => {
    if (!settings || busy) return;
    setBusy(true); setError(null); setSaved(false);
    try { await request('settings/pi', settings); setSaved(true); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  if (!settings || !models) return <p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading model profiles…'}</p>;
  return <section className="c-controls" aria-label="Model profiles">
    <p className="c-meta">The model each kind of work starts with, in every project. Only ChatGPT and Claude can be a default; pick any other model in the chat or lane itself. A team lane uses its own Team settings.</p>
    {roles.map((role) => {
      const title = role[0].toUpperCase() + role.slice(1);
      const profile = settings.profiles[role];
      return <div key={role} className="c-srow" role="group" aria-label={title}>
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
        <p className="c-meta">Each team sets this in Team settings: pause the team, or switch to a smaller model.</p></div>
    </div>
    {error && <p className="c-meta" role="alert">{error}</p>}{saved && <p className="c-meta" role="status">Model profiles saved.</p>}
    <Actions><Button variant="filled" type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save model profiles'}</Button></Actions>
  </section>;
}
