'use client';

import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Frame = { id: string; cwd: string; current_cwd?: string | null; next: number; bytes: string; active: boolean; more: boolean };
type Tab = { id: string; cwd: string; current_cwd?: string | null; number: number; run_id: string | null; active: boolean };
const headers = { 'x-tiller-desktop': 'shell' };
const call = <T,>(body: object) => request<T>('desktop/shell', body, headers);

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
    const terminal = new Terminal({ cursorBlink: true, convertEol: false, scrollback: 10000, fontSize: 13 });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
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
    }).catch((problem: unknown) => { if (alive) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { alive = false; if (timer) clearTimeout(timer); observer.disconnect(); input.dispose(); terminal.dispose(); };
  }, [project, runId, selected]);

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
  return <section aria-label="Interactive terminal">
    <div className="c-crow" role="tablist" aria-label="Terminal tabs">
      {tabs.map((tab) => <span key={tab.id}>
        <button type="button" role="tab" aria-selected={selected === tab.id} onClick={() => setSelected(tab.id)}>Terminal {tab.number}</button>
        <button type="button" aria-label={`Close terminal ${tab.number}`} onClick={() => setClosing(tab)}>×</button>
      </span>)}
      <Button variant="default" type="button" disabled={creating} onClick={() => void add()}>New terminal</Button>
    </div>
    {closing && <div role="dialog" aria-modal="true" aria-label="Close terminal">
      <p>Close Terminal {closing.number}? Its running process will stop.</p>
      <Button variant="default" type="button" onClick={() => setClosing(null)}>Cancel</Button>
      <Button variant="default" type="button" onClick={() => void close(closing.id)}>Close terminal</Button>
    </div>}
    {error && <p className="c-meta" role="alert">{error}</p>}
    {selected && <p className="c-meta">{tabs.find((tab) => tab.id === selected)?.current_cwd ? `Working folder: ${tabs.find((tab) => tab.id === selected)?.current_cwd}` : 'Current working folder is unavailable.'}</p>}
    {!selected && <p className="c-meta">Open a terminal in the project folder.</p>}
    <div ref={host} aria-label="Terminal" style={{ height: 300 }} />
  </section>;
}
