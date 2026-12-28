#!/usr/bin/env node
// Copies the `yaml` package's compiled read path into the plugin, where it is the plugin's own file like any other.
//
// **Why a copy and not a dependency.** `plugins/aidrian/lib/` runs from the installed plugin, and two of the three
// hosts install that plugin as a Git checkout with no `node_modules` beside it: `claude plugin install` and
// `codex plugin marketplace` clone the repository, and nothing runs `npm install` for either, so a bare
// `import 'yaml'` throws ERR_MODULE_NOT_FOUND in every hook that loads it. Only OpenCode installs the plugin folder
// as a package, where a dependency would resolve. A `dependencies` entry would therefore work on one host and break
// the other two, so the parser is carried in the plugin instead (docs/working-agreement.md).
//
// The copy is byte for byte, and `--check` compares it against the installed package, so the vendored tree cannot
// drift from the version `package.json` pins: raise the pin, run `npm ci`, run this script, and commit what changes.
// Only the compiled CommonJS of the read path is taken -- no `.d.ts`, no CLI, no browser build, and no file of the
// package's own test harness, since nothing in the carried tree requires one. The plugin folder declares no `type`,
// so `.js` there is CommonJS and `createRequire` loads this tree as the package's own files do.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_RELATIVE = 'plugins/aidrian/lib/vendor/yaml';
export const VENDOR = path.join(ROOT, VENDOR_RELATIVE);
const PINNED = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies.yaml;

// Every file of the package this plugin carries: the compiled CommonJS of the read path, and the licence it ships
// under, which the copy must carry with it (ISC, attribution only). The extension filter already leaves out the CLI,
// which the package ships as `dist/cli.mjs`; `dist/test-events.js` is named because it is `.js` and nothing in the
// carried tree requires it, so carrying it would put a file in the plugin that no code of the plugin can reach.
const UNWANTED = new Set([path.join('dist', 'test-events.js')]);
const wanted = (relative) => relative === 'LICENSE'
  || (relative.startsWith(`dist${path.sep}`) && relative.endsWith('.js') && !UNWANTED.has(relative));

// Every entry under `dir` that is not a directory, with whether it is a **regular** file. A symbolic link is reported
// rather than followed: `readFileSync` follows one, so a carried file replaced by a link to the installed package, or
// to anything else on the machine, compares byte for byte with the pin while carrying none of those bytes -- and a
// checkout of this repository on a host with no `node_modules`, which is the whole reason for the copy, then holds a
// link to nothing.
const walk = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full, base) : [{ relative: path.relative(base, full), regular: entry.isFile() }];
});

// Where the installed `yaml` package is, by Node's own resolution rather than a guessed path: { from } or the one line
// saying which read failed. The pin itself is one of those reads -- a `package.json` raised without a re-vendor leaves
// nothing to compare the copy against -- and it is **reported**, never raised: a reader that cannot read says which
// read failed and names what clears it, and a stack trace from a check says neither (docs/working-agreement.md).
function installed() {
  let manifest;
  try {
    manifest = createRequire(import.meta.url).resolve('yaml/package.json');
  } catch {
    return { problem: 'the yaml package is not installed, so there is nothing to compare the copy with: run npm ci' };
  }
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  if (version !== PINNED) return { problem: `package.json pins yaml ${PINNED} and ${version} is installed: run npm ci` };
  return { from: path.dirname(manifest) };
}

// The files the copy holds, as `relative path -> bytes`, read from the installed package: { files } or { problem }.
function source() {
  const { from, problem } = installed();
  if (problem) return { problem };
  const files = new Map();
  for (const { relative } of walk(from).filter(({ relative }) => wanted(relative))) {
    files.set(relative, readFileSync(path.join(from, relative)));
  }
  if (!files.has(path.join('dist', 'index.js'))) return { problem: `no dist/index.js in ${from}` };
  return { files };
}

// The first directory component between the repository root and the carried tree that is not a real directory, as
// `{ at, problem }` naming it, or `{}` -- and `{ absent: true }` where a component simply is not there yet.
//
// **Every component, asked with `lstatSync` and never `statSync`.** `walk` reports a link where a carried *file*
// belongs, but `readdirSync` and `statSync` follow one at **any** directory above them, measured: with
// `plugins/aidrian/lib/vendor` a link to another tree, `statSync` reports a directory, `readdirSync` lists through it
// and `readFileSync` returns that tree's bytes. So a link anywhere on this path reads through to another checkout's
// matching copy -- which is the case that **passes**, since those bytes compare byte for byte with the pin while this
// repository carries none of them and a clean checkout on a host with no `node_modules` holds a link to nothing. That
// is the very thing the copy exists to prevent.
//
// The path is walked rather than one component named, because that defect has been found at three different
// components: a carried file, the tree's own root, and `plugins/aidrian/lib/vendor`, the directory above it, which
// `lstatSync(VENDOR)` does not look at. There is no next component left to miss. Below the tree there is none either,
// because `readdirSync(dir, { withFileTypes: true })` reports a link where a directory belongs as no directory, so
// `walk` returns it as an irregular path instead of descending through it.
function linkedAbove() {
  let at = ROOT;
  for (const part of VENDOR_RELATIVE.split('/')) {
    at = path.join(at, part);
    let entry;
    try {
      entry = lstatSync(at);
    } catch {
      return { absent: true };
    }
    // The path is reported in the repository's own spelling, with `/`, as every other line of this report is.
    const shown = path.relative(ROOT, at).split(path.sep).join('/');
    if (!entry.isDirectory()) return { at: shown, problem: `not a directory: ${shown}` };
  }
  return {};
}

// What the vendored tree holds now, by the same keys, which of its paths are no regular file, and -- before any of
// that -- whether every directory down to it is a real directory (`linkedAbove`).
function vendored() {
  const files = new Map();
  const irregular = [];
  const { absent, problem: linked } = linkedAbove();
  if (absent) return { files, irregular };
  if (linked) return { files, irregular, problem: linked };
  for (const { relative, regular } of walk(VENDOR)) {
    if (!regular) irregular.push(relative);
    else files.set(relative, readFileSync(path.join(VENDOR, relative)));
  }
  return { files, irregular };
}

// Which vendored files differ from the installed package, in the order a report reads best, or the one line saying
// which read could not be made. An empty array is therefore the only answer that says the copy **is** the pinned
// package: a read that failed never reads as agreement.
export function drift() {
  const read = source();
  if (read.problem) return [read.problem];
  const from = read.files;
  const { files: here, irregular, problem } = vendored();
  // A directory on the way to the tree that is no directory is the whole answer: every carried file is then "missing"
  // by the same one fault, and a report of 74 such lines says less than the line that names it.
  if (problem) return [problem];
  const problems = irregular.map((relative) => `not a regular file: ${relative}`);
  for (const [relative, bytes] of from) {
    const mine = here.get(relative);
    if (mine === undefined) problems.push(`missing: ${relative}`);
    else if (!mine.equals(bytes)) problems.push(`differs: ${relative}`);
  }
  for (const relative of here.keys()) if (!from.has(relative)) problems.push(`not in the package: ${relative}`);
  return problems;
}

// Writes the copy: { count } or the one line saying why nothing was written.
//
// **The path is walked here too, and not in `--check` alone.** `rmSync`, `mkdirSync` and `writeFileSync` all follow a
// linked directory above the tree, so a write through one removes the tree the link points at -- another checkout's
// carried copy, local edits and all -- and puts this copy there with the link still in place. Measured: `rmSync` with
// `recursive` through a linked parent deleted the target tree and left the link. That is not a hypothetical ordering:
// `--check` reports the link, and its report used to end by telling the maintainer to run this very script, so the
// write fired exactly when the check had just done its job. The refusal therefore belongs to the write itself, and the
// report names replacing the link instead (`remedy`).
function write() {
  const { problem: linked } = linkedAbove();
  if (linked) {
    return { problem: `${linked}: replace it with a real directory, because writing the copy would follow the link and remove the tree it points at` };
  }
  const read = source();
  if (read.problem) return { problem: read.problem };
  const from = read.files;
  rmSync(VENDOR, { force: true, recursive: true });
  for (const [relative, bytes] of from) {
    const to = path.join(VENDOR, relative);
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, bytes);
  }
  // The copy is only as good as the thing it loads, so the script loads it before it reports success.
  const loaded = createRequire(path.join(VENDOR, 'dist', 'index.js'))('./index.js');
  const document = loaded.parseDocument('name: local-reviewer\n');
  if (document.errors.length || document.toJS().name !== 'local-reviewer') return { problem: 'the vendored copy does not parse' };
  return { count: from.size };
}

// What clears the report, which is not always a re-vendor: where a directory above the carried tree is a link, the
// write follows it and removes the tree it points at, so the link is replaced by hand first. Telling the maintainer to
// run the write against a report that names a linked parent is how the check came to recommend destroying another
// checkout's copy of the parser.
function remedy() {
  const { at } = linkedAbove();
  if (at) {
    return `Replace ${at} with a real directory first -- running this script would follow the link and remove the tree it points at -- `
      + 'and then run npm ci, then node scripts/vendor-yaml.mjs, and commit what changes.';
  }
  return 'Run npm ci, then node scripts/vendor-yaml.mjs, and commit what changes.';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const problems = drift();
    if (problems.length) {
      console.error(`plugins/aidrian/lib/vendor/yaml cannot be shown to be the yaml ${PINNED} this repository pins:`);
      for (const problem of problems) console.error(`  ${problem}`);
      console.error(remedy());
      process.exit(1);
    }
    console.log(`ok: the vendored yaml is the pinned ${PINNED}, in ${vendored().files.size} files`);
  } else {
    const { count, problem } = write();
    if (problem) {
      console.error(`plugins/aidrian/lib/vendor/yaml was not written: ${problem}`);
      process.exit(1);
    }
    console.log(`wrote ${count} files of yaml ${PINNED} to plugins/aidrian/lib/vendor/yaml`);
    try {
      execFileSync('git', ['add', VENDOR], { cwd: ROOT, stdio: 'ignore' });
    } catch {
      // A checkout is not required to run this; the copy is on disk either way.
    }
  }
}
