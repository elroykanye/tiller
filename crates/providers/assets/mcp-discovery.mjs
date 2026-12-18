import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readKeyBundle, resolveKeyRefs, resolvePiValues, resolveVariables, secretVariables } from './mcp-secrets.mjs';
import { preparationReason } from './mcp-left-out.mjs';

const configValues = async sdk => (await import(new URL('core/resolve-config-value.js', sdk))).resolveConfigValueOrThrow;

// Tiller's own key for binding an adoption to one exact setup. Only the engine creates it, when a server is adopted.
export async function adoptionKey(root) {
  const text = (await readFile(join(root, 'pi-adoption.key'), 'utf8')).trim();
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error('The Pi connector key is unreadable.');
  return Buffer.from(text, 'hex');
}

const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  : JSON.stringify(value);

// Everything Pi would act on is covered, including fields this version does not know. Only the fields Tiller sets
// itself are left out. A keyed digest, because a plain one would let a short credential be guessed from the catalog.
export function bindPiServer(entry, key) {
  const {enabled: _enabled, exposure: _exposure, toolExposure: _tools, ...config} = entry.config ?? {};
  return createHmac('sha256', key).update(canonical({name:entry.name, scope:entry.scope, config})).digest('hex');
}

// Resolve only the exact setup that the user adopted. Any change in Pi needs a fresh adoption.
export function resolvePiReference(reference, loaded, {project, trusted, key}) {
  if (reference.scope === 'project' && (reference.project !== project || !trusted))
    throw new Error('Pi connector is not authorized for this project.');
  const entry = loaded.servers.find(item => item.name === reference.piName);
  if (!entry || entry.scope !== reference.scope || entry.config?.enabled === false)
    throw new Error('The adopted Pi connector is unavailable.');
  const expected = Buffer.from(String(reference.binding ?? ''), 'hex'), actual = Buffer.from(bindPiServer(entry, key), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error('The adopted Pi connector has changed.');
  return {...entry.config, ...(entry.config.url ? {piAccount:true} : {}), exposure:reference.exposure, toolExposure:reference.toolExposure};
}

// Pi config may contain raw headers, env, URLs and argv. Only a narrow display
// projection crosses the API boundary; the original config stays in memory.
export function displayPiServer(entry) {
  const config = entry.config ?? {};
  if (typeof entry.name !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(entry.name)) return null;
  // Expressions are not resolved here: listing servers must not run the commands a config names.
  const {secrets} = resolvePiValues(config, value => value);
  if (secrets.some(({value}) => entry.name.includes(value))) return null;
  const result = {name:entry.name, transport:config.url ? 'http' : 'stdio', scope:entry.scope, enabled:config.enabled !== false};
  const shown = text => !secrets.some(({value}) => text.includes(value));
  if (config.url) {
    try {
      const url = new URL(config.url);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && shown(url.host)) result.host = url.host;
    } catch { /* Never return the unparsed input. */ }
  } else if (typeof config.command === 'string') {
    const name = basename(config.command);
    if (/^[A-Za-z0-9._-]{1,80}$/.test(name) && shown(name)) result.executable = name;
  }
  return result;
}

const take = name => { const value = process.env[name]; delete process.env[name]; return value; };

// Turns saved servers into ones Pi can start, in memory. A server that cannot be prepared is left out on its own, so
// it does not take the others, or the turn, down with it. `secrets` is live: later credentials are added to it.
export async function prepareServers({sdk, root, servers, project, useAccount, sandboxStdio}) {
  const cwd = take('TILLER_PI_PROJECT_ROOT'), trusted = take('TILLER_PI_PROJECT_TRUST') === 'allow';
  const socket = take('TILLER_MCP_KEY_SOCKET'), nonce = take('TILLER_MCP_KEY_NONCE');
  const needsKey = ({config}) => Object.keys(config.headerKeyRefs ?? {}).length || Object.keys(config.envKeyRefs ?? {}).length
    || secretVariables(config).length;
  // Only the running app hands over saved keys. A terminal session gets no handoff at all, so the servers that need one
  // are left out by name there. A handoff that was promised and fails still stops the start.
  const handoff = socket !== undefined || nonce !== undefined;
  const keyless = handoff ? [] : servers.filter(needsKey).map(({name}) => name);
  const keys = handoff && servers.some(needsKey) ? await readKeyBundle(socket, nonce) : {};
  // A variable of one server is handed over as "server/NAME"; a reader sees only NAME in its place.
  const secrets = Object.entries(keys).map(([name, value]) => ({name:name.slice(name.indexOf('/') + 1), value}));
  let pi;
  const openPi = async () => {
    if (!cwd) throw new Error('The Pi connector project is unavailable.');
    const [{getAgentDir}, {loadMcpConfig}, resolveValue, key] = await Promise.all([
      import(new URL('config.js', sdk)), import(new URL('extensions/mcp/config.js', sdk)), configValues(sdk), adoptionKey(root),
    ]);
    return {loaded:loadMcpConfig({agentDir:getAgentDir(), cwd, projectTrusted:trusted}), resolveValue, key};
  };
  const ready = [], unavailable = [], reasons = new Map(), files = new Map();
  for (const server of servers) {
    if (keyless.includes(server.name)) { unavailable.push(server.name); reasons.set(server.name, 'key'); continue; }
    try {
      let config = server.config;
      if (config.type === 'pi') {
        pi ??= openPi();
        const {loaded, resolveValue, key} = await pi;
        const resolved = resolvePiValues(resolvePiReference(config, loaded, {project, trusted, key}), (value) => resolveValue(value, 'Pi connector'));
        secrets.push(...resolved.secrets);
        config = resolved.config;
      }
      config = resolveVariables(server.name, await resolveKeyRefs(config, async name => keys[name]), keys);
      useAccount(server.name, config);
      ready.push({...server, config:sandboxStdio(server.name, config, root, config.mounts)});
    } catch (error) {
      unavailable.push(server.name); reasons.set(server.name, preparationReason(error));
      // Which argument, and whether it is missing or refused: never the argument itself, which can hold a credential.
      if (Number.isInteger(error?.argument) && ['missing', 'refused'].includes(error?.fileProblem)) files.set(server.name, {problem:error.fileProblem, argument:error.argument});
    }
  }
  for (const name of Object.keys(keys)) delete keys[name];
  return {servers:ready, secrets, unavailable, keyless, reasons, files};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sdk = pathToFileURL(process.env.WORKBENCH_PI_SDK);
    const [{getAgentDir}, {loadMcpConfig}] = await Promise.all([
      import(new URL('config.js', sdk)), import(new URL('extensions/mcp/config.js', sdk)),
    ]);
    const loaded = loadMcpConfig({agentDir:getAgentDir(), cwd:process.cwd(),
      projectTrusted:process.env.TILLER_PI_PROJECT_TRUST === 'allow'});
    // Never forward Pi's raw errors: they can contain paths or configuration values.
    const key = await adoptionKey(process.env.TILLER_MCP_HOME).catch(() => undefined);
    // `binding` and `run` are for the engine alone, which checks them and never passes them on.
    const servers = loaded.servers.slice(0,64).flatMap(entry => {
      const shown = displayPiServer(entry);
      return shown ? [{...shown, ...(key ? {binding:bindPiServer(entry, key)} : {}),
        ...(entry.config.url ? {} : {run:{command:entry.config.command, args:entry.config.args ?? []}})}] : [];
    });
    process.stdout.write(JSON.stringify({servers, invalid:loaded.errors.length > 0}));
  } catch {
    process.stdout.write(JSON.stringify({error:'Could not read Pi connector configuration.'}));
    process.exitCode = 1;
  }
}
