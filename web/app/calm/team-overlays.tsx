// Menus and confirmations for the team screens, drawn with calm.css's sheet and list (c-scrim, c-sheet, c-palette-*).
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './team-icons';

export interface MenuItem { label: string; sub?: string; disabled?: string; onSelect: () => void }

export function TeamMenu({ label, items, onClose }: { label: string; items: (MenuItem | '-')[]; onClose: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus(); }, []);
  const pick = (it: MenuItem) => { if (it.disabled) return; onClose(); it.onSelect(); };
  const onKey = (e: KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') { all[(i + 1) % all.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { all[(i - 1 + all.length) % all.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };
  return (
    <div className="c-scrim" onClick={onClose}>
      <div className="c-sheet" style={{ width: 300 }} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <ul ref={list} role="menu" aria-label={label} className="c-palette-list" style={{ marginTop: 0 }}>
          {items.map((it, n) => it === '-'
            ? <li key={n} role="separator" className="c-strip-sep" style={{ width: '100%' }} />
            : (
              <li key={n} role="menuitem" tabIndex={-1} aria-disabled={it.disabled ? 'true' : undefined}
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
  actions: { label: string; primary?: boolean; onClick: () => void }[];
}) {
  const id = useId();
  return (
    <div className="c-scrim" onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="c-sheet" role="dialog" aria-modal="true" aria-labelledby={id} onClick={(e) => e.stopPropagation()}>
        <div className="c-sheet-head">
          <h2 className="c-title" id={id}>{title}</h2>
          <button type="button" className="c-ib" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="c-muted">{children}</div>
        <div className="c-sheet-foot">
          <button type="button" className="c-btn" onClick={onClose}>Cancel</button>
          {actions.map((a) => (
            <button key={a.label} type="button" className={`c-btn${a.primary ? ' c-btn-primary' : ''}`}
              onClick={() => { onClose(); a.onClick(); }}>{a.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
