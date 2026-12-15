'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Field, Toggle } from './settings-parts';

type Settings = Record<string, unknown>;
// What each switch does when Pi starts (crates/providers/src/lib.rs, the Pi command line it builds).
const flags = [
  ['context_files', 'Instruction files', 'Pi reads AGENTS.md and the project\'s other instruction files.'],
  ['project_resources', 'Project resources', 'Pi loads the skills, prompts and extensions a project keeps in its own folder.'],
  ['extensions', 'Extensions', 'Pi loads installed extensions. Off starts it without any.'],
  ['native_mcp', 'Native MCP', 'Pi talks to MCP servers itself, so chats can use their tools.'],
  ['skills', 'Skills', 'Pi can read installed skills when a task matches one.'],
  ['prompt_templates', 'Prompt templates', 'Saved prompt templates are available as commands.'],
  ['themes', 'Themes', 'Pi loads installed colour themes.'],
  ['offline_catalog', 'Offline catalog', 'Pi uses its saved model list without checking online for new models.'],
  ['long_cache', 'Long cache', 'Asks providers to keep the prompt cache longer, so long chats cost less to resume.'],
  ['capture_requests', 'Capture requests', 'Records what Pi sends to the model, for the context view and diagnostics.'],
  ['directory_listing', 'Directory listing', 'Read-only work can list folders.'],
  ['file_search', 'File search', 'Read-only work can search file contents.'],
  ['native_tool_search', 'Native tool search', 'Pi finds MCP tools by searching instead of loading every tool up front.'],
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
      {flags.filter(([key]) => typeof settings[key] === 'boolean').map(([key, label, hint]) => <Field key={key} label={label} hint={hint}>
        <Toggle label={label} checked={settings[key] === true} disabled={busy} onChange={(on) => { setSaved(false); setSettings({ ...settings, [key]: on }); }} />
      </Field>)}
    </fieldset>
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Pi launch settings saved.</p>}
    <Actions><Button variant="filled" type="button" disabled={busy} onClick={() => void save()}>Save Pi launch settings</Button></Actions>
  </section>;
}
