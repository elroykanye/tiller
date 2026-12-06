import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { DefaultPackageManager, SettingsManager, getAgentDir } = await import(pathToFileURL(process.env.WORKBENCH_PI_SDK).href);
const cwd = process.cwd();
const agentDir = getAgentDir();
const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
// Read project declarations, but never use a project-selected executable here.
settings.getNpmCommand = () => ['npm'];
const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: settings });
manager.getLegacyGlobalNpmInstallPath = () => undefined;
const request = JSON.parse(readFileSync(0, 'utf8'));
const historyPath = process.argv[2];
const resourceKinds = ['extensions', 'skills', 'prompts', 'themes'];
const scope = { local: true };
const packageSource = entry => typeof entry === 'string' ? entry : entry.source;
const packageKey = source => manager.getPackageIdentity(source, 'project');
const digest = value => createHash('sha256').update(value).digest('hex');

function loadHistory() {
  try { return JSON.parse(readFileSync(historyPath, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {};
  }
}

const history = loadHistory();
const projectKey = digest(cwd);
const packageHistory = history[projectKey] ?? {};

function saveHistory() {
  history[projectKey] = packageHistory;
  const temporary = historyPath + '.tmp';
  writeFileSync(temporary, JSON.stringify(history), { mode: 0o600 });
  renameSync(temporary, historyPath);
}


function requireReadable(manager) {
  if (manager.drainErrors().length) throw Error('Pi could not read or save the project package settings.');
}

async function flushPackages() {
  const expected = settings.getProjectSettings().packages ?? [];
  await settings.flush();
  requireReadable(settings);
  const fresh = SettingsManager.create(cwd,agentDir,{projectTrusted:true});
  requireReadable(fresh);
  if (JSON.stringify(fresh.getProjectSettings().packages ?? []) !== JSON.stringify(expected)) {
    throw Error('Pi did not persist this package operation. Refresh before retrying.');
  }
}

function disabled(entry) {
  return entry && typeof entry === 'object'
    && entry.autoload !== false
    && resourceKinds.every(kind => Array.isArray(entry[kind]) && entry[kind].length === 0);
}

function packageSnapshot(source, installedPath) {
  if (!installedPath) return {};
  const parsed = manager.parseSource(source);
  if (parsed.type === 'npm') {
    const version = JSON.parse(readFileSync(join(installedPath, 'package.json'), 'utf8')).version;
    if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?$/.test(version)) return {};
    return { version, pinned_source: `npm:${parsed.name}@${version}`, pinned: parsed.pinned };
  }
  if (parsed.type === 'git') {
    // Pi owns the clone and knows which refs resolve to it. Read its installed revision.
    const version = execFileSync('git', ['-C', installedPath, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!/^[a-f0-9]{40,64}$/.test(version)) return {};
    const identity = parsed.ref ? source.slice(0, -parsed.ref.length - 1) : source;
    return { version, pinned_source: `${identity}@${version}`, pinned: !!parsed.ref };
  }
  return {};
}

function isDirectFile(source) {
  const path=manager.getInstalledPath(source,'project');
  return !!path && statSync(path,{throwIfNoEntry:false})?.isFile();
}

function installed(source, location) {
  try { return packageSnapshot(source, manager.getInstalledPath(source, location)); }
  catch { return {}; }
}

function describe() {
  const declarations = {
    user: settings.getGlobalSettings().packages ?? [],
    project: settings.getProjectSettings().packages ?? [],
  };
  const configured = manager.listConfiguredPackages();
  const items = configured.slice(0, 250).map(item => {
    const entry = declarations[item.scope].find(entry => packageSource(entry) === item.source);
    const receipt = packageHistory[digest(packageKey(item.source))] ?? {};
    const { version, pinned } = installed(item.source, item.scope);
    return {
      source: item.source,
      scope: item.scope,
      installed_path: item.installedPath,
      version,
      pinned,
      status: disabled(entry) ? 'disabled' : item.installedPath ? 'available' : item.scope === 'user' ? 'unverified' : 'missing',
      can_change_version: item.scope === 'project' && ['git', 'npm'].includes(manager.parseSource(item.source).type),
      rollback: item.scope === 'project' ? receipt.rollback : undefined,
    };
  });
  for (const receipt of Object.values(packageHistory)) {
    const entry = receipt.disabled_file;
    if (!entry || items.length >= 250) continue;
    const source = packageSource(entry);
    if (configured.some(item => item.scope === 'project' && item.source === source)) continue;
    items.push({
      source, scope:'project', installed_path:manager.getInstalledPath(source,'project'),
      status:'disabled', can_change_version:false,
    });
  }
  return items;
}

function selectedProject() {
  const packages = settings.getProjectSettings().packages ?? [];
  const index = packages.findIndex(entry => packageSource(entry) === request.source);
  const key = digest(packageKey(request.source));
  const receipt = packageHistory[key] ?? {};
  const entry = packages[index] ?? receipt.disabled_file;
  if (!entry || packageSource(entry)!==request.source) throw Error('Refresh the list and select a package declared in this project.');
  return { index, entry, key, receipt };
}

async function saveDeclaration(target, replace) {
  await settings.reload();
  requireReadable(settings);
  const packages = settings.getProjectSettings().packages ?? [];
  const index = packages.findIndex(entry => packageSource(entry) === packageSource(target));
  if (index < 0 || JSON.stringify(packages[index]) !== JSON.stringify(target)) {
    throw Error('The package declaration changed during this operation. Refresh the list before retrying.');
  }
  if (replace === undefined) packages.splice(index,1);
  else packages[index] = replace;
  settings.setProjectPackages(packages);
  await flushPackages();
}

try {
  let message;
  requireReadable(settings);
  if (request.action === 'install') {
    if ((settings.getProjectSettings().packages ?? []).some(entry=>packageKey(packageSource(entry))===packageKey(request.source))) {
      throw Error('This package is already declared. Use Update or Set version or ref.');
    }
    await manager.installAndPersist(request.source, scope);
    await flushPackages();
    const receipt = packageHistory[digest(packageKey(request.source))];
    if (receipt?.disabled_file) {
      delete receipt.disabled_file;
      saveHistory();
    }
    message = 'Pi installed the package for this project.';
  } else if (request.action !== 'list') {
    const { index, entry, key, receipt } = selectedProject();
    if (request.action === 'remove') {
      if (index >= 0) {
        await manager.removeAndPersist(request.source, scope);
        await flushPackages();
      }
      delete packageHistory[key];
      saveHistory();
      message = 'Pi removed the package from this project.';
    } else if (request.action === 'set_enabled') {
      const source = packageSource(entry);
      if (index < 0 && request.enabled && receipt.disabled_file) {
        const packages = settings.getProjectSettings().packages ?? [];
        settings.setProjectPackages([...packages, receipt.disabled_file]);
        await flushPackages();
        delete receipt.disabled_file;
      } else if (index >= 0 && !request.enabled && manager.parseSource(source).type === 'local'
          && isDirectFile(source)) {
        if (manager.listConfiguredPackages().some(item => item.scope==='user'
            && manager.getPackageIdentity(item.source,'user')===packageKey(source))) {
          throw Error('This file is also declared in your Pi user settings.');
        }
        receipt.disabled_file = entry;
        packageHistory[key] = receipt;
        saveHistory();
        await saveDeclaration(entry, undefined);
      } else if (index < 0) {
        // The direct-file declaration is already disabled.
      } else if (request.enabled && disabled(entry)) {
        await saveDeclaration(entry, receipt.before_disabled ?? source);
        delete receipt.before_disabled;
      } else if (!request.enabled && !disabled(entry)) {
        const blocked = { source, ...Object.fromEntries(resourceKinds.map(kind => [kind, []])) };
        receipt.before_disabled = entry;
        packageHistory[key] = receipt;
        saveHistory();
        await saveDeclaration(entry, blocked);
      }
      packageHistory[key] = receipt;
      saveHistory();
      message = request.enabled ? 'Pi will load the enabled package resources on its next turn.' : 'Pi will skip this package’s resources on its next turn.';
    } else {
      const source = packageSource(entry);
      const active = installed(source, 'project');
      const target = request.action === 'rollback' ? receipt.rollback : request.target;
      if (request.action !== 'update' && (typeof target !== 'string' || packageKey(target) !== packageKey(source))) {
        throw Error('Choose a version or ref of the same package.');
      }
      if (!active.pinned_source) throw Error('Pi could not record the installed revision for rollback.');
      if (request.action === 'update' && active.pinned) throw Error('Choose a new version or ref to move a pinned package.');
      // Save the immutable prior revision before the network operation; it remains
      // available for explicit recovery if Pi reports a partial install or a timeout.
      const previousRollback = receipt.rollback;
      receipt.rollback = active.pinned_source;
      packageHistory[key] = receipt;
      saveHistory();
      if (request.action === 'update') {
        // update() also changes matching user-wide installs. Use Pi's scoped updater.
        await manager.updateConfiguredSources([{ source, scope: 'project' }]);
        if (installed(source,'project').version === active.version) {
          receipt.rollback = previousRollback;
          saveHistory();
        }
      } else if (request.action === 'change_version' || request.action === 'rollback') {
        await manager.install(target, scope);
        const normalized = manager.normalizePackageSourceForSettings(target, 'project');
        const declaration = typeof entry === 'string' ? normalized : { ...entry, source: normalized };
        await saveDeclaration(entry, declaration);
        if (receipt.before_disabled) {
          receipt.before_disabled = typeof receipt.before_disabled === 'string' ? normalized : {...receipt.before_disabled,source:normalized};
          saveHistory();
        }
      } else {
        throw Error('Unknown Pi package operation.');
      }
      message = request.action === 'rollback' ? 'Pi restored the saved package revision.' : 'Pi applied the requested package version.';
    }
  }
  await settings.reload();
  requireReadable(settings);
  console.log(JSON.stringify({ packages:describe(), message }));
} catch (error) {
  console.log(JSON.stringify({ error:String(error.message ?? error).slice(0, 400) }));
}
