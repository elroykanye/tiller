import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { piMcp, sandboxStdio } from "./mcp.mjs";
import { guardMcpTransport, isolatedTransport, redactKeyValues, trackOAuthCredentials } from "./mcp-secrets.mjs";
import { prepareServers } from "./mcp-discovery.mjs";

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
if (args[0] === "list") {
  // Pi's CLI writes mcp.json back. Use Pi's connection with an in-memory config instead, so resolved values never
  // enter that file.
  try {
    const saved = Object.entries(config.mcpServers).map(([name, entry]) => ({name, config:entry}));
    const { servers, secrets, unavailable, files } = await prepareServers({sdk, root, servers:saved,
      project:saved.find(({config}) => config.type === "pi")?.config.project, useAccount, sandboxStdio});
    const { McpServerConnection, createDefaultTransport } = await import(new URL("extensions/mcp/runtime.js", sdk));
    const reports = unavailable.map(name => ({name, state:"unavailable", tools:[], ...(files.has(name) ? {file:files.get(name)} : {})}));
    for (const {name, config} of servers) {
      let raw;
      // The first start of an npx or uvx server downloads it, which Pi's usual minute does not always cover.
      const patient = config.command ? {...config, timeout:Math.max(config.timeout ?? 0, 150)} : config;
      const connection = new McpServerConnection({ entry:{name, config:patient, source:"Tiller", scope:"extension"},
        cwd:join(root, "stdio"), credentials:trackOAuthCredentials(credentials, secrets),
        createTransport:(entry, cwd, auth) => guardMcpTransport(raw = isolatedTransport(createDefaultTransport, entry, cwd, auth), secrets),
        onTools:() => {}, onChange:() => {} });
      try {
        await connection.getClient();
        reports.push({name, state:connection.state, tools:redactKeyValues(connection.tools.map(tool => tool.name), secrets)});
      } catch {
        // The server's own words stay here: only whether the sandbox itself was refused is reported.
        const refused = /bwrap:.*(namespace|Permission denied|Operation not permitted)/.test(String(raw?.stderr ?? ""));
        reports.push({name, state:connection.state, tools:[], error:refused ? "bwrap: namespace" : config.command ? "Did not start." : "Could not connect."});
      } finally { await connection.close(); }
    }
    console.log(JSON.stringify({servers:reports, errors:[]}));
    process.exit(reports.every(report => report.state === "connected") ? 0 : 1);
  } catch {
    console.log(JSON.stringify({setup_error:"Could not prepare the connector keys."}));
    process.exit(1);
  }
}
try {
  for (const [name, entry] of Object.entries(config.mcpServers)) {
    useAccount(name, entry);
    config.mcpServers[name] = sandboxStdio(name, entry, root, entry.mounts);
  }
} catch {
  process.exit(1);
}
await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
let failureCode;
const result = await runMcpCommand(args, {
  cwd: join(root, "stdio"),
  agentDir,
  credentials,
  log: () => {},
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
