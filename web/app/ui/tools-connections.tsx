'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@mantine/core';
import { request } from '../../lib/runner';
import { McpSettings } from './mcp-settings';
import { ConnectorsSection } from './connectors';
import { Choice } from './settings-parts';

type Project = { id: string; name?: string; title?: string };
type Server = { name: string; type: 'http' | 'stdio' | 'pi'; scope?: string; project?: string; variableProblem?: string };
type Catalog = { servers: Record<string, Server>; defaults?: Record<string, string[]>; projects?: Record<string, Record<string, string[]>>; scriptDefaults?: Record<string, boolean>; projectScripts?: Record<string, Record<string, boolean>>; sign_in?: Record<string, { pending?: boolean; error?: string }> };
type Service = { available: boolean; connected: boolean; pending?: boolean; error?: string };
type Script = { name: string; builtin?: boolean; unavailable?: string };
type Inspection = { state: string; tools: string[]; error?: string | null };

export function ToolsConnections({ project, projects, onProjectChange }: { project: string; projects: Project[]; onProjectChange: (id: string) => void }) {
  const [scope, setScope] = useState<'general' | 'project'>('general');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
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
  const [showMcp, setShowMcp] = useState(false);
  const [showConnectors, setShowConnectors] = useState(false);
  const [connectorSection, setConnectorSection] = useState<'services' | 'ready' | 'scripts'>('services');
  const showSetup = useCallback((node: HTMLDivElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); }, []);
  const connectorSetup = useRef<HTMLDivElement | null>(null);
  const showConnectorSetup = useCallback((node: HTMLDivElement | null) => { connectorSetup.current = node; showSetup(node); }, [showSetup]);
  const openConnector = (section: 'services' | 'ready' | 'scripts') => {
    setConnectorSection(section); setShowConnectors(true);
    requestAnimationFrame(() => connectorSetup.current?.scrollIntoView?.({ block: 'start' }));
  };
  const read = useCallback(async () => {
    const [servers, connections, scriptList, keyList] = await Promise.allSettled([
      request<Catalog>('connectors'), request<Record<string, Service>>('integrations'),
      request<{ scripts: Script[] }>('connectors/scripts'), request<{ keys: { name: string }[] }>('keys'),
    ]);
    if (servers.status === 'fulfilled') { setCatalog(servers.value); setProblem(null); } else setProblem(servers.reason instanceof Error ? servers.reason.message : String(servers.reason));
    if (connections.status === 'fulfilled') setServices(connections.value); else setServices({});
    if (scriptList.status === 'fulfilled') setScripts(scriptList.value.scripts ?? []); else setScripts([]);
    if (keyList.status === 'fulfilled') setKeys((keyList.value.keys ?? []).map((item) => item.name)); else setKeys(null);
    const unavailable = [connections.status === 'rejected' && 'service connections', scriptList.status === 'rejected' && 'script connectors', keyList.status === 'rejected' && 'saved key status'].filter(Boolean);
    setLoadWarning(unavailable.length ? `Could not read ${unavailable.join(', ')}. Open setup or try again.` : null);
  }, []);
  useEffect(() => { void read(); }, [read]);
  const changeScope = (next: 'general' | 'project') => { setScope(next); setEditing(null); setInspection(null); setProblem(null); setNotice(null); };
  const choose = async (server: Server) => {
    setBusy(server.name); setEditing(server.name); setInspection(null); setProblem(null); setNotice(null);
    try {
      const result = await request<Inspection>(`connectors/server/${encodeURIComponent(server.name)}`, { action: 'inspect' });
      setInspection(result);
      const defaults = catalog?.defaults?.[server.name] ?? [];
      setSelected(scope === 'general' ? defaults : (catalog?.projects?.[project]?.[server.name] ?? defaults));
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(null); }
  };
  const save = async (server: string, inherit = false) => {
    if (scope === 'project' && !project) return;
    setBusy(server); setProblem(null); setNotice(null);
    try {
      const body = scope === 'general' ? { action: 'default_tools', tools: selected }
        : inherit ? { action: 'inherit_tools', project } : { action: 'tools', project, tools: selected };
      await request(`connectors/server/${encodeURIComponent(server)}`, body);
      await read(); setEditing(null); setInspection(null);
      setNotice(inherit ? `${server} now uses the general default for this project.` : `Saved ${server} ${scope === 'general' ? 'general defaults' : 'project settings'}.`);
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(null); }
  };
  const setScriptAccess = async (name: string, enabled: boolean, inherit = false) => {
    if (scope === 'project' && !project) return;
    setBusy(`script:${name}`); setProblem(null); setNotice(null);
    try {
      const body = scope === 'general' ? { action: 'default', enabled }
        : inherit ? { action: 'inherit', project } : { action: 'project', project, enabled };
      await request(`connectors/scripts/${encodeURIComponent(name)}/access`, body);
      await read();
      setNotice(inherit ? `${name} now uses the general default for this project.` : `Saved ${name} ${scope === 'general' ? 'general defaults' : 'project settings'}.`);
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(null); }
  };
  const ready = keys && ['ATLASSIAN_SITE', 'ATLASSIAN_EMAIL', 'ATLASSIAN_API_TOKEN'].every((key) => keys.includes(key));
  return <section className="c-tools-hub" aria-label="Tools and connections">
    <div className="c-tools-scope" role="group" aria-label="Settings scope">
      <Button type="button" variant={scope === 'general' ? 'filled' : 'default'} aria-pressed={scope === 'general'} onClick={() => changeScope('general')}>General defaults</Button>
      <Button type="button" variant={scope === 'project' ? 'filled' : 'default'} aria-pressed={scope === 'project'} onClick={() => changeScope('project')}>Project settings</Button>
    </div>
    {scope === 'general' ? <p className="c-meta">Choose what projects inherit. MCP tool changes apply to new Pi sessions; existing project overrides stay in place.</p> : <>
      <p className="c-meta">Project choices override the general default. Sign-ins remain shared.</p>
      {projects.length ? <label className="c-tools-project">Project <Choice label="Project" value={project} onChange={(id) => { onProjectChange(id); setEditing(null); setInspection(null); }} data={projects.map((item) => ({ value: item.id, label: item.name ?? item.id }))} /></label> : <p className="c-meta">Add a project to choose its tools.</p>}
    </>}
    {problem && <p role="alert" className="c-meta">{problem}</p>}{loadWarning && <p role="alert" className="c-meta">{loadWarning}</p>}{notice && <p role="status" className="c-meta">{notice}</p>}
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
        <Button variant="default" type="button" disabled={!catalog || busy !== null || (scope === 'project' && !project)} onClick={() => void setScriptAccess(script.name, !allowed)}>{allowed ? 'Disable' : 'Enable'}{scope === 'project' ? ' for project' : ''}</Button>
        {scope === 'project' && hasOverride && <Button variant="subtle" type="button" disabled={busy !== null} onClick={() => void setScriptAccess(script.name, false, true)}>Use general default</Button>}
      </div></div>;
    })}
    {Object.entries(services).filter(([, value]) => value.available).map(([name, value]) => <div className="c-tools-row" role="group" aria-label={`${name} service`} key={name}><div><b>{name === 'github' ? 'GitHub' : name}</b><p className="c-meta">Service · {value.error ?? (value.pending ? 'Connecting' : value.connected ? 'Connected' : 'Not connected')}</p></div><Button variant="default" type="button" onClick={() => openConnector('services')}>{value.connected ? 'Manage connection' : 'Connect'}</Button></div>)}
    {catalog && Object.values(catalog.servers).map((server) => {
      const overrides = catalog.projects?.[project];
      const hasOverride = !!overrides && Object.hasOwn(overrides, server.name);
      const effective = scope === 'general' ? (catalog.defaults?.[server.name] ?? []) : (overrides?.[server.name] ?? catalog.defaults?.[server.name] ?? []);
      const count = `${effective.length} ${effective.length === 1 ? 'tool' : 'tools'}`;
      const limited = server.type === 'pi' && server.scope === 'project';
      const outsideProject = limited && scope === 'project' && server.project !== project;
      const description = limited && scope === 'general' ? 'Available only in its Pi project' : outsideProject ? 'Belongs to another project' : scope === 'general' ? `${count} in general defaults` : `${hasOverride ? 'Project override' : 'Uses general default'} · ${count}`;
      return <div className="c-tools-card" role="group" aria-label={server.name} key={server.name}>
        <div className="c-tools-row"><div><b>{server.name}</b><p className="c-meta">MCP server · {description}{server.variableProblem ? ` · ${server.variableProblem}` : ''}</p></div><div className="c-tools-actions">
          <Button type="button" variant="default" disabled={busy !== null || (scope === 'project' && !project) || (limited && scope === 'general') || outsideProject} onClick={() => void choose(server)}>Choose tools</Button>
          {scope === 'project' && hasOverride && !outsideProject && <Button type="button" variant="subtle" disabled={busy !== null} onClick={() => void save(server.name, true)}>Use general default</Button>}
        </div></div>
        {editing === server.name && <div className="c-tools-editor">
          {busy === server.name && !inspection && <p className="c-meta">Checking the server…</p>}
          {inspection && <>{inspection.state !== 'connected' && <p role="alert" className="c-meta">{inspection.error ?? `Server: ${inspection.state}. Check its connection before choosing tools.`}</p>}
            {inspection.state === 'connected' && <><p className="c-meta">Choose the tools this {scope === 'general' ? 'default' : 'project'} can use. An empty selection allows none.</p>
              {inspection.tools.length === 0 && <p className="c-meta">The server reported no tools.</p>}
              {inspection.tools.map((tool) => <Checkbox key={tool} label={tool} checked={selected.includes(tool)} onChange={(event) => { const checked = event.currentTarget.checked; setSelected((current) => checked ? [...current, tool] : current.filter((item) => item !== tool)); }} />)}
              <div className="c-tools-actions"><Button type="button" variant="filled" disabled={busy !== null} onClick={() => void save(server.name)}>{scope === 'general' ? 'Save general defaults' : 'Save project override'}</Button><Button type="button" variant="default" onClick={() => setEditing(null)}>Cancel</Button></div>
            </>}
          </>}
        </div>}
      </div>;
    })}
    {catalog && Object.keys(catalog.servers).length === 0 && <p className="c-meta">No MCP servers added yet.</p>}
    <div className="c-tools-actions"><Button type="button" variant="default" disabled={busy !== null} onClick={() => { setProblem(null); setNotice(null); void read(); }}>Refresh</Button><Button type="button" variant="default" onClick={() => setShowMcp((open) => !open)}>{showMcp ? 'Hide MCP setup' : 'Add or manage MCP servers'}</Button><Button type="button" variant="default" onClick={() => setShowConnectors((open) => !open)}>{showConnectors ? 'Hide connector setup' : 'Manage connectors and keys'}</Button></div>
    {showMcp && <div className="c-tools-details" ref={showSetup}><McpSettings project={project} compact onChanged={() => void read()} /></div>}
    {showConnectors && <div className="c-tools-details" ref={showConnectorSetup}><ConnectorsSection key={connectorSection} compact section={connectorSection} onChanged={() => void read()} /></div>}
  </section>;
}
