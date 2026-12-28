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
// package's own test harness, since nothing in the carried tree requires one. The plugin folder
// declares no `type`, so `.js` there is CommonJS and `createRequire` loads this tree as the package's own files do.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR = path.join(ROOT, 'plugins/aidrian/lib/vendor/yaml');
const PINNED = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies.yaml;

// Every file of the package this plugin carries: the compiled CommonJS of the read path, and the licence it ships
// under, which the copy must carry with it (ISC, attribution only). The extension filter already leaves out the CLI,
// which the package ships as `dist/cli.mjs`; `dist/test-events.js` is named because it is `.js` and nothing in the
// carried tree requires it, so carrying it would put a file in the plugin that no code of the plugin can reach.
const UNWANTED = new Set([path.join('dist', 'test-events.js')]);
const wanted = (relative) => relative === 'LICENSE'
  || (relative.startsWith(`dist${path.sep}`) && relative.endsWith('.js') && !UNWANTED.has(relative));

const walk = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full, base) : [path.relative(base, full)];
});

// Where the installed `yaml` package is, by Node's own resolution rather than a guessed path.
function installed() {
  const manifest = createRequire(import.meta.url).resolve('yaml/package.json');
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  if (version !== PINNED) throw new Error(`package.json pins yaml ${PINNED} and ${version} is installed: run npm ci`);
  return path.dirname(manifest);
}

// The files the copy holds, as `relative path -> bytes`, read from the installed package.
function source() {
  const from = installed();
  const files = new Map();
  for (const relative of walk(from).filter(wanted)) files.set(relative, readFileSync(path.join(from, relative)));
  if (!files.has(path.join('dist', 'index.js'))) throw new Error(`no dist/index.js in ${from}`);
  return files;
}

// What the vendored tree holds now, by the same keys.
function vendored() {
  const files = new Map();
  try {
    statSync(VENDOR);
  } catch {
    return files;
  }
  for (const relative of walk(VENDOR)) files.set(relative, readFileSync(path.join(VENDOR, relative)));
  return files;
}

// Which vendored files differ from the installed package, in the order a report reads best.
export function drift() {
  const from = source();
  const here = vendored();
  const problems = [];
  for (const [relative, bytes] of from) {
    const mine = here.get(relative);
    if (mine === undefined) problems.push(`missing: ${relative}`);
    else if (!mine.equals(bytes)) problems.push(`differs: ${relative}`);
  }
  for (const relative of here.keys()) if (!from.has(relative)) problems.push(`not in the package: ${relative}`);
  return problems;
}

function write() {
  const from = source();
  rmSync(VENDOR, { force: true, recursive: true });
  for (const [relative, bytes] of from) {
    const to = path.join(VENDOR, relative);
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, bytes);
  }
  // The copy is only as good as the thing it loads, so the script loads it before it reports success.
  const read = createRequire(path.join(VENDOR, 'dist', 'index.js'))('./index.js');
  const document = read.parseDocument('name: local-reviewer\n');
  if (document.errors.length || document.toJS().name !== 'local-reviewer') throw new Error('the vendored copy does not parse');
  return from.size;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const problems = drift();
    if (problems.length) {
      console.error(`plugins/aidrian/lib/vendor/yaml is not the yaml ${PINNED} this repository pins:`);
      for (const problem of problems) console.error(`  ${problem}`);
      console.error('Run node scripts/vendor-yaml.mjs and commit what changes.');
      process.exit(1);
    }
    console.log(`ok: the vendored yaml is the pinned ${PINNED}, in ${vendored().size} files`);
  } else {
    const count = write();
    console.log(`wrote ${count} files of yaml ${PINNED} to plugins/aidrian/lib/vendor/yaml`);
    try {
      execFileSync('git', ['add', VENDOR], { cwd: ROOT, stdio: 'ignore' });
    } catch {
      // A checkout is not required to run this; the copy is on disk either way.
    }
  }
}
