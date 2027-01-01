import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const writer = new URL('../crates/providers/assets/native-writer.mjs', import.meta.url).href;

test('a namespaced managed writer identifies itself by its host PID', { timeout: 10000 }, async (t) => {
  const probe = spawnSync('/usr/bin/bwrap', ['--unshare-user', '--unshare-pid', '--bind', '/', '/', '--proc', '/proc', '/usr/bin/true']);
  if (probe.status !== 0) { t.skip('Unprivileged PID namespaces are unavailable on this host'); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tiller-review-owner-')));
  const id = randomUUID(), dir = join(root, id);
  await mkdir(dir);
  await writeFile(join(dir, 'session.json'), JSON.stringify({ version: 1, id, cwd: root }));
  const script = `import {installNativeWriter} from ${JSON.stringify(writer)}; class Manager {};
    installNativeWriter(Manager, process.env.SESSION_DIR, 'headless'); console.log('ready'); setInterval(()=>{},1000);`;
  const child = spawn('/usr/bin/bwrap', [
    '--unshare-user', '--unshare-pid', '--die-with-parent', '--bind', '/', '/', '--dev-bind', '/dev', '/dev', '--proc', '/proc',
    '--info-fd', '4', process.execPath, '--input-type=module', '-e', script,
  ], { cwd: root, env: { ...process.env, SESSION_DIR: dir, TILLER_NATIVE_HOST_PID_FD: '5' },
    stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe', 'pipe'] });
  child.stdio[5].on('error', () => {});
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  try {
    let info = '';
    for await (const chunk of child.stdio[4]) info += chunk;
    const init = JSON.parse(info)['child-pid'];
    assert.ok(Number.isInteger(init) && init > 0);
    let pid;
    for (let i = 0; i < 100 && !pid; i++) {
      const children = (await readFile(`/proc/${init}/task/${init}/children`, 'utf8')).trim().split(/\s+/).filter(Boolean);
      if (children.length === 1) {
        const candidate = Number(children[0]);
        try { if (await realpath(`/proc/${candidate}/exe`) === await realpath(process.execPath)) pid = candidate; } catch {}
      }
      if (!pid) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(pid, 'the exact Node child was not observed');
    await new Promise((resolve) => setTimeout(resolve, 100));
    child.stdio[5].end(`${pid}\n`);
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => { throw Error(`writer exited at startup: ${code}: ${stderr}`); }),
    ]);
    const owner = JSON.parse(await readFile(join(dir, 'owner.json'), 'utf8'));
    assert.equal(owner.pid, pid);
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    assert.equal(owner.process_start, stat.split(') ').at(-1).split(' ')[19]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit').catch(() => {}); }
    await rm(root, { recursive: true, force: true });
  }
});

test('an invalid host identity is rejected before a writer is published', { timeout: 10000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tiller-review-owner-invalid-')));
  const id = randomUUID(), dir = join(root, id);
  await mkdir(dir);
  await writeFile(join(dir, 'session.json'), JSON.stringify({ version: 1, id, cwd: root }));
  const script = `import {installNativeWriter} from ${JSON.stringify(writer)}; class Manager {};
    installNativeWriter(Manager, process.env.SESSION_DIR, 'headless');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root, env: { ...process.env, SESSION_DIR: dir, TILLER_NATIVE_HOST_PID_FD: '5' },
    stdio: ['ignore', 'ignore', 'pipe', 'ignore', 'ignore', 'pipe'],
  });
  try {
    child.stdio[5].end('0\n');
    const [code] = await once(child, 'exit');
    assert.notEqual(code, 0);
    await assert.rejects(readFile(join(dir, 'owner.json')), { code: 'ENOENT' });
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit').catch(() => {}); }
    await rm(root, { recursive: true, force: true });
  }
});
