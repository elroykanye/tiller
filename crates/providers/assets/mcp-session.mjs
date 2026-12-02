import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { piMcp, sandboxStdio } from "./mcp.mjs";

const directory = process.env.TILLER_MCP_OPERATION;
const { sdk, credentials, root } = await piMcp();
const { createMcpExtension } = await import(sdk.href);
const { servers } = JSON.parse(await readFile(join(directory, "session.json"), "utf-8"));
for (const server of servers) {
  server.config = sandboxStdio(server.name, server.config, root, server.config.mounts);
}
delete process.env.TILLER_MCP_HOME;
delete process.env.TILLER_MCP_OPERATION;
const request = join(directory, "request.json");
const decision = join(directory, "decision.json");

async function approve(tool, input) {
  const nonce = randomUUID();
  try {
    const payload = JSON.stringify({ nonce, tool, input });
    if (Buffer.byteLength(payload) > 16384) return false;
    await writeFile(request + ".tmp", payload, { mode: 0o600 });
    await rename(request + ".tmp", request);
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      try {
        const response = JSON.parse(await readFile(decision, "utf-8"));
        return response.nonce === nonce && response.allow === true;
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
  createMcpExtension({
    credentials,
    loadConfig: () => ({ servers, autoEnableCodemode: false, errors: [] }),
    logPath: join(root, "mcp.log"),
    updateConfig: () => { throw new Error("Manage connectors in Tiller."); },
  })(pi);
  let previous = Promise.resolve();
  pi.on("tool_call", async ({ toolName, input }) => {
    if (["read", "edit", "write"].includes(toolName)) return;
    if (!toolName.startsWith("mcp__")) {
      return { block: true, reason: "This tool is outside the permissions for this turn." };
    }
    if (!pi.getActiveTools().includes(toolName)) {
      return { block: true, reason: "This connector tool is disabled for this project." };
    }
    const pending = previous.then(() => approve(toolName, input));
    previous = pending.catch(() => false);
    if (!await pending) return { block: true, reason: "Tiller did not receive approval for this connector action." };
  });
}
