import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approver } from '../crates/providers/assets/mcp-approval.mjs';

const asked = async dir => {
  for (let i = 0; i < 200; i++) {
    const text = await readFile(join(dir, 'request.json'), 'utf8').catch(() => undefined);
    if (text) return JSON.parse(text);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('no request');
};

test('revoking trust stops a waiting call, an approved one that has not left, and later ones; other servers go on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tiller-approval-'));
  const approve = approver(dir, new Set(['project-server']));
  const ours = {server:'project-server', action:'send'}, other = {server:'saved', action:'send'};
  try {
    let call = approve('mcp__a', {}, ours);
    let request = await asked(dir);
    await writeFile(join(dir, 'decision.json'), JSON.stringify({nonce:request.nonce, allow:true}));
    assert.deepEqual(await call, {nonce:request.nonce});

    call = approve('mcp__a', {}, ours);
    await asked(dir);
    await writeFile(join(dir, 'revoked'), '');
    assert.match((await call).reason, /no longer trusted/);
    assert.ok(!existsSync(join(dir, 'request.json')), 'nothing is left waiting in Needs you');

    await rm(join(dir, 'revoked'));
    call = approve('mcp__a', {}, ours);
    request = await asked(dir);
    await Promise.all([writeFile(join(dir, 'revoked'), ''), writeFile(join(dir, 'decision.json'), JSON.stringify({nonce:request.nonce, allow:true}))]);
    assert.match((await call).reason, /no longer trusted/);
    assert.match((await approve('mcp__a', {}, ours)).reason, /no longer trusted/);

    call = approve('mcp__b', {}, other);
    request = await asked(dir);
    await writeFile(join(dir, 'decision.json'), JSON.stringify({nonce:request.nonce, allow:true}));
    assert.deepEqual(await call, {nonce:request.nonce});
  } finally { await rm(dir, {recursive:true, force:true}); }
});
