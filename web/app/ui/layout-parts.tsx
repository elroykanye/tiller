// The layout primitives every screen builds from (Manager, 7 Dec), so one row, header, toolbar, empty state and section
// list looks and measures the same everywhere. Sizes are the prototype's (spec/prototype-geometry.json).
import { Fragment, useId, type ReactNode } from 'react';
import classes from './layout-parts.module.css';

/** A settings or form row: the label (and an optional hint) on the left, the control in a fixed-width column. */
export function FormRow({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className={classes.row} role="group" aria-labelledby={id}>
      <div className={classes.rowLabel}>
        {htmlFor ? <label id={id} htmlFor={htmlFor}>{label}</label> : <span id={id}>{label}</span>}
        {hint && <p className={classes.rowHint}>{hint}</p>}
      </div>
      <div className={classes.rowControl} data-form-control>{children}</div>
    </div>
  );
}

/** A panel's header: its name once, an optional quiet detail, and optional actions on the right. */
export function PanelHeader({ title, detail, children }: { title: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className={classes.header}>
      <h2 className={classes.headerTitle}>{title}</h2>
      {detail && <span className={classes.headerDetail}>{detail}</span>}
      {children}
    </div>
  );
}

/** A row of controls that share one height (the theme's control height). */
export function Toolbar({ label, children }: { label: string; children: ReactNode }) {
  return <div className={classes.toolbar} role="toolbar" aria-label={label}>{children}</div>;
}

/** What is missing and why; never a blank area. */
export function EmptyState({ title, reason, children }: { title: string; reason: ReactNode; children?: ReactNode }) {
  return (
    <div className={classes.empty}>
      <h3 className={classes.emptyTitle}>{title}</h3>
      <p className={classes.emptyReason}>{reason}</p>
      {children}
    </div>
  );
}

/** A list of sections under group headings (the Settings navigation). */
export function SectionList({ label, groups, value, onChange, idFor }: {
  label: string; groups: { title: string; items: string[] }[]; value: string; onChange: (item: string) => void; idFor?: (item: string) => string;
}) {
  return (
    <div className={classes.sections} role="tablist" aria-label={label} aria-orientation="vertical">
      {groups.map((g) => (
        <Fragment key={g.title}>
          <span className={classes.sectionGroup} role="presentation">{g.title}</span>
          {g.items.map((item) => (
            <button key={item} type="button" role="tab" className={classes.section} aria-selected={item === value} id={idFor?.(item)}
              tabIndex={item === value ? 0 : -1} onClick={() => onChange(item)}>{item}</button>
          ))}
        </Fragment>
      ))}
    </div>
  );
}
