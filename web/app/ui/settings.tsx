'use client';
// Settings (prototype settings.png): a Pi group and a Tiller group. Values are read from the local runner; a setting
// with no route says so instead of showing a control that saves nothing.
import { counted } from './words';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { request, type Login } from '../../lib/runner';
import { Kbd, Segmented } from './frame-parts';
import { SectionList } from './layout-parts';
import { ProviderKeys } from './provider-keys';
import { PhoneAccess } from './phone-access';
import { GamingMode, Updates } from './gaming-updates';
import { PiRuntimeSettings } from './pi-runtime-settings';
import { ToolsConnections } from './tools-connections';
import { PiModelProfiles } from './pi-model-profiles';
import { BackupSettings } from './backup-settings';
import { HarnessSettings } from './harness-settings';
import { PiResources } from './pi-resources';
import { PiDiagnostics } from './pi-diagnostics';
import { PiPackages } from './pi-packages';
import { SchedulesSettings } from './schedules-settings';
import { PiProjectOptions } from './pi-project-options';
import { ProjectFolders } from './project-folders';
import { BackgroundSettings } from './background-settings';
import { PiLaunchSettings } from './pi-launch-settings';
import { WorkspaceOperations } from './workspace-operations';
import { Button } from '@mantine/core';
import { Choice, Field, Sub, providerName, modelName, type Catalog } from './settings-parts';

export const SETTINGS_GROUPS = [
  { label: 'Models and access', sections: ['Models', 'Accounts', 'Permissions', 'Phone access'] },
  { label: 'Running Pi', sections: ['Pi launch', 'Compaction and retries', 'Project overrides', 'Diagnostics'] },
  { label: 'Extensions', sections: ['Tools & connections', 'Project resources', 'Packages'] },
  { label: 'Automation', sections: ['Harness', 'Operations', 'Background tasks', 'Schedules'] },
  { label: 'Workspace', sections: ['Appearance', 'Keyboard', 'Gaming mode', 'Workspace backup'] },
] as const;
export type SettingsSection = (typeof SETTINGS_GROUPS)[number]['sections'][number];
const ALL = SETTINGS_GROUPS.flatMap((g) => g.sections) as SettingsSection[];
type Theme_ = 'light' | 'dark';
const SETTINGS_KEYWORDS: Partial<Record<SettingsSection, string>> = {
  Accounts: 'api key provider openrouter openai anthropic gemini google mistral deepseek groq xai glm zai z.ai kimi moonshot qwen grok sign in',
  Models: 'model gpt claude chat build review thinking glm zai z.ai deepseek kimi moonshot qwen gemini grok xai openrouter mistral groq provider api key add', 'Gaming mode': 'gaming throttle performance smooth builds tests', 'Phone access': 'phone remote tailscale tailnet pair mobile', 'Tools & connections': 'mcp servers integrations accounts jira slack bitbucket github gmail keyring keys scripts ticket board', Permissions: 'team permissions',
  'Pi launch': 'skills extensions instructions tools prompts mcp themes',
  'Compaction and retries': 'compact retry cache warming tokens delay',
  'Project overrides': 'project compaction retry transport folders access outside directory read edit commands', 'Project resources': 'rules skills extensions prompts tools cache inventory',
  Packages: 'install update pin rollback extension', Diagnostics: 'about version commit build subscription export update install upgrade',
  Harness: 'prompt routing manager lane reviewer',
  Operations: 'freeze quiet hours stop notifications', 'Background tasks': 'commands output stop',
  Schedules: 'cron recurring loop', Appearance: 'theme dark light', 'Workspace backup': 'export import restore', Keyboard: 'shortcuts',
};
function matchesSettings(section: SettingsSection, query: string) {
  return `${section} ${SETTINGS_KEYWORDS[section] ?? ''}`.toLowerCase().includes(query.trim().toLowerCase());
}

export const KEYS: [string, string][] = [
  ['Ctrl K', 'Search files, tasks and commands'], ['Ctrl N', 'New chat'], ['Ctrl ,', 'Settings'], ['Ctrl \\', 'Code view'],
  ['Ctrl 1–9', 'Jump to a task'], ['↵', 'Send the message you are typing'], ['Alt ↵', 'Queue a follow-up'],
  ['Shift Tab', 'Change the permission mode'], ['Esc', 'Stop the agent, or close'],
];

type Models = { gpt: string[]; claude: string[]; default_gpt: string; default_claude: string };
type Connections = { gpt: boolean; claude: boolean; problems?: Partial<Record<'GPT' | 'Claude', string | null>> };

/** Every page starts the same way: its name, then one line on what it holds (sweep c5363ff S3). */
export const INTRO: Record<SettingsSection, string> = {
  Models: 'The AI models you can use, and the ones Tiller starts with.',
  Accounts: 'Your ChatGPT and Claude subscriptions, signed in through Pi, and API keys for every other provider.',
  Permissions: 'Where each kind of permission is decided.',
  'Phone access': 'Read and reply in your chats and answer decisions from your phone, over your private tailnet only.',
  'Pi launch': 'What Pi loads when Tiller starts it.',
  'Compaction and retries': 'How Pi trims a long conversation and retries a failed request. Empty fields keep Pi’s default.',
  'Project overrides': 'Settings stored in one project’s Pi settings, and the folders outside it that Pi may use. An empty value inherits Pi’s other settings.',
  Diagnostics: 'What is running, and a report to attach when something goes wrong.',
  'Project resources': 'The rules, skills, prompts and tools Pi found in a project.',
  Packages: 'Pi packages installed in a project.',
  'Tools & connections': 'Connect services, manage MCP servers and choose the tools projects can use.',
  Harness: 'The instructions Tiller gives the manager, lanes and reviewers. Pi sessions find their project instructions through Pi.',
  Operations: 'Stop everything at once, pause new work for a while, and choose when notifications stay quiet.',
  'Background tasks': 'Long-running commands started in a chat’s project.',
  Schedules: 'Messages sent to a chat on a timetable.',
  Appearance: 'How Tiller looks.',
  Keyboard: 'The keys Tiller answers to.',
  'Gaming mode': 'Slow heavy local work, such as builds and tests, so your PC stays smooth.',
  'Workspace backup': 'Your projects, chats and runs in one file. Pi history, notebooks, schedules, connector settings and project files are not included.',
};
const PROJECT_SCOPED: SettingsSection[] = ['Project overrides', 'Project resources', 'Packages'];
const CHAT_SCOPED: SettingsSection[] = ['Background tasks', 'Schedules'];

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

const Problem = ({ text }: { text: string }) => <p className="c-meta" role="alert">{text}</p>;
const Lives = ({ children }: { children: ReactNode }) => <p className="c-meta">{children}</p>;

/** Pi's default model of a subscription, or that it offers none (a bare "· 0 models" read as a broken row). */
function PiDefault({ value, family }: { value: Models & Catalog; family: 'gpt' | 'claude' }) {
  const n = value[family].length;
  if (!n) return <span className="c-meta">No models. Sign in under Accounts.</span>;
  return <>{modelName(value, family, value[`default_${family}`])} <span className="c-meta">· {counted(n, 'model')}</span></>;
}

function ModelsSection() {
  const { value, error } = useRead<Models & Catalog>('settings/pi/models');
  // Pi's own default per subscription first (what "Pi default" means in the choices), then the choices and their
  // Save at the end, so the button closes the rows it saves (sweep c5363ff S11).
  if (error) return <Problem text={error} />;
  if (!value) return <Lives>Reading Pi’s models…</Lives>;
  return (
    <>
      <Sub>Subscriptions</Sub>
      <div aria-label="Pi defaults" role="group">
        <Field label="ChatGPT" hint="Pi default"><span><PiDefault value={value} family="gpt" /></span></Field>
        <Field label="Claude" hint="Pi default"><span><PiDefault value={value} family="claude" /></span></Field>
      </div>
      <ProviderKeys short />
      <Sub>Default models</Sub>
      <PiModelProfiles catalog={value} />
    </>
  );
}

const NAMES = { GPT: providerName('GPT'), Claude: providerName('Claude') } as const;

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
          <Field key={p} label={NAMES[p]} hint={note ?? undefined}>{on ? 'Signed in' : (
            <Button variant="default" type="button" disabled={pending === p} onClick={() => signIn(p)}>{pending === p ? 'Signing in…' : `Sign in to ${NAMES[p]}`}</Button>
          )}</Field>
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

type Item = { id: string; name?: string; title?: string; archived?: boolean };
/** The project or chat a scoped page shows, chosen once in the page header and kept while moving between those pages
 *  (sweep c5363ff S7: Project resources, Packages, Background tasks and Schedules were each a lone select on an empty page). */
function useScope(initialProject?: string | null) {
  const [state, setState] = useState<{ projects: Item[]; chats: Item[] } | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [project, setProject] = useState(initialProject ?? '');
  const [chat, setChat] = useState('');
  useEffect(() => {
    let live = true;
    request<{ projects?: Item[]; chats?: Item[] }>('state').then((value) => {
      if (!live) return;
      const projects = (value.projects ?? []).filter((p) => !p.archived);
      setState({ projects, chats: (value.chats ?? []).filter((c) => !c.archived) });
      setProject((current) => projects.some((project) => project.id === current) ? current : projects[0]?.id || '');
    }).catch((error: unknown) => { if (live) { setState({ projects: [], chats: [] }); setScopeError(error instanceof Error ? error.message : String(error)); } });
    return () => { live = false; };
  }, []);
  return { state, project, setProject, chat, setChat, error: scopeError };
}

export function CalmSettings({ theme, onTheme, initial = 'Models', initialProject, onClose = () => {} }: {
  theme: Theme_; onTheme: (t: Theme_) => void; initial?: SettingsSection; initialProject?: string | null; onClose?: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initial);
  const [search, setSearch] = useState('');
  const scope = useScope(initialProject);
  const visible = ALL.filter((item) => matchesSettings(item, search));
  const groups = SETTINGS_GROUPS.map((g) => ({ title: g.label, items: g.sections.filter((item) => visible.includes(item)) as string[] })).filter((g) => g.items.length > 0);
  const projectScoped = PROJECT_SCOPED.includes(section);
  const chatScoped = CHAT_SCOPED.includes(section);
  return (
    <div className="c-settings c-settings-sheet">
      <div className="c-settings-nav">
        <input className="c-field" type="search" aria-label="Search settings" placeholder="Search settings" value={search} onChange={(event) => { const value = event.target.value; setSearch(value); const matches = ALL.filter((item) => matchesSettings(item, value)); if (matches.length && !matches.includes(section)) setSection(matches[0]); }} />
        <SectionList label="Settings sections" groups={groups} value={section} onChange={(item) => setSection(item as SettingsSection)} />
        {visible.length === 0 && <p className="c-meta">No matching settings sections.</p>}
      </div>
      <div className="c-settings-body" role="tabpanel" aria-label={section}>
        <header className="c-spage-h">
          <h2>{section}</h2>
          <p className="c-meta">{INTRO[section]}</p>
          {projectScoped && scope.state && (scope.state.projects.length
            ? <Field label="Project"><Choice label="Project" value={scope.project} onChange={scope.setProject} data={scope.state.projects.map((p) => ({ value: p.id, label: p.name ?? p.id }))} /></Field>
            : <p className="c-meta">Add a project first; these settings belong to one project.</p>)}
          {chatScoped && scope.state && (scope.state.chats.length
            ? <Field label="Chat"><Choice label="Chat" value={scope.chat} placeholder="Choose a chat" onChange={scope.setChat} data={scope.state.chats.map((c) => ({ value: c.id, label: c.title ?? c.id }))} /></Field>
            : <p className="c-meta">No chats yet.</p>)}
        </header>
        {section === 'Models' && <ModelsSection />}
        {section === 'Accounts' && <><AccountsSection /><ProviderKeys /></>}
        {section === 'Pi launch' && <PiLaunchSettings />}
        {section === 'Compaction and retries' && <PiRuntimeSettings />}
        {section === 'Project overrides' && scope.state && <><PiProjectOptions project={scope.project} />
          {scope.project && <><Sub>Folders outside the project</Sub><ProjectFolders project={scope.project} /></>}</>}
        {section === 'Project resources' && scope.state && <PiResources project={scope.project} />}
        {section === 'Packages' && scope.state && <PiPackages project={scope.project} />}
        {section === 'Diagnostics' && <><PiDiagnostics /><Updates /></>}
        {section === 'Tools & connections' && <>{scope.error && <p className="c-meta" role="alert">Could not load projects: {scope.error}</p>}{scope.state ? <ToolsConnections project={scope.project} projects={scope.state.projects} onProjectChange={scope.setProject} /> : <p className="c-meta">Loading projects…</p>}</>}
        {/* Row 7: the phone page over your tailnet, turned on and paired from here. */}
        {section === 'Phone access' && <PhoneAccess />}
        {/* Row 8: gaming mode, said plainly to come in a later version, never shown as a switch that cannot switch. */}
        {section === 'Gaming mode' && <GamingMode />}
        {section === 'Permissions' && <PermissionsSection />}
        {section === 'Appearance' && (
          <Field label="Theme">
            <Segmented label="Theme" value={theme} onChange={onTheme} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </Field>
        )}
        {section === 'Operations' && <WorkspaceOperations />}
        {section === 'Background tasks' && scope.state && <BackgroundSettings chat={scope.chat} />}
        {section === 'Schedules' && scope.state && <SchedulesSettings chat={scope.chat} />}
        {section === 'Harness' && <HarnessSettings />}
        {section === 'Workspace backup' && <BackupSettings />}
        {section === 'Keyboard' && KEYS.map(([k, what]) => <Field key={k} label={what}><Kbd>{k}</Kbd></Field>)}
      </div>
    </div>
  );
}

/** Who decides what, as rows: each kind of permission and the place it is set (sweep c5363ff S8: it was one sentence). */
function PermissionsSection() {
  return (
    <>
      <Field label="Commands, edits, pull requests, merges, live writes and messages">Each team, in Team settings · Who decides</Field>
      <Field label="Edits in one lane">That lane’s permission mode, in its lane settings</Field>
      <Field label="Edits in a chat">The mode under the chat’s message box (Shift Tab)</Field>
      <Field label="Credential files">Always denied</Field>
    </>
  );
}
