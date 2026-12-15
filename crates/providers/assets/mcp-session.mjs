import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { piMcp, sandboxStdio } from "./mcp.mjs";
import { configSecretValues, guardMcpToolDefinition, guardMcpTransport, isolatedTransport, readKeyBundle, redactKeyValues, resolveKeyRefs, safeToolDefinition, trackOAuthCredentials } from "./mcp-secrets.mjs";
import { resolvePiReference } from "./mcp-discovery.mjs";

const directory = process.env.TILLER_MCP_OPERATION;
const { sdk, credentials, root, useAccount } = await piMcp();
const { createMcpExtension } = await import(sdk.href);
const { createDefaultTransport } = await import(new URL("extensions/mcp/runtime.js", sdk));
const { servers, project } = JSON.parse(await readFile(join(directory, "session.json"), "utf-8"));
const piRoot = process.env.TILLER_PI_PROJECT_ROOT;
const piTrusted = process.env.TILLER_PI_PROJECT_TRUST === "allow";
delete process.env.TILLER_PI_PROJECT_ROOT;
delete process.env.TILLER_PI_PROJECT_TRUST;
const piServers = servers.filter(server => server.config.type === "pi");
const piSecretValues = [];
if (piServers.length) {
  if (!piRoot) throw new Error("The Pi connector project is unavailable.");
  const [{getAgentDir}, {loadMcpConfig}] = await Promise.all([
    import(new URL("config.js", sdk)), import(new URL("extensions/mcp/config.js", sdk)),
  ]);
  const loaded = loadMcpConfig({agentDir:getAgentDir(), cwd:piRoot, projectTrusted:piTrusted});
  for (const server of piServers) {
    server.config = resolvePiReference(server.config, loaded, project, piTrusted);
    piSecretValues.push(...configSecretValues(server.config));
  }
}
const socket = process.env.TILLER_MCP_KEY_SOCKET;
const nonce = process.env.TILLER_MCP_KEY_NONCE;
delete process.env.TILLER_MCP_KEY_SOCKET;
delete process.env.TILLER_MCP_KEY_NONCE;
const hasKeyRefs = servers.some(server => Object.keys(server.config.headerKeyRefs ?? {}).length || Object.keys(server.config.envKeyRefs ?? {}).length);
const keys = hasKeyRefs ? await readKeyBundle(socket, nonce) : {};
const secretValues = [...Object.values(keys), ...piSecretValues];
const grants = new Map(servers.map(server => [server.name, new Set(Object.keys(server.config.toolExposure ?? {}))]));
for (const server of servers) {
  server.config = await resolveKeyRefs(server.config, async name => keys[name]);
  useAccount(server.name, server.config);
  server.config = sandboxStdio(server.name, server.config, root, server.config.mounts);
}
for (const name of Object.keys(keys)) delete keys[name];
delete process.env.TILLER_MCP_HOME;
delete process.env.TILLER_MCP_OPERATION;
const request = join(directory, "request.json");
const decision = join(directory, "decision.json");

async function approve(tool, input, connector) {
  const nonce = randomUUID();
  try {
    const payload = JSON.stringify({ nonce, tool, input });
    if (Buffer.byteLength(payload) > 16384) return {reason:"Connector arguments exceed the 16 KiB approval limit."};
    await writeFile(request + ".tmp", connector ? JSON.stringify({ nonce, tool, input, connector }) : payload, { mode: 0o600 });
    await rename(request + ".tmp", request);
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      try {
        const response = JSON.parse(await readFile(decision, "utf-8"));
        if (response.nonce !== nonce) return {reason:"Connector approval belongs to another request."};
        if (response.allow === true) return {nonce};
        if (response.allow === false) return {reason:"The user denied this connector action.",denied:true};
        return {reason:"The connector decision was invalid."};
      } catch (error) {
        if (error.code !== "ENOENT") return {reason:"Tiller could not verify the connector decision."};
      }
      await delay(250);
    }
    return {reason:"Connector approval expired after 75 seconds."};
  } catch {
    return {reason:"Tiller could not create the connector approval request."};
  } finally {
    await rm(request, { force: true }).catch(() => {});
    await rm(decision, { force: true }).catch(() => {});
  }
}

export default function configure(pi) {
  const identities = new Map();
  createMcpExtension({
    credentials: trackOAuthCredentials(credentials, secretValues),
    createTransport: (entry, cwd, auth) => guardMcpTransport(isolatedTransport(createDefaultTransport, entry, cwd, auth), secretValues),
    loadConfig: () => ({ servers, autoEnableCodemode: false, errors: [] }),
    // Provider notifications can echo credentials; do not persist them.
    logPath: "/dev/null",
    updateConfig: () => { throw new Error("Manage connectors in Tiller."); },
  })({ ...pi, registerTool(definition) {
    if (!safeToolDefinition(definition, secretValues)) return;
    pi.registerTool(guardMcpToolDefinition(definition, secretValues));
    // Pi supplies the exact server alias and server/action label on the registered definition.
    // The model-facing name alone can be shortened or ambiguous after normalization.
    const server = definition.namespace?.aliases?.find(alias => grants.has(alias));
    const prefix = `${server}/`;
    const action = definition.label?.startsWith(prefix) ? definition.label.slice(prefix.length) : undefined;
    if (server && grants.get(server).has(action)) identities.set(definition.name, { server, action });
    else identities.delete(definition.name);
  } });
  let previous = Promise.resolve();
  const approved = new Map();
  pi.on("tool_result", event => {
    if (!event.toolName.startsWith("mcp__")) return;
    return {
      content: redactKeyValues(event.content, secretValues),
      structuredContent: redactKeyValues(event.structuredContent, secretValues),
      details: null,
    };
  });
  pi.on("tool_result", async ({ toolCallId, isError }) => {
    const nonce = approved.get(toolCallId);
    if (!nonce) return;
    approved.delete(toolCallId);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(project)) return;
    const history = join(root, "history", project);
    const outcome = join(history, nonce + ".result.json");
    const temporary = outcome + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(isError ? "reported_error" : "reported_success"), { mode: 0o600, flag: "wx", flush: true });
      await rename(temporary, outcome);
      const directory = await open(history, "r");
      await directory.sync().finally(() => directory.close());
    } catch {
      // An unavailable outcome record does not change the result of a call already made.
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  });
  pi.on("tool_call", async ({ toolName, toolCallId, input }) => {
    if (process.env.TILLER_NATIVE_SESSION_DIR && globalThis[Symbol.for('tiller.native.owner')]?.tools?.has(toolName)) return;
    if (process.env.TILLER_CHAT_TOOLS && ["tiller_list_chats", "tiller_ask_chat","tiller_reply_peer", "tiller_start_task", "tiller_background_check","tiller_task_status","tiller_stop_task", "tiller_ask_user", "tiller_watch_file", "tiller_read_memory","tiller_save_memory", "tiller_pace_loop","tiller_spawn_agent","tiller_list_cluster","tiller_draft_outbound"].includes(toolName)) return;
    if (["read", "edit", "write", "ls", "grep"].includes(toolName)) return;
    if (!toolName.startsWith("mcp__")) {
      return { block: true, reason: "This tool is outside the permissions for this turn." };
    }
    if (!pi.getActiveTools().includes(toolName)) {
      return { block: true, reason: "This connector tool is disabled for this project." };
    }
    const connector = identities.get(toolName);
    const pending = previous.then(() => approve(toolName, input, connector));
    previous = pending.catch(() => false);
    const outcome = await pending;
    if (!outcome.nonce) {
      if (outcome.denied && process.env.TILLER_NATIVE_SESSION_DIR) {
        pi.appendEntry("tiller.permission-denied",{tool:toolName,call:toolCallId,reason:outcome.reason});
      }
      return {block:true,reason:outcome.reason};
    }
    approved.set(toolCallId,outcome.nonce);
  });
}
