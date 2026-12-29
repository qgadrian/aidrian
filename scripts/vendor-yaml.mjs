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
// Only the compiled CommonJS of the read path is taken -- no `.d.ts`, no CLI, no browser build. The plugin folder
// declares no `type`, so `.js` there is CommonJS and `createRequire` loads this tree as the package's own files do.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_RELATIVE = 'plugins/aidrian/lib/vendor/yaml';
export const VENDOR = path.join(ROOT, VENDOR_RELATIVE);
const PINNED = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies.yaml;

// Every file of the package this plugin carries: the compiled CommonJS of the read path, and the licence it ships
// under, which the copy must carry with it (ISC, attribution only).
// The extension filter already leaves out the CLI, which the package ships as `dist/cli.mjs`; `dist/test-events.js` is
// named because it is `.js` and **nothing in the carried tree requires it** -- checked across the tree and across every
// reader of the plugin -- so carrying it would put third-party code in the plugin that no code of the plugin can reach.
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

// **The one problem that is no fault of the copy**, and the one a report must not dress up as a fault of it: nothing is
// installed in this checkout, so not a byte of the carried tree was read and nothing about it is in doubt. A clone
// where `npm ci` has not run starts that way, and so does a task worktree whose bootstrap runs no install and that
// resolves no packages above it. Under the drift headline that reads as a defect in this check rather than as the step
// nobody ran, and the drift remedy then sends a maintainer to re-vendor and commit a diff that does not exist
// (lesson d59611cb). So the kind is kept apart from the text, and `BOOTSTRAP` is what clears it.
//
// **A lookup that failed with the package right there is the same kind of problem and a different cause** (R1-3, R2-4):
// nothing of the copy was read then either, so neither report may name the drift remedy, and neither is answered with
// the install step, which states a cause nobody read.
const NOT_INSTALLED = `the yaml ${PINNED} this repository pins is not installed, so not a byte of the copy was read`;
const LOOKUP_FAILED = 'resolving yaml/package.json failed with';
const BOOTSTRAP = 'Run npm ci in this checkout: a clone where npm ci has not run, and a task worktree that resolves no packages above it, both start with nothing installed.';
const REPAIR = 'Repair the install the code above names, with npm ci or by replacing the package.';
// **And a read that was refused is cleared by neither of those** (R4-8). An install repairs a package that was read;
// nothing npm does gives this command a read it is not allowed, so saying that the state is unknown and then naming an
// install names a step that clears nothing.
const ACCESS = 'Give this command read access to the folders the lookup searched, or clear whatever the code above names there, since no install changes what a failed read answers.';

// Every problem that left the copy unread, with the sentence that clears that one: the kind is recorded where the
// problem is made, so no line of a report is read back out of the words of another, and a problem that is not here is a
// fault of the copy, which `remedy()` answers.
const CLEARS = new Map();
const unread = (problem, clears) => {
  CLEARS.set(problem, clears);
  return { problem };
};

// What the folder `dir` says about the package: `there`, `absent` for a path that is not there, and otherwise the code
// of the read that failed -- EACCES for a folder this user may not read, ERR_ACCESS_DENIED under Node's permission
// model, ELOOP for a link cycle (R5-9), each of which is a different thing to clear and none of which is an absence.
//
// **Asked with `statSync` and never `existsSync`** (R4-7). `existsSync` answers `false` for a folder it may not read
// as readily as for one that is not there -- it swallows EACCES -- and absence is the one answer that sends a reader
// to the install step, so it is read from the error's code and never from a boolean that cannot tell those apart.
const holdsPackage = (dir) => {
  try {
    statSync(path.join(dir, 'yaml'));
    return 'there';
  } catch (error) {
    const code = error?.code ?? error?.name ?? 'no code';
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : code;
  }
};
// **And then the command for what the reader was doing, which is not the same command on both paths** (R1-1). Telling
// a maintainer to repeat *this* command is right for the check, which reads and reports; on the write it names the
// destructive one, since the write removes the carried tree, writes it anew and stages it with `git add`, over any
// local work in that tree. Nothing that left the copy unread asks for that, so the write sends a reader who only
// wanted the copy verified to `--check`, and names the one case the write is for.
const AFTER_CHECK = 'Then run this check again; nothing is to be re-vendored and nothing committed.';
const AFTER_WRITE = 'Then run node scripts/vendor-yaml.mjs --check to verify the copy. Do not repeat this write to clear this: '
  + 'it removes the carried tree, writes it anew and stages it, over any local work there, and it is for a raised pin and not for a copy nothing read.';

// Where the package itself is among the folders a lookup searched, as `{ where }` for a folder that holds it, `{}` when
// every one of them is readable and holds none, and `{ unknown: code }` for the first read that failed.
//
// **The probe is a read, and a read can fail** (R3-5). `statSync` throws ERR_ACCESS_DENIED under Node's permission
// model, and this probe runs inside the `catch` of the lookup: unguarded it ended the whole script with a stack trace
// from within the handler, losing the lookup error it was asked about and every line that tells a reader what to do.
// A probe that read nothing establishes no absence either, so it never answers with the install step
// (docs/working-agreement.md: a reader that cannot read says which read failed).
//
// **The folders are searched in Node's own order, and the first answer that is not an absence is the whole of it**
// (R4-8). A folder that could not be read may hold the package the lookup would have used, so a readable copy further
// up never settles what an earlier denial left open: the nearer folder is the one that would have won.
export function packageFolder(read) {
  let folders;
  try {
    folders = read.resolve.paths('yaml') ?? [];
  } catch (error) {
    return { unknown: error?.code ?? error?.name ?? 'no code' };
  }
  // And it stops at the first folder that decides it (R6-12): every read after that one asks a question already
  // answered, and one search path on a stalled mount would hold the whole report behind a diagnosis it already has.
  for (const dir of folders) {
    const answer = holdsPackage(dir);
    if (answer === 'there') return { where: dir };
    if (answer !== 'absent') return { unknown: answer };
  }
  return {};
}

// Where the installed `yaml` package is, by Node's own resolution rather than a guessed path: { from } or the one line
// saying which read failed. The pin itself is one of those reads -- a `package.json` raised without a re-vendor leaves
// nothing to compare the copy against -- and it is **reported**, never raised: a reader that cannot read says which
// read failed and names what clears it, and a stack trace from a check says neither (docs/working-agreement.md).
function installed() {
  const read = createRequire(import.meta.url);
  let manifest;
  try {
    manifest = read.resolve('yaml/package.json');
  } catch (error) {
    // **What failed is the lookup of the manifest, and only an absent package is the missing install** (R1-3). The
    // code does not say which: `MODULE_NOT_FOUND` comes back for a package that is right there whose export target is
    // absent, as a half-finished install leaves it, and `ERR_PACKAGE_PATH_NOT_EXPORTED` for one whose `exports` map
    // hides the manifest. Answering either with "run npm ci" states a cause nobody read and loses the one raised. So
    // absence is established from the folders this very lookup searched, and anything found there is reported as the
    // lookup it was, by its code. The error's own message is never passed on: it carries a path of this machine.
    const code = error?.code ?? error?.name ?? 'no code';
    const { where, unknown } = packageFolder(read);
    if (where) return unread(`${LOOKUP_FAILED} ${code}, and yaml is installed in ${where}, so the install there is incomplete or its manifest is not exported`, REPAIR);
    if (unknown) return unread(`${LOOKUP_FAILED} ${code}, and reading whether yaml is installed answered ${unknown}, so that is unknown here`, ACCESS);
    if (error?.code !== 'MODULE_NOT_FOUND') return unread(`${NOT_INSTALLED} (the lookup failed with ${code}, and no yaml was found in the folders it searched)`, BOOTSTRAP);
    return unread(NOT_INSTALLED, BOOTSTRAP);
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
// belongs, but `readdirSync` and `statSync` follow one at **any** directory above them, and a link anywhere on this
// path reads through to another checkout's matching copy -- which is the case that passes, since its bytes compare
// byte for byte with the pin while this repository carries none of them and a clean checkout on a host with no
// `node_modules` holds a link to nothing. That is the very thing the copy exists to prevent, and the staged-index
// assertion catches it only once something is staged.
//
// Three rounds of review found this one defect at three different components: a carried file (R1-5), the tree's own
// root (R2-10), and then `plugins/aidrian/lib/vendor`, the directory above it, which `lstatSync(VENDOR)` does not look
// at (R3-14). So the path is walked rather than a component named: there is no next component left to miss. Below the
// tree there is none to miss either, because `readdirSync(dir, { withFileTypes: true })` reports a link where a
// directory belongs as no directory, so `walk` returns it as an irregular path instead of descending through it.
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
  // by the same one fault, and a report of 75 such lines says less than the line that names it.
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
// **The path is walked here too, and not in `--check` alone** (R4-15). `rmSync`, `mkdirSync` and `writeFileSync` all
// follow a linked directory above the tree, so a write through one removes the tree the link points at -- another
// checkout's carried copy, local edits and all -- and puts this copy there with the link still in place. That is not a
// hypothetical ordering: `--check` reports the link and the report used to end by telling the maintainer to run this
// very script, so the write fired exactly when the check had just done its job. The refusal therefore belongs to the
// write itself, and the report names replacing the link instead (`remedy`).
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
// write follows it and removes the tree it points at, so the link is replaced by hand first (R4-15). Telling the
// maintainer to run the write against a report that names a linked parent is how the check came to recommend
// destroying another checkout's copy of the parser.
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
      // A copy nothing read is the whole report: no file of it was compared, so no line about one belongs under it,
      // and neither does `remedy()`, whose re-vendor and commit answer a copy that drifted (R2-4).
      const cleared = CLEARS.get(problems[0]);
      if (cleared) {
        console.error(`${VENDOR_RELATIVE} was not checked: ${problems[0]}.`);
        console.error(`${cleared} ${AFTER_CHECK}`);
        process.exit(1);
      }
      console.error(`${VENDOR_RELATIVE} cannot be shown to be the yaml ${PINNED} this repository pins:`);
      for (const problem of problems) console.error(`  ${problem}`);
      console.error(remedy());
      process.exit(1);
    }
    console.log(`ok: the vendored yaml is the pinned ${PINNED}, in ${vendored().files.size} files`);
  } else {
    const { count, problem } = write();
    if (problem) {
      console.error(`${VENDOR_RELATIVE} was not written: ${problem}`);
      if (CLEARS.has(problem)) console.error(`${CLEARS.get(problem)} ${AFTER_WRITE}`);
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
