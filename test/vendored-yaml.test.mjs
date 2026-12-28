// The controls on the parser the plugin carries (plugins/aidrian/lib/vendor/yaml, scripts/vendor-yaml.mjs).
//
// 8,224 lines of third-party code enter this repository that no reviewer reads line by line, and their whole defence is
// that they are **not authored here**: the copy's identity, rather than its content, is the reviewable fact
// (docs/adr/0001-carry-the-pinned-yaml-parser.md). This file holds the four things that identity rests on, and each of
// them is held against something outside `scripts/vendor-yaml.mjs`, because that script is an unguarded root file and
// outside the workflow carve-out: a test that asked only `drift()` whether the copy had drifted would be silenced by
// the same one edit that silences the check.
//
//   1. the copy is the pinned package, asserted by this file's **own** byte comparison, which imports nothing of the
//      script, and by the script's answer, which must agree;
//   2. the script **reports** a copy that drifted and a pin that was raised without a re-vendor, on a known-bad
//      fixture, rather than passing or raising a stack trace;
//   3. `npm run check:static`, which CI runs, calls `--check`;
//   4. `plugins/aidrian/package.json` declares no `"type"`, which is what makes the carried `.js` CommonJS.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

// `lib/yaml.mjs` is loaded inside the case that needs it, not here: it loads the carried copy, so a manifest change
// that breaks the copy would otherwise fail this whole file at its imports, and the case that names that manifest
// would never run to say so.
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const VENDOR_PATH = path.join(ROOT, 'plugins/aidrian/lib/vendor/yaml');
const PINNED = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies.yaml;
const SCRIPT = path.join(ROOT, 'scripts/vendor-yaml.mjs');

// Every file under `dir`, by its path relative to it.
const walk = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full, base) : [path.relative(base, full)];
});

// What the installed `yaml` package holds, by Node's own resolution: the compiled CommonJS read path and the licence.
// This rule is written out here rather than imported, which is the point of it: the script's own `wanted` could be
// edited to want nothing, and this comparison would still fail.
function packageFiles() {
  const manifest = createRequire(import.meta.url).resolve('yaml/package.json');
  const from = path.dirname(manifest);
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  const kept = walk(from).filter((relative) => relative === 'LICENSE'
    || (relative.startsWith(`dist${path.sep}`) && relative.endsWith('.js') && !relative.endsWith('cli.mjs')));
  return { version, from, files: new Map(kept.map((relative) => [relative, readFileSync(path.join(from, relative))])) };
}

// **The copy is the pinned package, compared here and not through the script.** A hand edit to one carried file, a file
// dropped from the copy, a file added to it and a pin raised without a re-vendor each fail this, with no call into
// `scripts/vendor-yaml.mjs` at all; the script's own answer is then asserted to agree, so the two witnesses have to be
// broken separately. `node scripts/vendor-yaml.mjs` writes the copy again.
test('the carried parser is the pinned yaml package, byte for byte, by this test`s own comparison', async () => {
  const { version, files } = packageFiles();
  assert.equal(version, PINNED, 'the installed yaml is not the pinned one: run npm ci');
  const { YAML_VERSION } = await import('../plugins/aidrian/lib/yaml.mjs');
  assert.equal(YAML_VERSION, PINNED, 'lib/yaml.mjs names another version than package.json pins');

  const here = new Map(walk(VENDOR_PATH).map((relative) => [relative, readFileSync(path.join(VENDOR_PATH, relative))]));
  assert.deepEqual([...here.keys()].sort(), [...files.keys()].sort(),
    'the carried files are not the package\'s files: run node scripts/vendor-yaml.mjs and commit what changes');
  const differing = [...files].filter(([relative, bytes]) => !bytes.equals(here.get(relative))).map(([relative]) => relative);
  assert.deepEqual(differing, [], 'a carried file differs from the pinned package, so the copy was edited or the pin was raised without a re-vendor');
  assert.ok(here.size > 50, `only ${here.size} files are carried, which is no parser`);

  // And the script says the same thing, from its own reading.
  const { drift } = await import('../scripts/vendor-yaml.mjs');
  assert.deepEqual(drift(), [], 'run node scripts/vendor-yaml.mjs and commit what changes');
});

// **And every file of it is tracked**, which a `dist/` line in .gitignore silently undid once: the copy was on disk and
// absent from the commit, so the plugin every host installs could not read a frontmatter at all. Asked of git rather
// than of the filesystem, since that is the difference the mistake turns on.
test('every file of the carried parser is tracked, and no ignore rule still matches one', () => {
  // process-proof: whether the carried files are in git's index is git's own state, which no filesystem read shows
  const tracked = execFileSync('git', ['ls-files', VENDOR_PATH], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert.ok(tracked.length > 50, `only ${tracked.length} files of the carried parser are tracked`);

  // The ignore rules are asked directly, not whether these files happen to be staged already: `dist/` matches this
  // tree at any depth, so without the negation beside it a regenerated copy goes untracked again and the next commit
  // of it is empty. The exit is read rather than thrown on, since `git check-ignore` exits 1 when it matches nothing,
  // which is the state this asserts; its stdout is the list of files an ignore rule would keep out of a commit.
  let matched = '';
  try {
    // process-proof: git's ignore rules decide this, and matching them here would be the hand-rolled reader this change removes
    matched = execFileSync('git', ['check-ignore', '--no-index', ...tracked], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    if (error.status !== 1) throw error;
    matched = String(error.stdout ?? '');
  }
  assert.deepEqual(matched.trim().split('\n').filter(Boolean).slice(0, 5), [],
    'an ignore rule matches files of the carried parser, so a regenerated copy would not be committed');
});

// A repository root the script can run in: its own `package.json` pin, its own copy of the script, the real
// `node_modules` so `yaml` resolves, and a copy of the carried tree for the fixture to spoil.
// The path is realpathed: on macOS the temporary folder is reached through a symlink, and the script decides whether
// it is the main module by comparing `process.argv[1]` with its own resolved URL, so a run under the symlinked path
// loads the script and does nothing at all -- an exit 0 that would read as a passing check.
function fixtureRoot(t, pin = PINNED) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-vendor-yaml-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'fixture', devDependencies: { yaml: pin } }, null, 2)}\n`);
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  cpSync(SCRIPT, path.join(root, 'scripts/vendor-yaml.mjs'));
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const vendor = path.join(root, 'plugins/aidrian/lib/vendor/yaml');
  mkdirSync(path.dirname(vendor), { recursive: true });
  cpSync(VENDOR_PATH, vendor, { recursive: true });
  return { root, vendor };
}

// What `--check` reported in that root: { status, stderr }.
function check(root) {
  try {
    // process-proof: what a check reports is its own exit status and its stderr, which only running it shows
    const stdout = execFileSync(process.execPath, [path.join(root, 'scripts/vendor-yaml.mjs'), '--check'], { cwd: root, encoding: 'utf8' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

// **A known-bad copy must be refused, and the refusal must not come from `drift()` alone.** `scripts/vendor-yaml.mjs`
// is an unguarded root script outside the workflow carve-out, so one edit returning `[]` would silence `check:static`
// and any test that only asked `drift()`. This runs the real script, unmodified, against a copy spoiled in all three
// ways a copy can be spoiled, and reads what it reported.
test('--check refuses a carried tree that was edited, dropped from or added to', (t) => {
  const { root, vendor } = fixtureRoot(t);
  assert.equal(check(root).status, 0, 'the untouched fixture must pass, or the rows below prove nothing');

  const edited = path.join(vendor, 'dist/index.js');
  writeFileSync(edited, `${readFileSync(edited, 'utf8')}\n// a hand edit\n`);
  rmSync(path.join(vendor, 'dist/public-api.js'));
  writeFileSync(path.join(vendor, 'dist/extra.js'), 'module.exports = {};\n');

  const result = check(root);
  assert.equal(result.status, 1, 'a spoiled copy must fail the check');
  assert.match(result.stderr, /differs: dist[/\\]index\.js/u, 'a hand-edited file must be named');
  assert.match(result.stderr, /missing: dist[/\\]public-api\.js/u, 'a dropped file must be named');
  assert.match(result.stderr, /not in the package: dist[/\\]extra\.js/u, 'a file that is no part of the package must be named');
  assert.match(result.stderr, /Run npm ci, then node scripts\/vendor-yaml\.mjs/u, 'the report must name what clears it');
});

// **A pin raised without a re-vendor is reported, not raised.** It threw an uncaught stack trace, which says neither
// which read failed nor what clears it, against the working agreement's rule for a reader that cannot read.
test('--check reports a pin the installed package does not match, with no stack trace', (t) => {
  const { root } = fixtureRoot(t, '0.0.0-not-installed');
  const result = check(root);
  assert.equal(result.status, 1, 'a pin that was raised without a re-vendor must fail the check');
  assert.match(result.stderr, /package\.json pins yaml 0\.0\.0-not-installed and \d+\.\d+\.\d+ is installed: run npm ci/u);
  assert.doesNotMatch(result.stderr, /^\s+at /mu, 'the refusal must be reported, never thrown: no stack frame belongs in it');
  assert.doesNotMatch(result.stderr, /throw |Error: /u, 'the refusal must read as a report, not as an uncaught error');
});

// **The check CI runs calls it.** Without this line the byte comparison runs in the tests alone, and `check:static`,
// which `Static checks (Node N)` runs and which a contributor runs before a push, says nothing about the copy.
test('npm run check:static runs the vendored-parser check', () => {
  const scripts = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.match(scripts['check:static'], /node scripts\/vendor-yaml\.mjs --check/u,
    'check:static must run node scripts/vendor-yaml.mjs --check, or a drifted copy passes the check CI runs');
  assert.match(scripts.check, /^npm run check:static && /u);
});

// **The carried tree is CommonJS only because `plugins/aidrian/package.json` declares no `"type"`.** That manifest
// exists for OpenCode, which installs the plugin folder as a package, and adding `"type": "module"` to it would be an
// ordinary-looking edit: every carried `.js` would then be read as ESM and fail at its first line. The break is
// reproduced here on the copy itself rather than asserted from the manifest alone, so the field is held by what
// depends on it.
test('the plugin manifest declares no "type", which is what makes the carried parser loadable', (t) => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'plugins/aidrian/package.json'), 'utf8'));
  assert.equal(manifest.type, undefined,
    'plugins/aidrian/package.json must declare no "type": with "module" every file of lib/vendor/yaml fails with '
    + 'ReferenceError: require is not defined in ES module scope');

  // The same copy, under a manifest that declares `"type": "module"`, read the way lib/yaml.mjs reads it.
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-vendor-type-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(path.join(root, 'package.json'), '{ "name": "as-module", "type": "module" }\n');
  cpSync(path.join(VENDOR_PATH, 'dist'), path.join(root, 'dist'), { recursive: true });
  assert.throws(() => createRequire(path.join(root, 'dist', 'index.js'))('./index.js'),
    (error) => /require is not defined|Cannot use import statement|ERR_REQUIRE_ESM|exports is not defined/u.test(String(error.message)),
    'a manifest declaring "type": "module" must break the carried copy, or this test is holding nothing');

  // And under no `"type"` at all it loads and parses, which is the state the plugin ships in.
  const plain = mkdtempSync(path.join(tmpdir(), 'aidrian-vendor-plain-'));
  t.after(() => rmSync(plain, { force: true, recursive: true }));
  writeFileSync(path.join(plain, 'package.json'), '{ "name": "as-commonjs" }\n');
  cpSync(path.join(VENDOR_PATH, 'dist'), path.join(plain, 'dist'), { recursive: true });
  const loaded = createRequire(path.join(plain, 'dist', 'index.js'))('./index.js');
  assert.equal(loaded.parseDocument('name: local-reviewer\n').toJS().name, 'local-reviewer');
});
