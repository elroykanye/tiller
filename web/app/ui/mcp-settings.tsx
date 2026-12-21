'use client';

import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { McpApprovals } from './mcp-approvals';
import { McpHistory } from './mcp-history';
import { Button, Checkbox } from '@mantine/core';
import { Actions, Choice, Danger, Field, LongText, Sub, Text, Toggle } from './settings-parts';
import { READY_SERVERS, addBody, keptKeys, type ReadyServer } from './mcp-catalog';
import { KeyField } from './ready-connectors';
import { NewVariable, SavedVariables, VariableRows, variablesReady, type Variable } from './mcp-variables';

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

// Runs once when a message or question appears. The end of the page is often the edge of the window, so being beside the
// button is not enough to be seen (walk, 17 Dec).
const showIt = (node: HTMLElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); };

export function McpSettings({ project: selectedProject, compact = false, onChanged }: { project?: string; compact?: boolean; onChanged?: () => void } = {}) {
  const [showHistory, setShowHistory] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [inspection, setInspection] = useState<Record<string, Inspection>>({});
  // What went wrong, and where it was pressed: the page is several screens long, so a message at its top was never seen
  // from the form at its end (walk, 17 Dec).
  const [problem, setProblem] = useState<{ at: string; text: string } | null>(null);
  const failed = (at: string) => (e: unknown) => setProblem({ at, text: e instanceof Error ? e.message : String(e) });
  const problemAt = (at: string) => problem?.at === at && <p ref={showIt} className="c-meta" role="alert">{problem.text}</p>;
  const [busy, setBusy] = useState<string | null>(null);
  const [remove, setRemove] = useState<{ name: string; at: string } | null>(null);
  const [logout, setLogout] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<'http' | 'stdio'>('http');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [trusted, setTrusted] = useState(false);
  const [variables, setVariables] = useState<Variable[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [project, setProject] = useState('');
  const [grants, setGrants] = useState<string[]>([]);
  const [grantServer, setGrantServer] = useState<string | null>(null);
  const [stored, setStored] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [addedServer, setAddedServer] = useState<string | null>(null);
  // Shown in the server's own section, where the Save button was: the page notice sits far above it (on-screen check, 18 Dec).
  const [savedTools, setSavedTools] = useState<string | null>(null);
  const [piRoots, setPiRoots] = useState<Project[]>([]);
  const [piRoot, setPiRoot] = useState('');
  const [piServers, setPiServers] = useState<PiServer[] | null>(null);
  const readKeys = useCallback(async () => { setStored((await request<{ keys: { name: string }[] }>('keys')).keys.map((k) => k.name)); }, []);
  useEffect(() => { void readKeys().catch(() => setStored([])); }, [readKeys]);
  // Pi's own servers for one project. A build without the route shows no list rather than an error.
  useEffect(() => {
    void request<{ projects: (Project & { root?: string })[] }>('state').then((s) => {
      const open = (s.projects ?? []).filter((p) => !p.archived && (p as { root?: string }).root);
      setPiRoots(open); setPiRoot((current) => selectedProject ? ((open.find((item) => item.id === selectedProject) as { root?: string } | undefined)?.root ?? '') : current || ((open[0] as { root?: string } | undefined)?.root ?? ''));
    }, () => setPiRoots([]));
  }, [selectedProject]);
  const readPi = useCallback(async (root: string) => {
    if (!root) { setPiServers(null); return; }
    try { setPiServers((await request<{ servers: PiServer[] }>(`connectors/pi?project=${encodeURIComponent(root)}`)).servers); }
    catch { setPiServers(null); }
  }, []);
  useEffect(() => { void readPi(piRoot); }, [piRoot, readPi]);
  const read = useCallback(async () => { setCatalog(await request<Catalog>('connectors')); }, []);
  useEffect(() => { void read().catch(failed('page')); }, [read]);
  const pending = Object.values(catalog?.sign_in ?? {}).some((item) => item.pending);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => { void read().catch(failed('page')); }, 1500);
    return () => clearInterval(timer);
  }, [pending, read]);
  const action = async (server: string, kind: 'inspect' | 'login' | 'cancel_login' | 'logout' | 'remove', at = server) => {
    setBusy(server); setProblem(null);
    try {
      const result = await request<Inspection>(`connectors/server/${encodeURIComponent(server)}`, { action: kind });
      if (kind === 'inspect') setInspection((current) => ({ ...current, [server]: result }));
      else { await read(); if (kind === 'remove') await readPi(piRoot); onChanged?.(); }
    } catch (e) { failed(at)(e); }
    finally { setBusy(null); setRemove(null); }
  };
  const chooseTools = async (server: string) => {
    setProblem(null);
    try {
      const workspace = await request<{ projects: Project[] }>('state');
      setProjects(workspace.projects.filter((item) => !item.archived));
      setProject(selectedProject && workspace.projects.some((item) => item.id === selectedProject && !item.archived) ? selectedProject : ''); setGrants((selectedProject ? catalog?.projects?.[selectedProject]?.[server] : undefined) ?? catalog?.defaults?.[server] ?? []); setGrantServer(server); setSavedTools(null);
    } catch (e) { failed(server)(e); }
  };
  const saveTools = async () => {
    if (!grantServer || !project) return;
    setBusy(grantServer); setProblem(null); setNotice(null); setSavedTools(null);
    try { await request(`connectors/server/${encodeURIComponent(grantServer)}`, { action: 'tools', project, tools: grants }); await read(); setGrantServer(null); setSavedTools(grantServer); onChanged?.(); }
    catch (e) { failed(grantServer)(e); }
    finally { setBusy(null); }
  };
  const add = async () => {
    setBusy('new'); setProblem(null); setAddedServer(null);
    try {
      const server = kind === 'http' ? { name, type: 'http', url, piAccount: true } : { name, type: 'stdio', command, args: args.split('\n').filter(Boolean), trusted, ...(variables.length ? { values: variables } : {}) };
      await request('connectors', server);
      setName(''); setUrl(''); setCommand(''); setArgs(''); setTrusted(false); setVariables([]);
      await read();
      setAddedServer(server.name); onChanged?.();
    }
    catch (e) { failed('new')(e); }
    finally { setBusy(null); }
  };
  const changeVariable = async (server: string, body: object) => {
    setBusy(server); setProblem(null);
    try { await request(`connectors/server/${encodeURIComponent(server)}`, body); await read(); onChanged?.(); return true; }
    catch (e) { failed(server)(e); return false; } finally { setBusy(null); }
  };
  const switchOn = async (ready: ReadyServer) => {
    setBusy(ready.name); setProblem(null); setNotice(null);
    try {
      await request('connectors', addBody(ready));
      const next = await request<Catalog>('connectors');
      if (!keptKeys(ready, next.servers[ready.name] as Record<string, unknown> | undefined)) {
        // An engine without key references drops them silently; a server added that way would run without its token.
        await request(`connectors/server/${encodeURIComponent(ready.name)}`, { action: 'remove' });
        setNotice(`This Tiller build cannot pass keys to MCP servers yet, so ${ready.label} was not added.`);
        await read();
      } else { setCatalog(next); onChanged?.(); }
    } catch (e) { failed(`ready:${ready.name}`)(e); } finally { setBusy(null); }
  };
  const adopt = async (server: PiServer) => {
    setBusy(server.name); setProblem(null);
    try { await request('connectors/pi/adopt', { project: piRoot, name: server.name }); await read(); await readPi(piRoot); onChanged?.(); }
    catch (e) { failed(`pi:${server.name}`)(e); } finally { setBusy(null); }
  };
  if (!catalog) return <p className="c-meta" role={problem ? 'alert' : undefined}>{problem?.text ?? 'Reading MCP servers…'}</p>;
  // Asked where Remove was pressed, for the same reason as problemAt.
  const confirmAt = (at: string) => remove?.at === at && <div ref={showIt} role="dialog" aria-modal="true" aria-label="Remove MCP server"><p>Remove the server {remove.name}?</p>
    <Actions><Button variant="default" type="button" onClick={() => setRemove(null)}>Cancel</Button>
    <Danger onClick={() => void action(remove.name, 'remove', at)}>Remove server</Danger></Actions></div>;
  // Each server's actions as one group with a gap; adding a server fills from a provider chosen in one select instead
  // of nine "Use …" buttons wrapping over two rows (sweep c5363ff S6, S15); themed fields and switches throughout.
  return <section className="c-controls" aria-label="MCP servers">
    <McpApprovals />
    <Actions><Button variant="default" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide approval history' : 'Show approval history'}</Button></Actions>
    {showHistory && <McpHistory />}
    {problemAt('page')}
    {notice && <p className="c-meta" role="status">{notice}</p>}
    <details open={compact ? undefined : true} className="c-tools-section"><summary>Ready servers</summary>
    <p className="c-meta">Servers that already exist, set up the way their makers publish them. Turn one on, then choose which tools each project may use.</p>
    {READY_SERVERS.map((ready) => {
      const on = ready.name in catalog.servers;
      const missing = ready.keys.filter((k) => !stored.includes(k.name));
      const reason = !on && missing.length ? `Save the ${missing.map((k) => k.label).join(', ')} first.` : null;
      return <section key={ready.name} aria-label={ready.label} className="c-sgroup">
        <Field label={ready.label} hint={<>{ready.about}{ready.server.type === 'stdio' && <> Runs <code>{[ready.server.command, ...ready.server.args].join(' ')}</code> on this computer.{receives(ready)}</>}</>}>
          <Toggle label={`Use ${ready.label}`} checked={on} disabled={busy !== null || !!reason} onChange={(next) => { if (next) void switchOn(ready); else setRemove({ name: ready.name, at: `ready:${ready.name}` }); }} />
        </Field>
        {confirmAt(`ready:${ready.name}`)}{problemAt(`ready:${ready.name}`)}
        {reason && <p className="c-meta">{reason}</p>}
        {ready.keys.map((k) => <KeyField key={k.name} need={k} saved={stored.includes(k.name)} onSaved={() => void readKeys()} />)}
      </section>;
    })}
    </details>
    {piServers && <details open={compact ? undefined : true} className="c-tools-section">
      <summary>Servers from Pi</summary>
      <p className="c-meta">Servers already set up in Pi for this project. Turn one on to give it to lanes and chats here.</p>
      {!selectedProject && piRoots.length > 1 && <Field label="Pi project"><Choice label="Pi project" value={piRoot} onChange={setPiRoot}
        data={piRoots.map((p) => ({ value: (p as { root?: string }).root ?? '', label: p.name }))} /></Field>}
      {piServers.length === 0 && <p className="c-meta">Pi has no MCP servers set up for this project.</p>}
      {piServers.map((server) => {
        const note = server.changed ? 'Its setup changed in Pi, so it is off. Turn it on to accept the change, then choose its tools again.'
          : server.enabled === false ? 'Turned off in Pi.' : !server.adopted && server.name in catalog.servers ? 'Another server already uses this name.' : null;
        return <div key={server.name}>
          <Field label={server.name} hint={piLabel(server)}>
            <Toggle label={`Use ${server.name} from Pi`} checked={server.adopted}
              disabled={busy !== null || (!server.adopted && !server.changed && !!note)}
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
      return <section key={server.name} aria-label={server.name} className="c-sgroup">
        <b>{server.name}</b><p className="c-meta">{server.type === 'http' ? server.url : server.type === 'pi' ? 'Set up in Pi' : server.command}</p>
        {server.variables && Object.keys(server.variables).length > 0 && <SavedVariables server={server.name} variables={server.variables} busy={busy !== null} act={(body) => changeVariable(server.name, body)} />}
        {server.variableProblem && <p className="c-meta" role="alert">{server.variableProblem}</p>}
        {adding === server.name && <NewVariable server={server.name} taken={Object.keys(server.variables ?? {})} busy={busy !== null} act={(body) => changeVariable(server.name, body)} close={() => setAdding(null)} />}
        <Actions>
          <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'inspect')}>Inspect {server.name}</Button>
          {server.type === 'stdio' && adding !== server.name && <Button variant="default" type="button" aria-label={`Add variable to ${server.name}`} disabled={busy !== null || Object.keys(server.variables ?? {}).length >= 32} onClick={() => setAdding(server.name)}>Add variable</Button>}
          {server.type === 'http' && (signIn?.pending
            ? <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'cancel_login')}>Cancel sign-in</Button>
            : <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'login')}>Sign in</Button>)}
          {server.type === 'http' && !signIn?.pending && <Button variant="default" type="button" disabled={busy !== null} onClick={() => setLogout(server.name)}>Sign out</Button>}
          <Button variant="default" data-tone="danger" type="button" disabled={busy !== null} onClick={() => setRemove({ name: server.name, at: server.name })}>Remove</Button>
        </Actions>
        {confirmAt(server.name)}{problemAt(server.name)}
        {savedTools === server.name && <p className="c-meta" role="status">Saved tool access for {server.name}.</p>}
        {signIn?.pending && <p className="c-meta">Waiting for sign-in…</p>}
        {signIn?.finished && <p className="c-meta">Sign-in finished.</p>}
        {signIn?.error && <p role="alert" className="c-meta">{signIn.error}</p>}
        {!result && busy === server.name && <p className="c-meta">Checking… The first start of a local server can take a minute or two while it downloads.</p>}
        {result && <div><p className="c-meta">{STATE[result.state] ?? result.state}{busy === server.name ? ' · checking again…' : ''}{result.error ? ` · ${result.error}` : ''}</p>
          {result.tools.length ? <><ul>{result.tools.map((tool) => <li key={tool}>{tool}</li>)}</ul>
            <Actions><Button variant="default" type="button" onClick={() => void chooseTools(server.name)}>Choose project tools</Button></Actions></> : result.state === 'connected' && <p className="c-meta">No tools reported.</p>}</div>}
        {grantServer === server.name && projects && <div role="group" aria-label={`Project access for ${server.name}`}>
          <Field label="Project">{selectedProject ? (projects.find((item) => item.id === selectedProject)?.name ?? 'Project unavailable') : <Choice label="Project" value={project} placeholder="Choose a project" onChange={(id) => { setProject(id); setGrants(catalog.projects?.[id]?.[server.name] ?? catalog.defaults?.[server.name] ?? []); }}
            data={projects.map((item) => ({ value: item.id, label: item.name }))} />}</Field>
          {project && <Field label="Tools">{result?.tools.map((tool) => <Checkbox key={tool} label={tool} checked={grants.includes(tool)} onChange={(event) => { const on = event.currentTarget.checked; setGrants((current) => on ? [...current, tool] : current.filter((item) => item !== tool)); }} />)}</Field>}
          <Actions>
            <Button variant="filled" type="button" disabled={!project || busy !== null} onClick={() => void saveTools()}>Save tool access</Button>
            <Button variant="default" type="button" onClick={() => setGrantServer(null)}>Cancel</Button>
          </Actions>
        </div>}
      </section>;
    })}
    </details>
    {logout && <div ref={showIt} role="dialog" aria-modal="true" aria-label="Sign out of MCP server"><p>Sign out of {logout}?</p>
      <Actions><Button variant="default" type="button" onClick={() => setLogout(null)}>Cancel</Button>
      <Button variant="filled" type="button" onClick={() => { const server = logout; setLogout(null); void action(server, 'logout'); }}>Sign out</Button></Actions></div>}
    <details open={compact ? undefined : true} className="c-tools-section"><summary>Add a custom server</summary>
    <Field label="Transport"><Choice label="Transport" value={kind} onChange={(v) => setKind(v as 'http' | 'stdio')} data={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local executable' }]} /></Field>
    <Field label="Name"><Text label="Name" value={name} onChange={setName} /></Field>
    {kind === 'http' ? <Field label="Server URL"><Text label="Server URL" type="url" value={url} onChange={setUrl} /></Field> : <>
      <Field label="Executable"><Text label="Executable" value={command} onChange={setCommand} /></Field>
      <Field label="Arguments" hint="One per line."><LongText label="Arguments, one per line" value={args} onChange={setArgs} /></Field>
      <VariableRows rows={variables} onChange={setVariables} />
      <Field label="I trust this executable" hint="Tiller checks this command, but not what a script of yours downloads or starts by itself. The server gets this computer’s language, time zone and certificate settings and the variables above, and no others."><Toggle label="I trust this executable" checked={trusted} onChange={setTrusted} /></Field>
    </>}
    {problemAt('new')}
    {addedServer && <p role="status" className="c-meta">Added {addedServer}. Choose its tools above to use it.</p>}
    <Actions><Button variant="filled" type="button" disabled={!name.trim() || (kind === 'http' ? !url.trim() : !command.trim() || !trusted || !variablesReady(variables)) || busy !== null} onClick={() => void add()}>Add server</Button></Actions>
    </details>
  </section>;
}
