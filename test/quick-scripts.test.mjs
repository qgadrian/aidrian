// The scripts tests write on macOS (scripts/quick-scripts.mjs) run as the plain files would, and start through a known file.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { SKIP_OFF, SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const KNOWN = path.join(import.meta.dirname, '../scripts/known-scripts');
const OFF = { skip: process.env.AIDRIAN_TEST_SCRIPTS === 'real' ? `${SKIP_OFF}AIDRIAN_TEST_SCRIPTS=real`
  : process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` };

// Each test file is a process of its own, so the mask of the shell that runs it changes no mode here.
process.umask(0o022);

function folder(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-quick-scripts-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a fake program a test makes executable starts through a known file, with its own path, arguments, input, and exit status', OFF, (t) => {
  const dir = folder(t);
  const [spaced, bin] = [path.join(dir, 'a folder'), path.join(dir, 'bin')];
  for (const made of [spaced, bin]) mkdirSync(made);
  const [shAt, madeAt, nodeAt] = [path.join(spaced, 'git'), path.join(bin, 'git'), path.join(bin, 'gh')];
  writeFileSync(shAt, '#!/bin/sh\nread -r line\necho "$0|$#|$2|$line"\nexit 7\n', { mode: 0o755 });
  writeFileSync(madeAt, '#!/bin/sh\nexit 3\n');
  chmodSync(madeAt, 0o755);
  writeFileSync(nodeAt, `#!${process.execPath}\nconsole.log(process.argv.slice(2).join('|'));\nprocess.exitCode = 5;\n`, { mode: 0o755 });
  assert.deepEqual([shAt, madeAt, nodeAt].map((file) => readlinkSync(file)), ['sh', 'sh', 'node'].map((name) => path.join(KNOWN, name)));
  // process-proof: only the system starting each file shows the arguments, the path, and the status its script gets.
  const [sh, made, node] = [shAt, madeAt, nodeAt].map((file) => spawnSync(file, ['a', 'b  c'], { encoding: 'utf8', input: 'in\n' }));
  assert.deepEqual([sh.status, sh.stdout], [7, `${shAt}|2|b  c|in\n`]);
  assert.equal(made.status, 3);
  assert.deepEqual([node.status, node.stdout], [5, 'a|b  c\n']);
});

test('a script written again, or made one no shell may run, never touches the known file', OFF, (t) => {
  const file = path.join(folder(t), 'gh');
  const known = readFileSync(path.join(KNOWN, 'sh'), 'utf8');
  writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(lstatSync(file).isSymbolicLink(), true);
  for (const mode of [0o700, 0o644]) {
    chmodSync(file, 0o755);
    assert.equal(lstatSync(file).isSymbolicLink(), true);
    chmodSync(file, mode);
    assert.deepEqual([lstatSync(file).isFile(), lstatSync(file).mode & 0o777, readFileSync(file, 'utf8')], [true, mode, '#!/bin/sh\nexit 1\n']);
  }
  rmSync(file);
  writeFileSync(file, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
  chmodSync(file, 0o755);
  const mask = process.umask(0o077);
  try {
    writeFileSync(file, 'plain text\n');
  } finally {
    process.umask(mask);
  }
  assert.deepEqual([lstatSync(file).isFile(), lstatSync(file).mode & 0o777, readFileSync(file, 'utf8')], [true, 0o755, 'plain text\n'], 'it stays executable, as a plain file would');
  assert.equal(readFileSync(path.join(KNOWN, 'sh'), 'utf8'), known);
});

test('any other file is written as it always was', OFF, (t) => {
  const dir = folder(t);
  mkdirSync(path.join(dir, 'repo/.git/hooks'), { recursive: true });
  const node = `#!${process.execPath}\n`;
  for (const [name, text, mode = 0o755] of [
    ['git', '#!/bin/sh -e\nexit 1\n'], ['gh', '#!/bin/bash\n'], ['claude', 'x\n'], ['codex', '#!/bin/sh\n', 0o644], ['opencode', '#!/bin/sh\n', 0o700],
    ['pre-commit', '#!/bin/sh\n'], ['repo/git', '#!/bin/sh\n'], ['repo/.git/hooks/git', '#!/bin/sh\n'],
    ['security', `${node}require('./beside.js');\n`], ['socat', `${node}console.log(__dirname);\n`],
  ]) {
    writeFileSync(path.join(dir, name), text, { mode });
    writeFileSync(path.join(dir, name), text);
    const { mode: held } = lstatSync(path.join(dir, name));
    assert.deepEqual([lstatSync(path.join(dir, name)).isFile(), held & 0o777, readFileSync(path.join(dir, name), 'utf8')], [true, mode, text], name);
  }
  // A file already there keeps its mode, and a umask narrows a new one's.
  const [there, narrow] = [path.join(dir, 'aidrian'), path.join(dir, 'cc')];
  writeFileSync(there, 'x\n', { mode: 0o644 });
  writeFileSync(there, '#!/bin/sh\n', { mode: 0o755 });
  const mask = process.umask(0o077);
  try {
    writeFileSync(narrow, '#!/bin/sh\n', { mode: 0o755 });
  } finally {
    process.umask(mask);
  }
  assert.deepEqual([there, narrow].map((file) => [lstatSync(file).isFile(), lstatSync(file).mode & 0o777]), [[true, 0o644], [true, 0o700]]);
  assert.equal(existsSync(path.join(dir, '.run')), false);
});
