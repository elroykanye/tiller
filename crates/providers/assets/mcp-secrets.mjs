import { createConnection } from 'node:net';

// Named references are resolved only in memory. The caller supplies a private key lookup.
const forbidden = new Set(['PATH', 'HOME', 'SHELL', 'ENV', 'BASH_ENV', 'SHELLOPTS',
  'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONHOME', 'RUSTUP_HOME', 'CARGO_HOME']);
const safeKey = key => typeof key === 'string' && /^[A-Z_][A-Z0-9_]{0,63}$/.test(key)
  && !forbidden.has(key) && !/^(LD_|DYLD_|GIT_)/.test(key);

export function configSecretValues(config) {
  const values = [...Object.values(config.headers ?? {}), ...Object.values(config.env ?? {}), config.oauth?.clientSecret];
  for (const value of [...values]) {
    if (typeof value === 'string' && /^(?:Bearer|Token)\s+/i.test(value)) values.push(value.replace(/^(?:Bearer|Token)\s+/i,''));
    if (typeof value === 'string' && /^Basic\s+/i.test(value)) {
      const encoded=value.replace(/^Basic\s+/i,'');
      const decoded=Buffer.from(encoded,'base64').toString('utf8');
      const separator=decoded.indexOf(':');
      if (separator >= 0) values.push(encoded, decoded.slice(0,separator),decoded.slice(separator+1));
    }
  }
  try {
    const url = new URL(config.url);
    values.push(decodeURIComponent(url.username), decodeURIComponent(url.password));
    for (const [key, value] of url.searchParams) if (/token|secret|password|key|credential|auth|sig/i.test(key)) values.push(value);
  } catch { /* Local connector, or no valid URL. */ }
  return [...new Set(values.filter(value => typeof value === 'string' && value))];
}

export function isolatedTransport(createDefaultTransport, entry, cwd, auth) {
  const transport = createDefaultTransport(entry, cwd, auth);
  if (entry.config.url) return transport;
  // Pi's StdioTransport otherwise inherits every variable of the Pi process.
  if (!transport.options || typeof transport.constructor !== 'function') throw new Error('Local connector isolation is unavailable.');
  return new transport.constructor({...transport.options, inheritEnv:false});
}

export function safeToolDefinition(definition, secrets) {
  try {
    const seen = new WeakSet();
    const containsSecret = text => secrets.some(secret => secret && text.includes(secret));
    const visit = value => {
      if (typeof value === 'string') return !containsSecret(value);
      if (!value || typeof value !== 'object') return true;
      if (seen.has(value)) return false;
      seen.add(value);
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
        if (containsSecret(key) || !('value' in descriptor) || !visit(descriptor.value)) return false;
      }
      return true;
    };
    return visit(definition);
  } catch { return false; }
}

export function redactKeyValues(value, secrets) {
  if (typeof value === 'string') {
    return [...secrets].sort((a,b) => b.length-a.length).reduce((text, secret) => secret ? text.split(secret).join('[REDACTED]') : text, value);
  }
  if (Array.isArray(value)) return value.map(item => redactKeyValues(item, secrets));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redactKeyValues(key, secrets), redactKeyValues(item, secrets)]));
  }
  return value;
}

export function guardMcpToolDefinition(definition, secrets) {
  const execute = definition.execute;
  return {...definition, async execute(id, params, signal, onUpdate, ...rest) {
    try {
      return redactKeyValues(await execute.call(definition, id, params, signal,
        onUpdate ? value => onUpdate(redactKeyValues(value, secrets)) : onUpdate, ...rest), secrets);
    } catch {
      throw new Error('The connector tool failed.');
    }
  }};
}

// Pi sees only sanitized server responses and generic transport failures.
// The wrapper intentionally is not a StdioTransport, preventing Pi from
// appending the child's raw stderr tail to its connection status.
export function guardMcpTransport(transport, secrets) {
  const failure = () => new Error('The connector transport failed.');
  const guarded = {
    async start() { try { return await transport.start(); } catch { throw failure(); } },
    async send(message, options) { try { return await transport.send(message, options); } catch { throw failure(); } },
    async close() { try { return await transport.close(); } catch { throw failure(); } },
    onMessage(listener) { return transport.onMessage(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return listener(value);
      const safe = {...value};
      for (const key of ['params', 'result']) if (Object.hasOwn(safe, key)) safe[key] = redactKeyValues(safe[key], secrets);
      if (safe.error && typeof safe.error === 'object') {
        const original = safe.error;
        safe.error = redactKeyValues(original, secrets);
        if (Object.hasOwn(original, 'code')) safe.error.code = original.code;
        if (Object.hasOwn(original, 'message')) safe.error.message = redactKeyValues(original.message, secrets);
      }
      listener(safe);
    }); },
    onError(listener) { return transport.onError(() => listener(failure())); },
    onClose(listener) { return transport.onClose(listener); },
  };
  if (typeof transport.setProtocolVersion === 'function')
    guarded.setProtocolVersion = value => transport.setProtocolVersion(value);
  return guarded;
}

// Observe only secret-bearing OAuth fields, before Pi uses or persists them.
// Keep prior values for the life of the session to cover token rotation.
export function trackOAuthCredentials(credentials, secrets) {
  function remember(value) {
    for (const candidate of [value?.access_token, value?.refresh_token, value?.id_token, value?.client_secret,
      value?.tokens?.access_token, value?.tokens?.refresh_token, value?.tokens?.id_token, value?.clientInformation?.client_secret,
      value?.codeVerifier, value?.oauthState]) {
      if (typeof candidate === 'string' && candidate && !secrets.includes(candidate)) secrets.push(candidate);
    }
    return value;
  }
  const observe = value => value && typeof value.then === 'function' ? value.then(remember) : remember(value);
  return {
    tokens(name,url) { return observe(credentials.tokens(name,url)); },
    remove(name,url) { return credentials.remove(name,url); },
    forServer(name,url) {
      const store=credentials.forServer(name,url);
      return {...store,
        load() { return observe(store.load()); },
        save(value) { remember(value); return store.save(value); },
        withRefreshLock(fn) { return store.withRefreshLock(fn); },
      };
    },
  };
}

export async function readKeyBundle(path, nonce) {
  if (typeof path !== 'string' || typeof nonce !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(nonce)) {
    throw new Error('Invalid key handoff.');
  }
  return await new Promise((resolve, reject) => {
    const socket = createConnection({path});
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5000);
    const fail = () => { socket.destroy(); reject(new Error('Key handoff failed.')); };
    socket.on('connect', () => socket.write(`${nonce}\n`));
    socket.on('data', chunk => { data += chunk; if (data.length > 1024 * 1024) fail(); });
    socket.on('timeout', fail);
    socket.on('error', fail);
    socket.on('end', () => {
      try {
        const value = JSON.parse(data);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch { fail(); }
    });
  });
}

export async function resolveKeyRefs(config, lookup) {
  const result = { ...config };
  const headers = { ...(config.headers ?? {}) };
  const env = { ...(config.env ?? {}) };
  const references = [];
  for (const [name, reference] of Object.entries(config.headerKeyRefs ?? {})) {
    if (!/^[A-Za-z0-9-]{1,128}$/.test(name) || !safeKey(reference?.key)
        || !['', 'Bearer '].includes(reference?.prefix ?? '')
        || Object.keys(headers).some(existing => existing.toLowerCase() === name.toLowerCase())) {
      throw new Error('Invalid header key reference.');
    }
    references.push({ target: headers, name, key: reference.key, prefix: reference.prefix ?? '' });
  }
  for (const [name, key] of Object.entries(config.envKeyRefs ?? {})) {
    if (!safeKey(name) || !safeKey(key) || Object.hasOwn(env, name)) throw new Error('Invalid environment key reference.');
    references.push({ target: env, name, key, prefix: '' });
  }
  for (const reference of references) {
    const value = await lookup(reference.key);
    if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\n') || value.includes('\r')) {
      throw new Error('A named key is missing or invalid.');
    }
    reference.target[reference.name] = reference.prefix + value;
  }
  delete result.headerKeyRefs;
  delete result.envKeyRefs;
  if (Object.keys(headers).length) result.headers = headers;
  if (Object.keys(env).length) result.env = env;
  return result;
}
