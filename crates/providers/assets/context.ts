import { captureAssembly } from "./assembly.mjs";
import { pathToFileURL } from "node:url";

const prefix = "TILLER_CONTEXT ";

export default async function contextMetrics(pi) {
  let resumed = false;
  let request = 0;
  if (process.env.TILLER_CAPTURE_ASSEMBLY === "1" && process.env.WORKBENCH_PI_SDK) {
    try {
      const { convertToLlm } = await import(pathToFileURL(process.env.WORKBENCH_PI_SDK).href);
      pi.on("context_with_system", (event, ctx) => {
        const record = { request: ++request, model: ctx.model?.id, provider: ctx.model?.provider,
          ...captureAssembly(convertToLlm(event.messages)) };
        process.stderr.write("TILLER_PI_ASSEMBLY " + JSON.stringify(record) + "\n");
      });
    } catch {
      // Token metering remains available if a host does not supply a compatible Pi SDK.
    }
  }
  pi.on("session_start", (_event, ctx) => {
    resumed = ctx.sessionManager.getBranch().some(entry =>
      entry.type === "compaction" ||
      (entry.type === "message" && ["assistant", "user"].includes(entry.message.role)));
  });
  pi.on("agent_settled", (_event, ctx) => {
    const usage = ctx.getContextUsage();
    if (!ctx.model) return;
    const result = {
      model: ctx.model.id,
      provider: ctx.model.provider,
      context_window: usage?.contextWindow ?? ctx.model.contextWindow,
      context_tokens: usage?.tokens ?? null,
      resumed,
    };
    process.stderr.write(prefix + JSON.stringify(result) + "\n");
  });
}
