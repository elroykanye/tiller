import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { piMcp, sandboxStdio } from "./mcp.mjs";

const directory = process.env.TILLER_MCP_OPERATION;
const { sdk, credentials, root } = await piMcp();
const { createMcpExtension } = await import(sdk.href);
const { servers, project } = JSON.parse(await readFile(join(directory, "session.json"), "utf-8"));
const grants = new Map(servers.map(server => [server.name, new Set(Object.keys(server.config.toolExposure ?? {}))]));
for (const server of servers) {
  server.config = sandboxStdio(server.name, server.config, root, server.config.mounts);
}
delete process.env.TILLER_MCP_HOME;
delete process.env.TILLER_MCP_OPERATION;
const request = join(directory, "request.json");
const decision = join(directory, "decision.json");

async function approve(tool, input, connector) {
  const nonce = randomUUID();
  try {
    const payload = JSON.stringify({ nonce, tool, input });
    if (Buffer.byteLength(payload) > 16384) return false;
    await writeFile(request + ".tmp", connector ? JSON.stringify({ nonce, tool, input, connector }) : payload, { mode: 0o600 });
    await rename(request + ".tmp", request);
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      try {
        const response = JSON.parse(await readFile(decision, "utf-8"));
        return response.nonce === nonce && response.allow === true ? nonce : undefined;
      } catch (error) {
        if (error.code !== "ENOENT") return false;
      }
      await delay(250);
    }
    return false;
  } catch {
    return false;
  } finally {
    await rm(request, { force: true }).catch(() => {});
    await rm(decision, { force: true }).catch(() => {});
  }
}

export default function configure(pi) {
  const identities = new Map();
  createMcpExtension({
    credentials,
    loadConfig: () => ({ servers, autoEnableCodemode: false, errors: [] }),
    logPath: join(root, "mcp.log"),
    updateConfig: () => { throw new Error("Manage connectors in Tiller."); },
  })({ ...pi, registerTool(definition) {
    pi.registerTool(definition);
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
    if (["read", "edit", "write"].includes(toolName)) return;
    if (!toolName.startsWith("mcp__")) {
      return { block: true, reason: "This tool is outside the permissions for this turn." };
    }
    if (!pi.getActiveTools().includes(toolName)) {
      return { block: true, reason: "This connector tool is disabled for this project." };
    }
    const connector = identities.get(toolName);
    const pending = previous.then(() => approve(toolName, input, connector));
    previous = pending.catch(() => false);
    const nonce = await pending;
    if (!nonce) return { block: true, reason: "Tiller did not receive approval for this connector action." };
    approved.set(toolCallId, nonce);
  });
}
