// Menus and confirmations for the team screens, drawn with look.css's sheet and list (c-scrim, c-sheet, c-palette-*).
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './team-icons';
import { Button } from '@mantine/core';

export interface MenuItem { label: string; sub?: string; disabled?: string; /** Destructive: drawn in the danger colour. */ danger?: boolean; onSelect: () => void }

const MENU_WIDTH = 300;

/**
 * A menu as a popover anchored under the button that opened it (prototype), over an undimmed board. A click outside
 * or Escape closes it and gives focus back to that button.
 */
export function TeamMenu({ label, items, onClose, anchor }: { label: string; items: (MenuItem | '-')[]; onClose: () => void; anchor?: HTMLElement | null }) {
  const list = useRef<HTMLUListElement>(null);
  const rect = anchor?.getBoundingClientRect();
  const left = rect ? Math.max(8, Math.min(rect.left, (typeof window === 'undefined' ? 1920 : window.innerWidth) - MENU_WIDTH - 8)) : 8;
  const dismiss = () => { onClose(); anchor?.focus(); };
  useEffect(() => { list.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus(); }, []);
  const pick = (it: MenuItem) => { if (it.disabled) return; onClose(); it.onSelect(); };
  const onKey = (e: KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') { all[(i + 1) % all.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { all[(i - 1 + all.length) % all.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
  };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50 }} onClick={dismiss}>
      <div className="c-sheet" data-anchored style={{ position: 'fixed', top: `${(rect?.bottom ?? 0) + 4}px`, left: `${left}px`, width: MENU_WIDTH }}
        onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <ul ref={list} role="menu" aria-label={label} className="c-palette-list" style={{ marginTop: 0 }}>
          {items.map((it, n) => it === '-'
            ? <li key={n} role="separator" className="c-strip-sep" style={{ width: '100%' }} />
            : (
              <li key={n} role="menuitem" tabIndex={-1} aria-disabled={it.disabled ? 'true' : undefined} data-danger={it.danger ? 'true' : undefined}
                className={`c-palette-item${it.disabled ? ' c-muted' : ''}`}
                onClick={() => pick(it)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(it); } }}>
                <span>{it.label}</span>
                {(it.disabled || it.sub) && <span className="c-meta">{it.disabled || it.sub}</span>}
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}

export function ConfirmSheet({ title, children, actions, onClose }: {
  title: string; children: ReactNode; onClose: () => void;
  actions: { label: string; primary?: boolean; danger?: boolean; disabled?: boolean; closeOnClick?: boolean; onClick: () => void }[];
}) {
  const id = useId();
  return (
    <div className="c-scrim" onClick={(e) => { e.stopPropagation(); onClose(); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="c-sheet" role="dialog" aria-modal="true" aria-labelledby={id} onClick={(e) => e.stopPropagation()}>
        <div className="c-sheet-head">
          <h2 className="c-title" id={id}>{title}</h2>
          <button type="button" className="c-ib" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="c-muted c-sheet-body">{children}</div>
        <div className="c-sheet-foot">
          <Button variant="default" type="button" autoFocus onClick={onClose}>Cancel</Button>
          {actions.map((a) => (
            <Button variant={a.primary ? 'filled' : 'default'} color={a.danger ? 'red' : undefined} key={a.label} type="button" disabled={a.disabled}
              onClick={() => { if (a.closeOnClick !== false) onClose(); a.onClick(); }}>{a.label}</Button>
          ))}
        </div>
      </div>
    </div>
  );
}
