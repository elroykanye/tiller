import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { piMcp, sandboxStdio } from "./mcp.mjs";
import { guardMcpToolDefinition, guardMcpTransport, isolatedTransport, redactKeyValues, safeToolDefinition, trackOAuthCredentials } from "./mcp-secrets.mjs";
import { approver } from "./mcp-approval.mjs";
import { prepareServers } from "./mcp-discovery.mjs";
import { watchStart, writeLeftOut } from "./mcp-left-out.mjs";

const directory = process.env.TILLER_MCP_OPERATION;
const { sdk, credentials, root, useAccount } = await piMcp();
const { createMcpExtension } = await import(sdk.href);
const { createDefaultTransport } = await import(new URL("extensions/mcp/runtime.js", sdk));
const { servers: saved, project } = JSON.parse(await readFile(join(directory, "session.json"), "utf-8"));
const { servers, secrets: secretValues, unavailable, keyless, reasons } = await prepareServers({sdk, root, servers:saved, project, useAccount, sandboxStdio});
export { unavailable };
const grants = new Map(servers.map(server => [server.name, server.config.exposure === 'direct' ? null : new Set(Object.keys(server.config.toolExposure ?? {}))]));
const revocable = new Set(saved.filter(({config}) => config.type === "pi" && config.scope === "project").map(server => server.name));
delete process.env.TILLER_MCP_HOME;
delete process.env.TILLER_MCP_OPERATION;
const approve = approver(directory, revocable);

export default function configure(pi) {
  if (keyless.length) pi.on("session_start", (_event, ctx) => ctx.ui.notify(
    `Not available in this terminal session: ${keyless.join(", ")}. ${keyless.length === 1 ? "It needs" : "They need"} a saved key, which only the Tiller window can use. Open this chat in Tiller to use ${keyless.length === 1 ? "it" : "them"}.`, "warning"));
  const identities = new Map();
  createMcpExtension({
    credentials: trackOAuthCredentials(credentials, secretValues),
    createTransport: (entry, cwd, auth) => {
      const local = !entry.config.url, set = reason => reasons.set(entry.name, reason);
      set(local ? "not-started" : "not-reached"); // Stands when not even a transport can be made.
      const raw = isolatedTransport(createDefaultTransport, entry, cwd, auth);
      const keyed = Object.keys(entry.config.headers ?? {}).some(name => /^authorization$/i.test(name));
      return watchStart(guardMcpTransport(raw, secretValues), {raw, local, keyed}, set);
    },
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
    if (server && typeof action === 'string' && (grants.get(server) === null || grants.get(server).has(action))) identities.set(definition.name, { server, action });
    else identities.delete(definition.name);
  } });
  // After Pi's own handler, which waits for the servers: what is still missing now is missing from this turn.
  pi.on("before_agent_start", () => writeLeftOut(directory, reasons).catch(() => {}));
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
    if (!connector) return {block:true,reason:"Tiller could not verify which connector owns this tool."};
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
