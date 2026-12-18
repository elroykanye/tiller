import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const overridesDir = join(repo, 'packaging/third-party');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const overrides = readJson(join(overridesDir, 'index.json'));
const noticeName = /^(?:(?:licen[sc]es?|notices?|copying|copyright|unlicense)(?:$|[._ -])|third[._ -]party)/i;
const noticeFiles = new Map();
const missing = [];

function filesIn(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes:true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...filesIn(path));
    else if (entry.isFile() || (entry.isSymbolicLink() && statSync(path).isFile())) files.push(path);
  }
  return files.sort();
}

function namedNotices(directory) {
  return readdirSync(directory, { withFileTypes:true })
    .filter(entry => noticeName.test(entry.name))
    .flatMap(entry => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return filesIn(path);
      return statSync(path).isFile() ? [path] : [];
    })
    .sort();
}

function includeNotice(path) {
  const bytes = readFileSync(path);
  if (!bytes.length) throw new Error(`Empty notice file: ${path}`);
  const id = createHash('sha256').update(bytes).digest('hex');
  if (!noticeFiles.has(id)) noticeFiles.set(id, bytes);
  return id;
}

function checkedNotice(directory, path) {
  const resolved = realpathSync(path);
  const name = relative(realpathSync(directory),resolved);
  if (name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
    throw new Error(`A notice path escapes its package: ${relative(directory,path)}`);
  }
  return includeNotice(resolved);
}

function component(ecosystem, name, version, license, source, directory, explicitLicense) {
  const id = `${name}@${version}`;
  const files = new Set(namedNotices(directory));
  // Next also vendors dependencies under dist/compiled, outside the npm graph.
  if (ecosystem==='npm' && name==='next') {
    for (const path of filesIn(join(directory,'dist/compiled'))) {
      if (noticeName.test(basename(path))) files.add(path);
    }
  }
  const override = overrides[ecosystem]?.[id];
  if (explicitLicense) files.add(join(directory, explicitLicense));
  for (const path of override?.packageFiles ?? []) files.add(join(directory,path));
  const references = [...files].map(path => [relative(directory,path),checkedNotice(directory,path)]);
  for (const {file, origin} of override?.files ?? []) {
    if (basename(file) !== file) throw new Error(`Invalid upstream notice path for ${id}`);
    references.push([`${file} (${origin})`, checkedNotice(overridesDir,join(overridesDir,file))]);
  }
  if (!references.length && !override?.note) missing.push(`${ecosystem} ${id}`);
  return { id, license, source, references, note:override?.note };
}

function cargoComponents() {
  const rustc = process.env.RUSTC || 'rustc';
  const compiler = execFileSync(rustc, ['-vV'], { cwd:repo, encoding:'utf8' });
  const target = compiler.match(/^host: (\S+)$/m)?.[1];
  const version = compiler.match(/^release: (\S+)$/m)?.[1];
  const commit = compiler.match(/^commit-hash: ([a-f0-9]+)$/m)?.[1];
  if (!target || !version) throw new Error('Could not determine the native Rust target and version.');
  const {packages, resolve} = JSON.parse(execFileSync('cargo',
    ['metadata', '--locked', '--format-version', '1', '--filter-platform', target],
    { cwd:repo, encoding:'utf8', maxBuffer:16*1024*1024, stdio:['ignore','pipe','inherit'] }));
  const desktop = packages.find(pkg => pkg.name === 'tiller-desktop' && !pkg.source);
  const nodes = new Map(resolve.nodes.map(node => [node.id,node]));
  const pending = [desktop.id];
  const reachable = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const dependency of nodes.get(id).deps) {
      if (dependency.dep_kinds.some(kind => kind.kind === null)) pending.push(dependency.pkg);
    }
  }
  const dependencies = packages.filter(pkg => pkg.source && reachable.has(pkg.id)).map(pkg =>
    component('cargo',pkg.name,pkg.version,pkg.license,
      `https://crates.io/crates/${pkg.name}/${pkg.version}`,dirname(pkg.manifest_path),pkg.license_file));
  const sysroot = execFileSync(rustc, ['--print','sysroot'], { cwd:repo, encoding:'utf8' }).trim();
  const copyright = join(sysroot,'share/doc/rust/COPYRIGHT-library.html');
  const standardLibrary = {
    id: `rust-std@${version}`,
    license: 'MIT OR Apache-2.0 (see standard-library attribution for exceptions)',
    source: `https://github.com/rust-lang/rust/tree/${commit??version}/library`,
    references: [],
  };
  if (existsSync(copyright)) {
    standardLibrary.references.push(['COPYRIGHT-library.html',checkedNotice(sysroot,copyright)]);
  } else {
    standardLibrary.note = 'This toolchain does not install the Rust standard-library copyright file. The source link identifies the toolchain release.';
  }
  return [standardLibrary,...dependencies];
}

function npmComponents(project, embeddedBrowser, directory=join(repo,project)) {
  const result = [];
  for (const [key, entry] of Object.entries(readJson(join(repo,project,'package-lock.json')).packages)) {
    if (!key) continue;
    // A local package (file:) is locked twice: as a link under node_modules with no version, and under its own folder
    // with one. The folder's entry is checked and listed; the link adds nothing.
    if (entry.link) continue;
    // Test tools (vitest, jsdom, testing-library) are not part of the static export.
    if (embeddedBrowser && entry.dev) continue;
    const path = join(directory,key);
    const manifest = join(path,'package.json');
    if (!existsSync(manifest)) {
      if (entry.optional || entry.dev) continue;
      throw new Error(`Locked package ${key} is missing under ${project}.`);
    }
    const pkg = readJson(manifest);
    if (entry.version !== pkg.version) {
      throw new Error(`Installed ${pkg.name}@${pkg.version} differs from the lockfile (${entry.version}).`);
    }
    // Static browser export does not ship Next's environment loader, native compiler or server image optimizer.
    if (embeddedBrowser && /^(?:@img\/|@next\/swc-|@next\/env$|sharp$)/.test(pkg.name)) continue;
    result.push(component('npm',pkg.name,pkg.version,
      typeof pkg.license==='string'?pkg.license:pkg.license?.type,
      entry.resolved??`https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,path));
  }
  return [...new Map(result.map(entry=>[entry.id,entry])).values()];
}

const sections = [
  ['Rust desktop dependencies', cargoComponents()],
  ['Bundled Pi and Node.js dependencies', npmComponents('crates/desktop/pi', false, process.argv[2])],
  ['Dependencies for the embedded browser interface', npmComponents('web', true)],
];
if (missing.length) {
  throw new Error(`No notice file for:\n  ${[...new Set(missing)].sort().join('\n  ')}`);
}

process.stdout.write(
  'Tiller\nSource: https://github.com/elroykanye/tiller\n\n' +
  'Third-party notices for the Linux desktop build. Package versions are from Cargo and npm.\n' +
  'The browser dependency inventory includes sources used to build the static interface.\n' +
  'Operating system libraries retain the notices provided by their own packages.\n' +
  'Upstream notes identify exceptions where the published package omits a notice.\n',
);
const projectLicense = includeNotice(join(repo,'LICENSE'));
process.stdout.write(`\nTiller project license: ${projectLicense}\n`);
for (const [section, components] of sections) {
  process.stdout.write(`\n## ${section}\n`);
  for (const { id, license, source, references, note } of components.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    process.stdout.write(`\n${id}\nLicense: ${license??'See notice'}\nSource: ${source}\n`);
    if (note) process.stdout.write(`Upstream note: ${note}\n`);
    for (const [name, notice] of references) process.stdout.write(`  ${name}: ${notice}\n`);
  }
}
for (const id of [...noticeFiles.keys()].sort()) {
  process.stdout.write(`\n===== ${id} =====\n`);
  process.stdout.write(noticeFiles.get(id));
  process.stdout.write('\n');
}
