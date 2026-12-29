'use client';

import { useEffect, useState } from 'react';
import { boundedSettingsRead } from './settings-read';
import { Button } from '@mantine/core';
import { Actions, Field, Toggle } from './settings-parts';
import { usePiSettingsDraft } from './pi-settings-draft';
import { PiDraftNotice, PiDraftStatus } from './pi-draft-notice';
import { useTrackedSettingsSave } from './tracked-settings-save';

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
  ['long_cache', 'Long cache', 'Asks providers to keep prompt caches longer. Availability and pricing depend on the provider.'],
  ['capture_requests', 'Capture requests', 'Keeps a limited record of model request context for the context view and diagnostics; it can include conversation content.'],
  ['directory_listing', 'Directory listing', 'Read-only work can list folders.'],
  ['file_search', 'File search', 'Read-only work can search file contents.'],
  ['native_tool_search', 'Native tool search', 'Pi finds MCP tools by searching instead of loading every tool up front.'],
] as const;
export function PiLaunchSettings() {
  const draft = usePiSettingsDraft('launch');
  const settings = draft.value;
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const tracked = useTrackedSettingsSave('pi-launch', () => { setRefreshing(true); setRound((value) => value + 1); });
  const busy = tracked.operation.pending || refreshing || checking || refreshFailed;
  const load = draft.load;
  useEffect(() => {
    let active = true;
    setError(null);
    void boundedSettingsRead<{ settings: Settings; version: string | null }>('settings/pi').then((value) => { if (active) { load(value.settings); setVersion(value.version); setRefreshFailed(false); } })
      .catch((problem: unknown) => { if (active) { setError(problem instanceof Error ? problem.message : String(problem)); if (refreshing || checking) setRefreshFailed(true); } })
      .finally(() => { if (active) { setRefreshing(false); setChecking(false); } });
    return () => { active = false; };
  }, [load, round]);
  const save = async () => {
    if (!settings || busy || !draft.dirty || draft.conflicts.length) return;
    setError(null); await tracked.run(draft.save);
  };
  if (!settings) return <div>{busy && <p role="status" className="c-meta">Saving Pi launch settings…</p>}<p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading Pi launch settings…'}</p>
    {error && <Button variant="default" type="button" onClick={() => setRound((n) => n + 1)}>Retry Pi launch settings</Button>}</div>;
  // Label left, switch right, in the same columns as every other page (sweep c5363ff S4, S5); the intro is the page's.
  return <section className="c-controls" aria-label="Pi launch settings">
    <PiDraftStatus dirty={draft.dirty} conflicts={draft.conflicts} />
    {version && <Field label="Pi version">{version}</Field>}
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
      {flags.filter(([key]) => typeof settings[key] === 'boolean').map(([key, label, hint]) => <Field key={key} label={label} hint={hint}>
        <Toggle label={label} checked={settings[key] === true} disabled={busy} onChange={(on) => { tracked.clear(); setError(null); draft.change([key], on); }} />
      </Field>)}
    </fieldset>
    {(error || tracked.operation.error) && <p role="alert" className="c-meta">{refreshFailed ? `${tracked.operation.error ? `The save returned an error: ${tracked.operation.error}. ` : tracked.operation.outcome === 'saved' ? 'The save was accepted. ' : ''}Current Pi launch settings could not be checked: ${error}. Retry before changing them.` : error ?? tracked.operation.error}</p>}
    {refreshFailed && <Button variant="default" type="button" onClick={() => { setRefreshing(true); setRound((value) => value + 1); }}>Retry Pi launch settings</Button>}
    {tracked.operation.pending ? <p role="status" className="c-meta">Saving Pi launch settings…</p> : refreshing || checking ? <p role="status" className="c-meta">Refreshing Pi launch settings…</p> : tracked.operation.outcome === 'saved' && <p role="status" className="c-meta">Pi launch settings saved.</p>}
    <PiDraftNotice dirty={draft.dirty} conflicts={draft.conflicts} busy={busy} onDiscard={() => { tracked.clear(); draft.discard(); setError(null); }} onRebase={() => { tracked.clear(); draft.rebase(); }} onCheck={() => { tracked.clear(); setError(null); setChecking(true); setRound((value) => value + 1); }} />
    <Actions><Button variant="filled" type="button" disabled={busy || !draft.dirty || draft.conflicts.length > 0} onClick={() => void save()}>Save Pi launch settings</Button></Actions>
  </section>;
}
