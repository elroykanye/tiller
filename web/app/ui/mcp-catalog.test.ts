import { describe, expect, it } from 'vitest';
import { READY_SERVERS } from './mcp-catalog';

// Package-runner policy (16 Dec): the engine refuses uvx and npx servers without an exact version and a dependency
// date, so every local catalog entry must carry both or its switch would fail.
describe('local catalog servers', () => {
  const local = READY_SERVERS.flatMap((ready) => ready.server.type === 'stdio' ? [{ name: ready.name, ...ready.server }] : []);
  it('has local servers to check', () => expect(local.length).toBeGreaterThan(0));
  it.each(local)('$name pins an exact version and a dependency date', ({ command, args }) => {
    if (command === 'uvx') {
      expect(args[args.indexOf('--exclude-newer') + 1]).toMatch(/^\d{4}-\d{2}-\d{2}/);
      expect(args[args.indexOf('--from') + 1]).toMatch(/^[\w.-]+==\d+(\.\d+)+$/);
    } else {
      expect(command).toBe('npx');
      expect(args.find((arg) => arg.startsWith('--before='))).toMatch(/^--before=\d{4}-\d{2}-\d{2}/);
      expect(args[args.length - 1]).toMatch(/^(@[\w.-]+\/)?[\w.-]+@\d+(\.\d+)+$/);
    }
  });
});
