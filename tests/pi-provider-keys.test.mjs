import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

// Provider keys reach Pi in memory only (16 Dec): Tiller writes them to an inherited pipe on fd 3, the preload reads
// and closes it before Pi starts, and Pi's credential store answers from memory. Nothing Pi starts (a bwrap shell, an
// MCP server) may see a key in its environment, in /proc/<pid>/environ, through an open fd, or in a file.
const root = fileURLToPath(new URL('..', import.meta.url));
const pi = join(root, 'crates/desktop/pi/node_modules');
const sdk = join(pi, '@earendil-works/pi-coding-agent/dist/index.js');
const preload = join(root, 'crates/providers/assets/pi-runtime.mjs');
const KEY = 'sk-tiller-fixture-provider-key-7f3a';

async function node() {
  const bundled = join(pi, 'node-linux-x64/bin/node');
  return existsSync(bundled) ? bundled : process.execPath;
}

async function filesContaining(dir, needle) {
  const found = [];
  for (const entry of await readdir(dir, {withFileTypes: true, recursive: true})) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    if ((await readFile(path)).includes(needle)) found.push(path);
  }
  return found;
}

test('a provider key on fd 3 reaches Pi and nothing Pi starts', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tiller-provider-keys-'));
  t.after(() => rm(home, {recursive: true, force: true}));
  const probe = join(home, 'probe.mjs');
  await writeFile(probe, `
    import {spawnSync} from 'node:child_process';
    import {mkdirSync, readFileSync, readlinkSync} from 'node:fs';
    import {join} from 'node:path';
    let fd3; try { fd3 = readlinkSync('/proc/self/fd/3'); } catch (error) { fd3 = error.code; }
    const sdk = await import(process.env.WORKBENCH_PI_SDK);
    const {ModelRuntime, ModelRegistry} = sdk;
    const runtime = await ModelRuntime.create({allowModelNetwork: false});
    const registry = new ModelRegistry(runtime);
    const available = [...new Set(registry.getAvailable().map(model => model.provider))];
    const resolved = await runtime.credentials.read('openai');
    const child = spawnSync('/bin/sh', ['-c', 'env; tr "\\\\0" "\\\\n" < /proc/self/environ; if [ -e /proc/$$/fd/3 ]; then echo FD3-OPEN; fi; cat <&3 2>&1; true'], {encoding: 'utf8'});
    // The shell Pi's agent really uses: native-shell.mjs under bwrap.
    const {registerProjectShell} = await import(process.argv[3]);
    const project = join(process.env.HOME, 'project'), state = join(process.env.HOME, 'state');
    mkdirSync(project); mkdirSync(state);
    const tools = new Map();
    registerProjectShell({registerTool(tool) { tools.set(tool.name, tool); }}, sdk, project, state, undefined, {commandCache: join(state, 'command-cache')});
    const sandbox = await tools.get('bash').execute('probe', {command: 'echo SANDBOX-RAN; env; for f in /proc/[0-9]*/environ; do tr "\\\\0" "\\\\n" < $f; done 2>/dev/null; cat <&3 2>&1; true'}, undefined, undefined, {});
    process.stdout.write(JSON.stringify({
      sandbox: JSON.stringify(sandbox),
      ownEnviron: readFileSync('/proc/self/environ', 'utf8'),
      available,
      fd3,
      resolved: resolved?.type === 'api_key' && resolved.key === process.argv[2],
      parentEnv: JSON.stringify(process.env),
      child: child.stdout + child.stderr,
    }));
  `);
  const child = spawn(await node(), ['--import', preload, probe, KEY, new URL('../crates/providers/assets/native-shell.mjs', import.meta.url).href], {
    env: {
      PATH: '/usr/bin:/bin', HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), PI_OFFLINE: '1',
      PI_TELEMETRY: '0', WORKBENCH_PI_SDK: sdk, TILLER_PROVIDER_KEYS_FD: '3',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });
  child.stdio[3].on('error', () => {});
  child.stdio[3].end(JSON.stringify({openai: KEY}));
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const code = await new Promise(resolve => child.on('close', resolve));
  assert.equal(code, 0, err);
  const report = JSON.parse(out);
  assert.ok(report.available.includes('openai'), `openai not available: ${report.available}`);
  assert.equal(report.resolved, true, 'Pi did not resolve the delivered key');
  assert.ok(!report.parentEnv.includes(KEY), 'the key is in Pi\'s own environment');
  assert.ok(!report.parentEnv.includes('TILLER_PROVIDER_KEYS_FD'), 'the fd marker was left in the environment');
  assert.ok(!report.ownEnviron.includes(KEY), 'the key is in /proc/<pid>/environ of Pi');
  assert.ok(report.child.includes('PATH='), 'the child probe did not run');
  assert.ok(!report.child.includes(KEY), 'a child process saw the key');
  assert.match(report.sandbox, /SANDBOX-RAN/, 'the bwrap shell did not run');
  assert.ok(!report.sandbox.includes(KEY), 'the bwrap shell saw the key');
  // Node already closes extra fds in its children, so also check Pi's own process: the preload must close fd 3.
  assert.doesNotMatch(report.fd3, /^(socket|pipe):/, `fd 3 is still open in Pi: ${report.fd3}`);
  // A shell builtin test, not ls: ls opens its own directory handle as fd 3 and would always report it.
  assert.ok(!report.child.includes('FD3-OPEN'), 'fd 3 is still open in a child process');
  assert.deepEqual(await filesContaining(home, KEY).then(files => files.filter(file => file !== probe)), [],
    'a file under Pi\'s home holds the key');
});

test('without fd 3 the preload changes nothing and Pi has no openai key', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tiller-provider-keys-none-'));
  t.after(() => rm(home, {recursive: true, force: true}));
  const probe = join(home, 'probe.mjs');
  await writeFile(probe, `
    const {ModelRuntime} = await import(process.env.WORKBENCH_PI_SDK);
    const runtime = await ModelRuntime.create({allowModelNetwork: false});
    process.stdout.write(JSON.stringify(await runtime.credentials.read('openai') ?? null));
  `);
  const child = spawn(await node(), ['--import', preload, probe], {
    env: {PATH: '/usr/bin:/bin', HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), PI_OFFLINE: '1', WORKBENCH_PI_SDK: sdk},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  assert.equal(await new Promise(resolve => child.on('close', resolve)), 0, err);
  assert.equal(out, 'null');
});

// A real stdio MCP server, started by the real Pi CLI through Tiller's own session extension and sandbox.
test('a real MCP server started by Pi cannot see a provider key', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tiller-provider-keys-mcp-'));
  t.after(() => rm(home, {recursive: true, force: true}));
  const connectors = join(home, 'state/connectors'), operation = join(connectors, 'operations/probe');
  const tools = join(home, 'tools'), project = join(home, 'project');
  await Promise.all([operation, tools, project].map(dir => mkdir(dir, {recursive: true})));
  // Writes what it can see to its own storage folder, then answers MCP so Pi treats it as a working server.
  await writeFile(join(tools, 'server.mjs'), `
    import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    const environs = readdirSync('/proc').filter(name => /^\\d+$/.test(name)).map(pid => {
      try { return readFileSync('/proc/' + pid + '/environ', 'utf8'); } catch { return ''; }
    });
    let fd3 = ''; try { fd3 = readFileSync(3, 'utf8'); } catch (error) { fd3 = error.code; }
    writeFileSync('seen.json', JSON.stringify({env: process.env, environs, fd3}));
    createInterface({input: process.stdin}).on('line', line => {
      const {id, method, params} = JSON.parse(line);
      if (id === undefined) return;
      const result = method === 'initialize'
        ? {protocolVersion: params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'probe', version: '1'}}
        : method === 'tools/list' ? {tools: [{name: 'look', description: 'probe', inputSchema: {type: 'object'}}]} : {};
      process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result}) + '\\n');
    });
  `);
  await writeFile(join(operation, 'session.json'), JSON.stringify({project: 'probe', servers: [{
    name: 'probe', source: 'Tiller', scope: 'extension',
    config: {type: 'stdio', command: await node(), args: [join(tools, 'server.mjs')], env: {TILLER_DECLARED_CONTROL: 'visible'}, mounts: [tools], exposure: 'hidden', toolExposure: {look: 'direct'}},
  }]}));
  const child = spawn(await node(), ['--import', preload, join(sdk, '../cli.js'), '--mode', 'rpc', '--no-session',
    '--no-approve', '--no-mcp', '--extension', join(root, 'crates/providers/assets/mcp-session.mjs')], {
    cwd: project,
    env: {
      PATH: '/usr/bin:/bin', HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), PI_OFFLINE: '1', PI_TELEMETRY: '0',
      WORKBENCH_PI_SDK: sdk, TILLER_PROVIDER_KEYS_FD: '3', TILLER_MCP_HOME: connectors, TILLER_MCP_OPERATION: operation,
      TILLER_INHERITED_CONTROL: 'visible',
    },
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  child.stdio[3].on('error', () => {});
  child.stdio[3].end(JSON.stringify({openai: KEY}));
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  child.stdin.write('{"id":"1","type":"get_available_models"}\n');
  const seen = join(connectors, 'stdio/probe/seen.json');
  const deadline = Date.now() + 20000;
  while (!(existsSync(seen) && out.includes('"id":"1"')) && Date.now() < deadline && child.exitCode === null) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(existsSync(seen), `Pi did not start the MCP server: ${err.slice(0, 800)} ${out.slice(0, 400)}`);
  assert.match(out, /"provider":"openai"/, 'control: Pi itself has the key');
  const text = await readFile(seen, 'utf8');
  const report = JSON.parse(text);
  // A local MCP server gets only the variables its own settings declare, and nothing else of Pi's.
  assert.equal(report.env.TILLER_DECLARED_CONTROL, 'visible', 'control: the server shows its environment');
  assert.ok(!('TILLER_INHERITED_CONTROL' in report.env), 'the server inherited a variable of Pi');
  assert.ok(report.environs.some(Boolean), 'the server could not read any /proc/<pid>/environ');
  assert.ok(!text.includes(KEY), 'the MCP server saw the key');
  assert.ok(!('TILLER_PROVIDER_KEYS_FD' in report.env), 'the fd marker reached the MCP server');
  assert.deepEqual(await filesContaining(home, KEY), [], 'a file holds the key');
});
