// First import: reads and closes the provider-key fd before anything else runs.
import './provider-keys.mjs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {installProjectRules} from './project-rules.mjs';
import {installSkillToggles} from './skill-toggle.mjs';
import { observeCacheWarming } from './pi-cache.mjs';
import { observeCompactionProvider } from './pi-compaction-usage.mjs';
import { observedMcp, observedPackages, observedRules, packageSourceLabel } from './pi-inventory.mjs';
import { installLiveInputReceipts } from './live-input.mjs';

const sdkUrl = pathToFileURL(process.env.WORKBENCH_PI_SDK);
const { AgentSession, DefaultResourceLoader, SettingsManager, SessionManager } = await import(sdkUrl.href);
if(process.env.TILLER_NATIVE_SESSION_DIR){
  observeCompactionProvider(AgentSession);
  const {installNativeWriter}=await import('./native-writer.mjs');
  globalThis[Symbol.for('tiller.native.owner')]=installNativeWriter(SessionManager,process.env.TILLER_NATIVE_SESSION_DIR,process.env.TILLER_NATIVE_SURFACE);
  const originalPrompt = AgentSession.prototype.prompt;
  AgentSession.prototype.prompt = function(...args) {
    const lease = globalThis[Symbol.for('tiller.native.owner')];
    if (!lease.gateReady || !lease.pathGuardReady) throw Error('Managed session permissions failed to load. Reopen the session before sending.');
    return originalPrompt.apply(this,args);
  };
}
installProjectRules(DefaultResourceLoader,AgentSession);
installSkillToggles(DefaultResourceLoader,AgentSession);
const overrides = JSON.parse(process.env.TILLER_PI_OVERRIDES || '{}');
delete process.env.TILLER_PI_OVERRIDES;

if (process.env.TILLER_RPC_BOUNDARY === '1') {
  const { writeRawStdout } = await import(new URL('./core/output-guard.js', sdkUrl));
  const retryIds = new WeakMap();
  const cancelPrefix = '\0tiller:cancel-retry:';
  const emit = AgentSession.prototype._emit;
  AgentSession.prototype._emit = function (event) {
    if (event.type === 'auto_retry_start') {
      const tillerRetryId = randomUUID();
      retryIds.set(this, tillerRetryId);
      return emit.call(this, { ...event, tillerRetryId });
    }
    if (['turn_start', 'auto_retry_end', 'agent_settled'].includes(event.type)) retryIds.delete(this);
    return emit.call(this, event);
  };
  const steer = AgentSession.prototype.steer;
  AgentSession.prototype.steer = function (text, images, options) {
    if (options?.source !== 'rpc' || !text.startsWith(cancelPrefix)) {
      return steer.call(this, text, images, options);
    }
    if (!this.isRetrying || text.slice(cancelPrefix.length) !== retryIds.get(this)) {
      throw new Error('Pi is not waiting for that retry attempt.');
    }
    this.abortRetry();
    return 'handled';
  };
  const lease = globalThis[Symbol.for('tiller.native.owner')];
  if (lease) installLiveInputReceipts(AgentSession, lease);
  const scope = new AsyncLocalStorage();
  const binding = process.env.TILLER_CHAT_WORKFLOW_FILE;
  const fixedSocket = process.env.TILLER_CHAT_WORKFLOW;
  delete process.env.TILLER_CHAT_WORKFLOW_FILE;
  globalThis[Symbol.for('tiller.pi.workflow.current')] = () => {
    const turn = scope.getStore();
    return turn?.active ? turn.socket : undefined;
  };
  const prompt = AgentSession.prototype.prompt;
  AgentSession.prototype.prompt = async function (text, options) {
    if (options?.source !== 'rpc' || typeof options.preflightResult !== 'function') {
      return prompt.call(this, text, options);
    }
    const turn = { active: true, socket: fixedSocket };
    let success = false;
    try {
      if (binding) turn.socket = await readFile(binding, 'utf8');
      const result = await scope.run(turn, () => prompt.call(this, text, options));
      success = true;
      return result;
    } finally {
      turn.active = false;
      writeRawStdout(JSON.stringify({
        type: 'tiller_prompt_complete', success,
        session: this.sessionId, provider: this.model?.provider, model: this.model?.id,
        queued: this.pendingMessageCount,
      }) + '\n');
    }
  };
}

// Tiller settings are defaults: restore only project fields that overlap them.
// Pi does not apply project cache warming, so that field stays global.
function projectRuntimeOverrides(project, defaults) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const select = (local, general) => {
    const selected = {};
    for (const key of Object.keys(general)) {
      if (!Object.hasOwn(local, key)) continue;
      selected[key] = object(local[key]) && object(general[key])
        ? select(local[key], general[key]) : local[key];
    }
    return selected;
  };
  const { cacheWarming: _globalOnly, ...runtime } = defaults;
  return select(project, runtime);
}
function configure(settings) {
  settings.applyOverrides(overrides);
  settings.applyOverrides(projectRuntimeOverrides(settings.getProjectSettings(), overrides));
  return settings;
}

const create = SettingsManager.create;
SettingsManager.create = function (...args) {
  return configure(create.apply(this, args));
};
const reloadSettings = SettingsManager.prototype.reload;
SettingsManager.prototype.reload = async function (...args) {
  await reloadSettings.apply(this, args);
  configure(this);
};
const setProjectTrusted = SettingsManager.prototype.setProjectTrusted;
SettingsManager.prototype.setProjectTrusted = function (...args) {
  setProjectTrusted.apply(this, args);
  configure(this);
};
// Pi reads warming from global settings. Keep the desktop override in memory.
const getCacheWarmingMode = SettingsManager.prototype.getCacheWarmingMode;
SettingsManager.prototype.getCacheWarmingMode = function () {
  const mode = overrides.cacheWarming ?? getCacheWarmingMode.call(this);
  return mode === 'idle' && process.env.TILLER_CLI_TURN === '1' ? 'streaming' : mode;
};

function settingRows(settings, model) {
  const personal = settings.getGlobalSettings();
  const project = settings.getProjectSettings();
  const at = (document, path) => {
    let value = document;
    for (const key of path) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { masked:true };
      if (!Object.hasOwn(value,key)) return {};
      value = value[key];
    }
    return value === null ? { masked:true } : {value};
  };
  const row = (value, path, modelPath, globalOnly = false) => {
    const layers = [...(globalOnly ? [] : [['project',project]]), ['tiller',overrides], ['user',personal]];
    for (const location of modelPath ? [modelPath,path] : [path]) {
      for (const [source,document] of layers) {
        const configured = at(document,location);
        if (configured.masked) break;
        if (configured.value === undefined) continue;
        if (globalOnly && !['off','streaming','idle'].includes(configured.value)) break;
        return {value:value ?? null,source,scope:location===modelPath?'model':source==='project'?'project':'global'};
      }
    }
    return {value:value ?? null,source:'pi_default',scope:globalOnly?'global':'inherited'};
  };
  const result = {};
  const compact = settings.getCompactionSettings(model);
  for (const [field,value] of Object.entries(compact)) {
    const modelPath = model && field !== 'enabled' ? ['compaction','modelOverrides',`${model.provider}/${model.id}`,field] : undefined;
    const provenance = row(value,['compaction',field],modelPath);
    result[`compaction.${field}`] = {...provenance,
      ...(modelPath && provenance.scope==='model' ? {model:modelPath[2]} : {})};
  }
  for (const [field,value] of Object.entries(settings.getRetrySettings())) {
    result[`retry.${field}`] = row(value,['retry',field]);
  }
  for (const [field,value] of Object.entries(settings.getProviderRetrySettings())) {
    result[`retry.provider.${field}`] = row(value,['retry','provider',field]);
  }
  result.httpIdleTimeoutMs = row(settings.getHttpIdleTimeoutMs(),['httpIdleTimeoutMs']);
  result.websocketConnectTimeoutMs = row(settings.getWebSocketConnectTimeoutMs(),['websocketConnectTimeoutMs']);
  result.transport = row(settings.getTransport(),['transport']);
  const cache = row(settings.getCacheWarmingMode(),['cacheWarming'],undefined,true);
  const configured = overrides.cacheWarming ?? personal.cacheWarming;
  if (configured==='idle' && cache.value==='streaming') cache.runtime_note = 'Idle warming is disabled for this turn.';
  result.cacheWarming = cache;
  return result;
}
globalThis[Symbol.for('tiller.pi.runtime.setting-rows')] = settingRows;

function resource(kind, name, path, info = {}, description) {
  if (typeof path !== 'string' || path.length > 4096 || typeof name !== 'string') return null;
  return {
    kind, name: name.slice(0, 300), path,
    scope: info.scope,
    origin: info.origin,
    package_source: info.origin === 'package' ? packageSourceLabel(info.source) : undefined,
    status: 'loaded',
    description: typeof description === 'string' ? description.slice(0, 1000) : undefined,
  };
}

if (process.env.TILLER_PI_INVENTORY === '1' || process.env.TILLER_NATIVE_SESSION_DIR) {
  const { CacheWarmer } = await import(new URL('./core/cache-warmer.js', sdkUrl));
  observeCacheWarming(CacheWarmer);
}
if (process.env.TILLER_PI_INVENTORY === '1') {
  const { DefaultPackageManager } = await import(new URL('./core/package-manager.js', sdkUrl));
  const { findGitPaths } = await import(new URL('./core/footer-data-provider.js', sdkUrl));
  const { canonicalizePath } = await import(new URL('./utils/paths.js', sdkUrl));
  const resolutions = new WeakMap();
  const resolve = DefaultPackageManager.prototype.resolve;
  DefaultPackageManager.prototype.resolve = async function (...args) {
    const resolution = await resolve.apply(this, args);
    resolutions.set(this, resolution);
    return resolution;
  };
  const discoveredSources = new Map();
  const expandedSkills = new Set();
  globalThis[Symbol.for('tiller.pi.runtime.expanded-skills')] = expandedSkills;
  const expandSkill = AgentSession.prototype._expandSkillCommand;
  AgentSession.prototype._expandSkillCommand = function (text) {
    const expanded = expandSkill.call(this,text);
    if (text.startsWith('/skill:') && expanded !== text && expandedSkills.size < 128) {
      const skill = /^<skill name="[^"]+" location="([^"]+)">/.exec(expanded);
      if (skill && skill[1].length <= 1024) expandedSkills.add(skill[1]);
    }
    return expanded;
  };
  const nativeMcp = process.env.TILLER_NATIVE_MCP === '1';
  const { loadMcpConfig } = await import(new URL('./extensions/mcp/config.js', sdkUrl));
  if (nativeMcp) {
    const { McpServerConnection } = await import(new URL('./extensions/mcp/runtime.js', sdkUrl));
    const changed = McpServerConnection.prototype.changed;
    McpServerConnection.prototype.changed = function (...args) {
      process.stderr.write('TILLER_PI_MCP ' + JSON.stringify({
        kind:'MCP connection', name:this.entry.name, path:this.entry.source,
        scope:this.entry.scope, status:this.state,
      }) + '\n');
      return changed.apply(this,args);
    };
  }
  function reportInventory() {
    const rules = this.getAgentsFiles().agentsFiles;
    const extensions = this.getExtensions();
    const skills = this.getSkills();
    const prompts = this.getPrompts();
    const themes = this.getThemes();
    const resources = [
      ...rules.map(file => ({...resource('rule', basename(file.path), file.path),description:file.version?'SHA-256 '+file.version:undefined})),
      ...(this.tillerRuleDiagnostics||[]).map(row=>({...row,kind:'rule',name:basename(row.path),scope:'project'})),
      ...[this.getSystemPromptSource(), ...this.getAppendSystemPromptSources()].filter(Boolean)
        .map(file => resource('system prompt', basename(file.path), file.path)),
      ...extensions.extensions.map(item => resource('extension', basename(item.path), item.path, item.sourceInfo)),
      ...skills.skills.map(item => resource('skill', item.name, item.filePath, item.sourceInfo, item.description)),
      ...(this.tillerDisabledSkills||[]).map(item => ({...resource('skill', item.name, item.filePath, item.sourceInfo, item.description),status:'disabled',description:'Disabled for this project in Tiller.'})),
      ...prompts.prompts.map(item => resource('prompt', item.name, item.filePath, item.sourceInfo, item.description)),
      ...themes.themes.map(item => resource('theme', item.name, item.path ?? item.sourceInfo?.path, item.sourceInfo)),
    ].filter(Boolean);
    const mcpLoaded = nativeMcp && extensions.extensions.some(item => item.path === 'builtin:mcp');
    const mcp = observedMcp(this, loadMcpConfig, mcpLoaded);
    const diagnostics = [
      ...mcp.diagnostics,
      ...extensions.errors.filter(item => typeof item.path === 'string').map(item => ({kind:'extension',path:item.path,status:'failed',description:'Pi reported an error loading this extension.'})),
      ...(extensions.warnings || []).filter(item => typeof item.path === 'string').map(item => ({kind:'extension',path:item.path,status:'warning'})),
      ...[...skills.diagnostics,...prompts.diagnostics,...themes.diagnostics].map(item=>({
        kind:item.collision?.resourceType || 'resource', path: item.collision?.loserPath || item.path,
        selected_path:item.collision?.winnerPath,
        status:item.collision?'shadowed':item.type,
      })),
    ];
    const loadedSources = [...resources, ...diagnostics, ...mcp.resources].flatMap(item => [item.path, item.selected_path]);
    resources.push(...mcp.resources, ...observedRules(this, rules, findGitPaths, canonicalizePath));
    observedPackages(this.packageManager, resolutions.get(this.packageManager), resources, diagnostics, resource);
    globalThis[Symbol.for('tiller.pi.runtime.settings')] = this.settingsManager;
    globalThis[Symbol.for('tiller.pi.runtime.resources')] = this;
    const truncated = resources.length > 300 || diagnostics.length > 100;
    if (process.env.TILLER_RPC_BOUNDARY === '1' && !truncated) {
      const paths = new Set(loadedSources);
      for (const path of paths) {
        if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 || discoveredSources.has(path)) continue;
        if (discoveredSources.size >= 800) break;
        let stamp = null;
        try {
          const metadata = statSync(path, { bigint: true });
          stamp = `${metadata.dev}:${metadata.ino}:${metadata.ctimeNs}`;
        } catch {}
        discoveredSources.set(path, stamp);
      }
      const sources = discoveredSources.size < 800 ? Object.fromEntries(discoveredSources) : null;
      process.stderr.write('TILLER_PI_SOURCES ' + JSON.stringify(sources) + '\n');
    }
    process.stderr.write('TILLER_PI_INVENTORY ' + JSON.stringify({
      resources:resources.slice(0, 300),
      diagnostics:diagnostics.slice(0, 100),
      truncated,
      effective:{
        project_trusted:this.settingsManager.isProjectTrusted(),
        settings:settingRows(this.settingsManager),
        compaction:this.settingsManager.getCompactionSettings(),
        retry:this.settingsManager.getRetrySettings(),
        provider_retry:this.settingsManager.getProviderRetrySettings(),
        cache_warming:this.settingsManager.getCacheWarmingMode(),
        transport:this.settingsManager.getTransport(),
        http_idle_timeout_ms:this.settingsManager.getHttpIdleTimeoutMs(),
        websocket_connect_timeout_ms:this.settingsManager.getWebSocketConnectTimeoutMs(),
      },
    }) + '\n');
  }
  globalThis[Symbol.for('tiller.pi.runtime.reportInventory')] = reportInventory;
  const reload = DefaultResourceLoader.prototype.reload;
  DefaultResourceLoader.prototype.reload = async function (...args) {
    await reload.apply(this, args);
    reportInventory.call(this);
  };
  const extendResources = DefaultResourceLoader.prototype.extendResources;
  DefaultResourceLoader.prototype.extendResources = function (...args) {
    extendResources.apply(this, args);
    reportInventory.call(this);
  };
}
