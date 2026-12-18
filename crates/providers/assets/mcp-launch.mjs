// Starts a local MCP server's sandbox with the files its command names (mcp.mjs sandboxStdio). Each staged copy is opened
// again here, at the start, without following links; it must be a regular file of this user with one name, in a folder
// only this user can write, and its bytes must match the hash taken when it was checked. Those bytes reach bwrap through
// a pipe (--ro-bind-data), so no path is looked up between this check and the server reading the file (Reviewer, 18 Dec).
import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

const refuse = () => {
  process.stderr.write("Tiller: a file named in this server's command changed after it was checked. Add the server again.\n");
  process.exit(126);
};

let spec;
try { spec = JSON.parse(process.argv[2]); } catch { refuse(); }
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
// After every mount sandboxStdio set up (its own /tmp included), so nothing mounted later covers these files.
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
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", () => process.exit(127));
child.on("exit", (code, signal) => process.exit(code ?? 128 + ((signal && { SIGTERM: 15, SIGINT: 2, SIGHUP: 1, SIGKILL: 9 }[signal]) || 1)));
