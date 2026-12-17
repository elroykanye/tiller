'use client';
// Variables typed for one added local server (decided 16 Dec). A secret goes to the system keyring and comes back as null:
// the card shows its name only. One marked not secret is saved and shown as plain text.
import { useState } from 'react';
import { Button } from '@mantine/core';
import { Actions, Danger, Field, Text, Toggle } from './settings-parts';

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

const rowProblem = (rows: Variable[], i: number) => !rows[i].name ? null
  : variableProblem(rows[i].name) ?? (rows.slice(0, i).some((row) => row.name === rows[i].name) ? 'This name is already above.' : null);
export const variablesReady = (rows: Variable[]) => rows.every((row, i) => row.name && row.value && !rowProblem(rows, i));

export function VariableRows({ rows, onChange }: { rows: Variable[]; onChange: (rows: Variable[]) => void }) {
  const change = (i: number, next: Partial<Variable>) => onChange(rows.map((row, at) => (at === i ? { ...row, ...next } : row)));
  return <Field wide label="Variables" hint="For keys and settings this server needs. Secret values are kept in your system keyring and given only to this server.">
    {rows.map((row, i) => {
      const n = i + 1, problem = rowProblem(rows, i);
      return <div key={i} role="group" aria-label={`Variable ${n}`}>
        <div className="c-variable-row">
          <Text label={`Variable ${n} name`} value={row.name} onChange={(name) => change(i, { name: name.trim() })} placeholder="API_TOKEN" autoFocus />
          <Text label={`Variable ${n} value`} type={row.secret ? 'password' : 'text'} value={row.value} onChange={(value) => change(i, { value })} placeholder="Value" />
          <span className="c-variable-secret"><Toggle label={`Variable ${n} is secret`} checked={row.secret} onChange={(secret) => change(i, { secret })} /> Secret</span>
          <Button variant="default" size="compact-sm" type="button" aria-label={`Remove variable ${n}`} onClick={() => onChange(rows.filter((_, at) => at !== i))}>Remove</Button>
        </div>
        {problem && <p className="c-meta" role="alert">{problem}</p>}
        {!row.secret && <p className="c-meta">Stored and shown as plain text.</p>}
        {PROVIDER_KEY.test(row.name) && <p className="c-meta">This server gets its own copy. Tiller’s provider key is not used.</p>}
      </div>;
    })}
    <Actions><Button variant="default" type="button" disabled={rows.length >= 32} onClick={() => onChange([...rows, { name: '', value: '', secret: true }])}>Add variable</Button></Actions>
  </Field>;
}

/** The saved variables on a server's card. `act` sends one change and says whether it was accepted. */
export function SavedVariables({ server, variables, busy, act }: {
  server: string; variables: Record<string, string | null>; busy: boolean; act: (body: object) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  // Asked in place: a removed variable cannot be added back to this server, and the next row moves up under the pointer.
  const [removing, setRemoving] = useState<string | null>(null);
  const edit = (name: string | null) => { setEditing(name); setRemoving(null); setValue(''); };
  return <ul className="c-conn-list" aria-label={`Variables of ${server}`}>
    {Object.entries(variables).map(([name, plain]) => <li key={name} className="c-palette-item c-provider-row">
      <span className="c-conn-item-text"><b>{name}</b><span className="c-meta">{plain ?? 'Kept in your keyring'}</span></span>
      {editing === name ? <form className="c-provider-form" onSubmit={(e) => { e.preventDefault(); void act({ action: 'set_variable', variable: name, value, secret: plain === null }).then((saved) => { if (saved) edit(null); }); }}>
        <Text label={`New value of ${name}`} type={plain === null ? 'password' : 'text'} value={value} onChange={setValue} placeholder="New value" autoFocus />
        <Button variant="filled" size="compact-sm" type="submit" aria-label={`Save ${name}`} disabled={busy || !value}>Save</Button>
        <Button variant="default" size="compact-sm" type="button" disabled={busy} onClick={() => edit(null)}>Cancel</Button>
      </form> : removing === name ? <span className="c-provider-form" role="group" aria-label={`Remove ${name}?`}>
        <span className="c-meta">Remove {name}? To add it back, add the server again.</span>
        <Danger disabled={busy} onClick={() => void act({ action: 'remove_variable', variable: name }).then((removed) => { if (removed) setRemoving(null); })}>Remove {name}</Danger>
        <Button variant="default" size="compact-sm" type="button" disabled={busy} autoFocus onClick={() => setRemoving(null)}>Cancel</Button>
      </span> : <span className="c-provider-form">
        <Button variant="default" size="compact-sm" type="button" aria-label={`Replace ${name}`} disabled={busy} onClick={() => edit(name)}>Replace</Button>
        <Button variant="default" size="compact-sm" type="button" aria-label={`Remove ${name}`} disabled={busy} onClick={() => { edit(null); setRemoving(name); }}>Remove</Button>
      </span>}
    </li>)}
  </ul>;
}
