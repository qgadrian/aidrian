// `plugins/aidrian/bin/aidrian`, the wrapper every host's sessions call the plugin through: it runs `../lib/cli.mjs`
// from its own file's folder, following symlinks to the real file first, so each copy of the package runs the library
// beside it and no copy needs an install step. What that is worth is in
// docs/providers/opencode.md#running-aidrian: on a Git install the folder OpenCode puts on a session's PATH is inside
// the package cache, under a path with a timestamp in it that the session resolves once, and a cache cleaner or an
// eviction can remove it while that session runs, after which the bare name and the full path a start line printed both
// fail. These cases build the copies from the wrapper in this repository, remove the timestamped one, and ask what
// answers afterwards: the vendored copy by the relative command the guide gives, and, where the PATH holds a second
// copy, that copy under the bare name with nothing said about the switch. Both are claims the guide makes.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const WRAPPER = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const SYSTEM_PATH = ['/usr/bin', '/bin'];

// A copy of the wrapper under `root`, with a library of its own that says which copy answered: the question here is
// which `lib/cli.mjs` a wrapper reaches, so the library is a stub and nothing of the real CLI runs.
function copyPackage(root, name) {
  for (const folder of ['bin', 'lib']) mkdirSync(path.join(root, folder), { recursive: true });
  copyFileSync(WRAPPER, path.join(root, 'bin', 'aidrian'));
  writeFileSync(path.join(root, 'lib', 'cli.mjs'), `console.log(${JSON.stringify(name)}, process.argv[2]);\n`);
  return path.join(root, 'bin');
}

// `command` in a shell whose PATH is the session's: the folders given, then Node, which the wrapper runs by its bare
// name, then the system folders. A `bin` entry stays on the PATH after its folder is removed, as a running session's
// does. Every command is a fixed string and no path this fixture built reaches it, since a temporary folder's name
// would be shell source inside one; `cwd` is how a case runs the relative command the guide gives.
const run = (command, { dirs, cwd }) =>
  // process-proof: only a real shell looks a bare name up on PATH and runs a `#!/bin/sh` wrapper, the question here
  spawnSync('/bin/sh', ['-c', command], {
    cwd,
    encoding: 'utf8',
    env: { PATH: [...dirs, path.dirname(process.execPath), ...SYSTEM_PATH].join(path.delimiter) },
  });

// The fixture both cases share: the shape OpenCode installs a Git entry in — a folder for the entry, a folder for the
// fetch, then the package — beside a checkout that vendors the plugin, and the fetch folder a removal takes.
function fixture(t) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-eviction-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const fetched = path.join(home, 'cache', 'opencode', 'npm', 'git-aidrian-62c3ed37', '1798552535921');
  const installedBin = copyPackage(path.join(fetched, 'node_modules', 'aidrian'), 'the installed copy');
  copyPackage(path.join(home, 'project', 'plugins', 'aidrian'), 'the vendored copy');
  return { home, fetched, installedBin, project: path.join(home, 'project') };
}

test('each copy of the package runs the library beside it, so a copy outside the evicted folder still answers', (t) => {
  const { fetched, installedBin, project } = fixture(t);

  // process-proof: the installed copy answering from the PATH, which is the state a session starts in.
  const before = run('aidrian answers', { dirs: [installedBin] });
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /^the installed copy answers$/mu,
    'the wrapper on PATH does not run the library beside its own file, so no copy of the package is self-contained');

  rmSync(fetched, { recursive: true, force: true });

  // process-proof: the shell's own lookup failure after the removal, the `command not found` the lesson records.
  const stranded = run('aidrian answers', { dirs: [installedBin] });
  assert.equal(stranded.status, 127,
    `a removed install must leave the bare name unrunnable: ${stranded.stdout}${stranded.stderr}`);

  // process-proof: the vendored copy under the relative command the guide gives, with the installed folder gone.
  const fallback = run('./plugins/aidrian/bin/aidrian answers', { dirs: [installedBin], cwd: project });
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stdout, /^the vendored copy answers$/mu,
    'a vendored copy does not run with the installed copy gone, so the provider doc sends a stranded session to a '
    + 'command that cannot answer it either');
});

test('with a second copy further along the PATH, the bare name answers from it and says nothing of the switch', (t) => {
  const { home, fetched, installedBin } = fixture(t);
  // A copy the session never asked for: a global install beside a project entry, or a checkout folder on the PATH.
  const otherBin = copyPackage(path.join(home, 'elsewhere', 'aidrian'), 'another copy');
  const dirs = [installedBin, otherBin];

  // process-proof: which of two copies on one PATH the shell runs while both are there.
  const before = run('aidrian answers', { dirs });
  assert.match(before.stdout, /^the installed copy answers$/mu, 'the first PATH entry does not win while it exists');

  rmSync(fetched, { recursive: true, force: true });

  // process-proof: the same lookup once the first entry's folder is gone, the silent switch the guide warns of.
  const after = run('aidrian answers', { dirs });
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /^another copy answers$/mu,
    'a second copy on the PATH does not answer the bare name after the eviction, so the guide warns of a switch that '
    + 'cannot happen');
  assert.doesNotMatch(after.stderr, /aidrian/u, 'the shell said something about the copy it switched to');
});
