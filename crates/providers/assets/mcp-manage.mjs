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

const { sdk, credentials, root } = await piMcp();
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
    config.mcpServers[name] = sandboxStdio(name, entry, root, entry.mounts);
  }
} catch (error) {
  if (args[0] === "list") console.log(JSON.stringify({ setup_error: error.message }));
  process.exit(1);
}
await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
process.exitCode = await runMcpCommand(args, {
  cwd: join(root, "stdio"),
  agentDir,
  credentials,
  log: args[0] === "list" ? (line) => console.log(line) : () => {},
  error: () => {},
  openUrl(target) {
    const url = new URL(target);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
      throw new Error("Invalid browser sign-in URL.");
    }
    openBrowser(url.href);
  },
});
