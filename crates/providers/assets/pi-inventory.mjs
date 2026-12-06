import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';

const ruleNames = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD'];

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function packageSourceLabel(source) {
  if (typeof source !== 'string') return undefined;
  return source.replace(/(https?:\/\/)[^/?#]*@/gi, '$1')
    .replace(/(https?:\/\/[^?#]+)\?[^#]*/gi, '$1')
    .slice(0,300);
}

export function observedRules(loader, loaded, findGitPaths, canonicalizePath) {
  const directories = new Set([loader.agentDir]);
  let folder = loader.cwd;
  for (let depth = 0; depth < 128; depth++) {
    directories.add(folder);
    const parent = dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  const selectedByFolder = new Map(loaded.map(file => [dirname(file.path), file.path]));
  let worktreeRule;
  let shadowedMainRule;
  const gitPaths = loaded.length ? findGitPaths(loader.cwd) : undefined;
  if (gitPaths) {
    const commonGitDir = canonicalizePath(gitPaths.commonGitDir);
    const worktree = canonicalizePath(gitPaths.repoDir);
    const main = dirname(commonGitDir);
    if (worktree.startsWith(`${main}${sep}`) && canonicalizePath(join(main,'.git')) === commonGitDir) {
      worktreeRule = loaded.find(file => canonicalizePath(dirname(file.path)) === worktree)?.path;
      if (worktreeRule) shadowedMainRule = join(main,basename(worktreeRule));
    }
  }
  const rows = [];
  for (const directory of directories) {
    const selected = selectedByFolder.get(directory);
    const rank = selected ? ruleNames.indexOf(basename(selected)) : -1;
    const scope = directory === loader.agentDir ? 'user' : directory === loader.cwd ? 'project' : 'ancestor';
    for (const [index, name] of ruleNames.entries()) {
      const path = join(directory, name);
      if (path === selected || !isFile(path)) continue;
      const shadowedByWorktree = shadowedMainRule && join(canonicalizePath(directory),name) === shadowedMainRule;
      const selectedPath = shadowedByWorktree ? worktreeRule : rank >= 0 && index > rank ? selected : undefined;
      rows.push({kind:'rule', name, path, scope, status:selectedPath ? 'shadowed' : 'skipped',
        selected_path:selectedPath,
        description:shadowedByWorktree ? 'Pi selected the linked worktree’s instruction file for this repository.'
          : selectedPath ? 'Pi selected a higher-priority instruction file in this directory.'
          : loader.noContextFiles ? 'Instruction file loading is off for this turn.' : 'Pi did not select this instruction file.'});
    }
  }
  return rows;
}

export function observedPackages(manager, resolution, resources, diagnostics, resource) {
  const resourceKey = (kind, path) => `${kind}\0${path}`;
  const observed = new Map([...diagnostics, ...resources].map(row => [resourceKey(row.kind, row.path), row]));
  const loadedPackages = new Set();
  for (const [list, kind] of Object.entries({extensions:'extension', skills:'skill', prompts:'prompt', themes:'theme'})) {
    for (const entry of resolution?.[list] ?? []) {
      const key = resourceKey(kind, entry.path);
      const current = observed.get(key);
      const base = resource(kind, basename(entry.path), entry.path, entry.metadata);
      if (!base) continue;
      if (current) {
        current.scope ??= base.scope;
        current.origin ??= base.origin;
        current.package_source ??= base.package_source;
        if (current.status === 'loaded' && base.package_source) {
          loadedPackages.add(resourceKey(base.scope, base.package_source));
        }
        continue;
      }
      resources.push({...base, status:entry.enabled ? 'skipped' : 'disabled',
        description:entry.enabled ? 'Pi resolved this resource but did not load it.' : 'Pi’s resolver marked this resource disabled.'});
    }
  }
  let configured;
  try {
    configured = manager.listConfiguredPackages();
  } catch {
    diagnostics.push({kind:'package',status:'failed',description:'Pi could not list the configured packages.'});
    return;
  }
  for (const item of configured) {
    const status = !item.installedPath ? 'unavailable'
      : loadedPackages.has(resourceKey(item.scope, packageSourceLabel(item.source))) ? 'loaded' : 'installed';
    resources.push({kind:'package',name:packageSourceLabel(item.source),path:item.installedPath,scope:item.scope,status,
      description:status === 'unavailable' ? 'Pi could not resolve an installed path for this package.'
        : status === 'installed' ? 'Pi resolved the package without loading any of its resources.' : undefined});
  }
}

export function observedMcp(loader, loadMcpConfig, enabled) {
  const projectTrusted = loader.settingsManager.isProjectTrusted();
  const globalPath = join(loader.agentDir, 'mcp.json');
  const projectPath = join(loader.cwd, '.pi', 'mcp.json');
  const config = loadMcpConfig({cwd:loader.cwd,agentDir:loader.agentDir,projectTrusted});
  const resources = config.servers.map(server => ({
    kind:'MCP configuration',name:server.name,path:server.source,selected_path:server.override,scope:server.scope,
    status:server.config.enabled === false ? 'disabled' : enabled ? 'configured' : 'skipped',
    description:server.config.enabled === false ? 'This server is disabled in Pi’s configuration.'
      : enabled ? undefined : 'Native MCP loading is off for this turn.',
  }));
  if (!projectTrusted && existsSync(projectPath)) {
    resources.push({kind:'MCP configuration',path:projectPath,scope:'project',status:'skipped',
      description:'Pi requires project trust to read this MCP configuration.'});
  }
  const diagnostics = [...new Set(config.errors.map(error => [globalPath,projectPath].find(path => error.startsWith(`${path}: `))))]
    .map(path => ({kind:'MCP configuration',path,status:'failed',description:'Pi could not read one or more entries in this MCP configuration.'}));
  return {resources, diagnostics};
}
