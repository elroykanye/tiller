// Apply only to a private, disposable npm-ci staging tree. A failure must prevent archive publication.
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
if (!process.argv[2]) throw new Error('An isolated npm staging directory is required');
const stage = resolve(process.argv[2]);
const stageStat = await lstat(stage);
if (!stageStat.isDirectory() || stageStat.isSymbolicLink() || (stageStat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stageStat.uid !== process.getuid())) throw new Error('Pi staging directory must be private and owned');
const realStage = await realpath(stage);
const manifest = JSON.parse(await readFile(join(here, 'pi-turn-owner-1.4.0-modular.manifest.json'), 'utf8'));
const patch = await readFile(join(here, 'pi-turn-owner-1.4.0-modular.patch'), 'utf8');
const lock = JSON.parse(await readFile(join(stage, 'package-lock.json'), 'utf8'));
const declared = JSON.parse(await readFile(join(stage, 'package.json'), 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');
const packages = ['pi-coding-agent', 'pi-agent-core', 'pi-ai'];
const targets = [
  'pi-coding-agent/dist/core/agent-session.js',
  'pi-coding-agent/dist/modes/rpc/rpc-mode.js',
  'pi-coding-agent/dist/core/extensions/loader.js',
  'pi-coding-agent/dist/core/extensions/runner.js',
  'pi-agent-core/dist/agent.js',
  'pi-agent-core/dist/agent-loop.js',
  'pi-coding-agent/dist/core/model-runtime.js',
  'pi-ai/dist/api/lazy.js',
];
if (JSON.stringify(Object.keys(manifest.preimage_sha256)) !== JSON.stringify(targets) ||
    JSON.stringify(Object.keys(manifest.postimage_sha256)) !== JSON.stringify(targets) ||
    digest(patch) !== manifest.patch_sha256) throw new Error('Unexpected Pi patch targets or digest');
if (declared.dependencies?.['@earendil-works/pi-coding-agent'] !== '1.4.0' ||
    declared.dependencies?.['@earendil-works/pi-ai'] !== '1.4.0') throw new Error('Unexpected Pi package pins');
async function safeFile(relative) {
  let current = stage;
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid Pi staging path');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (index === parts.length - 1 ? !info.isFile() : !info.isDirectory())) throw new Error('Linked or invalid Pi staging path');
  }
  const physical = await realpath(current);
  if (!physical.startsWith(realStage + sep)) throw new Error('Pi path escapes its staging tree');
  return current;
}
for (const name of packages) {
  const packagePath = await safeFile(`node_modules/@earendil-works/${name}/package.json`);
  const pkg = JSON.parse(await readFile(packagePath, 'utf8'));
  const locked = lock.packages?.[`node_modules/@earendil-works/${name}`];
  if (pkg.name !== `@earendil-works/${name}` || pkg.version !== '1.4.0' ||
      manifest.packages?.[name]?.version !== '1.4.0' || locked?.version !== '1.4.0' ||
      locked.integrity !== manifest.packages[name].integrity) throw new Error(`Unexpected Pi package: ${name}`);
}

const lines = patch.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const prepared = [];
let cursor = 0;
for (const name of targets) {
  const prefix = `node_modules/@earendil-works/${name}`;
  if (lines[cursor++] !== `--- a/${prefix}\n` || lines[cursor++] !== `+++ b/${prefix}\n`) throw new Error('Unexpected Pi patch file');
  const path = await safeFile(prefix);
  const sourceText = await readFile(path, 'utf8');
  if (digest(sourceText) !== manifest.preimage_sha256[name]) throw new Error(`Pi preimage mismatch: ${name}`);
  const source = sourceText.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const output = [];
  let sourceIndex = 0, hunks = 0;
  while (cursor < lines.length && lines[cursor].startsWith('@@ ')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[cursor++]);
    if (!header) throw new Error('Invalid Pi patch hunk');
    const start = Number(header[1]) - 1;
    const oldCount = Number(header[2] ?? 1), newCount = Number(header[4] ?? 1);
    if (start < sourceIndex || start > source.length) throw new Error('Invalid Pi patch offset');
    output.push(...source.slice(sourceIndex, start));
    sourceIndex = start;
    if (output.length !== Number(header[3]) - 1) throw new Error('Invalid Pi patch output offset');
    let consumed = 0, produced = 0;
    while (cursor < lines.length && !lines[cursor].startsWith('@@ ') && !lines[cursor].startsWith('--- a/')) {
      const line = lines[cursor++], marker = line[0], text = line.slice(1);
      if (![' ', '+', '-'].includes(marker)) throw new Error('Invalid Pi patch line');
      if (marker !== '+') {
        if (source[sourceIndex++] !== text) throw new Error(`Pi patch context mismatch: ${name}`);
        consumed++;
      }
      if (marker !== '-') { output.push(text); produced++; }
    }
    if (consumed !== oldCount || produced !== newCount) throw new Error('Pi patch hunk count mismatch');
    hunks++;
  }
  if (!hunks) throw new Error('Empty Pi patch');
  output.push(...source.slice(sourceIndex));
  const text = output.join('');
  if (digest(text) !== manifest.postimage_sha256[name]) throw new Error(`Pi postimage mismatch: ${name}`);
  prepared.push({ path, text });
}
if (cursor !== lines.length) throw new Error('Unexpected Pi patch data');
for (const file of prepared) await writeFile(file.path, file.text);
