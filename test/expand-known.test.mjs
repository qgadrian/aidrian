import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { expandKnown } from '../plugins/aidrian/lib/expand-known.mjs';
import { spellHome } from '../plugins/aidrian/lib/unattended-spelling.mjs';

const ENV = { HOME: '/h' };

// A variable any command on the line changes for what it runs, as shell-lex.mjs changesVariable and changedVariables read
// a change, is not read from the hook's environment: `env -i` and `env -u` clear it, a dynamic `export` may name it.
test('a variable the line clears or may set is not read from the environment', () => {
  for (const command of ['env -i sh -c x', 'env -u HOME x', 'env --ignore-environment x', 'export $v=1', 'sudo x']) {
    assert.equal(expandKnown('$HOME/x', ENV, command), '$HOME/x', command);
    assert.equal(expandKnown('~/x', ENV, command), '~/x', command);
  }
});

test('a variable no command on the line changes is read from the environment', () => {
  // `sudo --preserve-env=HOME` keeps HOME through its reset.
  for (const command of ['echo', '', 'sudo --preserve-env=HOME x', 'env -u TMPDIR x']) {
    assert.equal(expandKnown('$HOME/x', ENV, command), '/h/x', command);
    assert.equal(expandKnown('${HOME}/x', ENV, command), '/h/x', command);
  }
  assert.equal(expandKnown('$TMPDIR/x', { TMPDIR: '/t' }, 'env -u HOME x'), '/t/x', 'only the name it removes');
});

// The outer shell expands `env -i rm "$HOME"` before env runs: `cleared: false` reads a cleared name from the hook's
// environment, and still leaves unread one the line sets or unsets.
test('cleared: false reads a variable the line only clears from the environment', () => {
  for (const command of ['env -i sh -c x', 'env -u HOME x', 'sudo x']) {
    assert.equal(expandKnown('$HOME/x', ENV, command, { cleared: false }), '/h/x', command);
  }
  for (const command of ['HOME=/y x', 'unset HOME']) {
    assert.equal(expandKnown('$HOME/x', ENV, command, { cleared: false }), '$HOME/x', command);
  }
});

// A clear in a child process leaves the shell's own `cd ~` its HOME; only a line that sets or unsets HOME keeps it spelled.
test('the home folder of a folder change is written out unless the line sets or unsets HOME', () => {
  assert.equal(spellHome('cd ~ && touch a', ENV).command, 'cd /h && touch a');
  assert.equal(spellHome('env -i true; cd ~ && touch a', ENV).command, 'env -i true; cd /h && touch a');
  assert.equal(spellHome('env -u HOME true; cd ~ && touch a', ENV).command, 'env -u HOME true; cd /h && touch a');
  for (const command of ['HOME=/x; cd ~ && touch a', 'unset HOME; cd ~ && touch a']) assert.equal(spellHome(command, ENV).command, command);
});
