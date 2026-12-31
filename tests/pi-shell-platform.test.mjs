import assert from 'node:assert/strict';
import {test} from 'node:test';
import {realpathSync} from 'node:fs';
import {registerProjectShell} from '../crates/providers/assets/native-shell.mjs';

test('unsupported platforms do not advertise Git or an available shell', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    for (const platform of ['darwin', 'win32']) {
      Object.defineProperty(process, 'platform', {value: platform, configurable: true});
      const root = realpathSync(process.cwd());
      const sdk = {
        createBashToolDefinition(_root, {operations}) {
          return {name: 'bash', execute: async (_id, {command}) => operations.exec(command, root, {})};
        },
      };
      for (const dockerImage of [undefined, 'fixture-image']) {
        const tools = new Map();
        registerProjectShell({registerTool: tool => tools.set(tool.name, tool)}, sdk, root, '/private', undefined,
          {commandCache: '/cache', dockerImage});
        assert.deepEqual([...tools.keys()], ['bash']);
        assert.match(tools.get('bash').description, /commands are unavailable/i);
        assert.match(tools.get('bash').promptSnippet, /unavailable/i);
        await assert.rejects(tools.get('bash').execute('call', {command: 'echo test'}), /command was not run/i);
      }
    }
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
});
