'use client';
// Settings (prototype settings.png): a Pi group and a Tiller group. Values are read from the local runner. Where the
// runner already has a working 0.1.0 panel (Pi runtime, connectors, harness), it is mounted here as it is, inside its
// own Radix theme, so nothing that works in 0.1.0 is lost. A setting with no route says where it lives instead of
// showing a control that saves nothing.
import { Fragment, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Theme } from '@radix-ui/themes';
import { Connectors } from '../connectors';
import { HarnessPreferences } from '../harness-settings';
import { PiRuntimePreferences } from '../pi-runtime-settings';
import { request } from '../workspace';
import { Kbd, Segmented } from './frame-parts';

export const SETTINGS_GROUPS = [
  { label: 'Pi', sections: ['Models', 'Permissions', 'Compaction and queues', 'MCP servers', 'Accounts'] },
  { label: 'Tiller', sections: ['Appearance', 'Keyboard', 'Connectors', 'GitHub watches', 'Harness'] },
] as const;
export type SettingsSection = (typeof SETTINGS_GROUPS)[number]['sections'][number];
const ALL = SETTINGS_GROUPS.flatMap((g) => g.sections) as SettingsSection[];
type Theme_ = 'light' | 'dark';

export const KEYS: [string, string][] = [
  ['Ctrl K', 'Search files, tasks and commands'], ['Ctrl N', 'New task'], ['Ctrl ,', 'Settings'], ['Ctrl \\', 'Code view'],
  ['Ctrl 1–9', 'Jump to a task'], ['↵', 'Send, or answer the waiting card'], ['Alt ↵', 'Queue a follow-up'],
  ['Shift Tab', 'Change the permission mode'], ['Esc', 'Stop the agent, or close'],
];

type Models = { gpt: string[]; claude: string[]; default_gpt: string; default_claude: string };
type Connections = { gpt: boolean; claude: boolean; problems?: Partial<Record<'GPT' | 'Claude', string | null>> };

/** One read per section, with its error kept as the runner reported it. */
function useRead<T>(path: string) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    const abort = new AbortController();
    request<T>(path, undefined, undefined, abort.signal)
      .then((value) => { if (!abort.signal.aborted) setState({ value }); })
      .catch((e: unknown) => { if (!abort.signal.aborted) setState({ error: e instanceof Error ? e.message : String(e) }); });
    return () => abort.abort();
  }, [path]);
  return state;
}

const Row = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <div className="c-palette-item"><span><b>{label}</b>{hint && <span className="c-meta"> · {hint}</span>}</span><span>{children}</span></div>
);
const Problem = ({ text }: { text: string }) => <p className="c-meta" role="alert">{text}</p>;
const Lives = ({ children }: { children: ReactNode }) => <p className="c-meta">{children}</p>;

function ModelsSection() {
  const { value, error } = useRead<Models>('settings/pi/models');
  return (
    <>
      <h2 className="c-group-label">Default model per subscription</h2>
      {error ? <Problem text={error} /> : !value ? <Lives>Reading Pi’s models…</Lives> : (
        <>
          <Row label="GPT" hint={`${value.gpt.length} models`}><code>{value.default_gpt}</code></Row>
          <Row label="Claude" hint={`${value.claude.length} models`}><code>{value.default_claude}</code></Row>
        </>
      )}
      <Lives>A model for each kind of work (chat, plan, build, review, explore, quick jobs) has no engine route yet. Each team lane
        chooses its own model in Team settings.</Lives>
    </>
  );
}

function AccountsSection() {
  const { value, error } = useRead<Connections>('connections');
  if (error) return <Problem text={error} />;
  if (!value) return <Lives>Reading the subscriptions…</Lives>;
  return (
    <>
      {(['GPT', 'Claude'] as const).map((p) => {
        const on = p === 'GPT' ? value.gpt : value.claude;
        const problem = value.problems?.[p];
        return (
          <div key={p} role="group" aria-label={p}>
            <Row label={p}>{on ? 'Signed in' : 'Not signed in'}</Row>
            {problem && <p className="c-meta">{problem}</p>}
          </div>
        );
      })}
      <Lives>Signing in runs Pi’s own login on this computer; start it from the current page until it moves here.</Lives>
    </>
  );
}

function Legacy({ theme, children }: { theme: Theme_; children: ReactNode }) {
  return <Theme appearance={theme} grayColor="gray" accentColor="gray" hasBackground={false}>{children}</Theme>;
}

export function CalmSettings({ theme, onTheme, initial = 'Models', onClose = () => {} }: {
  theme: Theme_; onTheme: (t: Theme_) => void; initial?: SettingsSection; onClose?: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initial);
  const step = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = ALL[(ALL.indexOf(section) + d + ALL.length) % ALL.length];
    setSection(next);
    (e.currentTarget.querySelector(`[data-section="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="c-settings">
      <div className="c-settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={step}>
        {SETTINGS_GROUPS.map((g) => (
          <Fragment key={g.label}>
            <h2 className="c-group-label" role="presentation">{g.label}</h2>
            {g.sections.map((s) => (
              <button key={s} type="button" role="tab" data-section={s} aria-selected={section === s} tabIndex={section === s ? 0 : -1}
                onClick={() => setSection(s)}>{s}</button>
            ))}
          </Fragment>
        ))}
      </div>
      <div className="c-settings-body" role="tabpanel" aria-label={section}>
        {section === 'Models' && <ModelsSection />}
        {section === 'Accounts' && <AccountsSection />}
        {section === 'Permissions' && <Lives>Who decides commands, edits, pull requests, merges, live writes and messages is set per team, in
          Team settings, and each lane has its own permission mode. Credential files are always denied.</Lives>}
        {section === 'MCP servers' && <Lives>MCP servers are managed on the current page until MCP management moves into this window.
          Pi’s own MCP configuration still applies to its turns.</Lives>}
        {section === 'GitHub watches' && <Lives>GitHub watches belong to a conversation. They stay on the current page, on the
          conversation that set them, until conversations move here.</Lives>}
        {section === 'Appearance' && (
          <div className="c-field-row">
            <span className="c-label">Theme</span>
            <Segmented label="Theme" value={theme} onChange={onTheme} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </div>
        )}
        {section === 'Keyboard' && KEYS.map(([k, what]) => <Row key={k} label={what}><Kbd>{k}</Kbd></Row>)}
        {section === 'Compaction and queues' && <Legacy theme={theme}><PiRuntimePreferences /></Legacy>}
        {section === 'Connectors' && <Legacy theme={theme}><Connectors onClose={onClose} /></Legacy>}
        {section === 'Harness' && <Legacy theme={theme}><HarnessPreferences /></Legacy>}
      </div>
    </div>
  );
}
