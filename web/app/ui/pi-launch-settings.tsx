'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Field, Toggle } from './settings-parts';

type Settings = Record<string, unknown>;
const flags = [
  ['context_files', 'Instruction files'], ['project_resources', 'Project resources'], ['extensions', 'Extensions'],
  ['native_mcp', 'Native MCP'], ['skills', 'Skills'], ['prompt_templates', 'Prompt templates'], ['themes', 'Themes'],
  ['offline_catalog', 'Offline catalog'], ['long_cache', 'Long cache'], ['capture_requests', 'Capture requests'],
  ['directory_listing', 'Directory listing'], ['file_search', 'File search'], ['native_tool_search', 'Native tool search'],
] as const;
export function PiLaunchSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void request<{ settings: Settings; version: string | null }>('settings/pi').then((value) => { if (active) { setSettings(value.settings); setVersion(value.version); } })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, []);
  const save = async () => {
    if (!settings || busy) return;
    setBusy(true); setSaved(false); setError(null);
    try { await request('settings/pi', settings); setSaved(true); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  if (!settings) return <p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading Pi launch settings…'}</p>;
  // Label left, switch right, in the same columns as every other page (sweep c5363ff S4, S5); the intro is the page's.
  return <section className="c-controls" aria-label="Pi launch settings">
    {version && <Field label="Pi version">{version}</Field>}
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
      {flags.filter(([key]) => typeof settings[key] === 'boolean').map(([key, label]) => <Field key={key} label={label}>
        <Toggle label={label} checked={settings[key] === true} disabled={busy} onChange={(on) => { setSaved(false); setSettings({ ...settings, [key]: on }); }} />
      </Field>)}
    </fieldset>
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Pi launch settings saved.</p>}
    <Actions><Button variant="filled" type="button" disabled={busy} onClick={() => void save()}>Save Pi launch settings</Button></Actions>
  </section>;
}
