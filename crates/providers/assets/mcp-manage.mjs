import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { piMcp, sandboxStdio } from "./mcp.mjs";
import { configSecretValues, guardMcpTransport, isolatedTransport, readKeyBundle, redactKeyValues, resolveKeyRefs, trackOAuthCredentials } from "./mcp-secrets.mjs";
import { resolvePiReference } from "./mcp-discovery.mjs";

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
const piRoot = process.env.TILLER_PI_PROJECT_ROOT;
const piTrusted = process.env.TILLER_PI_PROJECT_TRUST === "allow";
delete process.env.TILLER_PI_PROJECT_ROOT;
delete process.env.TILLER_PI_PROJECT_TRUST;
const piEntries = Object.entries(config.mcpServers).filter(([,entry]) => entry.type === "pi");
const socket = process.env.TILLER_MCP_KEY_SOCKET;
const nonce = process.env.TILLER_MCP_KEY_NONCE;
delete process.env.TILLER_MCP_KEY_SOCKET;
delete process.env.TILLER_MCP_KEY_NONCE;
const hasKeyRefs = Object.values(config.mcpServers).some(entry =>
  Object.keys(entry.headerKeyRefs ?? {}).length || Object.keys(entry.envKeyRefs ?? {}).length);
if (args[0] === "list") {
  // Pi's CLI persists mcp.json. Use Pi's connection primitive with an in-memory
  // config instead, so resolved values never enter that file.
  try {
    const keys = hasKeyRefs ? await readKeyBundle(socket, nonce) : {};
    const secrets = Object.values(keys);
    if (piEntries.length) {
      if (!piRoot) throw new Error("Pi connector project unavailable.");
      const [{getAgentDir}, {loadMcpConfig}] = await Promise.all([
        import(new URL("config.js", sdk)), import(new URL("extensions/mcp/config.js", sdk)),
      ]);
      const loaded = loadMcpConfig({agentDir:getAgentDir(),cwd:piRoot,projectTrusted:piTrusted});
      for (const [name, reference] of piEntries) {
        const resolved = resolvePiReference(reference, loaded, reference.project, piTrusted);
        secrets.push(...configSecretValues(resolved));
        config.mcpServers[name] = resolved;
      }
    }
    const { McpServerConnection, createDefaultTransport } = await import(new URL("extensions/mcp/runtime.js", sdk));
    const reports = [];
    for (const [name, original] of Object.entries(config.mcpServers)) {
      let resolved = await resolveKeyRefs(original, async key => keys[key]);
      useAccount(name, resolved);
      resolved = sandboxStdio(name, resolved, root, resolved.mounts);
      const connection = new McpServerConnection({ entry:{name,config:resolved,source:"Tiller",scope:"extension"},
        cwd:join(root,"stdio"), createTransport:(entry,cwd,auth) => guardMcpTransport(isolatedTransport(createDefaultTransport,entry,cwd,auth), secrets), credentials:trackOAuthCredentials(credentials,secrets),
        onTools:()=>{}, onChange:()=>{} });
      try {
        await connection.getClient();
        reports.push({name, state:connection.state, tools:redactKeyValues(connection.tools.map(tool => tool.name), secrets)});
      } catch {
        reports.push({name, state:"error", tools:[], error:"Could not inspect the connector."});
      } finally { await connection.close(); }
    }
    for (const name of Object.keys(keys)) delete keys[name];
    console.log(JSON.stringify({servers:reports, errors:[]}));
  } catch {
    console.log(JSON.stringify({setup_error:"Could not prepare the connector keys."}));
    process.exitCode = 1;
  }
  process.exit();
}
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
