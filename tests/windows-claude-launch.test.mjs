import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

// Drive the bridge extracted from the candidate's own Pi archive, using a
// fake npm CLI. No provider account, shell, or desktop profile is involved.
test('bundled Windows Pi calls the npm entry point without invoking the shim', { timeout: 30000 }, async () => {
  assert.equal(process.platform, 'win32');
  const root = process.env.TILLER_TEST_PI_DIR;
  assert.ok(root, 'TILLER_TEST_PI_DIR must name the extracted Pi archive');
  const tmp = await mkdtemp(join(tmpdir(), 'tiller-claude-windows-'));
  const fixture = join(tmp, 'fixture cli.js');
  const log = join(tmp, 'received.json');
  const marker = join(tmp, 'shim-was-run');
  const shim = join(tmp, 'claude.cmd');
  await writeFile(shim, `@echo SHIM_RAN > "${marker}"\r\nexit /b 1\r\n`);
  await writeFile(fixture, `
const fs = require('node:fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2), input}));
  const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
  out({type:'assistant',message:{content:[{type:'text',text:'Windows fixture reply'}]}});
  out({type:'result',subtype:'success',is_error:false,result:'Windows fixture reply',usage:{input_tokens:1,output_tokens:1}});
});
`);
  const modules = join(root, 'node_modules');
  const node = join(modules, 'node-win-x64', 'bin', 'node.exe');
  const cli = join(modules, '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
  const bridge = join(modules, 'claude-code-pi', 'src', 'index.ts');
  const child = spawn(node, [cli, '--offline', '--mode', 'rpc', '--session-dir', join(tmp, 'sessions'),
    '--no-extensions', '--no-tools', '--extension', bridge, '--provider', 'claude-code-cli', '--model', 'sonnet'], {
    cwd: tmp,
    env: { ...process.env, HOME: tmp, USERPROFILE: tmp, PI_CODING_AGENT_DIR: tmp,
      CLAUDE_CODE_PI_BIN: shim, CLAUDE_CODE_PI_SCRIPT: fixture, TILLER_CLAUDE_PROMPT_ROOT: tmp },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', data => stderr += data);
  const events = [];
  createInterface({ input: child.stdout }).on('line', line => {
    try { events.push(JSON.parse(line)); } catch { /* Ignore non-RPC diagnostics. */ }
  });
  try {
    child.stdin.write(JSON.stringify({type:'prompt', id:'prompt', message:'A literal & and spaces'}) + '\n');
    const deadline = Date.now() + 25000;
    while (!events.some(event => event.type === 'agent_end')) {
      if (child.exitCode !== null) throw new Error(`Pi exited: ${stderr}`);
      if (Date.now() >= deadline) throw new Error(`No response: ${stderr}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const result = events.find(event => event.type === 'agent_end');
    assert.ok(JSON.stringify(result).includes('Windows fixture reply'), JSON.stringify(result));
    const received = JSON.parse(await readFile(log, 'utf8'));
    assert.ok(received.args.includes('--print') || received.args.includes('-p'));
    const promptIndex = received.args.indexOf('--append-system-prompt-file');
    assert.ok(promptIndex >= 0 && received.args[promptIndex + 1].startsWith(tmp));
    assert.ok(received.input.includes('A literal & and spaces'));
    await assert.rejects(readFile(marker), error => error.code === 'ENOENT');
  } finally {
    if (child.exitCode === null) {
      const closed = new Promise(resolve => child.once('close', resolve));
      child.kill();
      await closed;
    }
    await rm(tmp, { recursive: true, force: true });
  }
});
