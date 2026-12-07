// Small shared pieces of the Calm frame: the Tiller mark, drawn state symbols, key caps and segmented choices.
import { Kbd as MantineKbd, SegmentedControl } from '@mantine/core';
import type { ReactNode } from 'react';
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

/** A segmented choice (Mantine SegmentedControl: a raised pill on a sunk track), e.g. Light / Dark or the sidebar grouping. */
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return <SegmentedControl aria-label={label} size="xs" fullWidth data={options} value={value} onChange={(v) => onChange(v as T)} />;
}
