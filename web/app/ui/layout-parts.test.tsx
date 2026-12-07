// The layout primitives (Manager, 7 Dec): every screen builds rows, headers, toolbars, empty states and section lists from
// these, with the prototype's measurements as theme tokens, instead of ad-hoc flex.
import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { render, screen, within } from './test-render';
import { EmptyState, FormRow, PanelHeader, SectionList, Toolbar } from './layout-parts';
import { theme } from './theme';

describe('the theme tokens', () => {
  it('keeps one control height, one radius per size and a 4px spacing scale, from the prototype', () => {
    expect(theme.other).toMatchObject({ controlHeight: 28, controlHeightLarge: 32, formControlWidth: 240 });
    expect(Object.values(theme.spacing ?? {}).every((v) => parseFloat(String(v)) % 2 === 0)).toBe(true);
    expect(theme.radius).toMatchObject({ xs: '6px', sm: '7px', md: '8px', lg: '12px', xl: '14px' });
  });
});

describe('FormRow', () => {
  it('puts the label and its hint in the label column and the control in the fixed control column', () => {
    render(<FormRow label="Theme" hint="Light or dark" htmlFor="t"><input id="t" /></FormRow>);
    const row = screen.getByRole('group', { name: 'Theme' });
    expect(within(row).getByLabelText('Theme')).toHaveAttribute('id', 't');
    expect(row).toHaveTextContent('Light or dark');
    expect(row.querySelector('[data-form-control]')).not.toBeNull();
  });
});

describe('PanelHeader', () => {
  it('names the panel once, with an optional quiet detail', () => {
    render(<PanelHeader title="Changes" detail="3 files" />);
    expect(screen.getAllByRole('heading', { name: 'Changes' })).toHaveLength(1);
    expect(screen.getByText('3 files')).toBeInTheDocument();
  });
});

describe('Toolbar', () => {
  it('is a labelled toolbar', () => {
    render(<Toolbar label="Files"><button>New file</button></Toolbar>);
    expect(within(screen.getByRole('toolbar', { name: 'Files' })).getByRole('button', { name: 'New file' })).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('says what is missing and why', () => {
    render(<EmptyState title="Not started yet" reason="This task is in the backlog." />);
    expect(screen.getByRole('heading', { name: 'Not started yet' })).toBeInTheDocument();
    expect(screen.getByText('This task is in the backlog.')).toBeInTheDocument();
  });
});

describe('SectionList', () => {
  it('lists sections under group headings and marks the chosen one', () => {
    render(<SectionList label="Settings" value="Models" onChange={() => {}} groups={[{ title: 'Pi', items: ['Models', 'Permissions'] }, { title: 'Tiller', items: ['Appearance'] }]} />);
    const list = screen.getByRole('tablist', { name: 'Settings' });
    expect(within(list).getByText('Pi')).toBeInTheDocument();
    expect(within(list).getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
    expect(within(list).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Models', 'Permissions', 'Appearance']);
  });

  it('moves the choice and the focus with the arrow keys, across groups and round the ends', async () => {
    function Harness() {
      const [v, setV] = useState('Permissions');
      return <SectionList label="Settings" value={v} onChange={setV} groups={[{ title: 'Pi', items: ['Models', 'Permissions'] }, { title: 'Tiller', items: ['Appearance'] }]} />;
    }
    const user = userEvent.setup();
    render(<Harness />);
    screen.getByRole('tab', { name: 'Permissions' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Models' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true');
  });
});
