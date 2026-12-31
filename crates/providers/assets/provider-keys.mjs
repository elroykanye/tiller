// This preload reads the keys before Pi can start a child process. Unix uses an inherited fd 3; Windows can use an
// exact-length frame on stdin and leave the following RPC input untouched. Only the frame length enters the environment;
// key values stay in the pipe and memory. Pi's credential store then answers from memory.
import {closeSync, readFileSync, readSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const keys = new Map();
const marker = process.env.TILLER_PROVIDER_KEYS_FD;
const stdinMarker = process.env.TILLER_PROVIDER_KEYS_STDIN_BYTES;
delete process.env.TILLER_PROVIDER_KEYS_FD;
delete process.env.TILLER_PROVIDER_KEYS_STDIN_BYTES;
if (marker !== undefined || stdinMarker !== undefined) {
  if (marker !== undefined && stdinMarker !== undefined) throw Error('Tiller sent conflicting provider key transports.');
  let text;
  if (stdinMarker !== undefined) {
    if (!/^[1-9][0-9]{0,4}$/.test(stdinMarker) || Number(stdinMarker) > 60000) {
      throw Error('Tiller sent an invalid provider key frame.');
    }
    const frame = Buffer.alloc(Number(stdinMarker));
    let offset = 0;
    while (offset < frame.length) {
      const count = readSync(0, frame, offset, frame.length - offset, null);
      if (count === 0) throw Error('Tiller sent an incomplete provider key frame.');
      offset += count;
    }
    text = frame.toString('utf8');
    frame.fill(0);
  } else {
    if (marker !== '3') throw Error('Tiller passes provider keys on fd 3 only.');
    try {
      text = readFileSync(3, 'utf8');
    } finally {
      try { closeSync(3); } catch {}
    }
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
