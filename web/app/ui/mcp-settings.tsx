'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { McpApprovals } from './mcp-approvals';
import { McpHistory } from './mcp-history';
import { Button, Checkbox } from '@mantine/core';
import { Actions, Choice, Danger, Field, LongText, Sub, Text, Toggle } from './settings-parts';
import { READY_SERVERS, addBody, keptKeys, type ReadyServer } from './mcp-catalog';
import { KeyField } from './ready-connectors';
import { NewVariable, SavedVariables, VariableRows, variablesReady, type Variable } from './mcp-variables';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { describeToolExpectation, readToolDraft, sameToolExpectation, toolDraftKey, toolExpectation, type ToolExpectation } from './mcp-access';
import { useTrackedSettingsSave } from './tracked-settings-save';
import { boundedSettingsRead } from './settings-read';

type Server = { name: string; type: 'http' | 'stdio' | 'pi'; url?: string; command?: string; headerKeyRefs?: unknown; envKeyRefs?: unknown;
  /** null: a secret, kept in the keyring. */ variables?: Record<string, string | null>; variableProblem?: string };
/** A server already set up in Pi (GET /api/connectors/pi). The engine sends labels only: never an address, arguments or environment. */
type PiServer = { name: string; transport: string; host?: string | null; executable?: string | null; enabled?: boolean; adopted: boolean; changed?: boolean };
export function piLabel(server: PiServer): string {
  const where = server.transport === 'http' ? server.host : server.executable;
  return [server.transport === 'http' ? 'Remote' : 'Local', where, server.adopted ? 'added' : ''].filter(Boolean).join(' · ');
}
type SignIn = { pending?: boolean; finished?: boolean; cancelled?: boolean; error?: string };
type Catalog = { servers: Record<string, Server>; sign_in: Record<string, SignIn>; projects?: Record<string, Record<string, string[]>>; defaults?: Record<string, string[]> };
type Project = { id: string; name: string; archived?: boolean };
type Inspection = { state: string; tools: string[]; error?: string | null };

/** Which saved keys a local server's process receives, named before it is switched on (ChatGPT review, 16 Dec). */
function receives(ready: ReadyServer): string {
  const labels = [...new Set(Object.values(ready.envKeyRefs ?? {}))]
    .map((key) => ready.keys.find((need) => need.name === key)?.label ?? key);
  if (!labels.length) return '';
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  return ` It receives your ${list}.`;
}

const STATE: Record<string, string> = { connected: 'Connected', failed: 'Failed', unavailable: 'Not available', 'needs-auth': 'Needs sign-in' };
const ACTION_PROGRESS: Record<string, string> = { login: 'Starting sign-in…', cancel_login: 'Cancelling sign-in…', logout: 'Signing out…', remove: 'Removing server…' };
const ACTION_DONE: Record<string, string> = { login: 'Sign-in requested', cancel_login: 'Sign-in cancellation requested', logout: 'Signed out', remove: 'Removed server' };

// Runs once when a message or question appears. The end of the page is often the edge of the window, so being beside the
// button is not enough to be seen (walk, 17 Dec).
const showIt = (node: HTMLElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); };
// Wait until the newly opened editor has been laid out before moving its Save button into view.
const showToolSave = (node: HTMLElement | null) => {
  if (node) requestAnimationFrame(() => { if (node.isConnected) node.scrollIntoView?.({ block: 'nearest' }); });
};

export function McpSettings({ project: selectedProject, compact = false, onChanged, approvalProjects, approvalChats }: { project?: string; compact?: boolean; onChanged?: () => void; approvalProjects?: { id: string; name?: string }[]; approvalChats?: { id: string; title?: string }[] } = {}) {
  const [showHistory, setShowHistory] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogStale, setCatalogStale] = useState(false);
  const [inspection, setInspection] = useState<Record<string, Inspection>>({});
  // What went wrong, and where it was pressed: the page is several screens long, so a message at its top was never seen
  // from the form at its end (walk, 17 Dec).
  const [problem, setProblem] = useState<{ at: string; text: string } | null>(null);
  const failed = (at: string) => (e: unknown) => setProblem({ at, text: e instanceof Error ? e.message : String(e) });
  const problemAt = (at: string) => problem?.at === at && <p ref={showIt} className="c-meta" role="alert">{problem.text}</p>;
  const [localBusy, setBusy] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [remove, setRemove] = useState<{ name: string; at: string } | null>(null);
  const [logout, setLogout] = useState<string | null>(null);
  const [draft, setDraft] = useSetupDraft('mcp-new-server');
  const name = draft.name ?? '';
  const url = draft.url ?? '';
  const kind = draft.kind === 'stdio' ? 'stdio' : 'http';
  const command = draft.command ?? '';
  const args = draft.args ?? '';
  const mounts = draft.mounts ?? '';
  const mountPaths = mounts.split('\n').map((path) => path.trim()).filter(Boolean);
  const invalidMounts = mountPaths.length > 20 || mountPaths.some((path) => new TextEncoder().encode(path).length > 2048 || !(/^(\/|~\/)/.test(path)) || /[\u0000-\u001f\u007f-\u009f]/.test(path));
  const trusted = draft.trusted === 'true';
  const variables: Variable[] = draft.variables ? JSON.parse(draft.variables) as Variable[] : [];
  const [adding, setAdding] = useState<string | null>(null);
  const [variableDrafts] = useSetupDraft('mcp-new-variables');
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [project, setProject] = useState('');
  const [grants, setGrants] = useState<string[]>([]);
  const [grantBaseline, setGrantBaseline] = useState<ToolExpectation | null>(null);
  const [toolDrafts, setToolDrafts] = useSetupDraft('mcp-tool-selections');
  const draftsRef = useRef(toolDrafts);
  draftsRef.current = toolDrafts;
  const [grantServer, setGrantServer] = useState<string | null>(null);
  const [stored, setStored] = useState<string[] | null>(null);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [keysLoading, setKeysLoading] = useState(false);
  const keysRequest = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [addedServer, setAddedServer] = useState<string | null>(null);
  // Shown in the server's own section, where the Save button was: the page notice sits far above it (on-screen check, 18 Dec).
  const [savedTools, setSavedTools] = useState<string | null>(null);
  const [piRoots, setPiRoots] = useState<Project[]>([]);
  const [piRoot, setPiRoot] = useState('');
  const piRootRef = useRef(piRoot);
  piRootRef.current = piRoot;
  const [piServers, setPiServers] = useState<PiServer[] | null>(null);
  const [piError, setPiError] = useState<string | null>(null);
  const [piLoading, setPiLoading] = useState(false);
  const [piStateRetry, setPiStateRetry] = useState(0);
  const selectedScope = useRef({ project: selectedProject, epoch: 0 });
  const piRequest = useRef(0);
  if (selectedScope.current.project !== selectedProject) selectedScope.current = { project: selectedProject, epoch: selectedScope.current.epoch + 1 };
  useEffect(() => { setGrantServer(null); setProject(''); setGrants([]); }, [selectedProject]);
  const readKeys = useCallback(async () => {
    const generation = ++keysRequest.current;
    setKeysError(null); setKeysLoading(true);
    try {
      const result = await boundedSettingsRead<{ keys: { name: string }[] }>('keys');
      if (generation === keysRequest.current) setStored(result.keys.map((item) => item.name));
    } catch (problem) {
      if (generation === keysRequest.current) setKeysError(problem instanceof Error ? problem.message : String(problem));
    } finally { if (generation === keysRequest.current) setKeysLoading(false); }
  }, []);
  useEffect(() => { void readKeys(); return () => { keysRequest.current++; }; }, [readKeys]);
  // Pi's own servers for one project; a failed read is distinct from an empty list.
  useEffect(() => {
    let live = true;
    if (selectedProject) { piRequest.current++; setPiServers(null); setPiRoot(''); }
    setPiError(null);
    void boundedSettingsRead<{ projects: (Project & { root?: string })[] }>('state').then((s) => {
      if (!live) return;
      const open = (s.projects ?? []).filter((p) => !p.archived && (p as { root?: string }).root);
      setPiRoots(open); setPiRoot((current) => selectedProject ? ((open.find((item) => item.id === selectedProject) as { root?: string } | undefined)?.root ?? '') : current || ((open[0] as { root?: string } | undefined)?.root ?? ''));
    }, (problem: unknown) => { if (live) { setPiRoots([]); setPiRoot(''); setPiError(`Could not load project folders: ${problem instanceof Error ? problem.message : String(problem)}`); } });
    return () => { live = false; };
  }, [selectedProject, piStateRetry]);
  const readPi = useCallback(async (root: string) => {
    const generation = ++piRequest.current;
    if (!root) { setPiServers(null); setPiLoading(false); return; }
    setPiServers(null); setPiError(null); setPiLoading(true);
    try { const result = await boundedSettingsRead<{ servers: PiServer[] }>(`connectors/pi?project=${encodeURIComponent(root)}`); if (generation === piRequest.current) setPiServers(result.servers); }
    catch (problem) { if (generation === piRequest.current) setPiError(`Could not read Pi servers: ${problem instanceof Error ? problem.message : String(problem)}`); }
    finally { if (generation === piRequest.current) setPiLoading(false); }
  }, []);
  useEffect(() => { void readPi(piRoot); }, [piRoot, readPi]);
  const catalogRequest = useRef(0);
  const read = useCallback(async () => {
    const sequence = ++catalogRequest.current;
    try { const result = await boundedSettingsRead<Catalog>('connectors'); if (sequence === catalogRequest.current) { setCatalog(result); setCatalogStale(false); } }
    catch (error) { if (sequence === catalogRequest.current) throw error; }
  }, []);
  const [variableRefreshing, setVariableRefreshing] = useState(false);
  const variableOperation = useTrackedSettingsSave('mcp-variable-change', () => { setVariableRefreshing(true); void read().catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setVariableRefreshing(false)); onChanged?.(); });
  const [addRefreshing, setAddRefreshing] = useState(false);
  const serverAdd = useTrackedSettingsSave('mcp-server-add', () => { setAddRefreshing(true); void read().catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setAddRefreshing(false)); onChanged?.(); });
  const [actionRefreshing, setActionRefreshing] = useState(false);
  const serverAction = useTrackedSettingsSave('mcp-server-action', () => { setActionRefreshing(true); void read().catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setActionRefreshing(false)); onChanged?.(); });
  const [toolsRefreshing, setToolsRefreshing] = useState(false);
  const toolsSave = useTrackedSettingsSave('mcp-tool-access', () => { setToolsRefreshing(true); void read().catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setToolsRefreshing(false)); onChanged?.(); });
  const [readyRefreshing, setReadyRefreshing] = useState(false);
  const readyAdd = useTrackedSettingsSave('mcp-ready-add', () => { setReadyRefreshing(true); void read().catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setReadyRefreshing(false)); onChanged?.(); });
  const [piAdoptRefreshing, setPiAdoptRefreshing] = useState(false);
  const piAdopt = useTrackedSettingsSave('mcp-pi-adopt', () => { setPiAdoptRefreshing(true); void Promise.all([read(), readPi(piRoot)]).catch((error: unknown) => { setCatalogStale(true); failed('page')(error); }).finally(() => setPiAdoptRefreshing(false)); onChanged?.(); });
  const clearCompleted = () => {
    for (const operation of [variableOperation, serverAdd, serverAction, toolsSave, readyAdd, piAdopt]) {
      if (operation.operation.outcome === 'saved') operation.clear();
    }
    setAddedServer(null); setSavedTools(null); setNotice(null);
  };
  const setField = (field: string, value: string) => { serverAdd.clear(); setDraft((current) => ({ ...current, [field]: value })); };
  const busy = localBusy ?? (variableOperation.operation.pending || variableRefreshing ? variableOperation.operation.subject ?? 'variable' : null) ?? (serverAdd.operation.pending || addRefreshing ? 'new' : null) ?? (serverAction.operation.pending || actionRefreshing ? serverAction.operation.subject ?? 'server' : null) ?? (toolsSave.operation.pending || toolsRefreshing ? toolsSave.operation.subject ?? 'tools' : null) ?? (readyAdd.operation.pending || readyRefreshing ? readyAdd.operation.subject ?? 'ready' : null) ?? (piAdopt.operation.pending || piAdoptRefreshing ? piAdopt.operation.subject ?? 'pi' : null);
  useEffect(() => { void read().catch(failed('page')); }, [read]);
  const pending = Object.values(catalog?.sign_in ?? {}).some((item) => item.pending);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => { void read().catch(failed('page')); }, 1500);
    return () => clearInterval(timer);
  }, [pending, read]);
  const action = async (server: string, kind: 'inspect' | 'login' | 'cancel_login' | 'logout' | 'remove', at = server) => {
    if (busy !== null) return;
    clearCompleted(); serverAction.clear(); setBusy(server); setBusyAction(kind); setProblem(null);
    try {
      const perform = async () => {
      const result = await request<Inspection>(`connectors/server/${encodeURIComponent(server)}`, { action: kind });
      if (kind === 'inspect') setInspection((current) => ({ ...current, [server]: result }));
      else {
        setInspection((current) => { const next = { ...current }; delete next[server]; return next; });
        onChanged?.();
        try { await read(); }
        catch (e) {
          setCatalogStale(true);
          setProblem({ at: 'page', text: `Tiller accepted the ${kind === 'login' ? 'sign-in request' : kind === 'cancel_login' ? 'sign-in cancellation' : kind === 'logout' ? 'sign-out request' : 'removal'}, but could not refresh the server list: ${e instanceof Error ? e.message : String(e)}. Refresh before changing this server again.` });
          return;
        }
        if (kind === 'remove') await readPi(piRoot);
      }
      };
      if (kind === 'inspect') await perform();
      else await serverAction.run(async () => {
        try { await perform(); }
        catch (error) {
          try { await read(); } catch { setCatalogStale(true); }
          throw new Error(`${error instanceof Error ? error.message : String(error)} Check the server list before retrying.`);
        }
      }, { subject: server, keys: [kind] });
    } catch (e) { failed(at)(e); }
    finally { setBusy(null); setBusyAction(null); setRemove(null); }
  };
  const chooseTools = async (server: string) => {
    const epoch = selectedScope.current.epoch;
    toolsSave.clear(); setProblem(null);
    try {
      const workspace = await boundedSettingsRead<{ projects: Project[] }>('state');
      if (selectedScope.current.epoch !== epoch) return;
      setProjects(workspace.projects.filter((item) => !item.archived));
      const chosen = selectedProject && workspace.projects.some((item) => item.id === selectedProject && !item.archived) ? selectedProject : '';
      setProject(chosen);
      const saved = chosen ? readToolDraft(draftsRef.current[toolDraftKey(server, chosen)]) : null;
      setGrants(saved?.selected ?? (chosen ? catalog?.projects?.[chosen]?.[server] : undefined) ?? catalog?.defaults?.[server] ?? inspection[server]?.tools ?? []);
      setGrantBaseline(saved?.baseline ?? (chosen && catalog ? toolExpectation(catalog, server, chosen) : null));
      setGrantServer(server); setSavedTools(null);
    } catch (e) { if (selectedScope.current.epoch === epoch) failed(server)(e); }
  };
  const saveTools = async () => {
    if (!grantServer || !project || busy !== null) return;
    const epoch = selectedScope.current.epoch;
    const draftKey = toolDraftKey(grantServer, project);
    const submittedDraft = grantBaseline ? JSON.stringify({ selected: grants, baseline: grantBaseline }) : undefined;
    clearCompleted(); setBusy(grantServer); setProblem(null); setNotice(null); setSavedTools(null);
    try { await toolsSave.run(async () => { try {
      if (!grantBaseline) throw new Error('Refresh the server list before saving tool access.');
      await request(`connectors/server/${encodeURIComponent(grantServer)}`, { action: 'tools', project, tools: grants, expected: grantBaseline });
      if (submittedDraft !== undefined) setToolDrafts((current) => { if (current[draftKey] !== submittedDraft) return current; const next = { ...current }; delete next[draftKey]; return next; });
      try { await read(); }
      catch (e) {
        setGrantServer(null); setCatalogStale(true);
        setProblem({ at: 'page', text: `Tool access was saved, but the server list could not refresh: ${e instanceof Error ? e.message : String(e)}. Refresh the server list before changing access.` });
        onChanged?.();
        return;
      }
      if (selectedScope.current.epoch === epoch) { setGrantServer(null); setSavedTools(grantServer); } else setNotice('Tool access was saved for the previous project.'); onChanged?.();
    }
    catch (e) { if (selectedScope.current.epoch === epoch) { try { await read(); } catch { setCatalogStale(true); } failed(grantServer)(e); } else setProblem({ at: 'page', text: `Could not save tool access for the previous project: ${e instanceof Error ? e.message : String(e)}` }); throw e; }
    }, { subject: grantServer, keys: [project, projects?.find((item) => item.id === project)?.name ?? project] }); }
    finally { setBusy(null); }
  };
  const add = async () => {
    if (busy !== null || catalogStale) return;
    clearCompleted(); setBusy('new'); setProblem(null); setAddedServer(null);
    try { await serverAdd.run(async () => { try {
      const server = kind === 'http' ? { name, type: 'http', url, piAccount: true } : { name, type: 'stdio', command, args: args.split('\n').filter(Boolean), trusted, ...(mountPaths.length ? { mounts: mountPaths } : {}), ...(variables.length ? { values: variables } : {}) };
      await request('connectors', server);
      setDraft((current) => clearSubmittedDraft(current, draft, [...new Set([...Object.keys(current), ...Object.keys(draft)])]));
      try { await read(); }
      catch (e) { setCatalogStale(true); setProblem({ at: 'page', text: `The server was added, but the list could not refresh: ${e instanceof Error ? e.message : String(e)}.` }); onChanged?.(); return; }
      setAddedServer(server.name); onChanged?.();
    }
    catch (e) {
      try { await read(); } catch (refreshError) { setCatalogStale(true); failed('page')(refreshError); }
      throw new Error(`${e instanceof Error ? e.message : String(e)} Check the server list before retrying.`);
    }
    }, { subject: name, keys: [] }); }
    finally { setBusy(null); }
  };
  const changeVariable = async (server: string, body: object) => {
    if (busy !== null) return false;
    clearCompleted(); setBusy(server); setProblem(null);
    let accepted = false;
    try { await variableOperation.run(async () => {
      try {
      await request(`connectors/server/${encodeURIComponent(server)}`, body);
      accepted = true;
      onChanged?.();
      try { await read(); }
      catch (e) {
        setCatalogStale(true);
        setProblem({ at: 'page', text: `The variable change was saved, but the server list could not refresh: ${e instanceof Error ? e.message : String(e)}. Refresh before changing variables again.` });
      }
      } catch (error) {
        try { await read(); } catch (refreshError) { setCatalogStale(true); failed('page')(refreshError); }
        throw new Error(`${error instanceof Error ? error.message : String(error)} Check the server before retrying.`);
      }
    }, { subject: server, keys: [] }); return accepted; } finally { setBusy(null); }
  };
  const switchOn = async (ready: ReadyServer) => {
    if (busy !== null || catalogStale) return;
    clearCompleted(); setBusy(ready.name); setProblem(null); setNotice(null);
    try { await readyAdd.run(async () => { try {
      await request('connectors', addBody(ready));
      onChanged?.();
      let next: Catalog;
      try { next = await boundedSettingsRead<Catalog>('connectors'); }
      catch (e) {
        setCatalogStale(true);
        setProblem({ at: 'page', text: `${ready.label} was added, but Tiller could not verify its saved setup: ${e instanceof Error ? e.message : String(e)}. Refresh the server list before using or changing it.` });
        return;
      }
      const saved = next.servers[ready.name] as Record<string, unknown> | undefined;
      if (!saved) {
        setCatalog(next);
        throw new Error(`${ready.label} was added but is no longer in the server list. Check the current setup before trying again.`);
      } else if (!keptKeys(ready, saved)) {
        const references = ready.headerKeyRefs ? saved.headerKeyRefs : saved.envKeyRefs;
        if (references === undefined) {
          // An engine without key-reference support drops the field entirely.
          await request(`connectors/server/${encodeURIComponent(ready.name)}`, { action: 'remove' });
          onChanged?.();
          setNotice(`This Tiller build cannot pass keys to MCP servers yet, so ${ready.label} was not added.`);
          try { await read(); }
          catch (e) {
            setCatalogStale(true);
            setProblem({ at: 'page', text: `${ready.label} was removed because its key references were not saved, but the server list could not refresh: ${e instanceof Error ? e.message : String(e)}. Refresh before changing it again.` });
          }
          throw new Error(`This Tiller build cannot pass keys to MCP servers yet, so ${ready.label} was not added.`);
        } else {
          // A partial or changed setup may have been edited elsewhere; never delete it automatically.
          setCatalog(next);
        }
      } else { setCatalog(next); }
    } catch (e) {
      try { await read(); } catch { setCatalogStale(true); }
      if (!(e instanceof Error && e.message.startsWith('This Tiller build cannot pass keys'))) failed(`ready:${ready.name}`)(e);
      throw e;
    } }, { subject: ready.name, keys: [ready.label] }); } finally { setBusy(null); }
  };
  const adopt = async (server: PiServer) => {
    if (busy !== null || catalogStale || !piRoot) return;
    const root = piRoot;
    const projectName = piRoots.find((item) => (item as { root?: string }).root === root)?.name ?? root;
    clearCompleted(); setBusy(server.name); setProblem(null);
    try { await piAdopt.run(async () => { try {
      await request('connectors/pi/adopt', { project: root, name: server.name });
      onChanged?.();
      try { await read(); }
      catch (e) {
        setCatalogStale(true);
        setProblem({ at: 'page', text: `${server.name} was added from Pi, but the server list could not refresh: ${e instanceof Error ? e.message : String(e)}. Refresh before changing it again.` });
        return;
      }
      if (root === piRootRef.current) await readPi(root);
    } catch (e) {
      try { await read(); } catch { setCatalogStale(true); }
      failed(`pi:${server.name}`)(e);
      throw new Error(`${e instanceof Error ? e.message : String(e)} Check the server list before retrying.`);
    } }, { subject: server.name, keys: [root, projectName] }); } finally { setBusy(null); }
  };
  if (!catalog) return <div>{piAdopt.operation.pending && <p role="status" className="c-meta">Adding {piAdopt.operation.subject} from Pi for {piAdopt.operation.keys?.[1]}…</p>}{piAdopt.operation.error && <p role="alert" className="c-meta">{piAdopt.operation.error}</p>}{readyAdd.operation.pending && <p role="status" className="c-meta">Adding {readyAdd.operation.keys?.[0]}…</p>}{readyAdd.operation.error && <p role="alert" className="c-meta">{readyAdd.operation.error}</p>}{serverAdd.operation.pending && <p role="status" className="c-meta">Adding MCP server {serverAdd.operation.subject}…</p>}{serverAdd.operation.error && <p role="alert" className="c-meta">{serverAdd.operation.error}</p>}{serverAction.operation.pending && <p role="status" className="c-meta">{ACTION_PROGRESS[serverAction.operation.keys?.[0] ?? ''] ?? 'Updating server…'} {serverAction.operation.subject}</p>}{serverAction.operation.error && <p role="alert" className="c-meta">{serverAction.operation.error}</p>}{toolsSave.operation.pending && <p role="status" className="c-meta">Saving tool access for {toolsSave.operation.subject} in {toolsSave.operation.keys?.[1]}…</p>}{toolsSave.operation.error && <p role="alert" className="c-meta">Could not save tool access for {toolsSave.operation.subject} in {toolsSave.operation.keys?.[1]}: {toolsSave.operation.error}</p>}<p className="c-meta" role={problem ? 'alert' : undefined}>{problem?.text ?? 'Reading MCP servers…'}</p>
    {problem && <Button variant="default" type="button" onClick={() => { setProblem(null); void read().catch(failed('page')); }}>Retry MCP servers</Button>}</div>;
  // Asked where Remove was pressed, for the same reason as problemAt.
  const confirmAt = (at: string) => remove?.at === at && <div ref={showIt} role="dialog" aria-modal="true" aria-label="Remove MCP server"><p>Remove the server {remove.name}?</p>
    {busy !== null && <p role="status" className="c-meta">Wait for the current server change to finish before removing this server.</p>}
    {catalogStale && <p role="alert" className="c-meta">Refresh the server list before removing this server.</p>}
    <Actions><Button variant="default" type="button" onClick={() => setRemove(null)}>Cancel</Button>
    <Danger disabled={busy !== null || catalogStale} onClick={() => void action(remove.name, 'remove', at)}>Remove server</Danger></Actions></div>;
  // Each server's actions as one group with a gap; adding a server fills from a provider chosen in one select instead
  // of nine "Use …" buttons wrapping over two rows (sweep c5363ff S6, S15); themed fields and switches throughout.
  return <section className="c-controls" aria-label="MCP servers">
    <McpApprovals projects={approvalProjects ?? projects ?? []} chats={approvalChats} />
    <Actions><Button variant="default" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide approval history' : 'Show approval history'}</Button></Actions>
    {showHistory && <McpHistory />}
    {problemAt('page')}
    {piAdopt.operation.pending && <p role="status" className="c-meta">Adding {piAdopt.operation.subject} from Pi for {piAdopt.operation.keys?.[1]}…</p>}
    {piAdopt.operation.error && !problem && <p role="alert" className="c-meta">Could not add {piAdopt.operation.subject} from Pi for {piAdopt.operation.keys?.[1]}: {piAdopt.operation.error}</p>}
    {piAdopt.operation.outcome === 'saved' && !problem && <p role="status" className="c-meta">Added {piAdopt.operation.subject} from Pi for {piAdopt.operation.keys?.[1]}. Check its current status below.</p>}
    {readyAdd.operation.pending && <p role="status" className="c-meta">Adding {readyAdd.operation.keys?.[0]}…</p>}
    {readyAdd.operation.error && !problem && !notice && <p role="alert" className="c-meta">{readyAdd.operation.error} Check the server list before retrying.</p>}
    {serverAction.operation.pending && <p role="status" className="c-meta">{ACTION_PROGRESS[serverAction.operation.keys?.[0] ?? ''] ?? 'Updating server…'} {serverAction.operation.subject}</p>}
    {serverAction.operation.error && <p role="alert" className="c-meta">{serverAction.operation.error}</p>}
    {serverAction.operation.outcome === 'saved' && <p role="status" className="c-meta">{ACTION_DONE[serverAction.operation.keys?.[0] ?? ''] ?? 'Updated server'} {serverAction.operation.subject}. Check the server list for its current state.</p>}
    {toolsSave.operation.pending && <p role="status" className="c-meta">Saving tool access for {toolsSave.operation.subject} in {toolsSave.operation.keys?.[1]}…</p>}
    {toolsSave.operation.error && <p role="alert" className="c-meta">Could not save tool access for {toolsSave.operation.subject} in {toolsSave.operation.keys?.[1]}: {toolsSave.operation.error}</p>}
    {toolsSave.operation.outcome === 'saved' && !savedTools && !notice && <p role="status" className="c-meta">Saved tool access for {toolsSave.operation.subject} in {toolsSave.operation.keys?.[1]}. Check the project’s current access in the server list.</p>}
    {serverAdd.operation.pending && <p role="status" className="c-meta">Adding MCP server {serverAdd.operation.subject}…</p>}
    {compact && serverAdd.operation.error && <p role="status" className="c-meta">The server add failed. Open Add a custom server for details.</p>}
    {!serverAdd.operation.pending && serverAdd.operation.outcome === 'saved' && !addedServer && <p role="status" className="c-meta">Added {serverAdd.operation.subject}. Check the server list before using it.</p>}
    {variableOperation.operation.subject && !catalog?.servers[variableOperation.operation.subject] && variableOperation.operation.pending && <p role="status" className="c-meta">Saving variable change for {variableOperation.operation.subject}…</p>}
    {variableOperation.operation.subject && !catalog?.servers[variableOperation.operation.subject] && variableOperation.operation.error && <p role="alert" className="c-meta">{variableOperation.operation.error}</p>}
    {catalogStale && <Actions><Button variant="default" type="button" onClick={() => { void read().then(async () => { await readPi(piRoot); setProblem(null); }).catch(failed('page')); }}>Refresh MCP servers</Button></Actions>}
    {notice && <p className="c-meta" role="status">{notice}</p>}
    {compact && keysError && <><p role="alert" className="c-meta">Could not check saved keys: {keysError}</p><Button variant="default" type="button" onClick={() => void readKeys()}>Retry saved keys</Button></>}
    <details open={compact ? undefined : true} className="c-tools-section"><summary>Add a custom server</summary>
    <Field label="Transport">{busy !== null ? <Text label="Transport" value={kind === 'http' ? 'Remote HTTP' : 'Local executable'} readOnly onChange={() => {}} /> : <Choice label="Transport" value={kind} onChange={(v) => setField('kind', v)} data={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local executable' }]} />}</Field>
    <Field label="Name"><Text label="Name" value={name} readOnly={busy !== null} onChange={(v) => setField('name', v)} /></Field>
    {kind === 'http' ? <Field label="Server URL"><Text label="Server URL" type="url" value={url} readOnly={busy !== null} onChange={(v) => setField('url', v)} /></Field> : <>
      <Field label="Executable"><Text label="Executable" value={command} readOnly={busy !== null} onChange={(v) => setField('command', v)} /></Field>
      <Field label="Arguments" hint="One per line."><LongText label="Arguments, one per line" value={args} readOnly={busy !== null} onChange={(v) => setField('args', v)} /></Field>
      <Field label="Extra files or folders" hint="Optional. One absolute path or ~/ path per line. The server can read everything in each folder; choose only what it needs."><LongText label="Extra files or folders, one per line" value={mounts} readOnly={busy !== null} onChange={(v) => setField('mounts', v)} /></Field>
      {invalidMounts && <p role="alert" className="c-meta">Enter up to 20 absolute or ~/ paths, one per line.</p>}
      <VariableRows rows={variables} disabled={busy !== null} onChange={(v) => setField('variables', JSON.stringify(v))} />
      <Field label="I trust this executable" hint="Tiller checks this command, but not what a script of yours downloads or starts by itself. The server gets this computer’s language, time zone and certificate settings and the variables above, and no others."><Toggle label="I trust this executable" checked={trusted} disabled={busy !== null} onChange={(v) => setField('trusted', String(v))} /></Field>
    </>}
    {problemAt('new')}
    {serverAdd.operation.error && <p ref={showIt} role="alert" className="c-meta">{serverAdd.operation.error}</p>}
    {addedServer && <p role="status" className="c-meta">Added {addedServer}. All tools are allowed by default; you can choose specific tools above.</p>}
    <Actions><Button variant="filled" type="button" disabled={!name.trim() || (kind === 'http' ? !url.trim() : !command.trim() || !trusted || !variablesReady(variables) || invalidMounts) || busy !== null || catalogStale} onClick={() => void add()}>Add server</Button>
      {Object.values(draft).some(Boolean) && <Button variant="default" type="button" disabled={busy !== null} onClick={() => { serverAdd.clear(); setDraft({}); }}>Discard server draft</Button>}</Actions>
    </details>
    <details open={!compact ? true : undefined} className="c-tools-section"><summary>Ready servers</summary>
    <p className="c-meta">Servers that already exist, set up the way their makers publish them. Turn one on, then choose which tools each project may use.</p>
    {keysLoading && <p className="c-meta">Checking saved keys…</p>}
    {!compact && keysError && <><p role="alert" className="c-meta">Could not check saved keys: {keysError}</p><Button variant="default" type="button" onClick={() => void readKeys()}>Retry saved keys</Button></>}
    {READY_SERVERS.map((ready) => {
      const on = ready.name in catalog.servers;
      const knownKeys = !!stored && !keysError && !keysLoading;
      const missing = knownKeys ? ready.keys.filter((k) => !stored!.includes(k.name)) : [];
      const reason = !on && missing.length ? `Save the ${missing.map((k) => k.label).join(', ')} first.` : null;
      const missingReferences = on && !keptKeys(ready, catalog.servers[ready.name] as Record<string, unknown>);
      return <section key={ready.name} aria-label={ready.label} className="c-sgroup">
        <Field label={ready.label} hint={<>{ready.about}{ready.server.type === 'stdio' && <> Runs <code>{[ready.server.command, ...ready.server.args].join(' ')}</code> on this computer.{receives(ready)}</>}</>}>
          <Toggle label={`Use ${ready.label}`} checked={on} disabled={busy !== null || catalogStale || !!reason || (!!ready.keys.length && !knownKeys)} onChange={(next) => { if (next) void switchOn(ready); else setRemove({ name: ready.name, at: `ready:${ready.name}` }); }} />
        </Field>
        {confirmAt(`ready:${ready.name}`)}{problemAt(`ready:${ready.name}`)}
        {reason && <p className="c-meta">{reason}</p>}
        {missingReferences && <p role="alert" className="c-meta">This server has missing or different key references. Check the configured server, or turn it off and set it up again before using it.</p>}
        {ready.keys.map((k) => <KeyField key={k.name} need={k} saved={knownKeys ? stored!.includes(k.name) : null} disabled={!knownKeys} checking={keysLoading || (!stored && !keysError)} onSaved={() => void readKeys()} />)}
        {keysError && ready.keys.length > 0 && <Actions><Button variant="default" type="button" aria-label={`Retry saved keys for ${ready.label}`} onClick={() => void readKeys()}>Retry saved keys</Button></Actions>}
      </section>;
    })}
    </details>
    {(piServers || piError || piLoading) && <details open={!compact || !!piError ? true : undefined} className="c-tools-section">
      <summary>Servers from Pi</summary>
      <p className="c-meta">Servers already set up in Pi for this project. Turn one on to give it to lanes and chats here.</p>
      {!selectedProject && piRoots.length > 1 && <Field label="Pi project"><Choice label="Pi project" value={piRoot} disabled={busy !== null} onChange={setPiRoot}
        data={piRoots.map((p) => ({ value: (p as { root?: string }).root ?? '', label: p.name }))} /></Field>}
      {piLoading && <p className="c-meta">Reading Pi servers…</p>}
      {piError && <><p role="alert" className="c-meta">{piError}</p><Button variant="default" type="button" disabled={piLoading} onClick={() => { if (piRoot) void readPi(piRoot); else setPiStateRetry((value) => value + 1); }}>Retry Pi server list</Button></>}
      {piServers?.length === 0 && <p className="c-meta">Pi has no MCP servers set up for this project.</p>}
      {piServers?.map((server) => {
        const note = server.changed ? 'Its setup changed in Pi, so it is off. Turn it on to accept the change, then choose its tools again.'
          : server.enabled === false ? 'Turned off in Pi.' : !server.adopted && server.name in catalog.servers ? 'Another server already uses this name.' : null;
        return <div key={server.name}>
          <Field label={server.name} hint={piLabel(server)}>
            <Toggle label={`Use ${server.name} from Pi`} checked={server.adopted}
              disabled={busy !== null || catalogStale || (!server.adopted && !server.changed && !!note)}
              onChange={(next) => { if (next) void adopt(server); else setRemove({ name: server.name, at: `pi:${server.name}` }); }} />
          </Field>
          {confirmAt(`pi:${server.name}`)}{problemAt(`pi:${server.name}`)}
          {note && <p className="c-meta">{note}</p>}
        </div>;
      })}
    </details>}
    <details open={compact ? undefined : true} className="c-tools-section"><summary>Configured servers</summary>
    {Object.values(catalog.servers).length === 0 && <p className="c-meta">No MCP servers added.</p>}
    {Object.values(catalog.servers).map((server) => {
      const result = inspection[server.name];
      const signIn = catalog.sign_in?.[server.name];
      const savedDraft = project ? readToolDraft(toolDrafts[toolDraftKey(server.name, project)]) : null;
      const draftChanged = grantServer === server.name && grantBaseline !== null && savedDraft !== null && (JSON.stringify(savedDraft.selected) !== JSON.stringify(grants) || !sameToolExpectation(savedDraft.baseline, grantBaseline));
      return <section key={server.name} aria-label={server.name} className="c-sgroup">
        <b>{server.name}</b><p className="c-meta">{server.type === 'http' ? server.url : server.type === 'pi' ? 'Set up in Pi' : server.command}</p>
        {server.variables && Object.keys(server.variables).length > 0 && <SavedVariables server={server.name} variables={server.variables} busy={busy !== null || catalogStale} act={(body) => changeVariable(server.name, body)} />}
        {server.variableProblem && <p className="c-meta" role="alert">{server.variableProblem}</p>}
        {adding === server.name && <NewVariable server={server.name} taken={Object.keys(server.variables ?? {})} busy={busy !== null || catalogStale} act={(body) => changeVariable(server.name, body)} close={() => setAdding(null)} />}
        <Actions>
          <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'inspect')}>Inspect {server.name}</Button>
          {server.type === 'stdio' && adding !== server.name && <Button variant="default" type="button" aria-label={`${variableDrafts[server.name] ? 'Resume' : 'Add'} variable to ${server.name}`} disabled={busy !== null || catalogStale || Object.keys(server.variables ?? {}).length >= 32} onClick={() => setAdding(server.name)}>{variableDrafts[server.name] ? 'Resume variable draft' : 'Add variable'}</Button>}
          {server.type === 'http' && (signIn?.pending
            ? <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'cancel_login')}>Cancel sign-in</Button>
            : <Button variant="default" type="button" disabled={busy !== null || catalogStale} onClick={() => void action(server.name, 'login')}>Sign in</Button>)}
          {server.type === 'http' && !signIn?.pending && <Button variant="default" type="button" disabled={busy !== null || catalogStale} onClick={() => setLogout(server.name)}>Sign out</Button>}
          <Button variant="default" data-tone="danger" type="button" disabled={busy !== null || catalogStale} onClick={() => setRemove({ name: server.name, at: server.name })}>Remove</Button>
        </Actions>
        {confirmAt(server.name)}{problemAt(server.name)}
        {variableOperation.operation.subject === server.name && variableOperation.operation.pending && <p role="status" className="c-meta">Saving variable change for {server.name}…</p>}
        {variableOperation.operation.subject === server.name && variableOperation.operation.error && <p role="alert" className="c-meta">{variableOperation.operation.error}</p>}
        {savedTools === server.name && <p className="c-meta" role="status">Saved tool access for {server.name}.</p>}
        {busy === server.name && busyAction && ACTION_PROGRESS[busyAction] && <p className="c-meta" role="status">{ACTION_PROGRESS[busyAction]}</p>}
        {signIn?.pending && <p className="c-meta">Waiting for sign-in…</p>}
        {signIn?.finished && <p className="c-meta">Sign-in finished.</p>}
        {signIn?.error && <p role="alert" className="c-meta">{signIn.error}</p>}
        {!result && busy === server.name && busyAction === 'inspect' && <p className="c-meta">Checking…{server.type === 'stdio' ? ' The first start of a local server can take a minute or two while it downloads.' : ''}</p>}
        {result && <div><p className="c-meta">{STATE[result.state] ?? result.state}{busy === server.name && busyAction === 'inspect' ? ' · checking again…' : ''}{result.error ? ` · ${result.error}` : ''}</p>
          {result.tools.length ? <ul>{result.tools.map((tool) => <li key={tool}>{tool}</li>)}</ul> : result.state === 'connected' && <p className="c-meta">No tools reported.</p>}
          {result.state === 'connected' && <Actions><Button variant="default" type="button" disabled={catalogStale || busy !== null} onClick={() => void chooseTools(server.name)}>Choose project tools</Button></Actions>}</div>}
        {grantServer === server.name && projects && <div role="group" aria-label={`Project access for ${server.name}`}>
          <Field label="Project">{selectedProject ? (projects.find((item) => item.id === selectedProject)?.name ?? 'Project unavailable') : <Choice label="Project" value={project} disabled={busy !== null} placeholder="Choose a project" onChange={(id) => { const saved = readToolDraft(draftsRef.current[toolDraftKey(server.name, id)]); setProject(id); setGrants(saved?.selected ?? catalog.projects?.[id]?.[server.name] ?? catalog.defaults?.[server.name] ?? result?.tools ?? []); setGrantBaseline(saved?.baseline ?? toolExpectation(catalog, server.name, id)); }}
            data={projects.map((item) => ({ value: item.id, label: item.name }))} />}</Field>
          {project && <Field label="Tools">{(() => { const reported = result?.tools ?? []; const saved = catalog.projects?.[project]?.[server.name] ?? catalog.defaults?.[server.name] ?? []; const tools = [...new Set([...reported, ...saved, ...grants])]; return <>
            {tools.some((tool) => !reported.includes(tool)) && <p className="c-meta">Previously allowed tools that the server no longer reports are shown below. Remove them if they should not be allowed if they return.</p>}
            {tools.map((tool) => <Checkbox key={tool} label={reported.includes(tool) ? tool : `${tool} (not reported by server)`} checked={grants.includes(tool)} disabled={busy !== null || draftChanged} onChange={(event) => { const on = event.currentTarget.checked; const next = on ? [...grants, tool] : grants.filter((item) => item !== tool); setGrants(next); if (grantBaseline) setToolDrafts((drafts) => ({ ...drafts, [toolDraftKey(server.name, project)]: JSON.stringify({ selected: next, baseline: grantBaseline }) })); }} />)}
          </>; })()}</Field>}
          {draftChanged && <><p role="alert" className="c-meta">This selection was changed in another open editor. Load that draft to continue.</p><Button variant="default" type="button" onClick={() => { setGrants(savedDraft.selected); setGrantBaseline(savedDraft.baseline); }}>Load latest tool draft</Button></>}
          {project && grantBaseline && !sameToolExpectation(grantBaseline, toolExpectation(catalog, server.name, project)) && <><p role="alert" className="c-meta">Tool access changed while you were choosing. {describeToolExpectation(toolExpectation(catalog, server.name, project), true)} Your selection is still here.</p><Button variant="default" type="button" disabled={busy !== null || catalogStale || draftChanged} onClick={() => { const baseline = toolExpectation(catalog, server.name, project); setGrantBaseline(baseline); setToolDrafts((drafts) => ({ ...drafts, [toolDraftKey(server.name, project)]: JSON.stringify({ selected: grants, baseline }) })); setProblem(null); }}>Use my selection with current access</Button></>}
          <Actions>
            <Button ref={showToolSave} style={{ scrollMarginBottom: 12 }} variant="filled" type="button" disabled={!project || !grantBaseline || catalogStale || busy !== null || draftChanged || !sameToolExpectation(grantBaseline, toolExpectation(catalog, server.name, project))} onClick={() => void saveTools()}>Save tool access</Button>
            <Button variant="default" type="button" onClick={() => setGrantServer(null)}>Close</Button>
            {savedDraft && <Button variant="default" type="button" disabled={busy !== null || draftChanged} onClick={() => { const key = toolDraftKey(server.name, project); setToolDrafts((drafts) => { const next = { ...drafts }; delete next[key]; return next; }); setGrantServer(null); }}>Discard selection</Button>}
          </Actions>
          {savedDraft && <p className="c-meta">Unsaved tool selection is kept while Tiller is open.</p>}
        </div>}
      </section>;
    })}
    </details>
    {logout && catalog.servers[logout] && <div ref={showIt} role="dialog" aria-modal="true" aria-label="Sign out of MCP server"><p>Sign out of {logout}?</p>
      {busy !== null && <p role="status" className="c-meta">Wait for the current server change to finish before signing out.</p>}
      {catalogStale && <p role="alert" className="c-meta">Refresh the server list before signing out.</p>}
      <Actions><Button variant="default" type="button" onClick={() => setLogout(null)}>Cancel</Button>
      <Button variant="filled" type="button" disabled={busy !== null || catalogStale} onClick={() => { const server = logout; setLogout(null); void action(server, 'logout'); }}>Sign out</Button></Actions></div>}
  </section>;
}
