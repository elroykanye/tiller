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
import { projectChoices } from './project-choices';
import { useTrackedSettingsSave } from './tracked-settings-save';
import { boundedSettingsRead } from './settings-read';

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
  Accounts: 'api key provider opencode opencode go openrouter openai anthropic gemini google mistral deepseek groq xai glm zai z.ai kimi moonshot qwen grok sign in',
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
  const searchable = `${section} ${SETTINGS_KEYWORDS[section] ?? ''}`.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => searchable.includes(word));
}

export const KEYS: [string, string][] = [
  ['Ctrl K', 'Search files, tasks and commands'], ['Ctrl N', 'New chat'], ['Ctrl ,', 'Settings'], ['Ctrl \\', 'Code view'],
  ['Ctrl 1–9', 'Jump to a task'], ['Ctrl P', 'Open a file in Code view'], ['↵', 'Send the message you are typing'], ['Shift ↵', 'New line in a message'], ['Alt ↵', 'Queue a follow-up in a running chat'],
  ['Shift Tab', 'Change permission mode in the message box, when available'], ['Esc', 'Stop the agent from the message box, or close a panel'],
];

type Models = { gpt: string[]; claude: string[]; default_gpt: string; default_claude: string };
type Connections = { gpt: boolean; claude: boolean; problems?: Partial<Record<'GPT' | 'Claude', string | null>> };

/** Every page starts the same way: its name, then one line on what it holds (sweep c5363ff S3). */
export const INTRO: Record<SettingsSection, string> = {
  Models: 'The AI models you can use, and the ones Tiller starts with.',
  Accounts: 'Sign in to ChatGPT and Claude subscriptions, or add API keys for model providers.',
  Permissions: 'Where each kind of permission is decided.',
  'Phone access': 'Read and reply in your chats and answer decisions from your phone, over your private tailnet only.',
  'Pi launch': 'What Pi loads when Tiller starts it.',
  'Compaction and retries': 'How Pi trims a long conversation and retries a failed request. Empty fields inherit Pi’s settings.',
  'Project overrides': 'Settings stored in one project’s Pi settings, and the folders outside it that Pi may use. An empty value inherits Pi’s other settings.',
  Diagnostics: 'What is running, and a report to attach when something goes wrong.',
  'Project resources': 'The rules, skills, prompts and tools Pi found in a project.',
  Packages: 'Pi packages installed in a project.',
  'Tools & connections': 'Connect services, manage MCP servers and choose the tools projects can use.',
  Harness: 'The instructions Tiller gives the manager, lanes and reviewers. Pi sessions find their project instructions through Pi.',
  Operations: 'Stop everything at once, pause new work, and set hours when new work and notifications are paused.',
  'Background tasks': 'Long-running commands started in a chat’s project.',
  Schedules: 'Messages sent to a chat on a timetable.',
  Appearance: 'How Tiller looks.',
  Keyboard: 'The keys Tiller answers to.',
  'Gaming mode': 'Build and test throttling is not available in this version.',
  'Workspace backup': 'Export and import project records, chats and run history.',
};
const PROJECT_SCOPED: SettingsSection[] = ['Project overrides', 'Project resources', 'Packages'];
const CHAT_SCOPED: SettingsSection[] = ['Background tasks', 'Schedules'];

/** One read per section, with its error kept as the runner reported it. */
function useRead<T>(path: string) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  const [round, setRound] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState((previous) => previous.error ? {} : previous);
    boundedSettingsRead<T>(path, undefined, controller.signal)
      .then((value) => { if (active) setState({ value }); })
      .catch((e: unknown) => { if (active) setState({ error: e instanceof Error ? e.message : String(e) }); });
    return () => { active = false; controller.abort(); };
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
  const { value, error, reread } = useRead<Models & Catalog>('settings/pi/models');
  // Pi's own default per subscription first (what "Pi default" means in the choices), then the choices and their
  // Save at the end, so the button closes the rows it saves (sweep c5363ff S11).
  if (error) return <><Problem text={error} /><Button variant="default" type="button" onClick={reread}>Retry model list</Button></>;
  if (!value) return <Lives>Reading Pi’s models…</Lives>;
  return (
    <>
      <Sub>Subscriptions</Sub>
      <div aria-label="Pi defaults" role="group">
        <Field label="ChatGPT" hint="Pi default"><span><PiDefault value={value} family="gpt" /></span></Field>
        <Field label="Claude" hint="Pi default"><span><PiDefault value={value} family="claude" /></span></Field>
      </div>
      <Sub>Default models</Sub>
      <PiModelProfiles catalog={value} />
      {/* Provider discovery is asynchronous. Keep its changing rows below the
          model controls so they cannot move a choice while it is being used. */}
      <ProviderKeys short />
    </>
  );
}

const NAMES = { GPT: providerName('GPT'), Claude: providerName('Claude') } as const;

async function subscriptionLoginStatus(provider: 'GPT' | 'Claude'): Promise<Login> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try { return await request<Login>('connect/' + provider, undefined, undefined, controller.signal); }
  finally { clearTimeout(timer); }
}

/** Pi's own login for each subscription: started here, then followed until it connects or fails. */
function AccountsSection() {
  const { value, error, reread } = useRead<Connections>('connections');
  const [logins, setLogins] = useState<Partial<Record<'GPT' | 'Claude', Login>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [checkFailed, setCheckFailed] = useState<('GPT' | 'Claude')[]>([]);
  const [checkRound, setCheckRound] = useState(0);
  const signInStart = useTrackedSettingsSave('subscription-sign-in-start', () => { setCheckRound((round) => round + 1); reread(); });
  const starting = signInStart.operation.pending ? signInStart.operation.subject as 'GPT' | 'Claude' : null;
  const [stoppedWaiting, setStoppedWaiting] = useState<('GPT' | 'Claude')[]>([]);
  const providers = (['GPT', 'Claude'] as const);
  const pending = providers.filter((provider) => logins[provider]?.pending);
  const pendingKey = pending.join(',');
  useEffect(() => {
    let active = true;
    setChecking(true);
    void Promise.allSettled(providers.map(subscriptionLoginStatus)).then((results) => {
      if (!active) return;
      setLogins((current) => {
        const recovered = { ...current };
        results.forEach((result, index) => {
          if (result.status !== 'fulfilled') return;
          const provider = providers[index];
          if (result.value.pending || result.value.error) recovered[provider] = result.value;
          else delete recovered[provider];
        });
        return recovered;
      });
      results.forEach((result) => {
        if (result.status === 'fulfilled' && result.value.connected) reread();
      });
      const failed = providers.filter((_, index) => results[index].status === 'rejected');
      setCheckFailed(failed);
      if (!failed.length) setProblem(null);
      setChecking(false);
    });
    return () => { active = false; };
  // Providers are a fixed pair. The explicit retry starts a fresh check.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkRound, reread]);
  useEffect(() => {
    if (!pendingKey) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const names = pendingKey.split(',') as ('GPT' | 'Claude')[];
      const results = await Promise.allSettled(names.map(subscriptionLoginStatus));
      if (!active) return;
      setLogins((current) => {
        const next = { ...current };
        results.forEach((result, index) => {
          const provider = names[index];
          if (result.status === 'fulfilled' && current[provider]?.pending) next[provider] = result.value.pending ? { ...current[provider], ...result.value } : result.value;
        });
        return next;
      });
      if (results.some((result) => result.status === 'rejected')) setProblem('Could not read the sign-in status. Tiller will keep checking.');
      else setProblem(null);
      if (results.some((result) => result.status === 'fulfilled' && result.value.connected)) reread();
      timer = setTimeout(poll, 700);
    };
    timer = setTimeout(poll, 700);
    return () => { active = false; clearTimeout(timer); };
  }, [pendingKey, reread]);
  const signIn = (provider: 'GPT' | 'Claude') => {
    if (starting || logins[provider]?.pending || checking || checkFailed.includes(provider) || stoppedWaiting.includes(provider)) return;
    setProblem(null);
    void signInStart.run(async () => {
      const progress = await request<Login>('connect/' + provider, {});
      setLogins((current) => ({ ...current, [provider]: progress }));
      if (progress.connected) reread();
    }, { subject: provider, keys: [] });
  };
  if (error) return <><Problem text={error} /><Button variant="default" type="button" onClick={reread}>Retry subscriptions</Button></>;
  if (!value) return <Lives>Reading the subscriptions…</Lives>;
  return (
    <>
      {(['GPT', 'Claude'] as const).map((p) => {
        const on = p === 'GPT' ? value.gpt : value.claude;
        const note = logins[p]?.pending || starting === p ? 'Sign-in in progress.' : value.problems?.[p];
        return (
          <Field key={p} label={NAMES[p]} hint={note ?? undefined}>{on ? 'Signed in' : (
            <Button variant="default" type="button" disabled={!!logins[p]?.pending || !!starting || checking || checkFailed.includes(p) || stoppedWaiting.includes(p)} onClick={() => signIn(p)}>{logins[p]?.pending || starting === p ? 'Signing in…' : `Sign in to ${NAMES[p]}`}</Button>
          )}</Field>
        );
      })}
      {checking && <p className="c-meta">Checking for sign-ins already in progress…</p>}
      {providers.map((provider) => logins[provider]?.pending && <div key={provider}><p className="c-meta">Finish signing in to {NAMES[provider]} in your browser. Stopping the wait does not cancel the sign-in.</p>
        {logins[provider]?.url && <p className="c-meta"><a href={logins[provider]?.url} target="_blank" rel="noreferrer">Continue signing in to {NAMES[provider]} in your browser</a></p>}
        <Button variant="default" type="button" aria-label={`Stop waiting for ${NAMES[provider]}`} onClick={() => { setLogins((current) => { const next = { ...current }; delete next[provider]; return next; }); setStoppedWaiting((current) => [...new Set([...current, provider])]); setProblem(null); }}>Stop waiting</Button></div>)}
      {providers.map((provider) => logins[provider]?.error && !(provider === 'GPT' ? value.gpt : value.claude) && <Problem key={provider} text={`${NAMES[provider]}: ${logins[provider]?.error}`} />)}
      {checkFailed.length > 0 && <Problem text={`Could not check sign-in status for ${checkFailed.map((provider) => NAMES[provider]).join(' and ')}. Check the status before starting that sign-in.`} />}
      {stoppedWaiting.length > 0 && <p className="c-meta">Check sign-in status before starting another sign-in for {stoppedWaiting.map((provider) => NAMES[provider]).join(' and ')}.</p>}
      {(problem || signInStart.operation.error) && <Problem text={problem ?? signInStart.operation.error!} />}
      {(problem || signInStart.operation.error || stoppedWaiting.length > 0 || checkFailed.length > 0) && <Button variant="default" type="button" disabled={checking || !!starting} onClick={() => { signInStart.clear(); setProblem(null); setChecking(true); setStoppedWaiting([]); setCheckRound((round) => round + 1); }}>Check sign-in status</Button>}
    </>
  );
}

type Item = { id: string; name?: string; title?: string; root?: string | null; archived?: boolean; project_id?: string | null };
function chatChoices(chats: Item[], projects: Item[]) {
  const projectLabels = new Map(projectChoices(projects).map((item) => [item.value, item.label]));
  const labels = chats.map((chat) => {
    const context = (chat.project_id && projectLabels.get(chat.project_id)) || (chat.project_id ? `Project ${chat.project_id}` : 'No project');
    return { value: chat.id, label: `${chat.title ?? chat.id} · ${context}` };
  });
  const counts = new Map<string, number>();
  labels.forEach(({ label }) => counts.set(label, (counts.get(label) ?? 0) + 1));
  return labels.map((item) => counts.get(item.label)! > 1 ? { ...item, label: `${item.label} · ${item.value}` } : item);
}
/** The project or chat a scoped page shows, chosen once in the page header and kept while moving between those pages
 *  (sweep c5363ff S7: Project resources, Packages, Background tasks and Schedules were each a lone select on an empty page). */
function useScope(initialProject?: string | null) {
  const [state, setState] = useState<{ projects: Item[]; chats: Item[] } | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);
  const [project, setProject] = useState(initialProject ?? '');
  const [chat, setChat] = useState('');
  useEffect(() => {
    let live = true;
    setScopeError(null); setLoading(true);
    boundedSettingsRead<{ projects?: Item[]; chats?: Item[] }>('state').then((value) => {
      if (!live) return;
      if (!Array.isArray(value.projects) || !Array.isArray(value.chats)) throw new Error('The workspace returned an incomplete project and chat list.');
      const projects = value.projects.filter((p) => !p.archived);
      const chats = value.chats.filter((c) => !c.archived);
      setState({ projects, chats });
      setProject((current) => projects.some((project) => project.id === current) ? current : '');
      setChat((current) => chats.some((chat) => chat.id === current) ? current : '');
    }).catch((error: unknown) => { if (live) { setState(null); setScopeError(error instanceof Error ? error.message : String(error)); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [round]);
  return { state, project, setProject, chat, setChat, error: scopeError, loading, retry: () => setRound((value) => value + 1) };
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
        <input className="c-field" type="search" aria-label="Search settings" placeholder="Search settings" value={search} onChange={(event) => setSearch(event.target.value)} />
        <SectionList label="Settings sections" groups={groups} value={section} onChange={(item) => setSection(item as SettingsSection)} />
        {visible.length === 0 && <p className="c-meta">No matching settings sections.</p>}
        {search && visible.length > 0 && !visible.includes(section) && <p className="c-meta">Select a result to open it.</p>}
      </div>
      <div key={section} className="c-settings-body" role="tabpanel" aria-label={section}>
        <header className="c-spage-h">
          <h2>{section}</h2>
          <p className="c-meta">{INTRO[section]}</p>
          {(projectScoped || chatScoped || section === 'Tools & connections') && scope.error && <><p className="c-meta" role="alert">Could not load projects and chats: {scope.error}</p><Button type="button" variant="default" onClick={scope.retry}>Retry loading projects and chats</Button></>}
          {(projectScoped || chatScoped) && !scope.state && !scope.error && <p className="c-meta">Loading projects and chats…</p>}
          {(projectScoped || chatScoped || section === 'Tools & connections') && scope.state && <Button type="button" variant="default" disabled={scope.loading} onClick={scope.retry}>{scope.loading ? 'Refreshing projects and chats…' : 'Refresh projects and chats'}</Button>}
          {projectScoped && scope.state && (scope.state.projects.length
            ? <><Field label="Project"><Choice label="Project" value={scope.project} placeholder="Choose a project" onChange={scope.setProject} data={projectChoices(scope.state.projects)} /></Field>{!scope.project && <p className="c-meta">Choose a project to view or change its settings.</p>}{scope.state.projects.find((p) => p.id === scope.project)?.root && <p className="c-meta" style={{ overflowWrap: 'anywhere' }}>Project folder: <code>{scope.state.projects.find((p) => p.id === scope.project)?.root}</code></p>}</>
            : <p className="c-meta">Add a project first; these settings belong to one project.</p>)}
          {chatScoped && scope.state && (scope.state.chats.length
            ? <Field label="Chat"><Choice label="Chat" value={scope.chat} placeholder="Choose a chat" onChange={scope.setChat} data={chatChoices(scope.state.chats, scope.state.projects)} /></Field>
            : <p className="c-meta">No chats yet.</p>)}
        </header>
        {section === 'Models' && <ModelsSection />}
        {section === 'Accounts' && <><AccountsSection /><ProviderKeys /></>}
        {section === 'Pi launch' && <PiLaunchSettings />}
        {section === 'Compaction and retries' && <PiRuntimeSettings onProjectOverrides={() => setSection('Project overrides')} onDiagnostics={() => setSection('Diagnostics')} />}
        {section === 'Project overrides' && scope.state && scope.project && <><PiProjectOptions project={scope.project} onProjectResources={() => setSection('Project resources')} />
          {scope.project && <><Sub>Folders outside the project</Sub><ProjectFolders project={scope.project} /></>}</>}
        {section === 'Project resources' && scope.state && scope.project && <PiResources project={scope.project} />}
        {section === 'Packages' && scope.state && scope.project && <PiPackages project={scope.project} projectNames={projectChoices(scope.state.projects).map((item) => ({ id: item.value, name: item.label }))} />}
        {section === 'Diagnostics' && <><PiDiagnostics /><Updates /></>}
        {section === 'Tools & connections' && (scope.state || scope.error ? <ToolsConnections project={scope.state ? scope.project : ''} projects={scope.state?.projects ?? []} chats={scope.state?.chats ?? []} projectsAvailable={!!scope.state} onProjectChange={scope.setProject} /> : <p className="c-meta">Loading projects and chats…</p>)}
        {/* Row 7: the phone page over your tailnet, turned on and paired from here. */}
        {section === 'Phone access' && <PhoneAccess />}
        {/* Row 8: gaming mode, said plainly to come in a later version, never shown as a switch that cannot switch. */}
        {section === 'Gaming mode' && <GamingMode />}
        {section === 'Permissions' && <PermissionsSection onFolders={() => setSection('Project overrides')} onTools={() => setSection('Tools & connections')} />}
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
function PermissionsSection({ onFolders, onTools }: { onFolders: () => void; onTools: () => void }) {
  return (
    <>
      <Field label="Commands, edits, pull requests, merges, live writes and messages">Each team, in Team settings · Who decides</Field>
      <Field label="Edits in one lane">That lane’s permission mode, in its lane settings</Field>
      <Field label="Edits in a chat">The mode under the chat’s message box (Shift Tab)</Field>
      <Field label="Folders outside a project"><div><p className="c-meta">Choose a project, then grant access under Folders outside the project.</p><Button variant="default" type="button" onClick={onFolders}>Open project folder access</Button></div></Field>
      <Field label="MCP tools and connectors"><div><p className="c-meta">Set general defaults or choose access for one project.</p><Button variant="default" type="button" onClick={onTools}>Open tools and connections</Button></div></Field>
      <Field label="Protected paths">Known credential locations and key files are blocked.</Field>
    </>
  );
}
