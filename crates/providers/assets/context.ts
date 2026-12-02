const prefix = "TILLER_CONTEXT ";

export default function contextMetrics(pi) {
  let resumed = false;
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
