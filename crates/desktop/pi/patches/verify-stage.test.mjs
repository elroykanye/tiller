import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {verifyStage} from './verify-stage.mjs';

test('rejects a staging directory accessible to other users', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'tiller-stage-acl-'));
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('icacls.exe', [stage, '/grant', '*S-1-1-0:(OI)(CI)F'], {encoding:'utf8'});
      assert.equal(result.status, 0, result.stderr);
    } else {
      chmodSync(stage, 0o755);
    }
    await assert.rejects(verifyStage(stage), process.platform === 'win32'
      ? /private and owned \(ACL check 1[1-9]\)/
      : /private and owned/);
  } finally {
    rmSync(stage, {recursive:true, force:true});
  }
});
