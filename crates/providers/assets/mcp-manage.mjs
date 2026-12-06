import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { piMcp, sandboxStdio } from "./mcp.mjs";

if (process.env.TILLER_MCP_CANCELLABLE === "1") {
  delete process.env.TILLER_MCP_CANCELLABLE;
  // EOF is handled between JavaScript callbacks, after any synchronous credential write and lock release.
  process.stdin.once("end", () => process.exit(75));
  process.stdin.resume();
  process.stdin.unref?.();
}

const { sdk, credentials, root, useAccount } = await piMcp();
const [{ runMcpCommand }, { openBrowser }] = await Promise.all([
  import(new URL("extensions/mcp/cli.js", sdk)),
  import(new URL("utils/open-browser.js", sdk)),
]);
const args = process.argv.slice(2);
const agentDir = process.env.TILLER_MCP_OPERATION;
delete process.env.TILLER_MCP_HOME;
delete process.env.TILLER_MCP_OPERATION;
const configPath = join(agentDir, "mcp.json");
const config = JSON.parse(await readFile(configPath, "utf-8"));
try {
  for (const [name, entry] of Object.entries(config.mcpServers)) {
    useAccount(name, entry);
    config.mcpServers[name] = sandboxStdio(name, entry, root, entry.mounts);
  }
} catch (error) {
  if (args[0] === "list") console.log(JSON.stringify({ setup_error: error.message }));
  process.exit(1);
}
await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
let failureCode;
const result = await runMcpCommand(args, {
  cwd: join(root, "stdio"),
  agentDir,
  credentials,
  log: args[0] === "list" ? (line) => console.log(line) : () => {},
  error(line) {
    // Only export stable categories. Provider diagnostics can contain credentials or full URLs.
    if (/^Signed in, but/i.test(line)) failureCode = 86;
    else if (/does not support dynamic client registration|does not support Client ID Metadata Documents/i.test(line)) failureCode = 81;
    else if (/invalid.client|unauthorized.client/i.test(line)) failureCode = 82;
    else if (/redirect.uri.mismatch|invalid.redirect.uri/i.test(line)) failureCode = 83;
    else if (/cancelled or not completed within/i.test(line)) failureCode = 84;
    else if (/failed to connect|fetch failed|ENOTFOUND|ECONNREFUSED/i.test(line)) failureCode = 85;
  },
  openUrl(target) {
    const url = new URL(target);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
      throw new Error("Invalid browser sign-in URL.");
    }
    openBrowser(url.href);
  },
});

process.exitCode = result === 0 ? 0 : (failureCode ?? result);
