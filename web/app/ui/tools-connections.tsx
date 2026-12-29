'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@mantine/core';
import { request } from '../../lib/runner';
import { McpSettings } from './mcp-settings';
import { ConnectorsSection, serviceName } from './connectors';
import { Choice } from './settings-parts';
import { describeToolExpectation, readToolDraft, sameToolExpectation, toolDraftKey, toolExpectation, type ToolExpectation } from './mcp-access';
import { useSetupDraft } from './setup-draft';
import { projectChoices } from './project-choices';
import { useTrackedSettingsSave } from './tracked-settings-save';
import { boundedSettingsRead as boundedRead } from './settings-read';

type Project = { id: string; name?: string; title?: string; root?: string | null };
type Server = { name: string; type: 'http' | 'stdio' | 'pi'; scope?: string; project?: string; variableProblem?: string };
type Catalog = { servers: Record<string, Server>; defaults?: Record<string, string[]>; projects?: Record<string, Record<string, string[]>>; scriptDefaults?: Record<string, boolean>; projectScripts?: Record<string, Record<string, boolean>>; sign_in?: Record<string, { pending?: boolean; error?: string }> };
type Service = { available: boolean; connected: boolean; pending?: boolean; error?: string };
type Script = { name: string; builtin?: boolean; unavailable?: string };
type Inspection = { state: string; tools: string[]; error?: string | null };
export function ToolsConnections({ project, projects, chats, projectsAvailable = true, onProjectChange }: { project: string; projects: Project[]; chats?: { id: string; title?: string }[]; projectsAvailable?: boolean; onProjectChange: (id: string) => void }) {
  const [scope, setScope] = useState<'general' | 'project'>('general');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogStale, setCatalogStale] = useState(false);
  const [services, setServices] = useState<Record<string, Service>>({});
  const [scripts, setScripts] = useState<Script[]>([]);
  const [keys, setKeys] = useState<string[] | null>(null);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [baseline, setBaseline] = useState<ToolExpectation | null>(null);
  const [toolDrafts, setToolDrafts] = useSetupDraft('mcp-tool-selections');
  const draftsRef = useRef(toolDrafts);
  draftsRef.current = toolDrafts;
  const [showMcp, setShowMcp] = useState(false);
  const [showConnectors, setShowConnectors] = useState(false);
  const [connectorSection, setConnectorSection] = useState<'services' | 'ready' | 'scripts'>('services');
  const readSequence = useRef(0);
  const showSetup = useCallback((node: HTMLDivElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); }, []);
  const connectorSetup = useRef<HTMLDivElement | null>(null);
  const showConnectorSetup = useCallback((node: HTMLDivElement | null) => { connectorSetup.current = node; showSetup(node); }, [showSetup]);
  const openConnector = (section: 'services' | 'ready' | 'scripts') => {
    setConnectorSection(section); setShowConnectors(true);
    requestAnimationFrame(() => connectorSetup.current?.scrollIntoView?.({ block: 'start' }));
  };
  const read = useCallback(async () => {
    const sequence = ++readSequence.current;
    const [servers, connections, scriptList, keyList] = await Promise.allSettled([
      boundedRead<Catalog>('connectors'), boundedRead<Record<string, Service>>('integrations'),
      boundedRead<{ scripts: Script[] }>('connectors/scripts'), boundedRead<{ keys: { name: string }[] }>('keys'),
    ]);
    if (sequence !== readSequence.current) return false;
    if (servers.status === 'fulfilled') { setCatalog(servers.value); setCatalogStale(false); setProblem(null); setNotice((value) => value?.replace(' The displayed settings are out of date; refresh them below.', '') ?? null); }
    else { setCatalogStale(true); setProblem(`Could not refresh tool settings: ${servers.reason instanceof Error ? servers.reason.message : String(servers.reason)}`); }
    if (connections.status === 'fulfilled') setServices(connections.value); else setServices({});
    if (scriptList.status === 'fulfilled') setScripts(scriptList.value.scripts ?? []); else setScripts([]);
    if (keyList.status === 'fulfilled') setKeys((keyList.value.keys ?? []).map((item) => item.name)); else setKeys(null);
    const unavailable = [connections.status === 'rejected' && 'service connections', scriptList.status === 'rejected' && 'script connectors', keyList.status === 'rejected' && 'saved key status'].filter(Boolean);
    setLoadWarning(unavailable.length ? `Could not read ${unavailable.join(', ')}. Open setup or try again.` : null);
    return servers.status === 'fulfilled';
  }, []);
  const [trackedRefreshing, setTrackedRefreshing] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const tracked = useTrackedSettingsSave('tool-access', () => { setTrackedRefreshing(true); void read().finally(() => setTrackedRefreshing(false)); });
  const locked = busy !== null || tracked.operation.pending || trackedRefreshing || manualRefreshing;
  const accessSubject = (name: string) => `${name} · ${scope === 'general' ? 'general defaults' : projectChoices(projects).find((item) => item.value === project)?.label ?? project}`;
  useEffect(() => { void read(); }, [read]);
  const changeScope = (next: 'general' | 'project') => { tracked.clear(); setScope(next); setEditing(null); setInspection(null); if (!catalogStale) setProblem(null); setNotice(null); };
  const choose = async (server: Server) => {
    if (!catalog || locked) return;
    tracked.clear();
    const expected = toolExpectation(catalog, server.name, scope === 'project' ? project : undefined);
    const draftKey = toolDraftKey(server.name, scope === 'project' ? project : undefined);
    setBusy(server.name); setEditing(server.name); setInspection(null); setProblem(null); setNotice(null);
    try {
      const result = await request<Inspection>(`connectors/server/${encodeURIComponent(server.name)}`, { action: 'inspect' });
      setInspection(result);
      const defaults = catalog?.defaults?.[server.name] ?? result.tools;
      const draft = readToolDraft(draftsRef.current[draftKey]);
      setSelected(draft?.selected ?? (scope === 'general' ? defaults : (catalog?.projects?.[project]?.[server.name] ?? defaults)));
      setBaseline(draft?.baseline ?? expected);
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(null); }
  };
  const save = async (server: string, inherit = false) => {
    if (locked || (scope === 'project' && !project)) return;
    setBusy(server); setProblem(null); setNotice(null);
    const draftKey = toolDraftKey(server, scope === 'project' ? project : undefined);
    const submittedDraft = baseline ? JSON.stringify({ selected, baseline }) : undefined;
    try { await tracked.run(async () => { try {
      if (!catalog) throw new Error('Refresh tool settings before saving.');
      const expected = !inherit && editing === server && baseline ? baseline : toolExpectation(catalog, server, scope === 'project' ? project : undefined);
      const body = scope === 'general' ? inherit ? { action: 'all_default_tools', expected } : { action: 'default_tools', tools: selected, expected }
        : inherit ? { action: 'inherit_tools', project, expected } : { action: 'tools', project, tools: selected, expected };
      await request(`connectors/server/${encodeURIComponent(server)}`, body);
      if (!inherit && submittedDraft !== undefined) setToolDrafts((current) => { if (current[draftKey] !== submittedDraft) return current; const next = { ...current }; delete next[draftKey]; return next; });
      const refreshed = await read(); setEditing(null); setInspection(null);
      const saved = inherit ? scope === 'general' ? `${server} now allows all available tools by default.` : `${server} now uses the general default for this project.` : `Saved ${server} ${scope === 'general' ? 'general defaults' : 'project settings'}.`;
      setNotice(refreshed ? saved : `${saved} The displayed settings are out of date; refresh them below.`);
    } catch (error) { const reason = error instanceof Error ? error.message : String(error); await read(); throw new Error(reason); }
    }, { subject: accessSubject(server), keys: [] }); }
    finally { setBusy(null); }
  };
  const setScriptAccess = async (name: string, enabled: boolean, inherit = false) => {
    if (locked || (scope === 'project' && !project)) return;
    setBusy(`script:${name}`); setProblem(null); setNotice(null);
    try { await tracked.run(async () => { try {
      if (!catalog) throw new Error('Refresh connector settings before changing access.');
      const expected = scope === 'general'
        ? { current: catalog.scriptDefaults?.[name] ?? null, default: null }
        : { current: catalog.projectScripts?.[project]?.[name] ?? null, default: catalog.scriptDefaults?.[name] ?? null };
      const body = scope === 'general' ? { action: 'default', enabled, expected }
        : inherit ? { action: 'inherit', project, expected } : { action: 'project', project, enabled, expected };
      await request(`connectors/scripts/${encodeURIComponent(name)}/access`, body);
      const refreshed = await read();
      const saved = inherit ? `${name} now uses the general default for this project.` : `Saved ${name} ${scope === 'general' ? 'general defaults' : 'project settings'}.`;
      setNotice(refreshed ? saved : `${saved} The displayed settings are out of date; refresh them below.`);
    } catch (error) { const reason = error instanceof Error ? error.message : String(error); await read(); throw new Error(reason); }
    }, { subject: accessSubject(name), keys: [] }); }
    finally { setBusy(null); }
  };
  const ready = keys && ['ATLASSIAN_SITE', 'ATLASSIAN_EMAIL', 'ATLASSIAN_API_TOKEN'].every((key) => keys.includes(key));
  return <section className="c-tools-hub" aria-label="Tools and connections">
    <div className="c-tools-scope" role="group" aria-label="Settings scope">
      <Button type="button" variant={scope === 'general' ? 'filled' : 'default'} aria-pressed={scope === 'general'} disabled={locked} onClick={() => changeScope('general')}>General defaults</Button>
      <Button type="button" variant={scope === 'project' ? 'filled' : 'default'} aria-pressed={scope === 'project'} disabled={!projectsAvailable || locked} onClick={() => changeScope('project')}>Project settings</Button>
    </div>
    {scope === 'general' ? <p className="c-meta">Choose what projects inherit. MCP tool changes apply to new Pi sessions; existing project overrides stay in place.</p> : <>
      <p className="c-meta">Project choices override the general default. Sign-ins remain shared.</p>
      {projects.length ? <><label className="c-tools-project">Project <Choice label="Project" value={project} placeholder="Choose a project" disabled={locked} onChange={(id) => { onProjectChange(id); setEditing(null); setInspection(null); }} data={projectChoices(projects)} /></label>{!project && <p className="c-meta">Choose a project to view or change its tools.</p>}{projects.find((item) => item.id === project)?.root && <p className="c-meta" style={{ overflowWrap: 'anywhere' }}>Project folder: <code>{projects.find((item) => item.id === project)?.root}</code></p>}</> : <p className="c-meta">Add a project to choose its tools.</p>}
    </>}
    {(scope === 'general' || !!project) && <>
    {problem && <p role="alert" className="c-meta">{problem}</p>}{loadWarning && <p role="alert" className="c-meta">{loadWarning}</p>}{tracked.operation.error && <p role="alert" className="c-meta">{tracked.operation.error}</p>}{notice && <p role="status" className="c-meta">{notice}</p>}
    {tracked.operation.pending && <p role="status" className="c-meta">Saving access for {tracked.operation.subject}…</p>}
    {trackedRefreshing && <p role="status" className="c-meta">Refreshing tool settings…</p>}
    {manualRefreshing && <p role="status" className="c-meta">Refreshing tools and connections…</p>}
    {!notice && !trackedRefreshing && tracked.operation.outcome === 'saved' && <p role="status" className="c-meta">Access for {tracked.operation.subject} saved. Check the settings below.</p>}
    {catalog && catalogStale && <p className="c-meta">The displayed tool settings may be out of date. Refresh before changing access.</p>}
    {!catalog && !problem && <p className="c-meta">Reading tools and connections…</p>}
    {scripts.map((script) => {
      const builtin = script.name === 'atlassian' && script.builtin;
      const label = builtin ? 'Jira and Confluence' : script.name;
      const overrides = catalog?.projectScripts?.[project];
      const hasOverride = !!overrides && Object.hasOwn(overrides, script.name);
      const allowed = scope === 'general' ? (catalog?.scriptDefaults?.[script.name] ?? true) : (overrides?.[script.name] ?? catalog?.scriptDefaults?.[script.name] ?? true);
      const origin = scope === 'general' ? 'General default' : hasOverride ? 'Project override' : 'Uses general default';
      const setup = script.unavailable ?? (builtin ? ready === null ? 'Status unavailable' : ready ? 'Details saved; connection not checked' : 'Needs setup' : 'Configured');
      return <div className="c-tools-row" role="group" aria-label={`${label} connector`} key={script.name}><div><b>{label}</b><p className="c-meta">Connector · {setup} · {origin}: {allowed ? 'Requests approval' : 'Disabled'}</p></div><div className="c-tools-actions">
        <Button variant="default" type="button" onClick={() => openConnector(builtin ? 'ready' : 'scripts')}>{builtin ? 'Set up connector' : 'Manage'}</Button>
        <Button variant="default" type="button" disabled={!catalog || catalogStale || locked || (scope === 'project' && !project)} onClick={() => void setScriptAccess(script.name, !allowed)}>{allowed ? 'Disable' : 'Enable'}{scope === 'project' ? ' for project' : ''}</Button>
        {scope === 'project' && hasOverride && <Button variant="subtle" type="button" disabled={catalogStale || locked} onClick={() => void setScriptAccess(script.name, false, true)}>Use general default</Button>}
      </div></div>;
    })}
    {Object.entries(services).filter(([, value]) => value.available).map(([name, value]) => <div className="c-tools-row" role="group" aria-label={`${serviceName(name)} service`} key={name}><div><b>{serviceName(name)}</b><p className="c-meta">Service · {value.error ?? (value.pending ? 'Connecting' : value.connected ? 'Connected' : 'Not connected')}</p></div><Button variant="default" type="button" onClick={() => openConnector('services')}>{value.connected ? 'Manage connection' : 'Connect'}</Button></div>)}
    {catalog && Object.values(catalog.servers).map((server) => {
      const overrides = catalog.projects?.[project];
      const hasOverride = !!overrides && Object.hasOwn(overrides, server.name);
      const effective = scope === 'general' ? catalog.defaults?.[server.name] : (overrides?.[server.name] ?? catalog.defaults?.[server.name]);
      const current = toolExpectation(catalog, server.name, scope === 'project' ? project : undefined);
      const draftKey = toolDraftKey(server.name, scope === 'project' ? project : undefined);
      const storedDraft = readToolDraft(toolDrafts[draftKey]);
      const hasDraft = !!storedDraft;
      const draftChanged = editing === server.name && baseline !== null && storedDraft !== null && (JSON.stringify(storedDraft.selected) !== JSON.stringify(selected) || !sameToolExpectation(storedDraft.baseline, baseline));
      const conflict = editing === server.name && baseline !== null && !sameToolExpectation(baseline, current);
      const count = effective ? `${effective.length} ${effective.length === 1 ? 'tool' : 'tools'}` : 'All tools';
      const limited = server.type === 'pi' && server.scope === 'project';
      const outsideProject = limited && scope === 'project' && server.project !== project;
      const description = limited && scope === 'general' ? 'Available only in its Pi project' : outsideProject ? 'Belongs to another project' : scope === 'general' ? `${count} in general defaults` : `${hasOverride ? 'Project override' : 'Uses general default'} · ${count}`;
      return <div className="c-tools-card" role="group" aria-label={server.name} key={server.name}>
        <div className="c-tools-row"><div><b>{server.name}</b><p className="c-meta">MCP server · {description}{server.variableProblem ? ` · ${server.variableProblem}` : ''}</p></div><div className="c-tools-actions">
          <Button type="button" variant="default" disabled={catalogStale || locked || (scope === 'project' && !project) || (limited && scope === 'general') || outsideProject} onClick={() => void choose(server)}>{hasDraft && editing !== server.name ? 'Resume tool selection' : 'Choose tools'}</Button>
          {scope === 'general' && effective && !limited && <Button type="button" variant="subtle" disabled={catalogStale || locked} onClick={() => void save(server.name, true)}>Allow all tools</Button>}
          {scope === 'project' && hasOverride && !outsideProject && <Button type="button" variant="subtle" disabled={catalogStale || locked} onClick={() => void save(server.name, true)}>Use general default</Button>}
        </div></div>
        {editing === server.name && <div className="c-tools-editor">
          {busy === server.name && !inspection && <p className="c-meta">Checking the server…</p>}
          {inspection && <>{inspection.state !== 'connected' && <p role="alert" className="c-meta">{inspection.error ?? `Server: ${inspection.state}. Check its connection before choosing tools.`}</p>}
            {inspection.state === 'connected' && <><p className="c-meta">Choose the tools this {scope === 'general' ? 'default' : 'project'} can use. An empty selection allows none.</p>
              {hasDraft && <p className="c-meta">Unsaved tool selection is kept while Tiller is open.</p>}
              {draftChanged && <><p role="alert" className="c-meta">This selection was changed in another open editor. Load that draft to continue.</p><Button type="button" variant="default" onClick={() => { setSelected(storedDraft.selected); setBaseline(storedDraft.baseline); }}>Load latest tool draft</Button></>}
              {conflict && <><p role="alert" className="c-meta">Tool access changed while you were choosing. {describeToolExpectation(current, scope === 'project')} Your selection is still here.</p><Button type="button" variant="default" disabled={locked || draftChanged} onClick={() => { tracked.clear(); setBaseline(current); setToolDrafts((drafts) => ({ ...drafts, [draftKey]: JSON.stringify({ selected, baseline: current }) })); setProblem(null); }}>Use my selection with current access</Button></>}
              {inspection.tools.length === 0 && <p className="c-meta">The server reported no tools.</p>}
              {[...new Set([...(effective ?? []), ...selected])].some((tool) => !inspection.tools.includes(tool)) && <p className="c-meta">Previously allowed tools that the server no longer reports are shown below. Remove them if they should not be allowed if they return.</p>}
              {[...new Set([...inspection.tools, ...(effective ?? []), ...selected])].map((tool) => <Checkbox key={tool} label={inspection.tools.includes(tool) ? tool : `${tool} (not reported by server)`} checked={selected.includes(tool)} disabled={draftChanged || locked} onChange={(event) => { const checked = event.currentTarget.checked; const next = checked ? [...selected, tool] : selected.filter((item) => item !== tool); setSelected(next); if (baseline) setToolDrafts((drafts) => ({ ...drafts, [draftKey]: JSON.stringify({ selected: next, baseline }) })); }} />)}
              <div className="c-tools-actions"><Button type="button" variant="filled" disabled={catalogStale || locked || conflict || draftChanged} onClick={() => void save(server.name)}>{scope === 'general' ? 'Save general defaults' : 'Save project override'}</Button><Button type="button" variant="default" onClick={() => setEditing(null)}>Close</Button>{hasDraft && <Button type="button" variant="default" disabled={locked || draftChanged} onClick={() => { setToolDrafts((drafts) => { const next = { ...drafts }; delete next[draftKey]; return next; }); setEditing(null); }}>Discard selection</Button>}</div>
            </>}
          </>}
        </div>}
      </div>;
    })}
    {catalog && Object.keys(catalog.servers).length === 0 && <p className="c-meta">No MCP servers added yet.</p>}
    <div className="c-tools-actions"><Button type="button" variant="default" disabled={locked} onClick={() => { tracked.clear(); setProblem(null); setNotice(null); setManualRefreshing(true); void read().finally(() => setManualRefreshing(false)); }}>Refresh</Button><Button type="button" variant="default" onClick={() => setShowMcp((open) => !open)}>{showMcp ? 'Hide MCP setup' : 'Add or manage MCP servers'}</Button><Button type="button" variant="default" onClick={() => setShowConnectors((open) => !open)}>{showConnectors ? 'Hide connector setup' : 'Manage connectors and keys'}</Button></div>
    {showMcp && <div className="c-tools-details" ref={showSetup}><McpSettings project={project} compact onChanged={() => void read()} approvalProjects={projects} approvalChats={chats} /></div>}
    {showConnectors && <div className="c-tools-details" ref={showConnectorSetup}><ConnectorsSection compact section={connectorSection} onChanged={() => void read()} /></div>}
    </>}
  </section>;
}
