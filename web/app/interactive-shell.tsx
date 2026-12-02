'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import type { Terminal } from '@xterm/xterm';
import { request } from './workspace';

type Target = { project_id?: string; run_id?: string };
type Frame = { id: string; cwd: string; from: number; next: number; bytes: string; active: boolean; stopping: boolean; more: boolean };
const endpoint = 'desktop/shell';
const headers = { 'x-tiller-desktop': 'shell' };
const inputLimit = 16 * 1024;
const inputEncoder = new TextEncoder();

export function InteractiveShell({ projectId, runId, disabled }: {
  projectId?: string; runId?: string; disabled: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const controls = useRef<{ start: () => Promise<void>; end: () => Promise<void> }>(null);
  const [shell, setShell] = useState<Pick<Frame, 'cwd' | 'active' | 'stopping'>>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (window.location.protocol !== 'tiller:') {
      setProblem('Open Tiller Desktop to start an interactive shell.');
      return;
    }
    let stopped = false;
    let terminal: Terminal | undefined;
    let observer: ResizeObserver | undefined;
    let timer: number | undefined;
    let frame: Frame | null = null;
    let pending = '';
    let resize = false;
    const target: Target = { project_id: projectId, run_id: runId };

    function accept(response: Frame) {
      if (stopped || !terminal) return;
      if (response.id !== frame?.id) terminal.reset();
      if (response.from > (response.id === frame?.id ? frame.next : 0)) {
        terminal.reset();
        terminal.writeln('[Earlier terminal output was omitted]');
      }
      terminal.options.disableStdin = !response.active || response.stopping;
      if (response.bytes) terminal.write(Uint8Array.from(atob(response.bytes), char => char.charCodeAt(0)));
      frame = response;
      setShell(previous => previous?.cwd === response.cwd && previous.active === response.active && previous.stopping === response.stopping
        ? previous : {cwd: response.cwd, active: response.active, stopping: response.stopping});
    }

    async function exchange() {
      if (stopped || !frame || !terminal || (!frame.active && !frame.more)) return;
      const current = frame;
      const input = pending;
      const size = resize ? { cols: terminal.cols, rows: terminal.rows } : undefined;
      pending = '';
      resize = false;
      let delay = 85;
      try {
        const response = await request<Frame>(endpoint, {action: 'exchange', id: current.id, cursor: current.next, input, size}, headers);
        if (!stopped && frame?.id === current.id) accept(response);
        if (response.more) delay = 1;
      } catch (error) {
        if (!stopped) setProblem((error as Error).message);
        delay = 350;
      }
      if (!stopped && frame?.id === current.id && (frame.active || frame.more)) {
        timer = window.setTimeout(() => void exchange(), delay);
      }
    }

    async function mount() {
      const [{Terminal}, {FitAddon}] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (stopped || !container.current) return;
      const fit = new FitAddon();
      terminal = new Terminal({
        fontSize: 13, scrollback: 1800, cursorBlink: true, disableStdin: true,
        theme: { background: '#141719', foreground: '#e5e7eb', cursor: '#a8d5b7' },
      });
      terminal.loadAddon(fit);
      terminal.open(container.current);
      fit.fit();
      terminal.onData(input => {
        if (!frame?.active || frame.stopping) return;
        if (inputEncoder.encode(pending + input).length > inputLimit) {
          setProblem('The input buffer is full. Paste a smaller amount.');
          return;
        }
        setProblem('');
        pending += input;
      });
      terminal.onResize(() => { resize = true; });
      observer = new ResizeObserver(() => fit.fit());
      observer.observe(container.current);
      const attached = await request<Frame | null>(endpoint, {action: 'attach', target}, headers);
      if (stopped) return;
      if (attached) {
        accept(attached);
        resize = true;
        void exchange();
      }
      controls.current = {
        start: async () => {
          const term = terminal;
          if (!term || stopped) return;
          if (timer !== undefined) window.clearTimeout(timer);
          const response = await request<Frame>(endpoint, {action: 'start', target, size: {cols: term.cols, rows: term.rows}}, headers);
          if (stopped) return;
          accept(response);
          term.focus();
          void exchange();
        },
        end: async () => {
          if (frame?.active) await request(endpoint, {action: 'end', id: frame.id}, headers);
        },
      };
      setReady(true);
    }

    void mount().catch((error: Error) => { if (!stopped) setProblem(error.message); });
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      observer?.disconnect();
      terminal?.dispose();
      controls.current = null;
    };
  }, [projectId, runId]);

  async function operate(action: 'start' | 'end') {
    setBusy(true);
    setProblem('');
    try {
      await controls.current?.[action]();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <Flex direction="column" flexGrow="1" minHeight="0" aria-label="Interactive shell session" role="region">
    <Flex align="center" justify="between" gap="2" px="2" py="1" flexShrink="0">
      <Text size="1" color={problem ? 'red' : 'gray'} truncate role="status">
        {problem || (shell?.stopping ? 'Ending shell…' : shell?.active ? shell.cwd : disabled ? 'Wait for the run to stop' : shell ? 'Shell exited' : 'Bash uses your local user permissions')}
      </Text>
      {shell?.active
        ? <Button size="1" variant="soft" color="gray" disabled={busy || shell.stopping} onClick={() => void operate('end')}>End shell</Button>
        : <Button size="1" variant="soft" disabled={busy || !ready || disabled} onClick={() => void operate('start')}>Start shell</Button>}
    </Flex>
    <div ref={container} className="tiller-shell-surface"/>
  </Flex>;
}
