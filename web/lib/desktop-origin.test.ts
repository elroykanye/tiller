import { describe, expect, it } from 'vitest';
import { isNativeDesktopLocation } from './desktop-origin';

describe('desktop location', () => {
  it('recognizes the existing custom-scheme desktop', () => {
    expect(isNativeDesktopLocation({ protocol: 'tiller:', host: 'app' }, undefined)).toBe(true);
    expect(isNativeDesktopLocation({ protocol: 'tiller:', host: 'other' }, true)).toBe(false);
  });

  it('requires the native marker and exact reserved origin on Windows', () => {
    expect(isNativeDesktopLocation({ protocol: 'http:', host: 'tiller.localhost' }, true)).toBe(true);
    expect(isNativeDesktopLocation({ protocol: 'http:', host: 'tiller.localhost' }, undefined)).toBe(false);
    expect(isNativeDesktopLocation({ protocol: 'http:', host: 'tiller.localhost.evil' }, true)).toBe(false);
    expect(isNativeDesktopLocation({ protocol: 'http:', host: 'tiller.localhost:8080' }, true)).toBe(false);
    expect(isNativeDesktopLocation({ protocol: 'https:', host: 'tiller.localhost' }, true)).toBe(false);
  });
});
