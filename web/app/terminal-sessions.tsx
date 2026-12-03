'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Badge, Button, Code, DropdownMenu, Flex, Text } from '@radix-ui/themes';
import { ChevronDown, ExternalLink, Plus, RefreshCw, Terminal } from 'lucide-react';
import { InteractiveShell, shellRequest } from './interactive-shell';
import { Glyph, running, type Project, type Run } from './workspace';
import { WorkspaceTabs, tabId, tabPanelId } from './workspace-tabs';

type Tab = { id: string; cwd: string; number: number | null; run_id: string | null; active: boolean; stopping: boolean };

function sessionName(tab: Tab) {
  const label = tab.run_id ? 'Checkout' : 'Terminal';
  return tab.number === null ? label : `${label} ${tab.number}`;
}

export function TerminalSessions({ project, run, nativeApp, dark, font, selection, onSystemTerminal }: {
  project?: Project; run?: Run; nativeApp: boolean; dark: boolean; font: number;
  selection: RefObject<Map<string, string>>; onSystemTerminal: (runId?: string) => void;
}) {
  const projectId = project?.id;
  const scope = projectId ?? '';
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selected, setSelected] = useState(() => selection.current.get(scope));
  const [loading, setLoading] = useState(nativeApp);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const [connection, setConnection] = useState(0);
  const [focusSession, setFocusSession] = useState('');
  const mounted = useRef(false);
  const revision = useRef(0);
  const mutation = useRef(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const current = tabs.find(tab => tab.id === selected) ?? tabs[0];
  const runAvailable = !!run && !running(run) && !['Imported', 'Delivering'].includes(run.status);

  useEffect(() => {
    mounted.current = true;
    if (!nativeApp) return () => { mounted.current = false; };
    const controller = new AbortController();
    let fetching = false;
    let initial = true;
    async function refresh() {
      if (fetching || mutation.current) return;
      fetching = true;
      const observed = revision.current;
      try {
        const list = { action: 'list', project_id: projectId };
        let { tabs: result } = await shellRequest<{ tabs: Tab[] }>(list, controller.signal);
        if (controller.signal.aborted || observed !== revision.current) return;
        if (initial && projectId && !project?.archived && result.length === 0) {
          const { id } = await shellRequest<{ id: string }>({
            action: 'start', target: { project_id: projectId }, size: { cols: 80, rows: 24 },
          }, controller.signal);
          if (controller.signal.aborted || observed !== revision.current) return;
          ({ tabs: result } = await shellRequest<{ tabs: Tab[] }>(list, controller.signal));
          if (controller.signal.aborted || observed !== revision.current) return;
          selection.current.set(scope, id);
          setSelected(id);
        }
        if (initial) {
          const resume = result.find(tab => tab.id === selection.current.get(scope)) ?? result[0];
          if (resume?.active) setFocusSession(resume.id);
        }
        setTabs(result);
      } catch (error) {
        if (!controller.signal.aborted && observed === revision.current) setProblem((error as Error).message);
      } finally {
        initial = false;
        if (!controller.signal.aborted) setLoading(false);
        fetching = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2400);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      mounted.current = false;
    };
  }, [nativeApp, projectId, project?.archived, scope, selection]);

  function choose(id: string) {
    setSelected(id);
    selection.current.set(scope, id);
  }

  async function change(action: () => Promise<void>) {
    if (mutation.current) return;
    mutation.current = true;
    revision.current++;
    setWorking(true);
    setProblem('');
    try {
      await action();
    } catch (error) {
      if (mounted.current) setProblem((error as Error).message);
    } finally {
      mutation.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  function start(runId?: string) {
    void change(async () => {
      const { id } = await shellRequest<{ id: string }>({
        action: 'new', target: { project_id: projectId, run_id: runId }, size: { cols: 80, rows: 24 },
      });
      if (!mounted.current) return;
      const result = await shellRequest<{ tabs: Tab[] }>({action: 'list', project_id: projectId});
      if (!mounted.current) return;
      setTabs(result.tabs);
      choose(id);
      setFocusSession(id);
    });
  }

  function close(id: string) {
    void change(async () => {
      const hadFocus = document.activeElement?.closest('[data-tiller-pane="terminal"]');
      await shellRequest({ action: 'close', id });
      if (!mounted.current) return;
      const rest = tabs.filter(tab => tab.id !== id);
      const next = rest[Math.min(tabs.findIndex(tab => tab.id === id), rest.length - 1)];
      setTabs(rest);
      if (current?.id === id && next) choose(next.id);
      if (current?.id === id && !next) selection.current.delete(scope);
      if (hadFocus && (hadFocus.contains(document.activeElement) || document.activeElement === document.body)) {
        requestAnimationFrame(() => {
          if (!mounted.current || !document.hasFocus()) return;
          const destination = next ? document.getElementById(tabId('terminal', next.id)) : newButton.current;
          destination?.focus({ preventScroll: true });
        });
      }
    });
  }

  return <Flex direction="column" flexGrow="1" minHeight="0" minWidth="0">
    <Flex align="center" gap="2" px="2" py="1" flexShrink="0">
      <WorkspaceTabs kind="terminal" label="Terminal sessions" selected={current?.id} style={{flex:1,minWidth:0}}
        tabs={tabs.map(tab => ({id:tab.id, title:tab.cwd, label:sessionName(tab), icon:<Terminal size={13}/>,
          closeLabel:`Close ${sessionName(tab)}`, closeDisabled:working}))} onActivate={choose} onClose={close}/>
      {project && <Button ref={newButton} size="2" variant="soft" disabled={!nativeApp || loading || working || project.archived} onClick={() => start()}>
        <Plus size={15}/> New terminal
      </Button>}
      {run && <DropdownMenu.Root>
        <DropdownMenu.Trigger><Button ref={project ? undefined : newButton} size="2" variant="soft" color="gray" disabled={!nativeApp || working} aria-label="Terminal destinations">
          {project ? <ChevronDown size={15}/> : 'New terminal'}
        </Button></DropdownMenu.Trigger>
        <DropdownMenu.Content size="2" align="end">
          <DropdownMenu.Item disabled={!runAvailable} onSelect={() => start(run.id)}>New terminal in run checkout</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>}
    </Flex>
    {problem && <Text role="alert" size="2" color="red" mx="2">{problem}</Text>}
    {tabs.filter(tab => current?.id !== tab.id).map(tab => <div key={tab.id} hidden role="tabpanel"
      id={tabPanelId('terminal', tab.id)} aria-labelledby={tabId('terminal', tab.id)}/>)}
    {current ? <Flex direction="column" minHeight="0" flexGrow="1" role="tabpanel"
      id={tabPanelId('terminal', current.id)} aria-labelledby={tabId('terminal', current.id)}>
      <Flex align="center" gap="2" px="3" py="1" flexShrink="0">
        <Badge color={current.active && !current.stopping ? 'green' : 'gray'}>{current.stopping ? 'Ending…' : current.active ? 'Running' : 'Exited'}</Badge>
        <Code size="2" truncate title={current.cwd} style={{flex:1,minWidth:0}} aria-label="Terminal working folder">{current.cwd}</Code>
        <Glyph size="2" label="Reconnect terminal" onClick={() => {setFocusSession('');setConnection(value => value + 1);}}><RefreshCw size={15}/></Glyph>
        <Glyph size="2" label="Open in system terminal" onClick={() => onSystemTerminal(current.run_id ?? undefined)}><ExternalLink size={15}/></Glyph>
      </Flex>
      <InteractiveShell key={`${current.id}:${connection}`} projectId={projectId} runId={current.run_id ?? undefined}
        sessionId={current.id} dark={dark} font={font} focusOnAttach={focusSession === current.id}
        onAttached={() => setFocusSession('')}/>
    </Flex> : <Text size="2" color="gray" mx="3" my="2" role="status">
      {!nativeApp ? 'Open Tiller Desktop to use the terminal.' : loading ? 'Loading terminal sessions…' : project ? 'Start a terminal in the working project.' : 'Open a project or choose a run checkout.'}
    </Text>}
  </Flex>;
}
