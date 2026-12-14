// The Claude bridge runs `claude -p` for every Claude turn (crates/desktop/pi/claude-code-pi). Without
// `--setting-sources ""` the CLI loads the person's own ~/.claude settings: their SessionStart hooks ran and their
// output reached the PA's reply (sweep P4: the PA talked about a "PR review inbox hook"). Read in the source text, since
// the bridge needs Pi's packages to import.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, '../../crates/desktop/pi/claude-code-pi/src/index.ts'), 'utf8');
const argsBody = source.slice(source.indexOf('export function buildClaudeArgs'), source.indexOf('function emptyUsage'));

describe('claude -p arguments', () => {
  it('load no user, project or local settings, so personal hooks and instructions stay out of Tiller turns', () => {
    expect(argsBody).toMatch(/"--setting-sources",\s*\n?\s*"",/);
  });
  it('the printed copy-paste check command uses the same isolation', () => {
    const check = source.match(/Strict transport check: .*$/m)?.[0] ?? '';
    expect(check).toContain('--setting-sources ""');
  });
});
