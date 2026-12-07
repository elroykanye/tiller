// Small shared pieces of the Calm frame: the Tiller mark, drawn state symbols, key caps and segmented choices.
import { Kbd as MantineKbd } from '@mantine/core';
import type { KeyboardEvent, ReactNode } from 'react';
import type { TaskState } from './sample';

export function TillerMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v6M12 15v6M3 12h6M15 12h6M5.6 5.6l4.3 4.3M14.1 14.1l4.3 4.3M5.6 18.4l4.3-4.3M14.1 9.9l4.3-4.3" />
    </svg>
  );
}

/** A drawn state symbol (DESIGN.md, Shapes); always paired with its word. */
export function StateSymbol({ state }: { state: TaskState }) {
  return <span className={`c-sym c-sym-${state}`} aria-hidden="true" />;
}

/** A key cap (Mantine Kbd, DESIGN.md mono 11px). */
export function Kbd({ children }: { children: ReactNode }) {
  return <MantineKbd size="xs">{children}</MantineKbd>;
}

/** A segmented choice (prototype .seg: a raised pill on a sunk track), e.g. Light / Dark or the sidebar grouping.
 *  A radio group: arrow keys move the choice, only the checked option is in the tab order. */
export function Segmented<T extends string>({ label, options, value, onChange, disabled, describedBy }: {
  label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void;
  /** Shown but not choosable, with the reason named by describedBy. */
  disabled?: boolean; describedBy?: string;
}) {
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const n = (i + step + options.length) % options.length;
    onChange(options[n].value);
    (e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="c-seg" role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} aria-describedby={describedBy}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" className="c-seg-opt" aria-checked={o.value === value} disabled={disabled}
          tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)} onKeyDown={(e) => move(e, i)}>{o.label}</button>
      ))}
    </div>
  );
}
