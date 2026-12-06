import { captureAssembly, findInstructionText, advertisedSkillPaths } from "./assembly.mjs";
import { writeSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const prefix = "TILLER_CONTEXT ";

export default async function contextMetrics(pi) {
  const selectedId = process.env.TILLER_SELECTED_MODEL;
  const selectedProvider = process.env.TILLER_SELECTED_PROVIDER;
  const verifyModel = (_event, ctx) => {
    if (selectedId && (ctx.model?.id !== selectedId || ctx.model?.provider !== selectedProvider)) {
      writeSync(2, "TILLER_MODEL_UNAVAILABLE\n");
      process.exit(78);
    }
  };
  if (selectedId) {
    pi.on("session_start", verifyModel);
    pi.on("before_provider_request", verifyModel);
  }
  if (process.env.TILLER_PI_INVENTORY === "1") {
    const inventory = (_event, ctx) => {
      const settings = globalThis[Symbol.for("tiller.pi.runtime.settings")];
      const modelOptions = ctx.model && settings?.getCompactionSettings(ctx.model);
      const settingRows = globalThis[Symbol.for("tiller.pi.runtime.setting-rows")];
      const sourceRows = settings && settingRows?.(settings,ctx.model);
      const active = new Set(pi.getActiveTools());
      const tools = pi.getAllTools();
      const resources = new Map();
      for (const server of pi.getMcpServers()) {
        resources.set(server.name, { kind:"MCP", name:server.name, status:"registered" });
      }
      for (const tool of tools) {
        const server = /^mcp__(.+?)__/.exec(tool.name)?.[1];
        if (!server) continue;
        if (active.has(tool.name)) resources.set(server,{kind:"MCP",name:server,status:"active"});
        else if (!resources.has(server)) resources.set(server,{kind:"MCP",name:server,status:"tools available"});
      }
      process.stderr.write("TILLER_PI_ACTIVE " + JSON.stringify({
        resources:[...resources.values()].slice(0,100),
        active_tools:[...active].slice(0,250),
        model:ctx.model?.id,provider:ctx.model?.provider,
        effective:modelOptions ? {model_compaction:modelOptions,settings:sourceRows} : undefined,
      }) + "\n");
    };
    pi.on("session_start", inventory);
    pi.on("before_provider_request", inventory);
  }
  function effectiveSettings(ctx) {
    const settings = globalThis[Symbol.for("tiller.pi.runtime.settings")];
    const compaction = settings?.getCompactionSettings(ctx.model);
    const retry = settings?.getRetrySettings();
    const provider = settings?.getProviderRetrySettings();
    return settings && {
        compaction_enabled: compaction.enabled,
        reserve_tokens: compaction.reserveTokens,
        keep_recent_tokens: compaction.keepRecentTokens,
        retry_enabled: retry.enabled,
        max_retries: retry.maxRetries,
        base_delay_ms: retry.baseDelayMs,
        max_agent_delay_ms: retry.maxAgentDelayMs,
        provider_retries: provider.maxRetries,
        provider_timeout_ms: provider.timeoutMs,
        max_provider_delay_ms: provider.maxRetryDelayMs,
        cache_warming: settings.getCacheWarmingMode(),
    };
  }
  let resumed = false;
  let settled = true;
  let request = 0;
  const observedTools = new Set<string>();
  const calledTools = new Set<string>();
  const failedTools = new Set<string>();
  const readSkills = new Set<string>();
  const noteTool = (set: Set<string>, name: unknown) => {
    if (typeof name === "string" && name.length <= 240 && set.size < 128) set.add(name);
  };
  const hasHistory = ctx => ctx.sessionManager.getBranch().some(entry =>
    entry.type === "compaction" ||
    (entry.type === "message" && ["assistant", "user"].includes(entry.message.role)));
  pi.on("input", (_event, ctx) => {
    if (!settled) return;
    resumed = hasHistory(ctx);
    request = 0;
    observedTools.clear();
    calledTools.clear();
    failedTools.clear();
    readSkills.clear();
    globalThis[Symbol.for("tiller.pi.runtime.expanded-skills")]?.clear();
  });
  pi.on("agent_start", () => { settled = false; });
  if (process.env.TILLER_CAPTURE_ASSEMBLY === "1" && process.env.WORKBENCH_PI_SDK) {
    try {
      const sdkUrl = pathToFileURL(process.env.WORKBENCH_PI_SDK);
      const { convertToLlm } = await import(sdkUrl.href);
      const aiManifest = findPackageJSON("@earendil-works/pi-ai", sdkUrl);
      const transcript = aiManifest && await import(new URL("./dist/utils/transcript.js", pathToFileURL(aiManifest)).href);
      pi.on("message_end", ({message}) => {
        if (message.role === "assistant" && Array.isArray(message.content)) {
          for (const part of message.content) {
            if (part.type === "toolCall") noteTool(calledTools, part.name);
          }
        } else if (message.role === "toolResult") {
          noteTool(calledTools, message.toolName);
          noteTool(message.isError ? failedTools : observedTools, message.toolName);
        }
      });
      pi.on("tool_result", event => {
        noteTool(calledTools, event.toolName);
        if (event.isError) {
          noteTool(failedTools, event.toolName);
          return;
        }
        noteTool(observedTools, event.toolName);
        if (event.toolName !== "read" || typeof event.input?.path !== "string" || readSkills.size >= 128) return;
        const loader = globalThis[Symbol.for("tiller.pi.runtime.resources")];
        const file = resolve(process.cwd(), event.input.path);
        if (loader?.getSkills().skills.some(skill => skill.filePath === file)) readSkills.add(file);
      });
      pi.on("context_with_system", (event, ctx) => {
        const messages = convertToLlm(event.messages);
        const loader = globalThis[Symbol.for("tiller.pi.runtime.resources")];
        const system = transcript?.getCurrentSystemMessage(messages);
        const flattenedText = system?.content ?? "";
        const skills = loader?.getSkills().skills ?? [];
        const invoked = globalThis[Symbol.for("tiller.pi.runtime.expanded-skills")] as Set<string> | undefined;
        const rules = findInstructionText(system?.sections ? system.sections.project_context ?? "" : flattenedText,
          loader?.getAgentsFiles().agentsFiles ?? [], Boolean(system?.sections));
        const advertised = advertisedSkillPaths(system?.sections ? system.sections.skills ?? "" : flattenedText);
        const observations = {
          runtime_settings: ctx.model && effectiveSettings(ctx),
          rule_paths: rules.map(rule=>rule.path),
          rule_text: rules,
          advertised_skills: skills
            .filter(skill => skill.name.length <= 240 && advertised.has(skill.filePath))
            .map(skill=>skill.name).slice(0,128),
          read_skills: [...new Set([...readSkills,...(invoked ?? [])])].filter(path=>path.length<=1024).slice(0,128),
          active_tools: pi.getActiveTools().filter(name=>name.length<=240).slice(0,128),
          declared_tools: transcript ? transcript.getCurrentTools(messages)
            .map(tool=>tool.name).filter(name=>name.length<=240).slice(0,128) : undefined,
          called_tools: [...calledTools],
          failed_tools: [...failedTools],
          completed_tools: [...observedTools],
        };
        const record = { request: ++request, model: ctx.model?.id, provider: ctx.model?.provider, observations,
          ...captureAssembly(messages) };
        process.stderr.write("TILLER_PI_ASSEMBLY " + JSON.stringify(record) + "\n");
      });
    } catch {
      // Token metering remains available if a host does not supply a compatible Pi SDK.
    }
  }
  pi.on("session_start", (_event, ctx) => {
    resumed = hasHistory(ctx);
  });
  pi.on("agent_settled", (_event, ctx) => {
    settled = true;
    const usage = ctx.getContextUsage();
    if (!ctx.model) return;
    const result = {
      runtime_settings: effectiveSettings(ctx),
      model: ctx.model.id,
      provider: ctx.model.provider,
      context_window: usage?.contextWindow ?? ctx.model.contextWindow,
      context_tokens: usage?.tokens ?? null,
      resumed,
    };
    process.stderr.write(prefix + JSON.stringify(result) + "\n");
  });
}
