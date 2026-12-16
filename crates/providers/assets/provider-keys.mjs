// Provider API keys reach Pi in memory only (16 Dec). Tiller writes them as one JSON object to an inherited pipe on
// fd 3 and names that fd in TILLER_PROVIDER_KEYS_FD. This module is the preload's first import, so it reads and closes
// the fd before any other code runs and before Pi can start a child process: no shell, bwrap sandbox or MCP server
// inherits the fd, and the keys never enter the environment or a file. Pi's credential store then answers from memory.
import {closeSync, readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const keys = new Map();
const marker = process.env.TILLER_PROVIDER_KEYS_FD;
delete process.env.TILLER_PROVIDER_KEYS_FD;
if (marker !== undefined) {
  if (marker !== '3') throw Error('Tiller passes provider keys on fd 3 only.');
  let text;
  try {
    text = readFileSync(3, 'utf8');
  } finally {
    try { closeSync(3); } catch {}
  }
  const parsed = JSON.parse(text || '{}');
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Tiller sent unreadable provider keys.');
  for (const [provider, key] of Object.entries(parsed)) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(provider) || typeof key !== 'string' || !key || key.length > 8192 || /[\0-\x1f\x7f]/.test(key)) {
      throw Error('Tiller sent an invalid provider key.');
    }
    keys.set(provider, key);
  }
}

// Make Pi's credential store answer from the delivered keys. A key Pi was given for this process (--api-key) still
// wins; a delivered key wins over Pi's saved sign-ins, because Tiller's settings own provider keys. Imported for its
// effect by the runtime preload and by the model-catalog query, before Pi's own code loads.
if (keys.size) {
  if (!process.env.WORKBENCH_PI_SDK) throw Error('Tiller sent provider keys without naming the Pi SDK.');
  const sdkUrl = pathToFileURL(process.env.WORKBENCH_PI_SDK);
  const {RuntimeCredentials} = await import(new URL('./core/runtime-credentials.js', sdkUrl).href);
  const read = RuntimeCredentials.prototype.read;
  const list = RuntimeCredentials.prototype.list;
  RuntimeCredentials.prototype.read = async function (providerId, options) {
    options?.signal?.throwIfAborted();
    if (!this.hasRuntimeApiKey(providerId) && keys.has(providerId)) return {type: 'api_key', key: keys.get(providerId)};
    return read.call(this, providerId, options);
  };
  RuntimeCredentials.prototype.list = async function (options) {
    const entries = new Map((await list.call(this, options)).map(entry => [entry.providerId, entry]));
    for (const providerId of keys.keys()) entries.set(providerId, {providerId, type: 'api_key'});
    return [...entries.values()];
  };
}
