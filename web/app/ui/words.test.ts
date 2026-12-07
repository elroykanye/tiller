// Counts read as English (Manager run 4 item 6: Settings said "1 models"): one thing is singular, every other count plural.
import { describe, expect, it } from 'vitest';
import { counted } from './words';

describe('counted', () => {
  it('says one thing in the singular and every other count in the plural', () => {
    expect(counted(1, 'model')).toBe('1 model');
    expect(counted(0, 'model')).toBe('0 models');
    expect(counted(2, 'model')).toBe('2 models');
    expect(counted(1, 'reply', 'replies')).toBe('1 reply');
    expect(counted(3, 'reply', 'replies')).toBe('3 replies');
  });
});
