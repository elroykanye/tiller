import { accessSync, constants, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { homedir } from "node:os";

export async function piMcp() {
  const sdk = pathToFileURL(process.env.WORKBENCH_PI_SDK ||
    join(homedir(), ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/dist/index.js"));
  const root = process.env.TILLER_MCP_HOME;
  const [{ McpOAuthCredentialStore }, { FileAuthStorageBackend }] = await Promise.all([
    import(new URL("extensions/mcp/oauth.js", sdk)),
    import(new URL("core/auth-storage.js", sdk)),
  ]);
  const credentials = new McpOAuthCredentialStore(new FileAuthStorageBackend(join(root, "mcp-auth.json")), root);
  const piCredentials = new McpOAuthCredentialStore();
  const [{getAgentDir},{loadMcpConfig}]=await Promise.all([
    import(new URL("config.js",sdk)), import(new URL("extensions/mcp/config.js",sdk))
  ]);
  const shared = new Map();
  function useAccount(name, config) {
    if (config.piAccount === true && config.url && !config.command) {
      const url = new URL(config.url).href;
      const {servers} = loadMcpConfig({agentDir:getAgentDir(),cwd:process.cwd(),projectTrusted:false});
      const matches = servers.filter(entry=>entry.config.url && new URL(entry.config.url).href===url);
      const account = matches.find(entry=>entry.name===name) ?? (matches.length===1 ? matches[0] : undefined);
      shared.set(name,{name:account?.name??name,url});
      const oauth=account?.config.oauth;
      if(oauth?.clientId && !oauth.clientSecret && !config.oauth?.clientId) {
        config.oauth={clientId:oauth.clientId,callbackUrl:oauth.callbackUrl,callbackPort:oauth.callbackPort,scope:oauth.scope};
      }
    }
    delete config.piAccount;
  }
  const dispatch = (operation,name,url) => {
    const account=shared.get(name);
    return account?.url===new URL(url).href ? piCredentials[operation](account.name,url) : credentials[operation](name,url);
  };
  return { sdk, root, useAccount, credentials: {
    forServer: (name,url) => dispatch('forServer',name,url),
    tokens: (name,url) => dispatch('tokens',name,url),
    remove: (name,url) => dispatch('remove',name,url),
  } };
}


const systemPaths = ["/usr", "/bin", "/lib", "/lib64"];
const systemFiles = [
  "/etc/ssl", "/etc/pki", "/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf",
  "/etc/passwd", "/etc/group", "/etc/alternatives",
];
const inside = (path, root) => path === root || path.startsWith(root + sep);

function expandHome(path) {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function findExecutable(command) {
  const expanded = expandHome(command);
  const candidates = isAbsolute(expanded) ? [expanded] : (process.env.PATH || "").split(delimiter)
    .filter(isAbsolute).map(directory => join(directory, expanded));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch { /* Continue to the next absolute PATH entry. */ }
  }
  throw new Error("Local MCP executable was not found.");
}

// Some commands are not one file. A command from an npm package (npx too) needs that package, and uvx starts the uv
// beside it. Only these are added, read-only; nothing else next to the command becomes visible.
function commandFiles(exe) {
  const parts = exe.split(sep), modules = parts.lastIndexOf("node_modules");
  if (modules > 0 && parts.length > modules + 2) {
    const depth = parts[modules + 1].startsWith("@") ? 3 : 2;
    if (parts.length > modules + depth) return [parts.slice(0, modules + depth).join(sep)];
  }
  if (basename(exe) === "uvx") {
    try { return [exe, realpathSync(join(dirname(exe), "uv"))]; } catch { /* uvx reports a missing uv itself. */ }
  }
  return [exe];
}

// An interpreter needs its explicitly named script as well as the executable.
// Do not infer mounts from arbitrary arguments or expose the script's parent.
function scriptArgument(exe, argv) {
  const command = basename(exe);
  const python = /^python(?:3(?:\.\d+)?)?$/.test(command);
  const node = /^(?:node|nodejs)$/.test(command);
  if (!python && !node) return null;
  const options = python ? new Set(['-u', '-B', '-I', '-S', '-E']) : new Set(['--no-warnings']);
  let index = 0;
  while (options.has(argv[index])) index++;
  if (argv[index] === '--') index++;
  const value = argv[index];
  if (typeof value !== 'string' || !(isAbsolute(value) || value.startsWith('~/'))) return null;
  return {index, path:resolve(expandHome(value))};
}

function privateScriptPath(path) {
  return path.split(sep).some(part => {
    const name = part.toLowerCase();
    return ['.secrets', '.elivo-secrets', '.credentials', '.ssh', '.gnupg', '.aws', '.kube', '.pi', '.env', '.netrc', '.npmrc', '.gitconfig', 'auth.json', 'credentials.json', 'credentials.db', '.credentials.json'].includes(name)
      || name.startsWith('.env.') || ['.key', '.pem', '.pfx', '.p12'].some(suffix => name.endsWith(suffix));
  });
}

// Keep local connector code outside the agent's approval and credential directories.
export function sandboxStdio(name, config, root, mounts = []) {
  if (!config.command) return config;
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(name)) throw new Error("Invalid local MCP server name.");
  const storage = join(root, "stdio", name);
  mkdirSync(storage, { recursive: true, mode: 0o700 });
  const agentState = dirname(root);
  if ([...systemPaths, ...systemFiles].some(path => inside(agentState, path) || inside(path, agentState))) {
    throw new Error("Local connectors require a Tiller data directory outside the system mounts.");
  }
  const work = "/tmp/tiller-mcp";
  const args = [
    "--die-with-parent", "--new-session", "--unshare-user", "--unshare-all", "--share-net", "--disable-userns",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
  ];
  for (const path of [...systemPaths, ...systemFiles]) args.push("--ro-bind-try", path, path);
  const blocked = [
    agentState, "/proc", "/dev", "/sys", "/run", "/tmp/tiller-mcp",
    ...[".pi", ".claude", ".claude.json", ".ssh", ".gnupg", ".aws", ".config", ".local/share/keyrings", ".netrc", ".npmrc", ".gitconfig"].map(name => join(homedir(), name)),
  ];
  const exe = findExecutable(config.command);
  const node = realpathSync(process.execPath);
  const argv = [...(config.args ?? [])];
  const files = exe === node ? [] : commandFiles(exe);
  if (files.some(path => blocked.some(directory => inside(path, directory) || inside(directory, path)))) {
    throw new Error("Local connector executables must be outside credential and private state directories.");
  }
  for (const path of new Set([...files, node])) {
    if (!systemPaths.some(directory => inside(path, directory))) args.push("--ro-bind", path, path);
  }
  for (const requested of mounts) {
    const target = resolve(expandHome(requested));
    let source;
    try {
      source = realpathSync(target);
    } catch {
      throw new Error("A read-only connector path could not be found.");
    }
    if ([source, target].some(path => path === "/" ||
        blocked.some(directory => inside(path, directory) || inside(directory, path)))) {
      throw new Error("Local MCP folders may not expose credentials or private state.");
    }
    args.push("--ro-bind", source, target);
  }
  const script = scriptArgument(exe, argv);
  if (script) {
    let source, info;
    try { source = realpathSync(script.path); info = statSync(source); }
    catch { throw new Error("The local MCP script could not be found."); }
    if ([source, script.path].some(path => privateScriptPath(path) || blocked.some(directory => inside(path, directory) || inside(directory, path)))
      || !info.isFile() || info.nlink !== 1 || info.size > 64 * 1024 * 1024) {
      throw new Error("The local MCP script must be a regular file outside credential and private state directories.");
    }
    if (!systemPaths.some(directory => inside(script.path, directory) && inside(source, directory))) {
      args.push("--ro-bind", source, script.path);
    }
    argv[script.index] = script.path;
  }
  args.push(
    "--bind", storage, work, "--chdir", work, "--setenv", "HOME", work, "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", dirname(node) + ":/usr/local/bin:/usr/bin:/bin",
    "--unsetenv", "DISPLAY", "--unsetenv", "WAYLAND_DISPLAY", "--unsetenv", "DBUS_SESSION_BUS_ADDRESS",
    "--unsetenv", "XDG_RUNTIME_DIR", "--unsetenv", "TILLER_PRIVATE_STATE", "--", exe, ...argv,
  );
  return { ...config, command: "/usr/bin/bwrap", args, cwd: "/" };
}
