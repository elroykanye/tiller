import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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


const launcher = fileURLToPath(new URL("./mcp-launch.mjs", import.meta.url));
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

// A folder only this user can write: made 0700, never a link, never another user's. Staged copies live here, so nobody
// else can swap one between staging and the start (Reviewer, 18 Dec).
function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const found = lstatSync(path);
  if (found.isSymbolicLink() || !found.isDirectory() || found.uid !== process.getuid()) return false;
  if (found.mode & 0o077) chmodSync(path, 0o700);
  return (lstatSync(path).mode & 0o077) === 0;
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
  // A file the command names ("python3 /path/server.py") reaches the server as a read-only copy at the same path, never
  // its folder (on-screen check, 18 Dec). Tiller opens the file itself and copies what it opened, so a later swap of the
  // path cannot change what the sandbox gets; links and files with a second name are refused, because the name checked
  // would not be the only way in (Reviewer, 18 Dec). Only regular files of this user, in the home folder or /tmp.
  const staged = [];
  const passed = (config.args ?? []).map((arg, index) => {
    if (typeof arg !== "string" || !(arg.startsWith("/") || arg.startsWith("~/"))) return arg;
    const target = resolve(expandHome(arg));
    const fault = kind => Object.assign(new Error(kind === "missing" ? "A file named in the command was not found."
      : "A file named in the command cannot be given to the server."), { fileProblem: kind, argument: index + 1 });
    let link;
    try { link = lstatSync(target); } catch {
      // The sandbox has a /tmp of its own, so a path there can be one the server makes.
      if (inside(target, "/tmp")) return target;
      throw fault("missing");
    }
    if (link.isDirectory()) return target;
    let real;
    try { real = realpathSync(target); } catch { throw fault("refused"); }
    // A system program or file, also through a link: the root-owned file itself is bound at the typed path, so the link
    // is never read again and swapping it changes nothing (Reviewer, 18 Dec).
    if (systemPaths.some(directory => inside(real, directory))) {
      let system;
      try { system = statSync(real); } catch { throw fault("refused"); }
      if (!system.isFile()) throw fault("refused");
      if (real !== target) args.push("--ro-bind", real, target);
      return target;
    }
    const home = realpathSync(homedir());
    if (link.isSymbolicLink() || !link.isFile() || real !== target || !(inside(target, home) || inside(target, "/tmp"))
        || blocked.some(directory => inside(target, directory) || inside(directory, target))) throw fault("refused");
    let fd;
    try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw fault("refused"); }
    let copy, sha, mode;
    try {
      const opened = fstatSync(fd);
      let at;
      try { at = readlinkSync(`/proc/self/fd/${fd}`); } catch { at = null; }
      if (!opened.isFile() || opened.nlink !== 1 || opened.uid !== process.getuid() || opened.size > 16 * 1024 * 1024
          || opened.ino !== link.ino || opened.dev !== link.dev || at !== target) throw fault("refused");
      const bytes = readFileSync(fd);
      const files = join(root, "stdio-files", name);
      if (!privateDir(root) || !privateDir(dirname(files)) || !privateDir(files)) throw fault("refused");
      sha = createHash("sha256").update(bytes).digest("hex");
      mode = (opened.mode & 0o555) | 0o400;
      copy = join(files, `${sha}-${mode.toString(8)}`);
      const temporary = `${copy}.${process.pid}.${randomBytes(8).toString("hex")}`;
      writeFileSync(temporary, bytes, { mode, flag: "wx" });
      renameSync(temporary, copy);
    } finally { closeSync(fd); }
    // The launcher opens the copy again at the start, without following links, checks its bytes against this hash and
    // hands those bytes to bwrap through a pipe: a name swapped after staging is never what the server reads.
    staged.push({ copy, sha, mode, target });
    return target;
  });
  args.push(
    "--bind", storage, work, "--chdir", work, "--setenv", "HOME", work, "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", dirname(node) + ":/usr/local/bin:/usr/bin:/bin",
    "--unsetenv", "DISPLAY", "--unsetenv", "WAYLAND_DISPLAY", "--unsetenv", "DBUS_SESSION_BUS_ADDRESS",
    "--unsetenv", "XDG_RUNTIME_DIR", "--unsetenv", "TILLER_PRIVATE_STATE", "--", exe, ...passed,
  );
  if (!staged.length) return { ...config, command: "/usr/bin/bwrap", args, cwd: "/" };
  return { ...config, command: process.execPath, args: [launcher, JSON.stringify({ files: staged, args })], cwd: "/" };
}
