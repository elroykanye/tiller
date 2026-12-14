'use client';

import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { request } from '../../lib/runner';
import { Button, Tooltip, useComputedColorScheme } from '@mantine/core';
import { Plus } from 'lucide-react';
import { MONO, TOKENS } from './theme';

type Frame = { id: string; cwd: string; current_cwd?: string | null; next: number; bytes: string; active: boolean; more: boolean };
type Tab = { id: string; cwd: string; current_cwd?: string | null; number: number; run_id: string | null; active: boolean };
const headers = { 'x-tiller-desktop': 'shell' };
const call = <T,>(body: object) => request<T>('desktop/shell', body, headers);

/** The terminal's colours from the app's own tokens (Elroy, 7 Dec: "an actual terminal", not a black box): the screen is the
 *  raised surface, the text is ink, the cursor teal; the eight ANSI colours are picked to read on that surface. */
export function terminalTheme(scheme: 'light' | 'dark') {
  const t = TOKENS[scheme];
  const ansi = scheme === 'light'
    ? { black: '#222220', red: '#b3412e', green: '#3f7d3a', yellow: '#8a6d1a', blue: '#2f6191', magenta: '#8a4f8a', cyan: '#2f7d74', white: '#6a6a63',
        brightBlack: '#6a6a63', brightRed: '#c8553f', brightGreen: '#4f9447', brightYellow: '#a3842a', brightBlue: '#3f78b0', brightMagenta: '#a263a2', brightCyan: '#3d9186', brightWhite: '#222220' }
    : { black: '#3e403e', red: '#e07a68', green: '#8cc27f', yellow: '#d8b862', blue: '#7aa7d6', magenta: '#c79ad1', cyan: '#6cc0b4', white: '#b0b0aa',
        brightBlack: '#8f8f88', brightRed: '#ec9383', brightGreen: '#a4d398', brightYellow: '#e6cb80', brightBlue: '#97bde3', brightMagenta: '#d7b2df', brightCyan: '#8fd2c7', brightWhite: '#ececea' };
  return { background: t.raised, foreground: t.ink, cursor: t.teal, cursorAccent: t.raised, selectionBackground: scheme === 'light' ? 'rgba(47,125,116,.22)' : 'rgba(108,192,180,.28)', ...ansi };
}

/** The app's own shortcuts (Find a file, Ctrl K, New chat, Code, Settings) pass through the shell to the app: sweep T9,
 *  14 Dec, Ctrl+P in the terminal recalled shell history instead of opening Find a file. Returns false to let the key pass. */
const APP_KEYS = new Set(['p', 'k', 'n', ',', '\\']);
export function shellKeeps(event: KeyboardEvent) {
  return !((event.ctrlKey || event.metaKey) && !event.altKey && APP_KEYS.has(event.key.toLowerCase()));
}

/** A persistent PTY owned by the desktop service, with output and input exchanged serially. */
export function InteractiveTerminal({ project, runId = null }: { project: string; runId?: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [closing, setClosing] = useState<Tab | null>(null);
  const target = { project_id: project, run_id: runId };
  const scheme = useComputedColorScheme('light', { getInitialValueInEffect: false });
  const term = useRef<Terminal | null>(null);
  // Set when you ask for a terminal, so the new shell takes the keyboard; one that opens by itself leaves it where it was.
  const wantsFocus = useRef(false);
  useEffect(() => { if (term.current) term.current.options.theme = terminalTheme(scheme); }, [scheme]);

  const refresh = async (currentGeneration: number) => {
    const result = await call<{ tabs: Tab[] }>({ action: 'list', project_id: project });
    const matching = result.tabs.filter((tab) => tab.run_id === runId);
    if (generation.current === currentGeneration) setTabs(matching);
    return matching;
  };
  useEffect(() => {
    let active = true;
    generation.current += 1;
    setCreating(false);
    setClosing(null);
    setTabs([]);
    setSelected(null);
    setError(null);
    void call<{ tabs: Tab[] }>({ action: 'list', project_id: project }).then((result) => {
      if (!active) return;
      const matching = result.tabs.filter((tab) => tab.run_id === runId);
      setTabs(matching);
      setSelected(matching[0]?.id ?? null);
      // A terminal is a shell that is there when you open it: with none yet, open one in the project folder.
      if (!matching.length) void add();
    }).catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; generation.current += 1; };
  }, [project, runId]);

  useEffect(() => {
    if (!selected || !host.current) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = 0;
    let pending = '';
    let pumping = false;
    let attached = false;
    const terminal = new Terminal({ cursorBlink: true, convertEol: false, scrollback: 10000, fontSize: 13, lineHeight: 1.25,
      fontFamily: MONO, theme: terminalTheme(scheme) });
    term.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.attachCustomKeyEventHandler(shellKeeps);
    terminal.open(host.current);
    fit.fit();
    const receive = (frame: Frame) => {
      cursor = frame.next;
      setTabs((current) => current.some((tab) => tab.id === frame.id && tab.current_cwd !== frame.current_cwd)
        ? current.map((tab) => tab.id === frame.id ? { ...tab, current_cwd: frame.current_cwd } : tab) : current);
      if (frame.bytes) terminal.write(Uint8Array.from(atob(frame.bytes), (value) => value.charCodeAt(0)));
      if (!frame.active) terminal.write('\r\n[Shell exited]\r\n');
    };
    const pump = async () => {
      if (!alive || !attached || pumping) return;
      pumping = true;
      let length = Math.min(pending.length, 4096);
      if (length < pending.length && /[\uD800-\uDBFF]/.test(pending[length - 1])) length -= 1;
      const input = pending.slice(0, length);
      pending = pending.slice(length);
      try {
        const frame = await call<Frame>({ action: 'exchange', id: selected, cursor, input, size: { cols: terminal.cols, rows: terminal.rows } });
        if (!alive) return;
        receive(frame);
        if (frame.active) timer = setTimeout(() => void pump(), frame.more || pending ? 0 : 120);
      } catch (problem) {
        if (alive) setError(problem instanceof Error ? problem.message : String(problem));
      } finally { pumping = false; }
    };
    const input = terminal.onData((data) => { pending += data; if (timer) clearTimeout(timer); void pump(); });
    const observer = new ResizeObserver(() => { fit.fit(); });
    observer.observe(host.current);
    void call<Frame | null>({ action: 'attach', target, id: selected }).then((frame) => {
      if (!alive) return;
      if (!frame) { setError('This terminal is no longer available.'); return; }
      receive(frame);
      attached = true;
      if (frame.active) void pump();
      if (wantsFocus.current) { wantsFocus.current = false; terminal.focus(); }
    }).catch((problem: unknown) => { if (alive) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { alive = false; if (timer) clearTimeout(timer); observer.disconnect(); input.dispose(); terminal.dispose(); term.current = null; };
  }, [project, runId, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
    const currentGeneration = generation.current;
    setCreating(true); setError(null);
    try {
      const frame = await call<Frame>({ action: 'new', target, size: { cols: 100, rows: 30 } });
      await refresh(currentGeneration);
      if (generation.current === currentGeneration) setSelected(frame.id);
    } catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setCreating(false); }
  };
  const close = async (id: string) => {
    const currentGeneration = generation.current;
    setClosing(null);
    try {
      await call({ action: 'close', id });
      const remaining = await refresh(currentGeneration);
      if (generation.current === currentGeneration && selected === id) setSelected(remaining[0]?.id ?? null);
    } catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
  };
  const cwd = tabs.find((tab) => tab.id === selected)?.current_cwd ?? null;
  return <section aria-label="Interactive terminal" className="c-term">
    <div className="c-term-bar">
      <div className="c-term-tabs" role="tablist" aria-label="Terminal tabs">
        {tabs.map((tab) => <span key={tab.id} className="c-term-tab" data-selected={selected === tab.id || undefined}>
          <button type="button" role="tab" aria-selected={selected === tab.id} onClick={() => { if (selected !== tab.id) wantsFocus.current = true; setSelected(tab.id); }}>Terminal {tab.number}</button>
          <button type="button" className="c-term-x" aria-label={`Close terminal ${tab.number}`} onClick={() => setClosing(tab)}>×</button>
        </span>)}
      </div>
      <Tooltip label="New terminal" openDelay={400}><button type="button" className="c-term-new" aria-label="New terminal" disabled={creating} onClick={() => { wantsFocus.current = true; void add(); }}><Plus size={14} aria-hidden="true" /></button></Tooltip>
      {/* The shell's working folder as it moves (cd), in full on hover when the bar cuts it short. */}
      {cwd && <Tooltip label={cwd} openDelay={400}><span className="c-term-cwd">{cwd}</span></Tooltip>}
    </div>
    {closing && <div className="c-term-confirm" role="dialog" aria-modal="true" aria-label="Close terminal">
      <span>Close Terminal {closing.number}? Its running process will stop.</span>
      <Button variant="default" size="compact-sm" type="button" onClick={() => setClosing(null)}>Cancel</Button>
      <Button variant="default" size="compact-sm" type="button" onClick={() => void close(closing.id)}>Close terminal</Button>
    </div>}
    {error && <p className="c-meta" role="alert">{error}</p>}
    {!selected && !creating && !error && <p className="c-meta">No terminal is open. New terminal opens a shell in the project folder.</p>}
    <div ref={host} aria-label="Terminal" className="c-term-screen" />
  </section>;
}
