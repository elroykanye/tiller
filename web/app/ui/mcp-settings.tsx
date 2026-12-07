'use client';

import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { McpApprovals } from './mcp-approvals';
import { McpHistory } from './mcp-history';
import { Button } from '@mantine/core';

type Server = { name: string; type: 'http' | 'stdio'; url?: string; command?: string };
type SignIn = { pending?: boolean; finished?: boolean; cancelled?: boolean; error?: string };
type Catalog = { servers: Record<string, Server>; sign_in: Record<string, SignIn>; projects?: Record<string, Record<string, string[]>> };
type Project = { id: string; name: string; archived?: boolean };
type Inspection = { state: string; tools: string[]; error?: string | null };
// Endpoints from each provider's published MCP setup documentation.
const presets = [
  { name: 'slack', label: 'Slack', url: 'https://mcp.slack.com/mcp' },
  { name: 'github', label: 'GitHub', url: 'https://api.githubcopilot.com/mcp/' },
  { name: 'atlassian', label: 'Jira and Confluence', url: 'https://mcp.atlassian.com/v2/mcp' },
  { name: 'linear', label: 'Linear', url: 'https://mcp.linear.app/mcp' },
  { name: 'figma', label: 'Figma', url: 'https://mcp.figma.com/mcp' },
  { name: 'cloudflare', label: 'Cloudflare', url: 'https://mcp.cloudflare.com/mcp' },
  { name: 'notion', label: 'Notion', url: 'https://mcp.notion.com/mcp' },
  { name: 'stripe', label: 'Stripe', url: 'https://mcp.stripe.com' },
  { name: 'vercel', label: 'Vercel', url: 'https://mcp.vercel.com' },
] as const;

export function McpSettings() {
  const [showHistory, setShowHistory] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [inspection, setInspection] = useState<Record<string, Inspection>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [logout, setLogout] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<'http' | 'stdio'>('http');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [trusted, setTrusted] = useState(false);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [project, setProject] = useState('');
  const [grants, setGrants] = useState<string[]>([]);
  const [grantServer, setGrantServer] = useState<string | null>(null);
  const read = useCallback(async () => { setCatalog(await request<Catalog>('connectors')); }, []);
  useEffect(() => { void read().catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e))); }, [read]);
  const pending = Object.values(catalog?.sign_in ?? {}).some((item) => item.pending);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => { void read().catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e))); }, 1500);
    return () => clearInterval(timer);
  }, [pending, read]);
  const action = async (server: string, kind: 'inspect' | 'login' | 'cancel_login' | 'logout' | 'remove') => {
    setBusy(server); setProblem(null);
    try {
      const result = await request<Inspection>(`connectors/server/${encodeURIComponent(server)}`, { action: kind });
      if (kind === 'inspect') setInspection((current) => ({ ...current, [server]: result }));
      else await read();
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); setRemove(null); }
  };
  const chooseTools = async (server: string) => {
    setProblem(null);
    try {
      const workspace = await request<{ projects: Project[] }>('state');
      setProjects(workspace.projects.filter((item) => !item.archived));
      setProject(''); setGrants([]); setGrantServer(server);
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
  };
  const saveTools = async () => {
    if (!grantServer || !project) return;
    setBusy(grantServer); setProblem(null);
    try { await request(`connectors/server/${encodeURIComponent(grantServer)}`, { action: 'tools', project, tools: grants }); await read(); setGrantServer(null); }
    catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const add = async () => {
    setBusy('new'); setProblem(null);
    try {
      const server = kind === 'http' ? { name, type: 'http', url, piAccount: true } : { name, type: 'stdio', command, args: args.split('\n').filter(Boolean), trusted };
      await request('connectors', server);
      setName(''); setUrl(''); setCommand(''); setArgs(''); setTrusted(false);
      await read();
    }
    catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  if (!catalog) return <p className="c-meta" role={problem ? 'alert' : undefined}>{problem ?? 'Reading MCP servers…'}</p>;
  return <section className="c-controls" aria-label="MCP servers">
    <McpApprovals />
    <Button variant="default" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide approval history' : 'Show approval history'}</Button>
    {showHistory && <McpHistory />}
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    {Object.values(catalog.servers).length === 0 && <p className="c-meta">No MCP servers added.</p>}
    {Object.values(catalog.servers).map((server) => {
      const result = inspection[server.name];
      const signIn = catalog.sign_in?.[server.name];
      return <section key={server.name} aria-label={server.name}>
        <h3>{server.name}</h3><p className="c-meta">{server.type === 'http' ? server.url : server.command}</p>
        <div className="c-crow">
          <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'inspect')}>Inspect {server.name}</Button>
          {server.type === 'http' && (signIn?.pending
            ? <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'cancel_login')}>Cancel sign-in</Button>
            : <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'login')}>Sign in</Button>)}
          {server.type === 'http' && !signIn?.pending && <Button variant="default" type="button" disabled={busy !== null} onClick={() => setLogout(server.name)}>Sign out</Button>}
          <Button variant="default" type="button" disabled={busy !== null} onClick={() => setRemove(server.name)}>Remove</Button>
        </div>
        {signIn?.pending && <p className="c-meta">Waiting for sign-in…</p>}
        {signIn?.finished && <p className="c-meta">Sign-in finished.</p>}
        {signIn?.error && <p role="alert" className="c-meta">{signIn.error}</p>}
        {result && <div><p className="c-meta">{result.state}{result.error ? ` · ${result.error}` : ''}</p>
          {result.tools.length ? <><ul>{result.tools.map((tool) => <li key={tool}>{tool}</li>)}</ul>
            <Button variant="default" type="button" onClick={() => void chooseTools(server.name)}>Choose project tools</Button></> : <p className="c-meta">No tools reported.</p>}</div>}
        {grantServer === server.name && projects && <div role="group" aria-label={`Project access for ${server.name}`}>
          <label>Project <select className="c-field" value={project} onChange={(event) => { const id = event.target.value; setProject(id); setGrants(catalog.projects?.[id]?.[server.name] ?? []); }}>
            <option value="">Choose project</option>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {project && result?.tools.map((tool) => <label key={tool}><input type="checkbox" checked={grants.includes(tool)} onChange={(event) => setGrants((current) => event.target.checked ? [...current, tool] : current.filter((item) => item !== tool))} />{tool}</label>)}
          <Button variant="default" type="button" disabled={!project || busy !== null} onClick={() => void saveTools()}>Save tool access</Button>
          <Button variant="default" type="button" onClick={() => setGrantServer(null)}>Cancel</Button>
        </div>}
      </section>;
    })}
    {logout && <div role="dialog" aria-modal="true" aria-label="Sign out of MCP server"><p>Sign out of {logout}?</p>
      <Button variant="default" type="button" onClick={() => setLogout(null)}>Cancel</Button>
      <Button variant="default" type="button" onClick={() => { const server = logout; setLogout(null); void action(server, 'logout'); }}>Sign out</Button></div>}
    {remove && <div role="dialog" aria-modal="true" aria-label="Remove MCP server"><p>Remove {remove}?</p>
      <Button variant="default" type="button" onClick={() => setRemove(null)}>Cancel</Button>
      <Button variant="default" type="button" onClick={() => void action(remove, 'remove')}>Remove server</Button></div>}
    <h3 className="c-group-label">Add server</h3>
    <p className="c-meta">Choose a provider to fill its server details, or enter your own. Slack sign-in may require an app registration.</p>
    <div className="c-crow" style={{ flexWrap: 'wrap' }}>{presets.map((preset) => <Button variant="default" type="button" key={preset.name} onClick={() => { setKind('http'); setName(preset.name); setUrl(preset.url); }}>Use {preset.label}</Button>)}</div>
    <label className="c-field-row">Transport <select className="c-field" value={kind} onChange={(e) => setKind(e.target.value as 'http' | 'stdio')}><option value="http">Remote HTTP</option><option value="stdio">Local executable</option></select></label>
    <label className="c-field-row">Name <input className="c-field" value={name} onChange={(e) => setName(e.target.value)} /></label>
    {kind === 'http' ? <label className="c-field-row">Server URL <input className="c-field" type="url" value={url} onChange={(e) => setUrl(e.target.value)} /></label> : <>
      <label className="c-field-row">Executable <input className="c-field" value={command} onChange={(e) => setCommand(e.target.value)} /></label>
      <label>Arguments, one per line <textarea className="c-field" value={args} onChange={(e) => setArgs(e.target.value)} /></label>
      <label><input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} /> I trust this executable</label>
    </>}
    <Button variant="default" type="button" disabled={!name.trim() || (kind === 'http' ? !url.trim() : !command.trim() || !trusted) || busy !== null} onClick={() => void add()}>Add server</Button>
  </section>;
}
