// The controls on the parser the plugin carries (plugins/aidrian/lib/vendor/yaml, scripts/vendor-yaml.mjs).
//
// 8,103 lines of third-party code enter this repository, and what the checks here establish about them is **one**
// thing: that these bytes are the published release's (docs/adr/0001-carry-the-pinned-yaml-parser.md). That is not a
// substitute for reading them and it narrows no part of a review — the two exposures this file holds, on stdout and on
// stderr, were both found in a copy whose every byte matched the pin. This file holds the four things that identity rests
// on, and each of them is held against something outside `scripts/vendor-yaml.mjs`, because that script is an unguarded
// root file and outside the workflow carve-out: a test that asked only `drift()` whether the copy had drifted would be
// silenced by the same one edit that silences the check.
//
//   1. the copy is the pinned package, asserted by this file's **own** byte comparison, which imports nothing of the
//      script, and by the script's answer, which must agree;
//   2. the script **reports** a copy that drifted and a pin that was raised without a re-vendor, on a known-bad
//      fixture, rather than passing or raising a stack trace;
//   3. `npm run check:static`, which CI runs, calls `--check`;
//   4. `plugins/aidrian/package.json` declares no `"type"`, which is what makes the carried `.js` CommonJS.
//
// And two things the carry **brings with it**, which are held here for the same reason, since the copy may not be
// edited to remove either: the parser's own `LOG_TOKENS` and `LOG_STREAM` switches print the document they are given to
// stdout, and its warnings carry a construct of that document to stderr through `process.emitWarning`.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { SKIP_REQUIRES, failureOf, formatSummary } from '../scripts/run-failures.mjs';

// `lib/yaml.mjs` is loaded inside the case that needs it, not here, and there only **after** that case has established
// whose bytes the carried tree holds (R4-16): it loads and executes the carried copy, so a manifest change that breaks
// the copy would otherwise fail this whole file at its imports, with the case that names that manifest never running
// to say so, and a link on the path to the tree would have this file execute code from outside the checkout before it
// rejected the link.
//
// The root comes from `fileURLToPath` and never from `URL.pathname`, which leaves every filesystem character
// percent-encoded: in a checkout whose path holds a space -- `Review Checkout`, as a reviewer's second clone of this
// repository is called -- `pathname` reads `Review%20Checkout`, and this file then failed at its first `readFileSync`,
// before any assertion ran. `scripts/vendor-yaml.mjs` already resolves its own root this way.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_RELATIVE = 'plugins/aidrian/lib/vendor/yaml';
const VENDOR_PATH = path.join(ROOT, VENDOR_RELATIVE);
const PINNED = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies.yaml;
const SCRIPT = path.join(ROOT, 'scripts/vendor-yaml.mjs');

// Every entry under `dir` that is not a directory, by its path relative to it, with whether it is a **regular** file.
// A symbolic link is reported rather than followed: `readFileSync` follows one, so a carried file replaced by a link
// to the installed package matches the pinned bytes exactly while carrying nothing, which is the one thing the copy
// exists to do.
const walk = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full, base) : [{ relative: path.relative(base, full), regular: entry.isFile() }];
});

// Which directory components between `root` and `relative` are **not** real directories, by their repository-relative
// path. Written out here rather than imported from `scripts/vendor-yaml.mjs`, for the reason the byte comparison is:
// that script is an unguarded root file, and one edit to its own walk would otherwise silence both witnesses at once.
// A component that is absent is no fault here -- a tree that is not there yet fails the comparison below as missing
// files, which says what is wrong better than "not a directory" would.
const linkedAbove = (root, relative) => relative.split('/').map((_, at) => relative.split('/').slice(0, at + 1).join('/'))
  .filter((reached) => {
    try {
      return !lstatSync(path.join(root, reached)).isDirectory();
    } catch {
      return false;
    }
  });

// Where Node resolves the installed `yaml` package's manifest, or the one error that names the step nobody ran. A
// checkout where `npm ci` has not run has no `node_modules` to resolve it in, and every read of the package below then
// threw Node's own `Cannot find module 'yaml/package.json'`: nine stack traces through this file's own readers, which
// read as a defect in this check and never as the install that is missing (lesson d59611cb). Every such read goes
// through here, so the step is named on the line a run summary prints for the first failure (scripts/run-failures.mjs),
// and `from` is the resolver so the case below can hand it one that resolves nothing.
//
// Where the package itself is among the folders a lookup searched: `{ where }` for a folder that holds it, `{}` when
// every one of them is readable and holds none, and `{ unknown: code }` for the first read that failed, in Node's own
// search order -- a folder nobody could read may hold the copy the lookup would have used, so a readable one further
// up settles nothing (R4-8), and the code says which read failed rather than that one did (R5-9).
// Written out here rather than imported from the script, for the reason this file's walk and byte comparison are: one
// edit to the script's own probe would otherwise silence both witnesses at once.
const probe = (from) => {
  let folders;
  try {
    folders = from.resolve.paths?.('yaml') ?? [];
  } catch (error) {
    return { unknown: error?.code ?? error?.name ?? 'no code' };
  }
  const answer = (dir) => {
    try {
      statSync(path.join(dir, 'yaml'));
      return 'there';
    } catch (error) {
      const code = error?.code ?? error?.name ?? 'no code';
      return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : code;
    }
  };
  // Stops at the first folder that decides it, as the script's own does: a read after that one asks what has been
  // answered, and a search path on a stalled mount would hold a reader behind a diagnosis there already is (R6-12).
  for (const dir of folders) {
    const read = answer(dir);
    if (read === 'there') return { where: dir };
    if (read !== 'absent') return { unknown: read };
  }
  return {};
};

// **Only an absent package is that step, and the code does not say whether it is absent** (R1-3). `MODULE_NOT_FOUND`
// comes back for a package that is right there whose export target is missing, as a half-finished install leaves it,
// and `ERR_PACKAGE_PATH_NOT_EXPORTED` for one whose `exports` map hides the manifest; answering either with the
// install step states a cause nobody read and loses the one raised. So absence is established from the folders the
// failed lookup itself searched, and anything found there keeps its code and the error it came from as `cause`.
function installedManifest(from = createRequire(import.meta.url)) {
  try {
    return from.resolve('yaml/package.json');
  } catch (error) {
    // The probe is a read of its own, and one that can fail two ways (R3-5, R4-7): `statSync` throws under Node's
    // permission model and for a folder this user may not read, and `existsSync` would answer `false` to both of those
    // as readily as to a folder that is not there. Absence is the one answer that names the install step, so it is
    // read from the error's code; anything else is reported as the lookup it was, with what it could not establish.
    const { where, unknown } = probe(from);
    if (where) {
      throw new Error(`resolving yaml/package.json failed with ${error?.code ?? error?.name}, and yaml is installed, so it could not be read`, { cause: error });
    }
    if (unknown) {
      throw new Error(`resolving yaml/package.json failed with ${error?.code ?? error?.name}, and reading whether yaml is installed answered ${unknown}`, { cause: error });
    }
    throw new Error('the pinned yaml is not installed, so npm ci has not run in this checkout: run it, then this file again');
  }
}

// What the installed `yaml` package holds, by Node's own resolution: the compiled CommonJS read path and the licence.
// This rule is written out here rather than imported, which is the point of it: the script's own `wanted` could be
// edited to want nothing, and this comparison would still fail.
function packageFiles() {
  const manifest = installedManifest();
  const from = path.dirname(manifest);
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  const kept = walk(from).map(({ relative }) => relative).filter((relative) => relative === 'LICENSE'
    || (relative.startsWith(`dist${path.sep}`) && relative.endsWith('.js') && relative !== path.join('dist', 'test-events.js')));
  return { version, from, files: new Map(kept.map((relative) => [relative, readFileSync(path.join(from, relative))])) };
}

// **The copy is the pinned package, compared here and not through the script.** A hand edit to one carried file, a file
// dropped from the copy, a file added to it and a pin raised without a re-vendor each fail this, with no call into
// `scripts/vendor-yaml.mjs` at all; the script's own answer is then asserted to agree, so the two witnesses have to be
// broken separately. `node scripts/vendor-yaml.mjs` writes the copy again.
test('the carried parser is the pinned yaml package, byte for byte, by this test`s own comparison', async () => {
  const { version, files } = packageFiles();
  assert.equal(version, PINNED, 'the installed yaml is not the pinned one: run npm ci');

  // **Every directory from this repository's root down to the tree**, each asked with `lstatSync` before anything is
  // read through it: `readdirSync` and `statSync` follow a link wherever a directory belongs, so this file's own walk
  // would otherwise read another checkout's matching copy and certify it as the bytes this repository carries. Three
  // rounds found that at three components -- a carried file (R1-5), the tree's root (R2-10), and `lib/vendor`, the
  // directory above it, which `lstatSync(VENDOR_PATH)` never looks at (R3-14) -- so the whole path is walked here and
  // in the script alike, each from its own reading, and no component is left to be the next one.
  assert.deepEqual(linkedAbove(ROOT, VENDOR_RELATIVE), [],
    'a directory on the way to the carried tree is not a real directory: its bytes are read through a link and are not in this repository');
  const carried = walk(VENDOR_PATH);
  assert.deepEqual(carried.filter(({ regular }) => !regular).map(({ relative }) => relative), [],
    'a carried path is no regular file: a link matches the pinned bytes while carrying none of them');
  const here = new Map(carried.map(({ relative }) => [relative, readFileSync(path.join(VENDOR_PATH, relative))]));
  assert.deepEqual([...here.keys()].sort(), [...files.keys()].sort(),
    'the carried files are not the package\'s files: run node scripts/vendor-yaml.mjs and commit what changes');
  const differing = [...files].filter(([relative, bytes]) => !bytes.equals(here.get(relative))).map(([relative]) => relative);
  assert.deepEqual(differing, [], 'a carried file differs from the pinned package, so the copy was edited or the pin was raised without a re-vendor');
  assert.ok(here.size > 50, `only ${here.size} files are carried, which is no parser`);

  // **Only now is the parser loaded** (R4-16). `lib/yaml.mjs` imports the carried tree, which executes it, and this
  // import stood above the checks that establish whose bytes those are: with a link at any component on the path, this
  // test ran JavaScript from outside the checkout and *then* rejected the link. The production `--check` path compares
  // the bytes without importing the parser at all, so the test was the weaker of the two, which is the wrong way
  // round. The version it names is a fact about this repository's own file and holds just as well after the bytes.
  const { YAML_VERSION } = await import('../plugins/aidrian/lib/yaml.mjs');
  assert.equal(YAML_VERSION, PINNED, 'lib/yaml.mjs names another version than package.json pins');

  // And the script says the same thing, from its own reading.
  const { drift } = await import('../scripts/vendor-yaml.mjs');
  assert.deepEqual(drift(), [], 'run node scripts/vendor-yaml.mjs and commit what changes');
});

// **And that order is held, not left to the next edit** (R4-16). The case above may not load the parser before it has
// established whose bytes it is loading, and nothing but the order of two lines says so; an edit that hoists the import
// back to the top of the case, or to the top of the file, would leave this file executing code from outside the
// checkout whenever a component of the path is a link, and no assertion in it would notice. So the order is read off
// this file's own source, which is the only place the fact lives.
test('this file loads the carried parser only after it has established whose bytes it holds', () => {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const at = (needle) => {
    const index = source.indexOf(needle);
    assert.notEqual(index, -1, `this file no longer holds ${needle}, so the order below is being read off nothing`);
    return index;
  };
  const loads = at("await import('../plugins/aidrian/lib/yaml.mjs')");
  assert.ok(at('linkedAbove(ROOT, VENDOR_RELATIVE)') < loads,
    'the carried parser is loaded before the path to it is checked for a link, so this file executes code from outside the checkout and rejects the link after');
  assert.ok(at("assert.deepEqual(differing, []") < loads,
    'the carried parser is loaded before its bytes are compared with the pinned package, so this file executes unverified code and verifies it after');
  assert.deepEqual(source.split('\n').filter((line) => /^import .* from '\.\.\/plugins\//u.test(line)), [],
    'a static import of the plugin loads it as this file loads, before any case has checked anything: load it inside the case instead');
});

// **And every file of it is tracked**, which a `dist/` line in .gitignore silently undid once: the copy was on disk and
// absent from the commit, so the plugin every host installs could not read a frontmatter at all. Asked of git rather
// than of the filesystem, since that is the difference the mistake turns on.
//
// **The index is compared with the package's own path set**, not counted (R1-5). A count of "more than 50" passed with
// any one of the 74 required files dropped from the index while the local copy kept it: the byte comparison above
// reads the working tree, so both witnesses stayed green and a clean checkout could not load the parser at all -- the
// same failure the `.gitignore` line caused, by the same silence. The mode of each entry is read with it, so a file
// committed as a symbolic link is named too: git stores `120000` for one, and the bytes it points at are not carried.
test('the carried parser is tracked file for file, as regular files, and no ignore rule still matches one', () => {
  const required = [...packageFiles().files.keys()]
    .map((relative) => `${VENDOR_RELATIVE}/${relative.split(path.sep).join('/')}`).sort();
  assert.ok(required.length > 50, `only ${required.length} files of the parser are wanted, which is no parser`);

  // process-proof: whether the carried files are in git's index, and under which mode, is git's own state, which no filesystem read shows
  const rows = execFileSync('git', ['ls-files', '-s', '-z', '--', VENDOR_RELATIVE], { cwd: ROOT, encoding: 'utf8' });
  const indexed = new Map(rows.split('\0').filter(Boolean).map((row) => {
    const [meta, file] = row.split('\t');
    return [file, meta.split(' ')[0]];
  }));
  assert.deepEqual([...indexed.keys()].sort(), required,
    'the index does not hold exactly the files of the pinned package: a clean checkout of this branch cannot load the parser');
  assert.deepEqual([...indexed].filter(([, mode]) => mode !== '100644' && mode !== '100755').map(([file]) => file), [],
    'a carried path is committed as something other than a regular file, so its bytes are not in this repository');
  const tracked = [...indexed.keys()];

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

// What a call wrote to **stdout**, the stream itself rather than a console method, since that is where the exposure
// lands: in a captured command output, and in the stdout a caller parses as this command's machine-readable answer.
function stdoutOf(run) {
  const written = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  try {
    run();
  } finally {
    process.stdout.write = original;
  }
  return written.join('');
}

// **R1-2: the parser's debug switches, which the carry brings and no edit to the copy may remove.** `LOG_TOKENS` makes
// the carried parser `console.log` every lexical token of what it parses and `LOG_STREAM` makes the composer
// `console.dir` the whole token tree, both to stdout and neither through this project's own escaping -- and what is
// parsed here is a project agent's definition, an ignored key's value among it. Neither switch is anything a session
// sets: both are inherited from an exported shell variable or a parent process, and **both count `0` as on**, because
// `process.env` holds strings and `'0'` is truthy. The carried tree may not be edited, so the environment the parser
// runs in is controlled at each entry point instead (lib/yaml.mjs withoutParserLogging).
//
// Each case first asserts that the **unguarded** copy does print under the same capture, so no row of this can pass by
// capturing nothing, and so that `0` being on is a fact of this file rather than a claim about `process.env`.
test('an inherited LOG_TOKENS or LOG_STREAM, including one set to 0, puts no definition on stdout', async (t) => {
  const { definitionFields } = await import('../plugins/aidrian/lib/definition-fields.mjs');
  const { projectMeta } = await import('../scripts/opencode-specialist-source.mjs');
  const secret = 's3cr3t-private-setting';
  const block = `name: local-reviewer\ndescription: Reviews.\ntools: [Read]\napiToken: ${secret}\n`;
  const raw = createRequire(path.join(VENDOR_PATH, 'dist', 'index.js'))('./index.js');
  const readers = [
    ['the plugin', () => definitionFields(`---\n${block}---\n\nBody.\n`, { needed: ['name', 'tools'] })],
    ['the checkout exporter', () => projectMeta(block)],
  ];
  const clear = () => {
    delete process.env.LOG_TOKENS;
    delete process.env.LOG_STREAM;
  };
  t.after(clear);

  for (const name of ['LOG_TOKENS', 'LOG_STREAM']) {
    for (const value of ['1', '0']) {
      clear();
      process.env[name] = value;
      assert.ok(stdoutOf(() => raw.parseDocument(block)).includes(secret),
        `${name}=${value}: the unguarded copy printed no definition, so the rows below capture nothing and prove nothing`);
      for (const [who, read] of readers) {
        assert.equal(stdoutOf(read), '', `${name}=${value}: ${who} put a definition on stdout`);
      }
      assert.equal(process.env[name], value, `${name} was not restored after the read, so a caller that wants it lost it`);
    }
  }

  // A switch nobody set stays unset, so the guard puts nothing in the environment a child of this process inherits.
  clear();
  for (const [, read] of readers) read();
  assert.deepEqual(['LOG_TOKENS', 'LOG_STREAM'].filter((name) => name in process.env), []);
});

// **The guard's own contract, held at the guard and not only through a reader.** The two rows above establish what the
// plugin's readers put on stdout; this one holds `withoutParserLogging` itself to what it does with the environment
// while a read runs and after it, and to the one read it will not take.
//
// The limit is that the read has to be **synchronous**. The switches go back in a `finally` that runs when `read`
// returns, so a `read` that returns a thenable had them restored while the parse they were held off for was still
// running, and the parser then printed the definition out of a guarded call that reported success. No caller is in
// that state -- every read of a definition here is synchronous -- so this is refused by name rather than supported:
// a guard that silently runs unguarded is worse than one that says it cannot take the read. The refusal is asserted
// with a switch set and with neither set, because the early return for "nothing to hold" is the second path through
// this function: a refusal that only the first path made would let an asynchronous caller pass on every machine where
// neither switch is set, and throw on the one developer's machine that exports one.
test('the guard hides the switches for a synchronous read, puts back exactly what was set, and refuses a read it cannot hide them for', async (t) => {
  const { withoutParserLogging } = await import('../plugins/aidrian/lib/yaml.mjs');
  const names = ['LOG_TOKENS', 'LOG_STREAM'];
  const clear = () => {
    for (const name of names) delete process.env[name];
  };
  t.after(clear);
  const set = (values) => {
    clear();
    for (const [name, value] of Object.entries(values)) process.env[name] = value;
  };
  // What the parser reads from the environment, with `null` for a switch that is not there at all: the difference
  // between absent and `''` is the whole of two of the rows below, since `''` is a value the parser counts as on and
  // `process.env.LOG_TOKENS = undefined` writes the string `'undefined'`, which is on as well.
  const reads = () => names.map((name) => (name in process.env ? process.env[name] : null));
  const hidden = [null, null];

  // Both set, one of them to `''`, which has to come back as `''` and not as absent.
  set({ LOG_TOKENS: '1', LOG_STREAM: '' });
  assert.deepEqual(withoutParserLogging(reads), hidden, 'a read ran with a debug switch still set');
  assert.deepEqual(reads(), ['1', ''], 'the guard did not put back exactly what was set, down to an empty value');

  // One set and one not: the one nobody set stays absent rather than coming back as `''`, which would be on.
  set({ LOG_STREAM: '0' });
  assert.deepEqual(withoutParserLogging(reads), hidden);
  assert.deepEqual(reads(), [null, '0'], 'a switch nobody set is in the environment after the read, and every child of this process inherits it');

  // Neither set: the guard adds nothing of its own.
  clear();
  assert.deepEqual(withoutParserLogging(reads), hidden);
  assert.deepEqual(reads(), hidden);

  // A read that throws restores them too, and raises its own error: everything after a failed read runs guarded again,
  // and nothing after it reads the switches as off.
  set({ LOG_TOKENS: 'x' });
  assert.throws(() => withoutParserLogging(() => {
    throw new Error('the read failed');
  }), { message: 'the read failed' });
  assert.deepEqual(reads(), ['x', null], 'a read that threw left the switches off, so a later caller that wants one lost it');

  // A nested read puts nothing back while the outer read is still running, and the outer read restores its own value.
  set({ LOG_TOKENS: 'outer' });
  const nested = withoutParserLogging(() => [withoutParserLogging(reads), reads()]);
  assert.deepEqual(nested, [hidden, hidden], 'a nested read put a switch back while the outer read was still running');
  assert.deepEqual(reads(), ['outer', null], 'the outer read`s own value was not put back after a nested read');

  // **And the read it will not take**, in both shapes a caller would hand it and from both paths through the guard.
  const shapes = [
    ['the promise an async read returns', () => Promise.resolve('parsed')],
    ['a bare thenable', () => ({ then: () => {} })],
  ];
  for (const [shape, read] of shapes) {
    for (const [state, before, after] of [['a switch set', { LOG_TOKENS: '1' }, ['1', null]], ['neither set', {}, hidden]]) {
      const where = `${shape}, with ${state}`;
      set(before);
      assert.throws(() => withoutParserLogging(read), (error) => {
        assert.match(error.message, /cannot guard an asynchronous read/u, `${where}: the refusal does not name the problem`);
        assert.match(error.message, /hold the switches around the whole asynchronous read/u,
          `${where}: the refusal says what went wrong and not what a caller that needs one does instead`);
        return true;
      }, `${where}: the guard took a read it cannot hide the switches for, and the parse runs with them back on`);
      assert.deepEqual(reads(), after, `${where}: the switches were not put back when the read was refused`);
    }
  }
});

// **And the refusal is the error the caller sees**, which is the whole value of refusing by name. The read this
// catches is usually a rejected promise -- `async () => parse(...)` on a parse that throws -- and a rejection nobody
// handles reaches Node's own handler, which ends the process with that rejection as an uncaught exception, *after* the
// refusal has already been raised and handled. The developer who just wrote the asynchronous read would then read a
// stack trace about their own parse instead of the one message that tells them what to do, at the one moment the
// refusal fires. So the guard attaches an ignoring handler to the thenable before it throws.
//
// Two processes, because this is a fact about a process and nothing less shows it: the rejection reaches Node's
// handler on a later tick, through no call this process can wrap, and the exit status is the observation. The second
// is the control -- the same unhandled rejection with no guard in front of it -- so a Node that stopped ending a
// process for one would fail there rather than let the row above pass on a claim it no longer holds. Node prints the
// rejected value itself for an `Error` reason, and `ERR_UNHANDLED_REJECTION` only for a reason that is not one, so
// both rows are read off the marker in the reason and the exit status rather than off that code's name.
test('a refused asynchronous read leaves the refusal as the error, and no rejection of its own to end the process', () => {
  const guarded = `
    import { withoutParserLogging } from ${JSON.stringify(new URL('../plugins/aidrian/lib/yaml.mjs', import.meta.url).href)};
    try {
      withoutParserLogging(() => Promise.reject(new Error('REJECTED-PARSE')));
    } catch (error) {
      process.stdout.write(error.message);
    }
    await new Promise((done) => setTimeout(done, 50));
    process.stdout.write(' | still running');
  `;
  // process-proof: the rejection reaches Node's own handler on a later tick and ends the process there, so only a real process shows which error a caller is left with.
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', guarded], { encoding: 'utf8' });
  assert.equal(run.status, 0, `the refused read ended the process: ${run.stderr}`);
  assert.match(run.stdout, /^withoutParserLogging cannot guard an asynchronous read/u,
    'the caller was left with some other error than the refusal');
  assert.match(run.stdout, /hold the switches around the whole asynchronous read in the caller\. \| still running$/u,
    'the process did not reach the tick after the refusal, so the rejection it discarded ended it');
  assert.equal(run.stderr, '', `the refused read wrote to stderr: ${run.stderr}`);

  const control = `
    Promise.reject(new Error('CONTROL-REJECTION'));
    await new Promise((done) => setTimeout(done, 50));
    process.stdout.write('this process survived a rejection nobody handled');
  `;
  // process-proof: whether this Node still ends a process for a rejection nobody handled is the runtime's own behaviour, and it is what the row above is worth.
  const unguarded = spawnSync(process.execPath, ['--input-type=module', '-e', control], { encoding: 'utf8' });
  assert.notEqual(unguarded.status, 0, 'a rejection nobody handled no longer ends a process here, so the row above holds nothing');
  assert.match(unguarded.stderr, /CONTROL-REJECTION/u, 'the control wrote no rejection to stderr, so this case captures nothing');
  assert.doesNotMatch(unguarded.stdout, /survived/u, 'the control ran on past the rejection, so ending the process is not what the row above avoids');
});

// **R2-8: and what the parser writes to stderr about what it was handed, which the row above does not see.** A warning
// the parser raises goes out through `process.emitWarning`, and the construct it warns about is in the text: a key
// whose resolved value is no string -- a scalar tagged `!!binary`, a timestamp -- is stringified for a JS object key
// and the warning quotes the **decoded** key. That happens while a document is *converted*, not while it is parsed, so
// it needs neither debug switch and no fault in the document: the reader returned success, raised nothing, and a
// definition's own bytes were on stderr. `lib/yaml.mjs` holds `logLevel` at `'error'` for every read, which is the
// level the checkout exporter already read at.
//
// Read in a child process, and both halves in the **same** one: `process.emitWarning` reaches stderr through Node's
// own warning handler, on a later tick and never through a call this process can wrap, so only a real process shows
// what it wrote. The control is the unguarded copy reading the same shape under its own default `logLevel`, carrying
// its own marker, so a run that captured nothing fails on the control's marker before it can pass on the guard's.
test('converting a definition writes none of it to stderr, where the parser`s own warning would carry a decoded key', () => {
  const keyOf = (marker) => Buffer.from(marker).toString('base64');
  const source = `
    import { definitionFields } from ${JSON.stringify(new URL('../plugins/aidrian/lib/definition-fields.mjs', import.meta.url).href)};
    import { createRequire } from 'node:module';
    const block = (marker) => \`name: local-reviewer\\ndescription: Reviews.\\ntools: [Read]\\nnotes:\\n  !!binary \${marker}: x\\n\`;
    const raw = createRequire(${JSON.stringify(path.join(VENDOR_PATH, 'dist', 'index.js'))})('./index.js');
    raw.parseDocument(block(${JSON.stringify(keyOf('CONTROL-KEY'))})).toJS();
    const read = definitionFields(\`---\\n\${block(${JSON.stringify(keyOf('GUARDED-KEY'))})}---\\n\\nBody.\\n\`, { needed: ['name', 'tools'] });
    await new Promise((done) => setTimeout(done, 50));
    process.stdout.write(JSON.stringify({ problem: read.problem, ignored: read.ignored }));
  `;
  // process-proof: a warning reaches stderr through Node's own handler on a later tick, so only a real process shows whether the decoded key was written.
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { problem: null, ignored: ['description', 'notes'] },
    'the guarded read must have returned success, or this holds nothing about a read that raised no fault');
  assert.match(run.stderr, /Keys with collection values will be stringified[^\n]*CONTROL-KEY/u,
    'the unguarded copy wrote no decoded key to stderr, so this test captures nothing and proves nothing');
  assert.doesNotMatch(run.stderr, /GUARDED-KEY/u, 'the guarded read wrote a definition`s own decoded key to stderr');
});

// The `node_modules` the installed `yaml` actually lives in, found by **Node's own resolution** and not assumed to be
// `ROOT/node_modules`: a task worktree of this repository has none of its own and resolves the package by walking up
// to the main checkout's, so a fixture linking `ROOT/node_modules` links a path that is not there, the script reports
// `the yaml package is not installed`, and six rows below fail on their own fixture rather than on what they test.
function installedModules() {
  const folder = path.dirname(path.dirname(installedManifest()));
  assert.equal(path.basename(folder), 'node_modules', `the installed yaml is not in a node_modules folder but in ${folder}`);
  return folder;
}

// Whether `dir` has no `node_modules` on the way up to the filesystem root, which is what it takes for a fixture made
// under it to resolve nothing: Node walks every ancestor of the file it resolves from, and no flag turns that off.
//
// **Asked of the folder itself and not of the name it was reached by** (R1-2). A fixture root is realpathed before
// anything launches in it, and TMPDIR is free to be a link: a link that lands inside a checkout has lexical ancestors
// of its own that hold no packages, so the name read as clear while the folder the fixture was made in resolved that
// checkout's. A path that cannot be canonicalized is no clear base either, since nothing read it.
const clearOf = (dir) => {
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return false;
  }
  for (let at = real; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, 'node_modules'))) return false;
    if (path.dirname(at) === at) return true;
  }
};

// Where to make a fixture that must resolve nothing (R1-2). `tmpdir()` is clear on a normal machine, and TMPDIR can be
// set inside a checkout -- this repository's own task worktrees sit under one, and `scripts/test-state.mjs` makes its
// folder there too -- where the walk above reaches that checkout's packages. The platform's own temporary root is the
// second candidate, and when neither is clear the case fails rather than passing on what the machine answers.
function clearBase() {
  const base = [tmpdir(), path.sep === '/' ? '/tmp' : tmpdir()].find((dir) => existsSync(dir) && clearOf(dir));
  assert.ok(base, `every temporary folder here has node_modules above it (TMPDIR is ${tmpdir()}), so no fixture here resolves nothing`);
  return base;
}

// A repository root the script can run in: its own `package.json` pin, its own copy of the script, the real
// `node_modules` so `yaml` resolves, and a copy of the carried tree for the fixture to spoil.
// The path is realpathed: on macOS the temporary folder is reached through a symlink, and the script decides whether
// it is the main module by comparing `process.argv[1]` with its own resolved URL, so a run under the symlinked path
// loads the script and does nothing at all -- an exit 0 that would read as a passing check.
//
// With `installed: false` the link is left out, which is a checkout where `npm ci` has not run: nothing resolves
// `yaml` from a temporary folder, so the script there reads the state a fresh clone is in, at the cost of one process
// rather than of a clone and an install.
//
// **That root carries the flags its launches need, and sits where nothing resolves above it** (R1-2). Leaving the link
// out stops the local lookup and nothing else, and a fixture that resolves `yaml` anyway reports a copy it could
// compare after all, so the case asserting what a never-installed checkout is told fails against correct code -- a
// verdict that is the machine's answer and holds nothing. Two searches have to be stopped, and one flag stops one of
// them: `--no-global-search-paths` leaves out `NODE_PATH`, which a reviewer's probe pointed at the main checkout's
// packages, and the home folders, while Node walks every ancestor directory whatever that flag says. So the flags
// travel with the root rather than with the caller that remembers them, and `clearBase` is where the root is made.
function fixtureRoot(t, pin = PINNED, { installed = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(installed ? tmpdir() : clearBase(), 'aidrian-vendor-yaml-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'fixture', devDependencies: { yaml: pin } }, null, 2)}\n`);
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  cpSync(SCRIPT, path.join(root, 'scripts/vendor-yaml.mjs'));
  if (installed) symlinkSync(installedModules(), path.join(root, 'node_modules'), 'dir');
  const vendor = path.join(root, 'plugins/aidrian/lib/vendor/yaml');
  mkdirSync(path.dirname(vendor), { recursive: true });
  cpSync(VENDOR_PATH, vendor, { recursive: true });
  return { root, vendor, node: installed ? [] : ['--no-global-search-paths'] };
}

// What `--check` reported in that root: { status, stderr }. `node` is the fixture's own launch flags.
function check(root, node = []) {
  try {
    // process-proof: what a check reports is its own exit status and its stderr, which only running it shows
    const stdout = execFileSync(process.execPath, [...node, path.join(root, 'scripts/vendor-yaml.mjs'), '--check'], { cwd: root, encoding: 'utf8' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

// What the **write** -- the script with no `--check`, the command the report tells a maintainer to run -- reported in
// that root: { status, stderr }.
function vendorWrite(root, node = []) {
  try {
    // process-proof: what the write does to the filesystem, and whether it refuses, only running it shows
    const stdout = execFileSync(process.execPath, [...node, path.join(root, 'scripts/vendor-yaml.mjs')], { cwd: root, encoding: 'utf8' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

// Every file under `dir` by relative path, each with a digest of its bytes: what a checkout holds, to compare before
// with after. A digest and not the bytes, so a row that fails names the files that changed rather than printing half
// a megabyte of base64 for a parser nobody is reading in a test report.
//
// A folder that is not there answers as the one entry saying so, and never as a read that threw: a write that removed
// the tree and then reported is exactly what the rows below are watching for, and `readdirSync` would end such a case
// on an ENOENT that names this file's own walk rather than on the comparison that says the tree is gone.
const snapshot = (dir) => (existsSync(dir)
  ? new Map(walk(dir).map(({ relative }) => [relative, createHash('sha256').update(readFileSync(path.join(dir, relative))).digest('hex')]))
  : new Map([[dir, 'the folder is not there']]));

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

// **A carried file replaced by a link to the installed package is refused** (R1-5). Both readers of the copy used
// `readFileSync`, which follows a link, so such a file compared byte for byte with the pin while the repository
// carried none of its bytes -- and the hosts the copy exists for install this plugin with no `node_modules` for the
// link to reach. The copy must be self-contained, so the check asks what each path **is**, not only what it reads as.
test('--check refuses a carried file that is a link to the installed package, however well its bytes match', (t) => {
  const { root, vendor } = fixtureRoot(t);
  const linked = path.join(vendor, 'dist/public-api.js');
  const target = path.join(installedModules(), 'yaml/dist/public-api.js');
  assert.ok(readFileSync(linked).equals(readFileSync(target)), 'the link must point at the very bytes the check compares');
  rmSync(linked);
  symlinkSync(target, linked, 'file');

  const result = check(root);
  assert.equal(result.status, 1, 'a linked carried file must fail the check, whatever it reads as');
  assert.match(result.stderr, /not a regular file: dist[/\\]public-api\.js/u, 'the linked path must be named');
});

// **And a carried tree whose own root is a link is refused, however well every file under it matches** (R2-10). Both
// readers of the copy asked `statSync` or `readdirSync` at the root, and both follow a link there, so replacing the
// local vendor directory with a link to another checkout's matching copy was read through and certified: the bytes
// compared byte for byte with the pin and this repository carried none of them, which is the one thing the copy exists
// to do. The link here points at this repository's own carried tree, so every byte under it matches and the root is
// the only fault there is.
test('--check refuses a carried tree whose own root is a link, however well its files match', (t) => {
  const { root, vendor } = fixtureRoot(t);
  assert.equal(check(root).status, 0, 'the untouched fixture must pass, or the rows below prove nothing');
  rmSync(vendor, { force: true, recursive: true });
  symlinkSync(VENDOR_PATH, vendor, 'dir');
  assert.ok(readFileSync(path.join(vendor, 'dist/index.js')).equals(readFileSync(path.join(VENDOR_PATH, 'dist/index.js'))),
    'the link must be read through to the very bytes the check compares, or it is not the case this refuses');

  const result = check(root);
  assert.equal(result.status, 1, 'a linked vendor root must fail the check, whatever its files read as');
  assert.match(result.stderr, /not a directory: plugins\/aidrian\/lib\/vendor\/yaml/u, 'the root must be named as the one fault');
  assert.doesNotMatch(result.stderr, /missing: /u, 'one fault at the root is the whole report, not 74 missing files');
  // And the same walk this file`s own byte comparison asks of the real tree catches this fixture.
  assert.deepEqual(linkedAbove(root, VENDOR_RELATIVE), [VENDOR_RELATIVE]);
});

// **And a link at a directory *above* the tree is refused too, which is the same defect at its third component**
// (R3-14). `lstatSync(VENDOR)` rejects a link at `yaml` itself and looks at nothing above it, so replacing
// `plugins/aidrian/lib/vendor` -- or `lib`, or `aidrian`, or `plugins` -- with a link to another checkout's matching
// directory left both this file's walk and the script's reading through to bytes outside the checkout, certified
// against the pin while the repository carried none of them. Each component is a row here, because the fix that names
// one component is the fix this has now had three times: the walk is what is being held, not the last name on it.
test('--check refuses a link at any directory above the carried tree, however well its files match', (t) => {
  for (const linked of ['plugins', 'plugins/aidrian', 'plugins/aidrian/lib', 'plugins/aidrian/lib/vendor']) {
    const { root } = fixtureRoot(t);
    assert.equal(check(root).status, 0, `${linked}: the untouched fixture must pass, or this row proves nothing`);
    const at = path.join(root, linked);
    rmSync(at, { force: true, recursive: true });
    symlinkSync(path.join(ROOT, linked), at, 'dir');

    // The link is read through to the very bytes the check compares, so the copy under it is beyond reproach and the
    // component is the only fault there is.
    const under = path.join(root, VENDOR_RELATIVE, 'dist/index.js');
    assert.ok(readFileSync(under).equals(readFileSync(path.join(VENDOR_PATH, 'dist/index.js'))),
      `${linked}: the link must be read through to the bytes the check compares, or it is not the case this refuses`);

    const result = check(root);
    assert.equal(result.status, 1, `${linked}: a linked directory above the carried tree must fail the check`);
    assert.match(result.stderr, new RegExp(`not a directory: ${linked.replaceAll('/', '\\/')}$`, 'mu'),
      `${linked}: the linked component itself must be named, not the tree below it`);
    assert.doesNotMatch(result.stderr, /missing: /u, `${linked}: one fault on the path is the whole report, not 74 missing files`);
    assert.deepEqual(linkedAbove(root, VENDOR_RELATIVE), [linked], `${linked}: this file's own walk must name the same component`);

    // **And the report must not answer a linked parent by telling the maintainer to run the write** (R4-15): that
    // command follows the link and removes the tree it points at, so the remedy names replacing the link first. The
    // row below holds what happens if someone runs it anyway.
    assert.match(result.stderr, new RegExp(`^Replace ${linked.replaceAll('/', '\\/')} with a real directory first`, 'mu'),
      `${linked}: the report must name replacing the linked directory, not a re-vendor that writes through it`);
    assert.doesNotMatch(result.stderr, /^Run npm ci, then node scripts\/vendor-yaml\.mjs/mu,
      `${linked}: the plain re-vendor line is the remedy for a drifted copy, and here it is the destructive one`);
  }
});

// **And the write refuses that link too, leaving the tree it points at whole** (R4-15). The path walk ran in `--check`
// alone: the check named the linked parent and then closed by telling the maintainer to run this script, and this
// script's `rmSync`, `mkdirSync` and `writeFileSync` all follow a link above the tree. So the write removed the
// *other* checkout's carried parser, local work in it and all, recreated this copy there, and left the link in place
// -- a deletion in a working tree nobody named, fired by the check doing its job.
//
// The link here points at a second temporary checkout with a file of its own under the carried tree, and what every
// row asserts is that that checkout is byte for byte what it was. A row that asserted only a non-zero exit could not
// fail for the harm this is about, since the harm is the deletion and not the status.
test('the write refuses a link at any directory above the carried tree, and leaves the tree it points at whole', (t) => {
  const control = fixtureRoot(t);
  assert.equal(vendorWrite(control.root).status, 0, 'the write must succeed on an untouched fixture, or the rows below prove nothing');

  for (const linked of ['plugins', 'plugins/aidrian', 'plugins/aidrian/lib', 'plugins/aidrian/lib/vendor']) {
    const { root } = fixtureRoot(t);

    // Another checkout of this repository, reached through the link: its own copy of the carried tree, and a file in
    // it that stands for whatever local work the real case would discard.
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-other-checkout-')));
    t.after(() => rmSync(other, { force: true, recursive: true }));
    const carried = path.join(other, VENDOR_RELATIVE);
    mkdirSync(path.dirname(carried), { recursive: true });
    cpSync(VENDOR_PATH, carried, { recursive: true });
    writeFileSync(path.join(carried, 'LOCAL-WORK.txt'), 'uncommitted work in the other checkout\n');
    const before = snapshot(carried);

    const at = path.join(root, linked);
    rmSync(at, { force: true, recursive: true });
    symlinkSync(path.join(other, linked), at, 'dir');
    assert.ok(readFileSync(path.join(root, VENDOR_RELATIVE, 'dist/index.js')).equals(readFileSync(path.join(VENDOR_PATH, 'dist/index.js'))),
      `${linked}: the link must be read through to the other checkout's copy, or it is not the case this refuses`);

    const result = vendorWrite(root);

    // **The other checkout first, and before the exit status**: the harm is the deletion, so that is what this row
    // fails for. Asked before the status, a regression cannot be read as a refusal that merely stopped reporting.
    assert.deepEqual(snapshot(carried), before,
      `${linked}: the write changed the tree the link points at, which is another checkout's copy of the parser`);
    assert.ok(lstatSync(at).isSymbolicLink(), `${linked}: the link itself must still be there for the maintainer to replace`);

    assert.equal(result.status, 1, `${linked}: the write must refuse a linked directory above the carried tree`);
    assert.match(result.stderr, new RegExp(`was not written: not a directory: ${linked.replaceAll('/', '\\/')}: replace it with a real directory`, 'u'),
      `${linked}: the refusal must name the linked component and what replaces it`);
  }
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

// **A base for a fixture that must resolve nothing is read as a folder, not as a name** (R1-2). `clearOf` walked the
// lexical ancestors of the candidate, and TMPDIR is free to be a link: pointed into a checkout, the link's own
// ancestors hold no packages, the base read as clear, and the fixture made under it resolved that checkout's yaml --
// a case that then fails against correct code. The link here is built rather than looked for, so the row holds the
// same whatever TMPDIR is on the machine running it.
test('a base for a fixture that must resolve nothing is read through to the folder it names', (t) => {
  const base = realpathSync(mkdtempSync(path.join(clearBase(), 'aidrian-vendor-base-')));
  t.after(() => rmSync(base, { force: true, recursive: true }));
  assert.equal(clearOf(base), true, 'a temporary folder with no packages above it must read as clear, or the row below proves nothing');

  // A checkout with packages, a folder inside it that holds none of its own, and a link to that folder: the link's
  // lexical ancestors are the base's, and the folder's real ancestors are the checkout's, which is the whole fault.
  const packaged = path.join(base, 'checkout');
  mkdirSync(path.join(packaged, 'node_modules'), { recursive: true });
  const inside = path.join(packaged, 'tmp');
  mkdirSync(inside);
  const link = path.join(base, 'tmp-that-lands-in-a-checkout');
  symlinkSync(inside, link, 'dir');
  assert.equal(clearOf(inside), false, 'a folder inside a checkout with packages must not read as clear, or the row below proves nothing');
  assert.equal(clearOf(link), false, 'a link into a checkout with packages read as clear, so a fixture under it resolves them');
  assert.equal(clearOf(path.join(base, 'not-there')), false, 'a path that cannot be read must not read as clear: nothing read it');
});

// **A checkout where nothing is installed is told which step is missing, and nothing about the copy** (lesson
// d59611cb). Not a byte of the carried tree can be compared there, so the copy is in no doubt and the drift report was
// the wrong one twice over: its headline said the copy "cannot be shown to be" the pin, which reads as a fault of the
// copy or of this check, and its closing line told the maintainer to re-vendor and commit -- a diff that does not
// exist, and a write this state cannot even make. The step is the whole report instead.
test('--check names the install step and nothing about the copy when the pinned package is not installed', (t) => {
  const { root, vendor, node } = fixtureRoot(t, PINNED, { installed: false });
  const result = check(root, node);
  assert.equal(result.status, 1, 'a checkout with nothing installed must fail the check');
  assert.match(result.stderr, /is not installed, so not a byte of the copy was read/u, 'the report must say that nothing of the copy was read');
  assert.match(result.stderr, /^Run npm ci in this checkout/mu, 'the report must name the step a session runs, on a line of its own');
  assert.doesNotMatch(result.stderr, /cannot be shown to be/u, 'the drift headline casts doubt on a copy that was never read');
  assert.doesNotMatch(result.stderr, /node scripts\/vendor-yaml\.mjs/u, 'nothing drifted, so a re-vendor is not what clears this');
  assert.doesNotMatch(result.stderr, /commit what changes/u, 'there is no diff to commit, so the report must not ask for one');
  assert.doesNotMatch(result.stderr, /missing: |differs: /u, 'no carried file was read, so none of them is missing or differing');
  assert.doesNotMatch(result.stderr, /^\s+at /mu, 'the refusal must be reported, never thrown: no stack frame belongs in it');
  assert.match(result.stderr, /Then run this check again/u, 'the check`s own follow-up is to read again, which is what this command does');

  // **And the write names the install step and then its own follow-up, which is never to repeat the write** (R1-1).
  // It printed the check's line -- run `npm ci`, then this command again, nothing to re-vendor and nothing to commit
  // -- and repeating *this* command removes the carried tree, writes it anew and stages it with `git add`, over any
  // local work in that tree. A report that answers "nothing is installed" with a destructive command is the very
  // fault this branch exists to clear, one path over.
  // **And the tree it refuses to write is whole afterwards** (R3-6). Every line above is a promise about what the
  // write did not do, and only the bytes say whether it kept it: a refusal that removed the tree first, or wrote it
  // anew and then reported, reads exactly the same. The file stands for whatever local work a real checkout holds,
  // and the tree is read before the status, so a regression fails for the harm and not for the wording.
  writeFileSync(path.join(vendor, 'LOCAL-WORK.txt'), 'uncommitted work in this checkout\n');
  const before = snapshot(vendor);
  const written = vendorWrite(root, node);
  assert.deepEqual(snapshot(vendor), before, 'the refused write changed the carried tree it had just reported it would not write');
  assert.equal(written.status, 1, 'the write must refuse a checkout with nothing installed');
  assert.match(written.stderr, /^Run npm ci in this checkout/mu, 'the write`s refusal must name the step too');
  assert.match(written.stderr, /Then run node scripts\/vendor-yaml\.mjs --check to verify the copy/u,
    'the write must send a reader who only wanted the copy verified to the check, which reads and writes nothing');
  assert.match(written.stderr, /Do not repeat this write to clear this/u, 'the write must say that repeating it is not what clears this');
  assert.match(written.stderr, /removes the carried tree, writes it anew and stages it/u, 'the write must say what repeating it would do');
  assert.doesNotMatch(written.stderr, /Then run this check again/u, 'the write told the maintainer to repeat the write, which removes the tree and stages over local work');
  assert.doesNotMatch(written.stderr, /nothing is to be re-vendored and nothing committed/iu,
    'the write assured the maintainer that nothing is re-vendored or committed, which is what repeating it does');
});

// **A package that is installed and resolves badly keeps its own cause, and is answered with no re-vendor** (R1-3,
// R2-4). Every failure of the lookup was read as the missing install, so a package that is right there was answered
// with "run npm ci", a cause nobody read, while the one raised went unsaid -- and the report then closed with the
// drift remedy, which tells a maintainer to run the write and commit, after a check that compared no file at all.
//
// Both shapes are fixtures here, because the code tells them apart from nothing: a manifest whose `exports` map hides
// `package.json` raises ERR_PACKAGE_PATH_NOT_EXPORTED, and one whose export target is absent, as a half-finished
// install leaves it, raises the very MODULE_NOT_FOUND an absent package raises.
test('--check reports a lookup that failed with the package installed by its code, with no install step and no re-vendor', (t) => {
  const shapes = [
    ['the manifest is not exported', { '.': './dist/index.js' }, 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    ['its export target is absent', { './package.json': './missing.json' }, 'MODULE_NOT_FOUND'],
  ];
  for (const [shape, exports, code] of shapes) {
    const { root, vendor, node } = fixtureRoot(t, PINNED, { installed: false });
    const stub = path.join(root, 'node_modules/yaml');
    mkdirSync(stub, { recursive: true });
    writeFileSync(path.join(stub, 'package.json'), `${JSON.stringify({ name: 'yaml', version: PINNED, exports })}\n`);

    const result = check(root, node);
    assert.equal(result.status, 1, `${shape}: a package whose manifest cannot be resolved must fail the check`);
    assert.match(result.stderr, new RegExp(`resolving yaml/package\\.json failed with ${code}`, 'u'),
      `${shape}: the report must name the lookup that failed and the code it failed with`);
    assert.match(result.stderr, /and yaml is installed in /u, `${shape}: the report must say that the package is there, which is what tells this from the install step`);
    assert.doesNotMatch(result.stderr, /is not installed/u, `${shape}: a package that is installed must not be reported as one that is not`);
    assert.doesNotMatch(result.stderr, /^Run npm ci in this checkout/mu, `${shape}: the install step is the answer to nothing being installed, and this package is`);
    assert.match(result.stderr, /Then run this check again/u, `${shape}: the report must close with the command that reads again`);

    // **And never with the write**, which this state no more asks for than a checkout with nothing installed does: it
    // removes the carried tree, writes it anew and stages it with `git add`, after a check that compared no file.
    assert.doesNotMatch(result.stderr, /commit what changes/u, `${shape}: no file was compared, so there is no diff to commit`);
    assert.doesNotMatch(result.stderr, /Run npm ci, then node scripts\/vendor-yaml\.mjs/u,
      `${shape}: the report tells the maintainer to run the write, which replaces and stages the carried tree`);
    assert.doesNotMatch(result.stderr, /^\s+at /mu, `${shape}: the refusal must be reported, never thrown: no stack frame belongs in it`);

    // And the write refuses it with its own follow-up, which is the check and not itself, and leaves the tree whole
    // (R3-6): the bytes are read before the status, so a write that removed the tree and then reported fails here.
    writeFileSync(path.join(vendor, 'LOCAL-WORK.txt'), 'uncommitted work in this checkout\n');
    const before = snapshot(vendor);
    const written = vendorWrite(root, node);
    assert.deepEqual(snapshot(vendor), before, `${shape}: the refused write changed the carried tree it reported it would not write`);
    assert.equal(written.status, 1, `${shape}: the write must refuse a package it cannot read`);
    assert.match(written.stderr, /Do not repeat this write to clear this/u, `${shape}: the write must say that repeating it is not what clears this`);
    assert.doesNotMatch(written.stderr, /Then run this check again/u, `${shape}: the write told the maintainer to repeat the write`);
  }
});

// **And a probe that cannot read ends nothing and claims nothing** (R3-5). Establishing whether the package is there
// is itself a read, it runs inside the `catch` of the failed lookup, and `existsSync` throws ERR_ACCESS_DENIED under
// Node's permission model: unguarded, the script ended with a stack trace raised from within that handler, which lost
// the lookup error it was asked about and printed no line a reader could act on. Run with the real flag rather than
// asserted from the source, because what a throw from inside a `catch` does to a process is the process's own answer;
// the flag was named `--experimental-permission` before Node 23, and a Node that takes neither fails the first row
// rather than passing on a run that never applied it.
test('--check reports a lookup whose package probe could not read, and no probe ends it with a stack trace', (t) => {
  const { root, node } = fixtureRoot(t, PINNED, { installed: false });
  const stub = path.join(root, 'node_modules/yaml');
  mkdirSync(stub, { recursive: true });
  writeFileSync(path.join(stub, 'package.json'), `${JSON.stringify({ name: 'yaml', version: PINNED, exports: { '.': './dist/index.js' } })}\n`);

  // Everything the check reads is allowed except the folders the probe asks about, which is the one read denied here.
  const permission = Number(process.versions.node.split('.')[0]) >= 23 ? '--permission' : '--experimental-permission';
  const allowed = ['scripts/*', 'package.json', 'plugins/*'].map((part) => `--allow-fs-read=${path.join(root, part)}`);
  const result = check(root, [...node, permission, ...allowed]);
  assert.doesNotMatch(result.stderr, /bad option|not allowed in NODE_OPTIONS/u, `this node does not take ${permission}, so nothing below was run under it`);
  assert.match(result.stderr, /ERR_ACCESS_DENIED/u, 'nothing was denied in this run, so this case holds nothing about a read that is');

  assert.equal(result.status, 1, 'a lookup whose probe could not read must fail the check');
  assert.doesNotMatch(result.stderr, /^\s+at /mu, 'the probe ended the script with a stack trace raised inside the handler of the lookup it was asked about');
  assert.match(result.stderr, /resolving yaml\/package\.json failed with ERR_ACCESS_DENIED/u,
    'the lookup that failed must be reported by its own code, which is what the reader was asking about');
  assert.match(result.stderr, /reading whether yaml is installed answered ERR_ACCESS_DENIED, so that is unknown here/u,
    'a probe that read nothing must say so by the code of the read that failed, and claim neither that the package is there nor that it is not');
  assert.doesNotMatch(result.stderr, /^Run npm ci in this checkout/mu, 'a probe that read nothing established no absence, so the install step is a claim it cannot make');
  assert.match(result.stderr, /Then run this check again/u, 'the report must close with the command that reads again, and never with the write');
  assert.doesNotMatch(result.stderr, /commit what changes/u, 'no file was compared, so there is no diff to commit');

  // **And the step it names is the read, not an install** (R4-8). A report that says the state is unknown and then
  // sends the maintainer to `npm ci` or to replacing the package names two things that clear nothing: nothing npm does
  // gives this command a read it was refused. Neither claim about the install may be in it either.
  assert.match(result.stderr, /Give this command read access to the folders the lookup searched/u, 'the report must name the read that was refused as what clears this');
  assert.doesNotMatch(result.stderr, /Repair the install/u, 'an install repairs a package that was read, and this read was refused');
  assert.doesNotMatch(result.stderr, /and yaml is installed in /u, 'nothing read whether the package is there, so the report must not say that it is');
  assert.doesNotMatch(result.stderr, /is not installed/u, 'nothing read whether the package is there, so the report must not say that it is not');

  // And the write refuses the same state with its own follow-up, which is the check and never itself.
  const written = vendorWrite(root, [...node, permission, ...allowed]);
  assert.equal(written.status, 1, 'the write must refuse a lookup whose probe could not read');
  assert.match(written.stderr, /Give this command read access to the folders the lookup searched/u, 'the write must name the refused read too');
  assert.match(written.stderr, /Do not repeat this write to clear this/u, 'the write must say that repeating it is not what clears this');
});

// **A folder that may not be read is no evidence that the package is absent** (R4-7). The probe asked `existsSync`,
// which answers `false` for a folder this user cannot read exactly as it does for one that is not there, so a denied
// `node_modules` read as an empty machine: the report named the install step, and `npm ci` is not what clears a
// permission. The folder here is real and holds the package; only its mode is the fault.
test('--check tells a folder it may not read from one with no package in it', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && `${SKIP_REQUIRES}folder modes that bind this user` }, async (t) => {
  const { root, node } = fixtureRoot(t, PINNED, { installed: false });
  const modules = path.join(root, 'node_modules');
  mkdirSync(path.join(modules, 'yaml'), { recursive: true });
  writeFileSync(path.join(modules, 'yaml/package.json'), `${JSON.stringify({ name: 'yaml', version: PINNED })}\n`);
  // **The mode goes back in a `finally`, before the fixture's own cleanup runs** (R5-10). `fixtureRoot` registered the
  // recursive removal of this root first and Node runs its `after` hooks in that order, so a row that failed while the
  // folder was still mode 000 ended the run on an ENOTEMPTY from the cleanup -- a second error, over the one that
  // matters, and a fixture left on the disk. Nothing between the mode change and the restore may assert.
  const denied = (run) => {
    chmodSync(modules, 0o000);
    try {
      return run();
    } finally {
      chmodSync(modules, 0o700);
    }
  };
  t.after(() => existsSync(modules) && chmodSync(modules, 0o700));

  const { reads, result } = denied(() => ({
    reads: (() => {
      try {
        return statSync(path.join(modules, 'yaml')) && 'read it';
      } catch (error) {
        return error.code;
      }
    })(),
    result: check(root, node),
  }));
  assert.equal(reads, 'EACCES', 'this user is not bound by the folder`s mode, so nothing below was denied');
  assert.equal(result.status, 1, 'a lookup into a folder that cannot be read must fail the check');
  assert.doesNotMatch(result.stderr, /is not installed/u, 'a folder that could not be read was reported as a machine with nothing installed');
  assert.doesNotMatch(result.stderr, /^Run npm ci in this checkout/mu, 'the install step answers an absence this read never established');
  assert.match(result.stderr, /reading whether yaml is installed answered EACCES/u, 'the report must name the read that failed and the code it failed with');
  assert.match(result.stderr, /Give this command read access/u, 'the report must name the read that was refused as what clears this');
  assert.doesNotMatch(result.stderr, /^\s+at /mu, 'the refusal must be reported, never thrown: no stack frame belongs in it');

  // And this file's own probe answers the same way, since it is the same read written out twice and the readers of it
  // here would otherwise fall through to the install step for a folder nobody could read. Its own code comes back with
  // it, so a reader of a failure here is told which read failed and not merely that one did.
  const answer = denied(() => probe({ resolve: Object.assign(() => '', { paths: () => [modules] }) }));
  assert.deepEqual(answer, { unknown: 'EACCES' }, 'a folder that could not be read answered as a folder with no package in it');

  // **And a folder nobody could read is never settled by a readable copy further up** (R4-8): Node would have resolved
  // the nearer one, so the denial is the answer and a report built on the later folder names the wrong install. Asked
  // of **both** probes, the script's and this file's, since the order lives in each of them (R6-11), and the readable
  // folder is the fixture's own: a case about a checkout with nothing installed may not need something installed.
  const fallback = path.join(root, 'readable-node-modules');
  mkdirSync(path.join(fallback, 'yaml'), { recursive: true });
  const searched = { resolve: Object.assign(() => '', { paths: () => [modules, fallback] }) };
  assert.deepEqual(probe({ resolve: Object.assign(() => '', { paths: () => [fallback] }) }), { where: fallback },
    'the readable folder must read as one that holds the package, or the rows below prove nothing');
  const { packageFolder } = await import('../scripts/vendor-yaml.mjs');
  for (const [whose, read] of [['the script`s probe', packageFolder], ['this file`s own probe', probe]]) {
    assert.deepEqual(denied(() => read(searched)), { unknown: 'EACCES' },
      `${whose}: a readable copy further up masked a folder the lookup would have read first`);

    // **And no folder is read after the answer is decided, whichever answer decides it** (R6-12, R7-14): one search
    // path on a stalled mount would hold the whole report behind a diagnosis there already is, and a probe that stops
    // for a denial and reads on past a package it found still pays for that mount. Which folders were asked for is
    // what shows it, so each list is handed over through a proxy that records every index as it is taken.
    const watch = (folders) => {
      const asked = [];
      const watched = new Proxy(folders, {
        get(list, key) {
          if (typeof key === 'string' && /^\d+$/u.test(key)) asked.push(list[key]);
          return list[key];
        },
      });
      return { asked, from: { resolve: Object.assign(() => '', { paths: () => watched }) } };
    };
    for (const [first, rest, answered] of [[modules, fallback, { unknown: 'EACCES' }], [fallback, modules, { where: fallback }]]) {
      const { asked, from } = watch([first, rest]);
      assert.deepEqual(denied(() => read(from)), answered, `${whose}: the nearer folder did not decide the answer`);
      assert.deepEqual(asked, [first], `${whose}: a folder was read after the answer was decided`);
    }
  }
});

// **And this file's own reads of the package name that step, instead of Node's loader naming this file.** Nine cases
// here resolve the installed package, and in a checkout where `npm ci` has not run every one of them threw
// `Cannot find module 'yaml/package.json'` with a stack through `packageFiles` and `fixtureRoot`: nine traces that
// name the parser and this file and never the install, which is how the state came to be filed as a defect in the
// check (lesson d59611cb). What a session reads of those nine is the run summary's first-failure line, which carries
// the repository's own source line and never an error's message (scripts/run-failures.mjs), so the words have to be on
// the line that throws -- and that is asserted through `formatSummary` itself, clipping and all, rather than against a
// length written out here.
test('a checkout with nothing installed is answered with the install step, on the line a run summary prints', () => {
  const loaderError = () => Object.assign(new Error("Cannot find module 'yaml/package.json'"), { code: 'MODULE_NOT_FOUND' });
  // A resolver that fails, and the folders it says it searched: `holding` is the real `node_modules` the pinned
  // package is in, so what the helper asks of those folders it asks of a package that is really there.
  const resolver = (error, holding) => {
    const resolve = () => {
      throw error;
    };
    resolve.paths = () => (holding ? [installedModules()] : []);
    return { resolve };
  };
  const refusedBy = (from) => {
    try {
      installedManifest(from);
    } catch (error) {
      return error;
    }
    return null;
  };

  const thrown = refusedBy(resolver(loaderError(), false));
  assert.ok(thrown, 'a resolver that resolves nothing was answered with a manifest, so nothing below is read');
  assert.notEqual(thrown.code, 'MODULE_NOT_FOUND', 'Node`s own loader error is passed on, and it names no step to run');
  assert.match(thrown.message, /npm ci has not run in this checkout/u, 'the error names neither the missing step nor the command for it');

  const failure = failureOf({ file: fileURLToPath(import.meta.url), details: { error: { cause: thrown } } }, { root: ROOT });
  assert.match(failure.source, /npm ci/u, 'the source line the summary prints for this failure names no step');
  assert.match(formatSummary({ status: 1, code: 1, ran: 1, failed: [failure] }), /npm ci/u,
    'the run summary a session reads does not carry the step, so the words are too long for its line or on the wrong one');

  // **And a lookup that failed with the package right there keeps its own cause** (R1-3): the install step is the
  // answer to a package that is not there, and stating it for one that is loses what really failed. The code decides
  // nothing here, which is the point of the second row: `MODULE_NOT_FOUND` is what a package whose export target is
  // absent raises, with every file of it on disk, so the folders the lookup searched are what absence is read from.
  const shapes = [
    ['an exports map that hides the manifest', Object.assign(new Error('No "exports" main defined'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })],
    ['an export target that is absent', loaderError()],
  ];
  for (const [shape, raised] of shapes) {
    const other = refusedBy(resolver(raised, true));
    assert.match(other.message, new RegExp(`failed with ${raised.code}`, 'u'), `${shape}: the lookup must be reported by the code it failed with`);
    assert.doesNotMatch(other.message, /npm ci/u, `${shape}: a package that is installed must not be answered with the install step`);
    assert.equal(other.cause, raised, `${shape}: the error that was raised must be kept as the cause, or the only reading of it is gone`);
  }

  // **And a probe that throws is answered the same way** (R3-5): `existsSync` throws under Node's permission model,
  // and this probe runs inside the handler of the lookup, so an unguarded one replaces the error it was asked about.
  const denied = () => {
    throw Object.assign(new Error('Access to this API has been restricted'), { code: 'ERR_ACCESS_DENIED' });
  };
  const failing = resolver(loaderError(), false);
  failing.resolve.paths = denied;
  const probeFailed = refusedBy(failing);
  assert.ok(probeFailed, 'a probe that throws was answered with a manifest');
  assert.doesNotMatch(probeFailed.message, /npm ci/u, 'a probe that read nothing established no absence, so the install step is a claim it cannot make');
  assert.notEqual(probeFailed.code, 'ERR_ACCESS_DENIED', 'the probe`s own error replaced the lookup`s, which is what a reader was asking about');

  // And every read of the installed package here goes through that one place, or the traces come back for the rest.
  // The pattern matches the resolving call and not its own escaped source, so this counts the reads and never itself.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.equal([...source.matchAll(/\bresolve\('yaml\/package\.json'\)/gu)].length, 1,
    'this file resolves the pinned package somewhere other than installedManifest, and that read throws Node`s loader error');
});

// **The check CI runs calls it.** Without this line the byte comparison runs in the tests alone, and `check:static`,
// which `Static checks (Node N)` runs and which a contributor runs before a push, says nothing about the copy.
test('npm run check:static runs the vendored-parser check, and runs it first', () => {
  const scripts = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.match(scripts['check:static'], /node scripts\/vendor-yaml\.mjs --check/u,
    'check:static must run node scripts/vendor-yaml.mjs --check, or a drifted copy passes the check CI runs');
  assert.match(scripts.check, /^npm run check:static && /u);

  // **And it is the first command, because it is the one that still reports in a checkout where `npm ci` has not run**
  // (lesson d59611cb). This script needs nothing installed to say that nothing is installed; `scripts/build.mjs` reads
  // a devDependency at module scope, so with it first the whole of `npm run check` ends on Node's loader trace for
  // `smol-toml`, which names no step and reads as a defect in the repository's own code. The premise is read off that
  // script, so an edit that makes it report for itself is free to take this line out.
  assert.equal(scripts['check:static'].split(' && ')[0].trim(), 'node scripts/vendor-yaml.mjs --check',
    'check:static must start with the vendored-parser check, which is what names the install step in a checkout that was never installed');
  assert.match(readFileSync(path.join(ROOT, 'scripts/build.mjs'), 'utf8'), /^import .* from 'smol-toml';$/mu,
    'scripts/build.mjs no longer imports a devDependency at module scope, so the order above is holding nothing');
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
