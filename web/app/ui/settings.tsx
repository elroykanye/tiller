'use client';
// Settings (prototype settings.png): a Pi group and a Tiller group. Values are read from the local runner; a setting
// with no route says so instead of showing a control that saves nothing.
import { counted } from './words';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { request, type Login } from '../../lib/runner';
import { Kbd, Segmented } from './frame-parts';
import { SectionList } from './layout-parts';
import { ConnectorsSection } from './connectors';
import { PhoneAccess } from './phone-access';
import { GamingMode, Updates } from './gaming-updates';
import { PiRuntimeSettings } from './pi-runtime-settings';
import { McpSettings } from './mcp-settings';
import { PiModelProfiles } from './pi-model-profiles';
import { BackupSettings } from './backup-settings';
import { HarnessSettings } from './harness-settings';
import { PiResources } from './pi-resources';
import { PiDiagnostics } from './pi-diagnostics';
import { PiPackages } from './pi-packages';
import { SchedulesSettings } from './schedules-settings';
import { PiProjectOptions } from './pi-project-options';
import { BackgroundSettings } from './background-settings';
import { PiLaunchSettings } from './pi-launch-settings';
import { WorkspaceOperations } from './workspace-operations';
import { Button } from '@mantine/core';

export const SETTINGS_GROUPS = [
  { label: 'Models and access', sections: ['Models', 'Accounts', 'Permissions', 'Phone access'] },
  { label: 'Running Pi', sections: ['Pi launch', 'Compaction and retries', 'Project overrides', 'Diagnostics'] },
  { label: 'Extensions', sections: ['Project resources', 'Packages', 'MCP servers', 'Connectors'] },
  { label: 'Automation', sections: ['Harness', 'Operations', 'Background tasks', 'Schedules'] },
  { label: 'Workspace', sections: ['Appearance', 'Keyboard', 'Gaming mode', 'Workspace backup'] },
] as const;
export type SettingsSection = (typeof SETTINGS_GROUPS)[number]['sections'][number];
const ALL = SETTINGS_GROUPS.flatMap((g) => g.sections) as SettingsSection[];
type Theme_ = 'light' | 'dark';
const SETTINGS_KEYWORDS: Partial<Record<SettingsSection, string>> = {
  Models: 'model gpt claude chat build review thinking', 'Gaming mode': 'gaming throttle performance smooth builds tests', 'Phone access': 'phone remote tailscale tailnet pair mobile', Connectors: 'integrations accounts jira slack bitbucket github gmail keyring keys scripts ticket board', Permissions: 'team permissions',
  'Pi launch': 'skills extensions instructions tools prompts mcp themes',
  'Compaction and retries': 'compact retry cache warming tokens delay',
  'Project overrides': 'project compaction retry transport', 'Project resources': 'rules skills extensions prompts tools cache inventory',
  Packages: 'install update pin rollback extension', Diagnostics: 'version subscription export update install upgrade',
  'MCP servers': 'connector integration tools sign in approvals', Harness: 'prompt routing manager lane reviewer',
  Operations: 'freeze quiet hours stop notifications', 'Background tasks': 'commands output stop',
  Schedules: 'cron recurring loop', Appearance: 'theme dark light', 'Workspace backup': 'export import restore', Keyboard: 'shortcuts',
};
function matchesSettings(section: SettingsSection, query: string) {
  return `${section} ${SETTINGS_KEYWORDS[section] ?? ''}`.toLowerCase().includes(query.trim().toLowerCase());
}

export const KEYS: [string, string][] = [
  ['Ctrl K', 'Search files, tasks and commands'], ['Ctrl N', 'New task'], ['Ctrl ,', 'Settings'], ['Ctrl \\', 'Code view'],
  ['Ctrl 1–9', 'Jump to a task'], ['↵', 'Send the message you are typing'], ['Alt ↵', 'Queue a follow-up'],
  ['Shift Tab', 'Change the permission mode'], ['Esc', 'Stop the agent, or close'],
];

type Models = { gpt: string[]; claude: string[]; default_gpt: string; default_claude: string };
type Connections = { gpt: boolean; claude: boolean; problems?: Partial<Record<'GPT' | 'Claude', string | null>> };

/** One read per section, with its error kept as the runner reported it. */
function useRead<T>(path: string) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  const [round, setRound] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<T>(path, undefined, undefined, abort.signal)
      .then((value) => { if (!abort.signal.aborted) setState({ value }); })
      .catch((e: unknown) => { if (!abort.signal.aborted) setState({ error: e instanceof Error ? e.message : String(e) }); });
    return () => abort.abort();
  }, [path, round]);
  return { ...state, reread: useCallback(() => setRound((n) => n + 1), []) };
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
      {/* The kinds of work first, as in the prototype; Pi's own defaults (what "Pi default" means) after them. */}
      {value && <PiModelProfiles />}
      <h2 className="c-group-label">Pi default model per subscription</h2>
      {error ? <Problem text={error} /> : !value ? <Lives>Reading Pi’s models…</Lives> : (
        <>
          <Row label="GPT" hint={counted(value.gpt.length, 'model')}><code>{value.default_gpt}</code></Row>
          <Row label="Claude" hint={counted(value.claude.length, 'model')}><code>{value.default_claude}</code></Row>
        </>
      )}
    </>
  );
}

const NAMES = { GPT: 'ChatGPT', Claude: 'Claude' } as const;

/** Pi's own login for each subscription: started here, then followed until it connects or fails. */
function AccountsSection() {
  const { value, error, reread } = useRead<Connections>('connections');
  const [login, setLogin] = useState<{ provider: 'GPT' | 'Claude'; progress: Login } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = login?.progress.pending ? login.provider : null;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      request<Login>('connect/' + pending)
        .then((progress) => { setLogin({ provider: pending, progress }); if (progress.connected) reread(); })
        .catch(() => setProblem('Could not read the sign-in status.'));
    }, 700);
    return () => clearInterval(timer);
  }, [pending, reread]);
  const signIn = (provider: 'GPT' | 'Claude') => {
    setProblem(null);
    request<Login>('connect/' + provider, {})
      .then((progress) => { setLogin({ provider, progress }); if (progress.connected) reread(); })
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  };
  if (error) return <Problem text={error} />;
  if (!value) return <Lives>Reading the subscriptions…</Lives>;
  return (
    <>
      {(['GPT', 'Claude'] as const).map((p) => {
        const on = p === 'GPT' ? value.gpt : value.claude;
        const note = value.problems?.[p];
        return (
          <div key={p} role="group" aria-label={p}>
            <Row label={NAMES[p]}>{on ? 'Signed in' : (
              <Button variant="default" type="button" disabled={pending === p} onClick={() => signIn(p)}>{pending === p ? 'Signing in…' : `Sign in to ${NAMES[p]}`}</Button>
            )}</Row>
            {note && <p className="c-meta">{note}</p>}
          </div>
        );
      })}
      {login?.progress.pending && login.progress.url && (
        <p className="c-meta"><a href={login.progress.url} target="_blank" rel="noreferrer">Continue signing in to {NAMES[login.provider]} in your browser</a></p>
      )}
      {login?.progress.error && <Problem text={login.progress.error} />}
      {problem && <Problem text={problem} />}
    </>
  );
}

export function CalmSettings({ theme, onTheme, initial = 'Models', onClose = () => {} }: {
  theme: Theme_; onTheme: (t: Theme_) => void; initial?: SettingsSection; onClose?: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initial);
  const [search, setSearch] = useState('');
  const visible = ALL.filter((item) => matchesSettings(item, search));
  const groups = SETTINGS_GROUPS.map((g) => ({ title: g.label, items: g.sections.filter((item) => visible.includes(item)) as string[] })).filter((g) => g.items.length > 0);
  return (
    <div className="c-settings c-settings-sheet">
      <div className="c-settings-nav">
        <input className="c-field" type="search" aria-label="Search settings" placeholder="Search settings" value={search} onChange={(event) => { const value = event.target.value; setSearch(value); const matches = ALL.filter((item) => matchesSettings(item, value)); if (matches.length && !matches.includes(section)) setSection(matches[0]); }} />
        <SectionList label="Settings sections" groups={groups} value={section} onChange={(item) => setSection(item as SettingsSection)} />
        {visible.length === 0 && <p className="c-meta">No matching settings sections.</p>}
      </div>
      <div className="c-settings-body" role="tabpanel" aria-label={section}>
        {section === 'Models' && <ModelsSection />}
        {section === 'Accounts' && <AccountsSection />}
        {section === 'Pi launch' && <PiLaunchSettings />}
        {section === 'Compaction and retries' && <PiRuntimeSettings />}
        {section === 'Project overrides' && <PiProjectOptions />}
        {section === 'Project resources' && <PiResources />}
        {section === 'Packages' && <PiPackages />}
        {section === 'Diagnostics' && <><PiDiagnostics /><Updates /></>}
        {section === 'MCP servers' && <McpSettings />}
        {/* Moved from the rail (plan 3.7); row 6 makes it Connectors: every account, your scripts, keys and the ticket board. */}
        {section === 'Connectors' && <ConnectorsSection />}
        {/* Row 7: the phone page over your tailnet, turned on and paired from here. */}
        {section === 'Phone access' && <PhoneAccess />}
        {/* Row 8: gaming mode and the update prompt, disabled with the reason until the engine throttles and checks. */}
        {section === 'Gaming mode' && <GamingMode />}
        {section === 'Permissions' && <Lives>Who decides commands, edits, pull requests, merges, live writes and messages is set per team, in
          Team settings, and each lane has its own permission mode. Credential files are always denied.</Lives>}
        {section === 'Appearance' && (
          <div className="c-field-row">
            <span className="c-label">Theme</span>
            <Segmented label="Theme" value={theme} onChange={onTheme} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </div>
        )}
        {section === 'Operations' && <WorkspaceOperations />}
        {section === 'Background tasks' && <BackgroundSettings />}
        {section === 'Schedules' && <SchedulesSettings />}
        {section === 'Harness' && <HarnessSettings />}
        {section === 'Workspace backup' && <BackupSettings />}
        {section === 'Keyboard' && KEYS.map(([k, what]) => <Row key={k} label={what}><Kbd>{k}</Kbd></Row>)}
      </div>
    </div>
  );
}
