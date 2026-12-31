import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOKENS } from './theme';

function luminance(hex: string): number {
  const channels = hex.slice(1).match(/../g);
  if (!channels || channels.length !== 3) throw new Error(`Expected an RGB color: ${hex}`);
  const [r, g, b] = channels.map((channel) => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe('soft workspace theme', () => {
  it('keeps small secondary text and filled actions readable on their surfaces', () => {
    const light = TOKENS.light;
    for (const background of [light.ground, light.surface, light.sunk, light.raised]) {
      expect(contrast(light['ink-3'], background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(light['on-teal'], light.teal)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light.ink, light.land)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the dark conversation labels and avatar marks readable', () => {
    const dark = TOKENS.dark;
    expect(contrast(dark['ink-2'], dark.ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['ink-2'], dark.sunk)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.teal, dark.land)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.ink, dark.land)).toBeGreaterThanOrEqual(4.5);
  });

  it('enables decorative motion only when reduced motion is not requested', () => {
    const css = readFileSync(join(__dirname, 'look.css'), 'utf8');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*no-preference\)/);
    expect(css).toMatch(/\.calm\s+:where\(\*,\s*\*::before,\s*\*::after\)\s*\{[^}]*transition:\s*none/);
    expect(css).toMatch(/transition:\s*background-color[^;]*box-shadow/);
  });
});
