// Gaming mode and Updates (TILLER-SPEC-0.1.0 section 8, row 8). Gaming mode throttles heavy local work so the PC stays
// smooth; Updates says when a new Tiller exists and installs it on a click. The engine has neither a throttle nor an update
// check yet, so both controls are shown disabled with the reason; Diagnostics, above Updates, names the running version.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from './test-render';
import { GamingMode, Updates } from './gaming-updates';

afterEach(() => vi.unstubAllGlobals());

describe('gaming mode', () => {
  it('shows the switch disabled with the reason until the engine can throttle heavy work', () => {
    render(<GamingMode />);
    const toggle = screen.getByRole('switch', { name: 'Gaming mode' });
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/comes after 0\.1\.0/);
    expect(toggle).not.toHaveAccessibleDescription(/yet/);
  });
});

describe('updates', () => {
  it('shows the update check disabled with the reason until the engine can check for a new version', () => {
    render(<Updates />);
    const check = screen.getByRole('button', { name: 'Check for updates' });
    expect(check).toBeDisabled();
    expect(check).toHaveAccessibleDescription(/comes after 0\.1\.0/);
    expect(check).not.toHaveAccessibleDescription(/yet/);
  });
});
