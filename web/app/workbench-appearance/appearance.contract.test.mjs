import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(root, name), 'utf8');

test('review board exposes all five requested mock surfaces', () => {
  const source = read('appearance-review.tsx');
  for (const surface of ['DeveloperHome', 'StudentHome', 'ResearcherHome', 'CommandCenter', 'DecisionsQueue']) {
    assert.match(source, new RegExp(`export function ${surface}\\b`));
  }
  assert.match(source, /Synthetic review fixture/);
});

test('workspace definitions are additive and preserve shared conversation identity', () => {
  const source = read('workspace-definitions.ts');
  assert.match(source, /satisfies Record<WorkspaceKind, WorkspaceDefinition>/);
  assert.match(source, /conversationId/);
  assert.match(source, /onWorkspaceChange/);
});

test('appearance styling carries responsive, theme, focus and reduced-motion contracts', () => {
  const source = read('workbench-appearance.module.css');
  for (const contract of ['prefers-color-scheme: light', 'max-width: 720px', 'max-width: 390px', ':focus-visible', 'prefers-reduced-motion: reduce']) {
    assert.ok(source.includes(contract), `missing CSS contract: ${contract}`);
  }
});

test('integration handoff names the existing production mappings and keeps fixtures isolated', () => {
  const source = read('INTEGRATION.md');
  for (const mapping of ['page.tsx', 'SettingsWorkspace', 'FileTree', 'FileEditor', 'InteractiveShell', 'RunActivity', 'PiProjectInventory']) {
    assert.ok(source.includes(mapping), `missing integration mapping: ${mapping}`);
  }
  assert.match(source, /fixtures must not be imported/i);
});
