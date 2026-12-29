import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sdk = resolve(repo, 'crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const adapter = resolve(repo, 'crates/providers/assets/pi-runtime.mjs');

test('project runtime settings override Tiller defaults; untrusted projects do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-runtime-precedence-'));
  try {
    const project = join(root, 'project'), agent = join(root, 'agent');
    mkdirSync(join(project, '.pi'), { recursive: true }); mkdirSync(agent);
    writeFileSync(join(agent, 'settings.json'), JSON.stringify({ retry: { maxRetries: 1, baseDelayMs: 100 }, cacheWarming: 'off' }));
    writeFileSync(join(project, '.pi', 'settings.json'), JSON.stringify({ defaultTools: ['-bash'], cacheWarming: 'off', retry: { maxRetries: 5 }, compaction: { reserveTokens: 3000, modelOverrides: { 'test/model': { keepRecentTokens: 7000 } } } }));
    const script = `
      import { SettingsManager } from ${JSON.stringify(`file://${sdk}`)};
      const settings = SettingsManager.create(${JSON.stringify(project)}, ${JSON.stringify(agent)});
      const rows = globalThis[Symbol.for('tiller.pi.runtime.setting-rows')];
      const values = () => ({ retry: settings.getRetrySettings(), compaction: settings.getCompactionSettings({provider:'test', id:'model'}), rows: rows(settings,{provider:'test',id:'model'}), warming: settings.getCacheWarmingMode(), tools: settings.getSettings().defaultTools });
      const trusted = values();
      settings.setProjectTrusted(false); const untrusted = values();
      settings.setProjectTrusted(true); await settings.reload(); const reloaded = values();
      console.log(JSON.stringify({ trusted, untrusted, reloaded }));
    `;
    const result = spawnSync(process.execPath, ['--import', adapter, '--input-type=module', '-e', script], {
      encoding: 'utf8', env: { ...process.env, WORKBENCH_PI_SDK: sdk, TILLER_PI_OVERRIDES: JSON.stringify({ retry: { maxRetries: 2, baseDelayMs: 200 }, compaction: { reserveTokens: 4000, modelOverrides: { 'test/model': { keepRecentTokens: 8000 } } }, cacheWarming: 'streaming' }) },
    });
    assert.equal(result.status, 0, result.stderr);
    const { trusted, untrusted, reloaded } = JSON.parse(result.stdout);
    for (const value of [trusted, reloaded]) {
      assert.equal(value.retry.maxRetries, 5);
      assert.equal(value.retry.baseDelayMs, 200);
      assert.equal(value.compaction.reserveTokens, 3000);
      assert.equal(value.compaction.keepRecentTokens, 7000);
      assert.equal(value.rows['retry.maxRetries'].source, 'project');
      assert.equal(value.rows['compaction.keepRecentTokens'].source, 'project');
      assert.equal(value.warming, 'streaming');
      assert.deepEqual(value.tools, ['-bash']);
    }
    assert.equal(untrusted.retry.maxRetries, 2);
    assert.equal(untrusted.compaction.reserveTokens, 4000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
