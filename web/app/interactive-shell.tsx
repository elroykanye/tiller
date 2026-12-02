'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Flex, Text } from '@radix-ui/themes';
import type { Terminal } from '@xterm/xterm';
import { request } from './workspace';

type Target = { project_id?: string; run_id?: string };
type Frame = { id: string; cwd: string; from: number; next: number; bytes: string; active: boolean; stopping: boolean; more: boolean };
const endpoint = 'desktop/shell';
const headers = { 'x-tiller-desktop': 'shell' };
const inputLimit = 16 * 1024;
const inputEncoder = new TextEncoder();

export function shellRequest<T>(data: object, signal?: AbortSignal) {
  return request<T>(endpoint, data, headers, signal);
}

export function InteractiveShell({ projectId, runId, sessionId, dark, font, focusOnAttach, onAttached }: {
  projectId?: string; runId?: string; sessionId: string; dark: boolean; font: number;
  focusOnAttach: boolean; onAttached: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  const attached = useEffectEvent((terminal:Terminal) => {
    if (focusOnAttach && (document.activeElement === document.body || document.activeElement?.closest('[data-tiller-pane="terminal"]'))) {
      terminal.focus();
    }
    onAttached();
  });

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
        const response = await shellRequest<Frame>({action: 'exchange', id: current.id, cursor: current.next, input, size});
        if (!stopped && frame?.id === current.id) {
          accept(response);
          setProblem('');
        }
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
        fontSize: font, fontFamily: '"DejaVu Sans Mono", "Liberation Mono", monospace',
        scrollback: 1800, cursorBlink: true, disableStdin: true,
        theme: dark ? { background: '#161618', foreground: '#e5e7eb', cursor: '#a8d5b7' }
          : { background: '#f5f5f0', foreground: '#222226', cursor: '#356747' },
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
      const response = await shellRequest<Frame | null>({action: 'attach', target, id: sessionId});
      if (stopped) return;
      if (!response) throw new Error('This terminal session is unavailable.');
      accept(response);
      resize = true;
      attached(terminal);
      void exchange();
    }

    void mount().catch((error: Error) => { if (!stopped) setProblem(error.message); });
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      observer?.disconnect();
      terminal?.dispose();
    };
  }, [projectId, runId, sessionId, dark, font]);

  return <Flex direction="column" flexGrow="1" minHeight="0" aria-label="Interactive shell session" role="region">
    {problem && <Text size="2" color="red" mx="2" role="alert">{problem}</Text>}
    <div ref={container} className="tiller-shell-surface" data-terminal-theme={dark?'dark':'light'}/>
  </Flex>;
}
