// Gaming mode and Updates (TILLER-SPEC-0.1.0 section 8, row 8). Gaming mode throttles heavy local work so the PC stays
// smooth; Updates says when a new Tiller exists and installs it on a click. The engine has neither a throttle nor an update
// check yet, so both controls are shown disabled with the reason; Diagnostics, above Updates, names the running version.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from './test-render';
import { GamingMode, Updates } from './gaming-updates';

afterEach(() => vi.unstubAllGlobals());

describe('gaming mode', () => {
  it('says plainly that gaming mode is not in this version, with no switch that can never switch (sweep S8)', () => {
    render(<GamingMode />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const row = screen.getByRole('group', { name: 'Gaming mode' });
    expect(row).toHaveTextContent('Not in this version');
    expect(row).toHaveTextContent(/comes in a later version/);
  });
});
describe('updates', () => {
  it('shows the update check disabled with the reason until the engine can check for a new version', () => {
    render(<Updates />);
    const check = screen.getByRole('button', { name: 'Check for updates' });
    expect(check).toBeDisabled();
    expect(check).toHaveAccessibleDescription(/comes in a later version/);
    expect(check).not.toHaveAccessibleDescription(/yet/);
  });
});
