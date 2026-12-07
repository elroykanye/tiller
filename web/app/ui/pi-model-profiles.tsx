'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Profile = { gpt_model?: string | null; claude_model?: string | null; thinking: string };
type PiSettings = Record<string, unknown> & { profiles: Record<'chat' | 'build' | 'review', Profile> };
type Models = { gpt: string[]; claude: string[] };
const roles = ['chat', 'build', 'review'] as const;

export function PiModelProfiles() {
  const [settings, setSettings] = useState<PiSettings | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.all([request<{ settings: PiSettings }>('settings/pi'), request<Models>('settings/pi/models')])
      .then(([data, catalog]) => { if (active) { setSettings(data.settings); setModels(catalog); } })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, []);
  const change = (role: typeof roles[number], field: keyof Profile, value: string) => {
    setSaved(false);
    setSettings((current) => current && { ...current, profiles: { ...current.profiles, [role]: { ...current.profiles[role], [field]: value || null } } });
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
    {/* Prototype settings-models: one heading for the page with its scope tag, a row per kind of work, then the fallback. */}
    <div className="c-models-h">
      <div><b>Model for each kind of work</b>
        <p className="c-meta">Chats, builds and reviews use these. A team lane uses the model set for it in Team settings.</p></div>
      <span className="c-tag">global</span>
    </div>
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
      {roles.map((role) => {
        const title = role[0].toUpperCase() + role.slice(1);
        const profile = settings.profiles[role];
        // One row per kind of work (prototype .srow): its name, then the GPT and Claude models and the thinking level.
        return <div key={role} className="c-srow" role="group" aria-label={title}>
          <b className="c-srow-l">{title}</b>
          {(['gpt', 'claude'] as const).map((provider) => {
            const label = provider === 'gpt' ? 'GPT' : 'Claude';
            const field = provider === 'gpt' ? 'gpt_model' : 'claude_model';
            const selected = profile[field] ?? '';
            return <select key={provider} className="c-field" aria-label={`${title} ${label} model`} value={selected} onChange={(event) => change(role, field, event.target.value)}>
              <option value="">{label}: Pi default</option>
              {selected && !models[provider].includes(selected) && <option value={selected}>{selected} (not in current catalog)</option>}
              {models[provider].map((model) => <option key={model} value={model}>{model}</option>)}
            </select>;
          })}
          <select className="c-field" aria-label={`${title} thinking`} value={profile.thinking} onChange={(event) => change(role, 'thinking', event.target.value)}>
            {['inherit', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => <option key={level} value={level}>{level === 'inherit' ? 'Thinking: Pi default' : `Thinking: ${level}`}</option>)}
          </select>
        </div>;
      })}
    </fieldset>
    {/* The engine keeps the fallback per team (limits.exhaustion and smallerModels), so this row says where it is set. */}
    <div className="c-srow" role="group" aria-label="Fallback">
      <div><b>Fallback when a subscription limit is hit</b>
        <p className="c-meta">Each team sets this in Team settings: pause the team, or switch to a smaller model.</p></div>
    </div>
    {error && <p className="c-meta" role="alert">{error}</p>}{saved && <p className="c-meta" role="status">Model profiles saved.</p>}
    <Button variant="default" type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save model profiles'}</Button>
  </section>;
}
