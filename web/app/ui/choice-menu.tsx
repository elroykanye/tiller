'use client';
// One themed choice list for the header and the composers (sweep M1, D6, P3): a button that names the choice in force and
// opens a Mantine menu, in place of a native select whose list GTK draws white and blue in its own font. Each option is a
// menu item; the one in force carries a check and aria-current. Long names stay readable: the button's hint (data-tip) holds the
// whole name when its chip cuts it short.
import { Button, Menu } from '@mantine/core';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

export type Choice<T extends string> = { value: T; label: string };
export type ChoiceGroup<T extends string> = { label?: string; options: Choice<T>[] };

/** A list longer than this is searched rather than scrolled, and shows at most SHOWN options at a time. */
const LONG = 25;
const SHOWN = 60;

export function ChoiceMenu<T extends string>({ label, value, groups, onChange, disabled, chip, className, leftSection, shown, brief, find, more }: {
  /** The accessible name of the choice, e.g. "Workspace" or "Model". */
  label: string;
  value: T;
  groups: ChoiceGroup<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Drawn as a composer chip (it shrinks to its row and cuts a long name short). */
  chip?: boolean;
  className?: string;
  leftSection?: ReactNode;
  /** The words on the closed button when they differ from the option's label. */
  shown?: string;
  /** Fewer words for the button itself; `shown` stays its accessible name and hint. */
  brief?: string;
  /** The name of the search field a long list opens with, e.g. "Find a model"; words match the group and the option. */
  find?: string;
  /** A last item that leads elsewhere instead of choosing, e.g. where more choices are added. */
  more?: { label: string; onClick: () => void };
}) {
  const [search, setSearch] = useState('');
  const current = groups.flatMap((g) => g.options).find((o) => o.value === value);
  const text = shown ?? current?.label ?? '';
  // A pick on a composer's chip hands the cursor to its message box. Back on the chip, the next words typed would
  // reopen the menu at a space and choose another model at Enter (walk of 16 Dec). Leaving without a pick returns to it.
  const button = useRef<HTMLButtonElement>(null);
  const [picked, setPicked] = useState(false);
  const pick = (next: T) => {
    const box = chip ? button.current?.closest('.c-cbox')?.querySelector('textarea') : null;
    if (box) { setPicked(true); setTimeout(() => box.focus()); }
    if (next !== value) onChange(next);
  };
  const count = groups.reduce((n, g) => n + g.options.length, 0);
  const long = !!find && count > LONG;
  const words = long ? search.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const matching = groups.map((g) => ({ ...g, options: g.options.filter((o) => words.every((w) => `${g.label ?? ''} ${o.value} ${o.label}`.toLowerCase().includes(w))) }));
  let room = long ? SHOWN : count;
  const visible = matching.map((g) => { const options = g.options.slice(0, room); room -= options.length; return { ...g, options }; }).filter((g) => g.options.length);
  const hidden = matching.reduce((n, g) => n + g.options.length, 0) - visible.reduce((n, g) => n + g.options.length, 0);
  return (
    <Menu position="bottom-start" shadow="md" disabled={disabled} returnFocus={!picked} onOpen={() => { setPicked(false); setSearch(''); }}>
      <Menu.Target>
        <Button ref={button} variant={chip ? 'default' : 'subtle'} color="gray" size="compact-sm" disabled={disabled} data-tip={text}
          className={`c-choice${chip ? ' c-choice-chip' : ''}${className ? ` ${className}` : ''}`} aria-label={`${label}: ${text}`}
          leftSection={leftSection} rightSection={<ChevronDown size={14} aria-hidden="true" />}>
          <span className="c-choice-text">{brief ?? text}</span>
        </Button>
      </Menu.Target>
      <Menu.Dropdown aria-label={label} className={long ? 'c-choice-long' : undefined}>
        {long && <Menu.Search aria-label={find} placeholder={find} value={search} className="c-choice-find" onChange={(e) => setSearch(e.currentTarget.value)}
          onKeyDown={(e) => {
            // Arrow keys move Mantine's highlight and Enter takes it; with none highlighted, Enter takes the first match.
            const menu = e.currentTarget.closest('[role="menu"]');
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || !menu || menu.querySelector('[data-menu-active]')) return;
            e.preventDefault();
            menu.querySelector<HTMLElement>('[role="group"] [role="menuitem"]')?.click();
          }} />}
        {long && !visible.length && <p className="c-meta c-choice-note">Nothing matches “{search.trim()}”.</p>}
        {visible.map((g, n) => (
          <div key={g.label ?? n} role="group" aria-label={g.label}>
            {n > 0 && <Menu.Divider />}
            {g.label && <Menu.Label>{g.label}</Menu.Label>}
            {g.options.map((o) => (
              <Menu.Item key={o.value} aria-current={o.value === value ? 'true' : undefined} onClick={() => pick(o.value)}
                leftSection={<Check size={14} aria-hidden="true" style={{ visibility: o.value === value ? 'visible' : 'hidden' }} />}>
                {o.label}
              </Menu.Item>
            ))}
          </div>
        ))}
        {hidden > 0 && <p className="c-meta c-choice-note">{hidden} more. Type to narrow the list.</p>}
        {more && <><Menu.Divider /><Menu.Item leftSection={<Plus size={14} aria-hidden="true" />} onClick={more.onClick}>{more.label}</Menu.Item></>}
      </Menu.Dropdown>
    </Menu>
  );
}
