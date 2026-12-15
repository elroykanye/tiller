import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configSecretValues } from './mcp-secrets.mjs';

// Resolve only the exact source that the user adopted. A changed scope or
// transport requires a fresh adoption rather than silently changing authority.
export function resolvePiReference(reference, loaded, project, trusted) {
  if (reference.project !== project || (reference.scope === 'project' && !trusted))
    throw new Error('Pi connector is not authorized for this project.');
  const entry = loaded.servers.find(item => item.name === reference.piName);
  if (!entry || entry.scope !== reference.scope || entry.config?.enabled === false)
    throw new Error('The adopted Pi connector is unavailable.');
  const kind = entry.config?.url ? 'http' : 'stdio';
  if (kind !== reference.kind) throw new Error('The adopted Pi connector has changed transport.');
  return {...entry.config, ...(kind === 'http' ? {piAccount:true} : {}),
    exposure:reference.exposure, toolExposure:reference.toolExposure};
}

// Pi config may contain raw headers, env, URLs and argv. Only a narrow display
// projection crosses the API boundary; the original config stays in memory.
export function displayPiServer(entry, adopted) {
  const config = entry.config ?? {};
  if (typeof entry.name !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(entry.name)) return null;
  const secretValues = configSecretValues(config);
  if (secretValues.some(value => typeof value === 'string' && value && entry.name.includes(value))) return null;
  const result = {name:entry.name, transport:config.url ? 'http' : 'stdio',
    scope:entry.scope, enabled:config.enabled !== false, adopted:!!adopted};
  if (config.url) {
    try {
      const url = new URL(config.url);
      if (url.protocol === 'http:' || url.protocol === 'https:') result.host = url.host;
    } catch { /* Never return the unparsed input. */ }
  } else if (typeof config.command === 'string') {
    const name = basename(config.command);
    if (/^[A-Za-z0-9._-]{1,80}$/.test(name)) result.executable = name;
  }
  return result;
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
    const servers = loaded.servers.slice(0,64).map(entry => displayPiServer(entry, false)).filter(Boolean);
    process.stdout.write(JSON.stringify({servers, invalid:loaded.errors.length > 0}));
  } catch {
    process.stdout.write(JSON.stringify({error:'Could not read Pi connector configuration.'}));
    process.exitCode = 1;
  }
}
