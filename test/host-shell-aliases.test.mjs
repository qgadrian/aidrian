// The aliases of a Claude Code session's shell, read from its shell snapshots (lib/hosts/claude-code-shell.mjs).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { shellAliases } from '../plugins/aidrian/lib/hosts/claude-code-shell.mjs';

const NAMES = ['rm', 'mv', 'cp'];

// A Claude config folder with `files` in its shell-snapshots folder, each { name, text, at }, `at` its time in seconds.
function configWith(t, files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-snapshots-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'shell-snapshots');
  mkdirSync(folder);
  for (const { name, text, at = 1000 } of files) {
    writeFileSync(path.join(folder, name), text);
    utimesSync(path.join(folder, name), at, at);
  }
  return { folder, read: (names = NAMES) => shellAliases({ env: { CLAUDE_CONFIG_DIR: dir }, names }) };
}
const reads = (t, text, names) => configWith(t, [{ name: 'snapshot-zsh-1-a.sh', text }]).read(names);

test('the newest snapshot answers, by its time and not its name, in either form of name', (t) => {
  const { folder, read } = configWith(t, [
    { name: 'snapshot-zsh-1797426182765-idj5vl.sh', text: "alias -- rm='rm -i'\n", at: 1000 },
    { name: 'snapshot-zsh-geygxmsqnjym.sh', text: "alias -- rm='trash'\n", at: 2000 },
    { name: 'notes.sh', text: "alias -- rm='rm -I'\n", at: 3000 },
  ]);
  assert.deepEqual(read(), [{ name: 'rm', value: 'trash' }]);
  utimesSync(path.join(folder, 'snapshot-zsh-1797426182765-idj5vl.sh'), 4000, 4000);
  assert.deepEqual(read(), [{ name: 'rm', value: 'rm -i' }]);
});

test('the config folder is the home folder\'s when no variable names one', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'aidrian-snapshots-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, '.claude/shell-snapshots'), { recursive: true });
  writeFileSync(path.join(home, '.claude/shell-snapshots/snapshot-bash-1-a.sh'), "alias rm='rm -i'\n");
  assert.deepEqual(shellAliases({ env: { HOME: home }, names: NAMES }), [{ name: 'rm', value: 'rm -i' }]);
});

test('quoted and bare values are read, for the names asked alone', (t) => {
  const text = "# Aliases\nalias -- ll='ls -l'\nalias -- rm='rm -i'\nalias mv=/opt/bin/mv\nalias -- cp='nocorrect cp -i'\n";
  assert.deepEqual(reads(t, text), [{ name: 'rm', value: 'rm -i' }, { name: 'mv', value: '/opt/bin/mv' }, { name: 'cp', value: 'nocorrect cp -i' }]);
  assert.deepEqual(reads(t, text, ['mv']), [{ name: 'mv', value: '/opt/bin/mv' }]);
});

test('any other spelling leaves the name out', (t) => {
  for (const line of ["  alias -- rm='rm -i'", "alias -g rm='rm -i'", "alias -- rm=$'rm -i'", "alias -- rm='rm '\\''-i'\\'''", 'alias -- rm="rm -i"', "alias -- rm='rm", 'alias -- rm=', "echo alias rm='rm -i'"]) {
    assert.deepEqual(reads(t, `${line}\n`), [], line);
  }
});

test('a value longer than 1,000 characters leaves the name out', (t) => {
  const value = (length) => `rm -i ${'x'.repeat(length - 'rm -i '.length)}`;
  assert.deepEqual(reads(t, `alias -- rm='${value(1000)}'\n`), [{ name: 'rm', value: value(1000) }]);
  assert.deepEqual(reads(t, `alias -- rm='rm -i'\nalias -- rm='${value(1001)}'\nalias -- mv='mv -i'\n`), [{ name: 'mv', value: 'mv -i' }]);
});

test('the last line of a name wins, as in the shell, also one that cannot be read', (t) => {
  assert.deepEqual(reads(t, "alias -- rm='rm -i'\nalias -- rm='trash'\n"), [{ name: 'rm', value: 'trash' }]);
  assert.deepEqual(reads(t, "alias -- rm='rm -i'\nalias -- rm=$'trash'\n"), []);
});

test('a snapshot with none of the names is a known answer, an empty list', (t) => {
  assert.deepEqual(reads(t, "# Snapshot file\nalias -- ll='ls -l'\n"), []);
});

test('no folder, no snapshot, and one too large are no answer', (t) => {
  const { folder, read } = configWith(t, []);
  assert.equal(read(), null, 'an empty folder');
  const real = path.join(folder, '../real.sh');
  writeFileSync(real, "alias -- rm='rm -i'\n");
  symlinkSync(real, path.join(folder, 'snapshot-zsh-link.sh'));
  assert.equal(read(), null, 'a link is no regular file');
  const large = path.join(folder, 'snapshot-zsh-1-a.sh');
  writeFileSync(large, "alias -- rm='rm -i'\n");
  assert.deepEqual(read(), [{ name: 'rm', value: 'rm -i' }]);
  truncateSync(large, 8 * 1024 * 1024 + 1);
  assert.equal(read(), null, 'over 8 MiB');
  assert.equal(shellAliases({ env: { CLAUDE_CONFIG_DIR: path.join(folder, 'missing') }, names: NAMES }), null, 'a missing folder');
});
