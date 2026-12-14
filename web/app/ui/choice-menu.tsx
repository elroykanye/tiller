'use client';
// One themed choice list for the header and the composers (sweep M1, D6, P3): a button that names the choice in force and
// opens a Mantine menu, in place of a native select whose list GTK draws white and blue in its own font. Each option is a
// menu item; the one in force carries a check and aria-current. Long names stay readable: the button's hint (data-tip) holds the
// whole name when its chip cuts it short.
import { Button, Menu } from '@mantine/core';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

export type Choice<T extends string> = { value: T; label: string };
export type ChoiceGroup<T extends string> = { label?: string; options: Choice<T>[] };

export function ChoiceMenu<T extends string>({ label, value, groups, onChange, disabled, chip, className, leftSection, shown }: {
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
}) {
  const current = groups.flatMap((g) => g.options).find((o) => o.value === value);
  const text = shown ?? current?.label ?? '';
  return (
    <Menu position="bottom-start" shadow="md" disabled={disabled}>
      <Menu.Target>
        <Button variant={chip ? 'default' : 'subtle'} color="gray" size="compact-sm" disabled={disabled} data-tip={text}
          className={`c-choice${chip ? ' c-choice-chip' : ''}${className ? ` ${className}` : ''}`} aria-label={`${label}: ${text}`}
          leftSection={leftSection} rightSection={<ChevronDown size={14} aria-hidden="true" />}>
          <span className="c-choice-text">{text}</span>
        </Button>
      </Menu.Target>
      <Menu.Dropdown aria-label={label}>
        {groups.map((g, n) => (
          <div key={g.label ?? n} role="group" aria-label={g.label}>
            {n > 0 && <Menu.Divider />}
            {g.label && <Menu.Label>{g.label}</Menu.Label>}
            {g.options.map((o) => (
              <Menu.Item key={o.value} aria-current={o.value === value ? 'true' : undefined} onClick={() => { if (o.value !== value) onChange(o.value); }}
                leftSection={<Check size={14} aria-hidden="true" style={{ visibility: o.value === value ? 'visible' : 'hidden' }} />}>
                {o.label}
              </Menu.Item>
            ))}
          </div>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
