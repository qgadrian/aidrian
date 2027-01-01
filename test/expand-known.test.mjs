import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { accountHome, expandKnown } from '../plugins/aidrian/lib/expand-known.mjs';
import { walkCommands } from '../plugins/aidrian/lib/shell-lex.mjs';
import { spellHome } from '../plugins/aidrian/lib/unattended-spelling.mjs';

const ENV = { HOME: '/h', TMPDIR: '/t' };
// The shell that expands the words of the `touch` call in `command` (shell-lex.mjs walkCommands scope).
const touchShell = (command) => walkCommands(command, null).find((entry) => entry.invocation.program === 'touch').scope;

// The line's first shell expands the words of every command on it, before env, sudo, or a prefix assignment runs, so what
// a command clears for what it runs leaves them the session's values.
test('a word the line\'s own shell expands is read from the environment, whatever a command clears for itself', () => {
  for (const command of ['env -i touch x', 'env -u HOME touch x', 'env --ignore-environment touch x', 'sudo touch x', 'env -i true; touch x', '']) {
    assert.equal(expandKnown('$HOME/x', ENV, command), '/h/x', command);
    assert.equal(expandKnown('${HOME}/x', ENV, command), '/h/x', command);
    assert.equal(expandKnown('~/x', ENV, command), '/h/x', command);
  }
});

// A shell an `sh -c` string starts inherits its parent's variables, less what the call that starts it changes.
test('a word an inner shell expands is read as that shell has the variable', () => {
  for (const command of ["env -i sh -c 'touch x'", "env -u HOME sh -c 'touch x'", "sudo sh -c 'touch x'", "sh -c 'env -i sh -c \"touch x\"'", "env -i sh -c 'sh -c \"touch x\"'"]) {
    assert.equal(expandKnown('$HOME/x', ENV, touchShell(command)), '$HOME/x', command);
    assert.equal(expandKnown('~/x', ENV, touchShell(command)), `${accountHome()}/x`, `${command}: a shell with no HOME uses the account's home folder`);
  }
  for (const command of ["sh -c 'touch x'", "sudo --preserve-env=HOME sh -c 'touch x'", "env -u TMPDIR sh -c 'touch x'", "bash <<'EOF'\ntouch x\nEOF"]) {
    assert.equal(expandKnown('$HOME/x', ENV, touchShell(command)), '/h/x', command);
  }
  assert.equal(expandKnown('$TMPDIR/x', ENV, touchShell("env -u TMPDIR sh -c 'touch x'")), '$TMPDIR/x', 'the name it removes');
  assert.equal(expandKnown('$TMPDIR/x', ENV, touchShell("env -u HOME sh -c 'touch x'")), '/t/x', 'only the name it removes');
  // A prefix assignment reaches only its own command, and a reset the shell after it.
  assert.equal(expandKnown('~/x', ENV, touchShell("HOME=/y true; env -i bash -c 'touch x'")), `${accountHome()}/x`);
});

// A variable the shell's text, or a call that started it, may assign stays unread, as does every one after a change
// the guard cannot name, as a dynamic `export`.
test('a variable a reaching assignment may set is not read', () => {
  for (const command of ['HOME=/y touch x', 'export HOME=/y; touch x', 'export $v=1; touch x', "HOME=/y; bash -c 'touch x'", "env HOME=/y sh -c 'touch x'", "env -i sh -c 'HOME=/y; touch x'"]) {
    assert.equal(expandKnown('$HOME/x', ENV, touchShell(command)), '$HOME/x', command);
    assert.equal(expandKnown('~/x', ENV, touchShell(command)), '${HOME}/x', command);
  }
  assert.equal(expandKnown('~/x', ENV, touchShell('unset HOME; touch x')), `${accountHome()}/x`, 'unset leaves the account home');
  assert.equal(expandKnown('$HOME/x', ENV, touchShell('unset HOME; touch x')), '$HOME/x', 'unset leaves no value');
});

// A `cd ~` is spelled with the home folder of the shell that makes it; a line whose shells that change folder use
// different ones is unsure, and left as spelled.
test('the home folder of a folder change is the one its shell uses', () => {
  assert.equal(spellHome('cd ~ && touch a', ENV).command, 'cd /h && touch a');
  assert.equal(spellHome('env -i true; cd ~ && touch a', ENV).command, 'env -i true; cd /h && touch a');
  assert.equal(spellHome('env -u HOME true; cd ~ && touch a', ENV).command, 'env -u HOME true; cd /h && touch a');
  assert.equal(spellHome("bash -c 'cd ~ && touch a'", ENV).command, "bash -c 'cd /h && touch a'");
  assert.equal(spellHome('unset HOME; cd ~ && touch a', ENV).command, `unset HOME; cd ${accountHome()} && touch a`);
  for (const command of ["env -i bash -c 'cd ~ && touch a'", "env -u HOME sh -c 'cd && touch a'", "env -i sh -c 'bash -c \"pushd ~ && touch a\"'", "env -i bash -c 'git -C ~ rm a'"]) {
    assert.deepEqual(spellHome(command, ENV), { command, folders: [], unsure: true }, command);
  }
  assert.deepEqual(spellHome('HOME=/x; cd ~ && touch a', ENV), { command: 'HOME=/x; cd ~ && touch a', folders: [], unsure: false });
});
