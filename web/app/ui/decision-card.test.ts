import { describe, expect, it } from 'vitest';
import { recommendedChoice } from './decision-card';

const choices = [{ id: 'a', label: 'Allow' }, { id: 'once', label: 'Allow once' }, { id: 'no', label: 'Deny' }];
describe('the recommended choice', () => {
  it('is the choice the recommendation names, the longest match winning', () => {
    expect(recommendedChoice({ choices, recommendation: 'Deny' })).toBe('no');
    expect(recommendedChoice({ choices, recommendation: 'Allow once. Small, well-known package.' })).toBe('once');
    expect(recommendedChoice({ choices, recommendation: 'allow' })).toBe('a');
  });
  it('is none when the recommendation names no choice or is empty', () => {
    expect(recommendedChoice({ choices, recommendation: 'Ask Pawan first' })).toBeNull();
    expect(recommendedChoice({ choices, recommendation: '' })).toBeNull();
  });
});
