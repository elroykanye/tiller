'use client';

import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { McpApprovals } from './mcp-approvals';
import { McpHistory } from './mcp-history';
import { Button, Checkbox } from '@mantine/core';
import { Actions, Choice, Danger, Field, LongText, Sub, Text, Toggle } from './settings-parts';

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
  // Each server's actions as one group with a gap; adding a server fills from a provider chosen in one select instead
  // of nine "Use …" buttons wrapping over two rows (sweep c5363ff S6, S15); themed fields and switches throughout.
  return <section className="c-controls" aria-label="MCP servers">
    <McpApprovals />
    <Actions><Button variant="default" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide approval history' : 'Show approval history'}</Button></Actions>
    {showHistory && <McpHistory />}
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    <Sub>Servers</Sub>
    {Object.values(catalog.servers).length === 0 && <p className="c-meta">No MCP servers added.</p>}
    {Object.values(catalog.servers).map((server) => {
      const result = inspection[server.name];
      const signIn = catalog.sign_in?.[server.name];
      return <section key={server.name} aria-label={server.name} className="c-sgroup">
        <b>{server.name}</b><p className="c-meta">{server.type === 'http' ? server.url : server.command}</p>
        <Actions>
          <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'inspect')}>Inspect {server.name}</Button>
          {server.type === 'http' && (signIn?.pending
            ? <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'cancel_login')}>Cancel sign-in</Button>
            : <Button variant="default" type="button" disabled={busy !== null} onClick={() => void action(server.name, 'login')}>Sign in</Button>)}
          {server.type === 'http' && !signIn?.pending && <Button variant="default" type="button" disabled={busy !== null} onClick={() => setLogout(server.name)}>Sign out</Button>}
          <Button variant="default" data-tone="danger" type="button" disabled={busy !== null} onClick={() => setRemove(server.name)}>Remove</Button>
        </Actions>
        {signIn?.pending && <p className="c-meta">Waiting for sign-in…</p>}
        {signIn?.finished && <p className="c-meta">Sign-in finished.</p>}
        {signIn?.error && <p role="alert" className="c-meta">{signIn.error}</p>}
        {result && <div><p className="c-meta">{result.state}{result.error ? ` · ${result.error}` : ''}</p>
          {result.tools.length ? <><ul>{result.tools.map((tool) => <li key={tool}>{tool}</li>)}</ul>
            <Actions><Button variant="default" type="button" onClick={() => void chooseTools(server.name)}>Choose project tools</Button></Actions></> : <p className="c-meta">No tools reported.</p>}</div>}
        {grantServer === server.name && projects && <div role="group" aria-label={`Project access for ${server.name}`}>
          <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" onChange={(id) => { setProject(id); setGrants(catalog.projects?.[id]?.[server.name] ?? []); }}
            data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>
          {project && <Field label="Tools">{result?.tools.map((tool) => <Checkbox key={tool} label={tool} checked={grants.includes(tool)} onChange={(event) => { const on = event.currentTarget.checked; setGrants((current) => on ? [...current, tool] : current.filter((item) => item !== tool)); }} />)}</Field>}
          <Actions>
            <Button variant="filled" type="button" disabled={!project || busy !== null} onClick={() => void saveTools()}>Save tool access</Button>
            <Button variant="default" type="button" onClick={() => setGrantServer(null)}>Cancel</Button>
          </Actions>
        </div>}
      </section>;
    })}
    {logout && <div role="dialog" aria-modal="true" aria-label="Sign out of MCP server"><p>Sign out of {logout}?</p>
      <Actions><Button variant="default" type="button" onClick={() => setLogout(null)}>Cancel</Button>
      <Button variant="filled" type="button" onClick={() => { const server = logout; setLogout(null); void action(server, 'logout'); }}>Sign out</Button></Actions></div>}
    {remove && <div role="dialog" aria-modal="true" aria-label="Remove MCP server"><p>Remove {remove}?</p>
      <Actions><Button variant="default" type="button" onClick={() => setRemove(null)}>Cancel</Button>
      <Danger onClick={() => void action(remove, 'remove')}>Remove server</Danger></Actions></div>}
    <Sub>Add server</Sub>
    <Field label="Provider" hint="Fills the server details. Slack sign-in may need an app registration.">
      <Choice label="Provider" value={presets.find((p) => p.name === name && p.url === url)?.name ?? '__custom__'} onChange={(value) => {
        const preset = presets.find((p) => p.name === value);
        if (preset) { setKind('http'); setName(preset.name); setUrl(preset.url); } else { setName(''); setUrl(''); }
      }} data={[{ value: '__custom__', label: 'Your own server' }, ...presets.map((p) => ({ value: p.name, label: p.label }))]} />
    </Field>
    <Field label="Transport"><Choice label="Transport" value={kind} onChange={(v) => setKind(v as 'http' | 'stdio')} data={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local executable' }]} /></Field>
    <Field label="Name"><Text label="Name" value={name} onChange={setName} /></Field>
    {kind === 'http' ? <Field label="Server URL"><Text label="Server URL" type="url" value={url} onChange={setUrl} /></Field> : <>
      <Field label="Executable"><Text label="Executable" value={command} onChange={setCommand} /></Field>
      <Field label="Arguments" hint="One per line."><LongText label="Arguments, one per line" value={args} onChange={setArgs} /></Field>
      <Field label="I trust this executable"><Toggle label="I trust this executable" checked={trusted} onChange={setTrusted} /></Field>
    </>}
    <Actions><Button variant="filled" type="button" disabled={!name.trim() || (kind === 'http' ? !url.trim() : !command.trim() || !trusted) || busy !== null} onClick={() => void add()}>Add server</Button></Actions>
  </section>;
}
