// `plugins/aidrian/bin/aidrian`, the wrapper every host's sessions call the plugin through: it runs `../lib/cli.mjs`
// from its own file's folder, following symlinks to the real file first, so each copy of the package runs the library
// beside it and no copy needs an install step. What that is worth is in
// docs/providers/opencode.md#running-aidrian: on a Git install the folder OpenCode puts on a session's PATH is inside
// the package cache, under a path with a timestamp in it that the session resolves once, and a cache cleaner or an
// eviction can remove it while that session runs, after which the bare name and the full path a start line printed both
// fail. This case builds two copies from the wrapper in this repository, removes the timestamped one, and asks what each
// answers afterwards, so the recovery the provider doc names is checked rather than assumed.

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

// `command` in a shell whose PATH is the session's: the installed copy's `bin` first, then Node, which the wrapper runs
// by its bare name, then the system folders. The entry stays on the PATH after the folder is removed, as a running
// session's does.
const run = (command, bin) =>
  // process-proof: only a real shell looks a bare name up on PATH and runs a `#!/bin/sh` wrapper, which is the whole
  // question here; nothing in process can say what the session's shell finds.
  spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    env: { PATH: [bin, path.dirname(process.execPath), ...SYSTEM_PATH].join(path.delimiter) },
  });

test('each copy of the package runs the library beside it, so a copy outside the evicted folder still answers', (t) => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-eviction-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // The shape OpenCode installs a Git entry in: a folder for the entry, a folder for the fetch, then the package.
  const fetched = path.join(home, 'cache', 'opencode', 'npm', 'git-aidrian-62c3ed37', '1798552535921');
  const installedBin = copyPackage(path.join(fetched, 'node_modules', 'aidrian'), 'the installed copy');
  const vendored = path.join(home, 'project', 'plugins', 'aidrian');
  copyPackage(vendored, 'the vendored copy');

  // process-proof: the installed copy answering from the PATH, which is the state a session starts in.
  const before = run('aidrian answers', installedBin);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /^the installed copy answers$/mu,
    'the wrapper on PATH does not run the library beside its own file, so no copy of the package is self-contained');

  rmSync(fetched, { recursive: true, force: true });

  // process-proof: the shell's own lookup failure after the removal, the `command not found` the lesson records.
  const stranded = run('aidrian answers', installedBin);
  assert.equal(stranded.status, 127,
    `a removed install must leave the bare name unrunnable: ${stranded.stdout}${stranded.stderr}`);

  // process-proof: the vendored copy launched by its path with the installed folder gone, the recovery under test.
  const fallback = run(`${JSON.stringify(path.join(vendored, 'bin', 'aidrian'))} answers`, installedBin);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stdout, /^the vendored copy answers$/mu,
    'a vendored copy does not run with the installed copy gone, so the provider doc sends a stranded session to a '
    + 'command that cannot answer it either');
});
