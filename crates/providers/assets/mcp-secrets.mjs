import { createConnection } from 'node:net';
import { hide, readings, undecodable } from "./percent.mjs";

// Named references are resolved only in memory. The caller supplies a private key lookup.
const forbidden = new Set(['PATH', 'HOME', 'SHELL', 'ENV', 'BASH_ENV', 'SHELLOPTS',
  'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONHOME', 'RUSTUP_HOME', 'CARGO_HOME']);
const safeKey = key => typeof key === 'string' && /^[A-Z_][A-Z0-9_]{0,63}$/.test(key)
  && !forbidden.has(key) && !/^(LD_|DYLD_|GIT_)/.test(key);

// Names an added server may not be given. The sandbox program receives them too, outside the sandbox. Kept equal to
// variable_problem in crates/connectors by tests/fixtures/mcp-variable-names.json.
const refusedVariable = new Set(['GCONV_PATH', 'GLIBC_TUNABLES', 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONHOME',
  'PYTHONSTARTUP', 'PERL5OPT', 'PERL5LIB', 'RUBYOPT', 'BASH_ENV', 'ENV', 'SHELLOPTS', 'PATH', 'HOME', 'TMPDIR', 'PWD', 'SHELL',
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY', 'CARGO_HOME', 'RUSTUP_HOME']);
export const variableAllowed = name => typeof name === 'string' && /^[A-Z_][A-Z0-9_]{0,63}$/.test(name) && !name.includes('\n')
  && !refusedVariable.has(name) && !/^(LD_|DYLD_|TILLER_|WORKBENCH_|PI_|GIT_)/.test(name);

// The saved name of one server's secret. No named key can look like this, so neither can be taken for the other.
export const variableKey = (server, name) => `${server}/${name}`;
export const secretVariables = config => Object.keys(config.variables ?? {}).filter(name => config.variables[name] === null);

// Puts the variables typed for this server into its environment, in memory. Every one must be there, or it does not start.
export function resolveVariables(server, config, keys) {
  if (!config.variables) return config;
  const {variables, ...result} = config, env = {...config.env};
  for (const [name, plain] of Object.entries(variables)) {
    const value = plain === null ? keys[variableKey(server, name)] : plain;
    if (!variableAllowed(name) || Object.hasOwn(env, name) || typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) {
      throw new Error('A variable of this server is missing or not allowed.');
    }
    env[name] = literalConfigValue(value);
  }
  return {...result, env};
}

// A secret is {name, value}: the value is never shown, the name is what a reader sees in its place.
const sensitive = /token|secret|pass|key|auth|cred|sig|cookie|session/i;
const publicHeader = /^(accept|content-type|user-agent|mcp-protocol-version)$/i;
const label = name => String(name).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'value';

// Pi reads header and environment values as expressions: "!" runs a command and "$" names a variable.
// A value that is already resolved has to reach Pi literally, or a saved key could be run or rewritten.
export const literalConfigValue = value => value.replaceAll('$', '$$$$').replace(/^!/, '$!');
const isExpression = value => value.startsWith('!') || /\$(?:\{|[A-Za-z_])/.test(value);

// Resolves the expressions in a Pi server's own config in memory, and reports every credential it carries.
export function resolvePiValues(config, resolveValue) {
  const result = {...config}, secrets = [];
  const remember = (name, value) => { if (typeof value === 'string' && value) secrets.push({name:label(name), value}); };
  const credential = (name, value) => {
    remember(name, value);
    const bare = /^(?:Bearer|Token|Basic)\s+(.+)$/i.exec(value)?.[1];
    if (!bare) return;
    remember(name, bare);
    if (/^Basic\s/i.test(value)) {
      const decoded = Buffer.from(bare, 'base64').toString('utf8'), colon = decoded.indexOf(':');
      if (colon >= 0) { remember(name, decoded.slice(0, colon)); remember(name, decoded.slice(colon + 1)); }
    }
  };
  // An ordinary setting such as LOG_LEVEL=error is not a credential; hiding "error" everywhere would spoil results.
  const take = (name, raw) => {
    let value;
    try { value = resolveValue(raw); } catch { throw new Error('A value in the Pi connector could not be read.'); }
    if (typeof value !== 'string') throw new Error('A value in the Pi connector could not be read.');
    if (!publicHeader.test(name) && (sensitive.test(name) || isExpression(raw) || value.length >= 16)) credential(name, value);
    return literalConfigValue(value);
  };
  for (const field of ['headers', 'env']) {
    if (config[field]) result[field] = Object.fromEntries(Object.entries(config[field]).map(([name, raw]) => [name, take(name, raw)]));
  }
  if (config.oauth?.clientSecret) result.oauth = {...config.oauth, clientSecret:take('client_secret', config.oauth.clientSecret)};
  try {
    const url = new URL(config.url);
    remember('url_user', decodeURIComponent(url.username)); remember('url_password', decodeURIComponent(url.password));
    for (const [name, value] of url.searchParams) if (sensitive.test(name) || value.length >= 16) remember(name, value);
    for (const part of url.pathname.split('/')) if (part.length >= 20 && /\d/.test(part) && /[a-z]/i.test(part)) remember('url_path', part);
  } catch { /* Local connector, or no valid URL. */ }
  (config.args ?? []).forEach((arg, i, args) => {
    const inline = /^--?([^=]+)=(.+)$/.exec(arg);
    if (inline && sensitive.test(inline[1])) remember(inline[1], inline[2]);
    else if (/^--?[^=]+$/.test(arg) && sensitive.test(arg) && args[i + 1] && !args[i + 1].startsWith('-')) remember(arg.replace(/^-+/, ''), args[i + 1]);
  });
  return {config:result, secrets};
}

// Passed to a local server even when it does not declare them. Exact names only, so nothing new slips in. A proxy
// address can hold a password, so a server must declare it.
const HARMLESS_ENV = ['LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];

export function isolatedTransport(createDefaultTransport, entry, cwd, auth) {
  const transport = createDefaultTransport(entry, cwd, auth);
  if (entry.config.url) return transport;
  // Pi's StdioTransport otherwise inherits every variable of the Pi process.
  if (!transport.options || typeof transport.constructor !== 'function') throw new Error('Local connector isolation is unavailable.');
  const shared = Object.fromEntries(HARMLESS_ENV.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
  return new transport.constructor({...transport.options, env:{...shared, ...transport.options.env}, inheritEnv:false});
}

// A site's plain address is not a secret, and hiding it would break every link a connector returns. An address that
// carries anything more, such as a webhook's path, is treated as one.
function plainAddress(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && /^\/(wiki\/?)?$/.test(url.pathname);
  } catch { return false; }
}

// The written forms a value can come back in: as sent, URL-encoded, or Base64, standard and URL-safe, with and without padding.
// The partly encoded form is what `readings` leaves of a value with letters outside ASCII.
function forms(secrets) {
  const found = new Map();
  for (const {name, value} of secrets) {
    if (!value || plainAddress(value)) continue;
    const standard = Buffer.from(value).toString('base64'), urlSafe = standard.replaceAll('+', '-').replaceAll('/', '_');
    const written = [standard, urlSafe].flatMap(form => [form, form.replace(/=+$/, '')]);
    const partly = value.replace(/[^\x00-\x7f]+/g, encodeURIComponent);
    for (const form of [value, encodeURIComponent(value), partly, ...written]) if (!found.has(form)) found.set(form, name);
  }
  return found;
}

// One pass, longest first: a replacement is never searched again, so a key's name cannot be mangled by another value.
function redactor(secrets) {
  const found = forms(secrets);
  if (!found.size) return text => text;
  const pattern = new RegExp([...found.keys()].sort((a, b) => b.length - a.length)
    .map(form => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return text => hide(text, pattern, form => `[redacted:${found.get(form)}]`);
}

export function redactKeyValues(value, secrets) {
  const redact = redactor(secrets);
  const visit = item => {
    if (typeof item === 'string') return redact(item);
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, child]) => [redact(key), visit(child)]));
    return item;
  };
  return visit(value);
}

// Prose in a tool definition can be redacted. Its name and the structure of its schemas cannot: changing them would
// change what the tool does, so a definition that carries a key there is refused.
export function safeToolDefinition(definition, secrets) {
  const found = [...forms(secrets).keys()];
  const carries = text => found.length > 0 && undecodable(text) || readings(text).some(({plain}) => found.some(form => plain.includes(form)));
  const seen = new WeakSet();
  const visit = value => {
    if (typeof value === 'string') return !carries(value);
    if (!value || typeof value !== 'object') return true;
    if (seen.has(value)) return false;
    seen.add(value);
    return Object.entries(value).every(([key, child]) => !carries(key)
      && ((key === 'description' || key === 'title') && typeof child === 'string' || visit(child)));
  };
  try {
    return typeof definition?.name === 'string' && visit(definition.name)
      && visit(definition.inputSchema) && visit(definition.outputSchema) && visit(definition.parameters);
  } catch { return false; }
}

export function guardMcpToolDefinition(definition, secrets) {
  const execute = definition.execute;
  return {...definition, async execute(id, params, signal, onUpdate, ...rest) {
    try {
      return redactKeyValues(await execute.call(definition, id, params, signal,
        onUpdate ? value => onUpdate(redactKeyValues(value, secrets)) : onUpdate, ...rest), secrets);
    } catch (error) {
      const reason = typeof error?.message === 'string' ? redactKeyValues(error.message, secrets).slice(0, 500) : '';
      throw new Error(reason || 'The connector tool failed.');
    }
  }};
}

// Pi decides between signing in, reconnecting and retrying by an error's class and HTTP status, so those stay. Its text,
// body and cause can quote the request or the server's answer, so they go.
function safeTransportError(error) {
  const status = Number.isInteger(error?.status) ? error.status : undefined;
  const message = status ? `The connector answered HTTP ${status}.` : 'The connector transport failed.';
  if (!(error instanceof Error)) return new Error(message);
  try {
    for (const key of Reflect.ownKeys(error)) if (key !== 'status' && key !== 'name') delete error[key];
    for (const [key, value] of [['message', message], ['stack', `${error.name}: ${message}`]])
      Object.defineProperty(error, key, {value, configurable:true, writable:true});
    return error;
  } catch { return new Error(message); }
}

const validId = id => typeof id === 'string' || Number.isFinite(id);
const idKey = id => `${typeof id}:${id}`;

// Every inbound message is rebuilt from the fields JSON-RPC defines. Ids are matched as received and never shown;
// answers to nothing Tiller asked, and malformed messages, are dropped.
// The wrapper intentionally is not a StdioTransport, preventing Pi from
// appending the child's raw stderr tail to its connection status.
export function guardMcpTransport(transport, secrets) {
  const failure = () => new Error('The connector transport failed.');
  const asked = new Map(), listeners = new Set();
  const rebuild = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.jsonrpc !== '2.0') return;
    const hasId = Object.hasOwn(value, 'id');
    if (hasId && !validId(value.id)) return;
    if (Object.hasOwn(value, 'method')) {
      if (typeof value.method !== 'string') return;
      return {jsonrpc:'2.0', ...(hasId ? {id:value.id} : {}), method:value.method,
        ...(Object.hasOwn(value, 'params') ? {params:redactKeyValues(value.params, secrets)} : {})};
    }
    if (!hasId || !asked.has(idKey(value.id))) return;
    const method = asked.get(idKey(value.id));
    asked.delete(idKey(value.id));
    const answer = {jsonrpc:'2.0', id:value.id};
    const hasResult = Object.hasOwn(value, 'result'), hasError = Object.hasOwn(value, 'error');
    const {error} = value;
    if (hasResult && !hasError) {
      const result = method === 'tools/list' && Array.isArray(value.result?.tools)
        ? {...value.result, tools:value.result.tools.filter(tool => safeToolDefinition(tool, secrets))} : value.result;
      return {...answer, result:redactKeyValues(result, secrets)};
    }
    if (hasError && !hasResult && Number.isInteger(error?.code) && typeof error.message === 'string') {
      return {...answer, error:{code:error.code, message:redactKeyValues(error.message, secrets),
        ...(Object.hasOwn(error, 'data') ? {data:redactKeyValues(error.data, secrets)} : {})}};
    }
    // Answer the request rather than leave it waiting for its timeout.
    return {...answer, error:{code:-32603, message:'The connector sent an invalid answer.'}};
  };
  transport.onMessage(value => {
    const safe = rebuild(value);
    if (safe) for (const listener of [...listeners]) listener(safe);
  });
  const guarded = {
    async start() { try { return await transport.start(); } catch (error) { throw safeTransportError(error); } },
    async send(message, options) {
      const request = message && typeof message.method === 'string' && validId(message.id);
      if (request) asked.set(idKey(message.id), message.method);
      try { return await transport.send(message, options); }
      catch (error) {
        if (request) asked.delete(idKey(message.id));
        throw safeTransportError(error);
      }
    },
    async close() { asked.clear(); try { return await transport.close(); } catch { throw failure(); } },
    onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener); },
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
    for (const source of [value, value?.tokens, value?.clientInformation]) {
      for (const name of ['access_token', 'refresh_token', 'id_token', 'client_secret', 'codeVerifier', 'oauthState']) {
        const candidate = source?.[name];
        if (typeof candidate === 'string' && candidate && !secrets.some(secret => secret.value === candidate)) secrets.push({name, value:candidate});
      }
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
    reference.target[reference.name] = reference.prefix + literalConfigValue(value);
  }
  delete result.headerKeyRefs;
  delete result.envKeyRefs;
  if (Object.keys(headers).length) result.headers = headers;
  if (Object.keys(env).length) result.env = env;
  return result;
}
