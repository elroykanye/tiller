// Small shared pieces of the Calm frame: the Tiller mark, drawn state symbols and key caps.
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

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="c-kbd">{children}</kbd>;
}

