'use client';
// Variables typed for one added local server (decided 16 Dec). A secret goes to the system keyring and comes back as null:
// the card shows its name only. One marked not secret is saved and shown as plain text.
import { useState, type ReactNode } from 'react';
import { Button } from '@mantine/core';
import { Actions, Danger, Field, Text, Toggle } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';

export type Variable = { name: string; value: string; secret: boolean };

const LOADS = /^(LD_.*|DYLD_.*|GCONV_PATH|GLIBC_TUNABLES)$/;
const RUNS = /^(NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PERL5OPT|PERL5LIB|RUBYOPT|BASH_ENV|ENV|SHELLOPTS)$/;
const SANDBOX = /^(PATH|HOME|TMPDIR|PWD|SHELL|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY)$/;
const OWN = /^(TILLER_.*|WORKBENCH_.*|PI_.*|GIT_.*|CARGO_HOME|RUSTUP_HOME)$/;
/** Why a name is refused. The engine decides; tests/fixtures/mcp-variable-names.json holds both to the same answers. */
export function variableProblem(name: string): string | null {
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) return 'Use capital letters, numbers and underscores, starting with a letter or underscore, up to 64.';
  if (LOADS.test(name)) return 'This name changes how programs load.';
  if (RUNS.test(name)) return 'This name makes a program load other code.';
  if (SANDBOX.test(name)) return 'The sandbox sets this name itself.';
  return OWN.test(name) ? 'Tiller, Pi or Git uses this name.' : null;
}

/** Names under which programs usually look for a model provider's key. */
const PROVIDER_KEY = /^(OPENAI|ANTHROPIC|DEEPSEEK|ZAI|MOONSHOT|KIMI|GEMINI|GOOGLE|XAI|OPENROUTER|GROQ|MISTRAL|CEREBRAS|TOGETHER|FIREWORKS)_API_KEY$/;

/** One variable as it is typed: its name, its value, whether it is secret, and what the name means. `children` is the row's own button. */
function VariableFields({ label, row, problem, change, children, disabled }: {
  label: string; row: Variable; problem: string | null; change: (next: Partial<Variable>) => void; children?: ReactNode; disabled?: boolean;
}) {
  return <>
    <div className="c-variable-row">
      <Text label={`${label} name`} value={row.name} readOnly={disabled} onChange={(name) => change({ name: name.trim() })} placeholder="API_TOKEN" autoFocus />
      <Text label={`${label} value`} type={row.secret ? 'password' : 'text'} value={row.value} readOnly={disabled} onChange={(value) => change({ value })} placeholder="Value" />
      <span className="c-variable-secret"><Toggle label={`${label} is secret`} checked={row.secret} disabled={disabled} onChange={(secret) => change({ secret })} /> Secret</span>
      {children}
    </div>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    {!row.secret && <p className="c-meta">Stored and shown as plain text.</p>}
    {PROVIDER_KEY.test(row.name) && <p className="c-meta">This server gets its own copy. Tiller’s provider key is not used.</p>}
  </>;
}

const rowProblem = (rows: Variable[], i: number) => !rows[i].name ? null
  : variableProblem(rows[i].name) ?? (rows.slice(0, i).some((row) => row.name === rows[i].name) ? 'This name is already above.' : null);
export const variablesReady = (rows: Variable[]) => rows.every((row, i) => row.name && row.value && !rowProblem(rows, i));

export function VariableRows({ rows, onChange, disabled }: { rows: Variable[]; onChange: (rows: Variable[]) => void; disabled?: boolean }) {
  const change = (i: number, next: Partial<Variable>) => onChange(rows.map((row, at) => (at === i ? { ...row, ...next } : row)));
  return <Field wide label="Variables" hint="For keys and settings this server needs. Secret values are kept in your system keyring and given only to this server.">
    {rows.map((row, i) => {
      const n = i + 1, problem = rowProblem(rows, i);
      return <div key={i} role="group" aria-label={`Variable ${n}`}>
        <VariableFields label={`Variable ${n}`} row={row} problem={problem} disabled={disabled} change={(next) => change(i, next)}>
          <Button variant="default" size="compact-sm" type="button" disabled={disabled} aria-label={`Remove variable ${n}`} onClick={() => onChange(rows.filter((_, at) => at !== i))}>Remove</Button>
        </VariableFields>
      </div>;
    })}
    <Actions><Button variant="default" type="button" disabled={disabled || rows.length >= 32} onClick={() => onChange([...rows, { name: '', value: '', secret: true }])}>Add variable</Button></Actions>
  </Field>;
}

/** The saved variables on a server's card. `act` sends one change and says whether it was accepted. */
export function SavedVariables({ server, variables, busy, act }: {
  server: string; variables: Record<string, string | null>; busy: boolean; act: (body: object) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [drafts, setDrafts] = useSetupDraft('mcp-variable-edits');
  const key = (name: string) => JSON.stringify([server, name]);
  // Asked in place: a removed secret is gone, and the next row moves up under the pointer.
  const [removing, setRemoving] = useState<string | null>(null);
  const edit = (name: string | null) => { setEditing(name); setRemoving(null); };
  return <ul className="c-conn-list" aria-label={`Variables of ${server}`}>
    {Object.entries(variables).map(([name, plain]) => <li key={name} className="c-palette-item c-provider-row">
      <span className="c-conn-item-text"><b>{name}</b><span className="c-meta">{plain ?? 'Kept in your keyring'}</span></span>
      {editing === name ? <form className="c-provider-form" onSubmit={(e) => { e.preventDefault(); const submitted = drafts; const value = drafts[key(name)] ?? ''; if (!value || busy) return; void act({ action: 'set_variable', variable: name, value, secret: plain === null }).then((saved) => { if (saved) { setDrafts((current) => clearSubmittedDraft(current, submitted, [key(name)])); edit(null); } }); }}>
        <Text label={`New value of ${name}`} type={plain === null ? 'password' : 'text'} value={drafts[key(name)] ?? ''} disabled={busy} onChange={(value) => setDrafts((current) => ({ ...current, [key(name)]: value }))} placeholder="New value" autoFocus />
        <Button variant="filled" size="compact-sm" type="submit" aria-label={`Save ${name}`} disabled={busy || !drafts[key(name)]}>Save</Button>
        <Button variant="default" size="compact-sm" type="button" disabled={busy} onClick={() => { setDrafts((current) => { const next = { ...current }; delete next[key(name)]; return next; }); edit(null); }}>Cancel</Button>
      </form> : removing === name ? <span className="c-provider-form" role="group" aria-label={`Remove ${name}?`}>
        <span className="c-meta">Remove {name}?</span>
        <Danger disabled={busy} onClick={() => { const submitted = drafts; void act({ action: 'remove_variable', variable: name }).then((removed) => { if (removed) { setDrafts((current) => clearSubmittedDraft(current, submitted, [key(name)])); setRemoving(null); } }); }}>Remove {name}</Danger>
        <Button variant="default" size="compact-sm" type="button" disabled={busy} autoFocus onClick={() => setRemoving(null)}>Cancel</Button>
      </span> : <span className="c-provider-form">
        <Button variant="default" size="compact-sm" type="button" aria-label={`${drafts[key(name)] ? 'Resume' : 'Replace'} ${name}`} disabled={busy} onClick={() => edit(name)}>{drafts[key(name)] ? 'Resume' : 'Replace'}</Button>
        <Button variant="default" size="compact-sm" type="button" aria-label={`Remove ${name}`} disabled={busy} onClick={() => { edit(null); setRemoving(name); }}>Remove</Button>
      </span>}
    </li>)}
  </ul>;
}

/** Adds one variable to a server that is already there. What was typed stays when it is refused. */
export function NewVariable({ server, taken, busy, act, close }: {
  server: string; taken: string[]; busy: boolean; act: (body: object) => Promise<boolean>; close: () => void;
}) {
  const [drafts, setDrafts] = useSetupDraft('mcp-new-variables');
  const row: Variable = drafts[server] ? JSON.parse(drafts[server]) as Variable : { name: '', value: '', secret: true };
  const problem = !row.name ? null : variableProblem(row.name) ?? (taken.includes(row.name) ? 'This server already has this variable.' : null);
  const ready = !!row.name && !!row.value && !problem && !busy;
  return <form role="group" aria-label={`New variable for ${server}`} onSubmit={(e) => {
    e.preventDefault();
    const submitted = drafts;
    if (ready) void act({ action: 'add_variable', variable: row.name, value: row.value, secret: row.secret }).then((saved) => { if (saved) { setDrafts((current) => clearSubmittedDraft(current, submitted, [server])); close(); } });
  }}>
    <VariableFields label="New variable" row={row} problem={problem} disabled={busy} change={(next) => setDrafts((current) => ({ ...current, [server]: JSON.stringify({ ...row, ...next }) }))} />
    <Actions><Button variant="filled" type="submit" disabled={!ready}>Save variable</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => { setDrafts((current) => { const next = { ...current }; delete next[server]; return next; }); close(); }}>Cancel</Button></Actions>
  </form>;
}
