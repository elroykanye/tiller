// What ships to everyone carries no one's project or name (audit 4a4824d #1): "A fresh profile has neutral starters."
// The sample data and the engine's starters are read as text; the `.elivo-secrets` exclusion is protective and stays.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8').replace(/\.elivo-secrets/g, '');
const shipped = {
  'sample.ts': read('sample.ts'),
  'sample-chat.ts': read('sample-chat.ts'),
  'teams-mock.ts': read('teams-mock.ts'),
  'templates.rs': read('..', '..', '..', 'crates', 'teams', 'src', 'templates.rs').split('#[cfg(test)]')[0],
};

describe('neutral defaults and samples', () => {
  it.each(Object.entries(shipped))('%s names no internal project or person', (_file, text) => {
    expect(text).not.toMatch(/elivo|\bIvo\b|elroy/i);
  });
});
