import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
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


// Starts a sandbox with the files its command names. Run as `node -e` from this function's own text, so no launcher file
// is read at the start that another program could swap (Reviewer, 18 Dec). Each staged copy is opened again without
// following links; it must be a regular file of this user with one name, in a folder only this user can write, and its
// bytes must match the hash taken when it was checked. Those bytes reach bwrap through a pipe (--ro-bind-data), after
// every other mount, so no path is looked up between this check and the server reading the file.
function launch() {
  const { spawn } = require("node:child_process");
  const { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } = require("node:fs");
  const { createHash } = require("node:crypto");
  const { dirname } = require("node:path");
  const refuse = () => {
    process.stderr.write("Tiller: a file named in this server's command changed after it was checked. Add the server again.\n");
    process.exit(126);
  };
  // The plan arrives as separate short arguments (count, then copy, hash, mode, target per file, then bwrap's own), never
  // one long string: one argument is capped at 128 KiB, so 200 files overflowed it (Reviewer, 18 Dec).
  const plan = process.argv.slice(1);
  const count = Number(plan[0]);
  if (!Number.isInteger(count) || count < 1 || plan.length < 1 + count * 4) refuse();
  const spec = { files: [], args: plan.slice(1 + count * 4) };
  for (let n = 0; n < count; n += 1) {
    const [copy, sha, mode, target] = plan.slice(1 + n * 4, 5 + n * 4);
    spec.files.push({ copy, sha, mode: parseInt(mode, 8), target });
  }
  const contents = spec.files.map(({ copy, sha }) => {
    let folder, fd;
    try { folder = lstatSync(dirname(copy)); } catch { refuse(); }
    if (folder.isSymbolicLink() || !folder.isDirectory() || folder.uid !== process.getuid() || folder.mode & 0o077) refuse();
    try { fd = openSync(copy, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { refuse(); }
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.uid !== process.getuid()) refuse();
      const bytes = readFileSync(fd);
      if (createHash("sha256").update(bytes).digest("hex") !== sha) refuse();
      return bytes;
    } finally { closeSync(fd); }
  });
  const data = spec.files.flatMap(({ mode, target }, index) =>
    ["--perms", mode.toString(8).padStart(4, "0"), "--ro-bind-data", String(3 + index), target]);
  const end = spec.args.indexOf("--");
  if (end < 0) refuse();
  const child = spawn("/usr/bin/bwrap", [...spec.args.slice(0, end), ...data, ...spec.args.slice(end)], {
    stdio: ["inherit", "inherit", "inherit", ...spec.files.map(() => "pipe")],
  });
  contents.forEach((bytes, index) => {
    const pipe = child.stdio[3 + index];
    pipe.on("error", () => {});
    pipe.end(bytes);
  });
  const numbers = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("error", () => process.exit(127));
  child.on("exit", (code, signal) => process.exit(code ?? 128 + (numbers[signal] || 1)));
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
    // A system program or file, also through a link. The path is resolved once and that resolved file is opened here;
    // it and every folder above it must belong to root with no group or other write, so no user can swap it, and what
    // reaches the sandbox is the opened bytes, staged like any other file (Reviewer, 18 Dec).
    const system = systemPaths.some(directory => inside(real, directory));
    const home = realpathSync(homedir());
    if (!system && (link.isSymbolicLink() || !link.isFile() || real !== target || !(inside(target, home) || inside(target, "/tmp"))
        || blocked.some(directory => inside(target, directory) || inside(directory, target)))) throw fault("refused");
    if (system) {
      for (let folder = dirname(real); ; folder = dirname(folder)) {
        let above;
        try { above = lstatSync(folder); } catch { throw fault("refused"); }
        if (above.isSymbolicLink() || !above.isDirectory() || above.uid !== 0 || above.mode & 0o022) throw fault("refused");
        if (folder === "/") break;
      }
    }
    const opening = system ? real : target;
    let fd;
    try { fd = openSync(opening, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw fault("refused"); }
    let copy, sha, mode;
    try {
      const opened = fstatSync(fd);
      let at;
      try { at = readlinkSync(`/proc/self/fd/${fd}`); } catch { at = null; }
      const owner = system ? opened.uid === 0 && !(opened.mode & 0o022)
        : opened.nlink === 1 && opened.uid === process.getuid() && opened.ino === link.ino && opened.dev === link.dev;
      if (!opened.isFile() || !owner || opened.size > 16 * 1024 * 1024 || at !== opening) throw fault("refused");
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
  return { ...config, command: process.execPath, args: ["-e", `(${launch.toString()})()`, "--", String(staged.length),
    ...staged.flatMap(({ copy, sha, mode, target }) => [copy, sha, mode.toString(8), target]), ...args], cwd: "/" };
}
