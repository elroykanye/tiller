'use client';
// The parts every Settings page is built from, so the pages read alike (sweep c5363ff S3 to S5, S10, S12):
// - Field: one row, the label on the left and its control on the right, in the same columns on every page.
// - Actions: a button row with a gap, at the end of what it acts on.
// - Toggle, Num, Choice, Text, LongText: Mantine controls in place of the native checkbox, number spinner, time field
//   and select, which drew system blue and GTK menus inside the themed app.
// - providerName / modelName / when: one name per provider, Pi's own display name per model, and a date in the
//   person's locale with the month spelled out, never the ambiguous numeric US form.
import { Button, Group, NumberInput, Select, Switch, Textarea, TextInput } from '@mantine/core';
import type { ReactNode } from 'react';

/** A setting row: name (and hint) left, control right. `wide` puts the control under the name at full width, for long text. */
export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'c-sfield c-sfield-wide' : 'c-sfield'} role="group" aria-label={label}>
      <div className="c-sfield-l"><span className="c-sfield-name">{label}</span>{hint && <span className="c-meta">{hint}</span>}</div>
      <div className="c-sfield-c">{children}</div>
    </div>
  );
}

export const Actions = ({ children }: { children: ReactNode }) => <Group gap={8} className="c-sactions" wrap="wrap">{children}</Group>;

/** A sub-heading inside a page, the same everywhere. */
export const Sub = ({ children, id }: { children: ReactNode; id?: string }) => <h3 className="c-ssub" id={id}>{children}</h3>;

export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <Switch aria-label={label} checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} />;
}

export function Num({ label, value, onChange, min, max, placeholder, unit, disabled }: {
  label: string; value: number | undefined | null; onChange: (value: number | undefined) => void;
  min?: number; max?: number; placeholder?: string; unit?: string; disabled?: boolean;
}) {
  return (
    <NumberInput aria-label={label} value={value ?? ''} min={min} max={max} placeholder={placeholder} disabled={disabled}
      hideControls allowDecimal={false} thousandSeparator=" " rightSection={unit ? <span className="c-sunit">{unit}</span> : undefined}
      rightSectionWidth={unit ? 44 : undefined}
      onChange={(next) => onChange(next === '' || next === undefined ? undefined : Number(next))} />
  );
}

export type Option = { value: string; label: string };
export function Choice({ label, value, onChange, data, placeholder, disabled }: {
  label: string; value: string; onChange: (value: string) => void; data: Option[]; placeholder?: string; disabled?: boolean;
}) {
  return (
    <Select aria-label={label} value={value === '' ? null : value} data={data} placeholder={placeholder} disabled={disabled}
      allowDeselect={false} checkIconPosition="right" comboboxProps={{ withinPortal: true }}
      onChange={(next) => onChange(next ?? '')} />
  );
}

export function Text({ label, value, onChange, placeholder, disabled, readOnly, type, maxLength, autoFocus }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; disabled?: boolean; readOnly?: boolean; type?: string; maxLength?: number;
  /** For a field that a button just opened in its place. */ autoFocus?: boolean;
}) {
  return <TextInput aria-label={label} value={value} placeholder={placeholder} disabled={disabled} readOnly={readOnly} type={type} maxLength={maxLength} autoFocus={autoFocus} onChange={(event) => onChange(event.currentTarget.value)} />;
}

export function LongText({ label, value, onChange, placeholder, disabled, readOnly, maxLength }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; disabled?: boolean; readOnly?: boolean; maxLength?: number;
}) {
  return <Textarea aria-label={label} value={value} placeholder={placeholder} disabled={disabled} readOnly={readOnly} maxLength={maxLength} autosize data-autosize="true" minRows={3} maxRows={14} onChange={(event) => onChange(event.currentTarget.value)} />;
}

/** A destructive action in the prototype's danger tone (.btn.danger: red text on the normal button), so it never
 *  reads as one more neutral button (sweep c5363ff S15). */
export const Danger = ({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) => (
  <Button variant="default" data-tone="danger" type="button" disabled={disabled} onClick={onClick}>{children}</Button>
);

const PROVIDERS: Record<string, string> = { GPT: 'ChatGPT', gpt: 'ChatGPT', 'openai-codex': 'ChatGPT', Claude: 'Claude', claude: 'Claude', 'claude-code-cli': 'Claude' };
/** One name per subscription on every page: ChatGPT and Claude. */
export const providerName = (provider: string) => PROVIDERS[provider] ?? provider;

export type Catalog = { gpt: string[]; claude: string[]; default_gpt?: string; default_claude?: string; available?: { provider: string; id: string; name?: string | null }[] };
const WIRE = { gpt: 'openai-codex', claude: 'claude-code-cli' } as const;
/** Pi's display name for a model, else its id. */
export function modelName(catalog: Catalog | null | undefined, family: 'gpt' | 'claude', id: string): string {
  const named = catalog?.available?.find((m) => m.provider === WIRE[family] && m.id === id)?.name;
  return named && named.trim() ? named : id;
}

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** A moment as the person's locale writes it, with the month in words. */
export const when = (ms: number) => WHEN.format(new Date(ms));

/** Times of day in half hours, labelled in the person's locale, valued "HH:MM" as the engine takes them. */
export const HALF_HOURS: Option[] = Array.from({ length: 48 }, (_, i) => {
  const hh = String(Math.floor(i / 2)).padStart(2, '0'); const mm = i % 2 ? '30' : '00';
  return { value: `${hh}:${mm}`, label: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(Date.UTC(2000, 0, 1, Number(hh), Number(mm))) };
});
