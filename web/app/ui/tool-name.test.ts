import { expect, it } from 'vitest';
import { toolName } from './steps';

it('names a connector tool by its server and action, not by Pi’s internal name', () => {
  expect(toolName('mcp__everything__get_env')).toBe('everything · get_env');
  expect(toolName('mcp__my_server__a__b')).toBe('my_server · a__b');
  expect(toolName('script_run')).toBe('Run script');
  expect(toolName('bash')).toBe('Run');
  expect(toolName('jira_search')).toBe('Jira_search');
});
