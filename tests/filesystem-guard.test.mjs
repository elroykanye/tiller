import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizePath } from '../crates/providers/assets/guard.ts';

test('project access stays inside its checkout and excludes credentials and Git metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'tiller-guard-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'index.js'), '');
    symlinkSync('/tmp',join(root, 'escape'));
    assert.equal(authorizePath(root, 'src/index.js', 'edit', 'project'), true);
    assert.equal(authorizePath(root, 'src/new.js', 'write', 'project'), true);
    assert.equal(authorizePath(root, 'src/index.js', 'edit', 'review'), false);
    assert.equal(authorizePath(root, '../outside', 'write', 'project'), false);
    assert.equal(authorizePath(root, 'escape/test.js', 'write', 'project'), false);
    assert.equal(authorizePath(root, '.env.local', 'read', 'project'), false);
    assert.equal(authorizePath(root, '.git/config', 'read', 'project'), false);
    assert.equal(authorizePath(root, '~/.ssh/config', 'read', 'project'), false);
  } finally { rmSync(root, {recursive:true,force:true}); }
});
