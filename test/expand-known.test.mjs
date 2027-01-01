import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { accountHome, expandKnown, homeReadings, mayChangeHome } from '../plugins/aidrian/lib/expand-known.mjs';
import { walkCommands } from '../plugins/aidrian/lib/shell-lex.mjs';

const ENV = { HOME: '/h', TMPDIR: '/t' };

// What may change HOME before a word expands is judged for the whole line, never per shell.
test('a line may change HOME by an assignment, a reset, a computed name, a sourced text, or text the walk cannot read', () => {
  for (const command of ['HOME=/x true', 'export HOME=/x', 'unset HOME', 'read HOME', 'env -i true', 'env -u HOME true', 'env -u "$X" true', 'env HOME=/x true',
    'sudo true', 'sudo --preserve-env=HOME true', 'export "$v=1"', 'eval "$X"', 'source ./a.sh', '. ./a.sh', "echo 'x' | bash", "bash -c 'env -i true'"]) {
    assert.ok(mayChangeHome(command), command);
  }
  for (const command of ['touch x', 'env -u TMPDIR true', 'TMPDIR=/x true', 'echo HOME', "bash -c 'touch x'", 'env -C /x touch y']) assert.ok(!mayChangeHome(command), command);
});

// The walk marks a sudo reset and a computed `env -u` name as clearing, which mayChangeHome reads.
test('readInvocation marks a sudo reset and a computed env -u as clear', () => {
  for (const command of ['sudo true', 'env -u "$X" true', 'env -u $X true']) {
    assert.ok(walkCommands(command, null)[0].invocation.environment.some((change) => change.clear === true), command);
  }
});

// A line that may not change HOME keeps expandKnown's one reading; one that may is read at the hook HOME, the account
// home, and unread. Every other variable keeps expandKnown's reading.
test('home readings', () => {
  assert.deepEqual(homeReadings('$HOME/x', ENV, 'touch x'), ['/h/x']);
  assert.deepEqual(homeReadings('~/x', ENV, 'touch x'), ['/h/x']);
  assert.deepEqual(homeReadings('~/x', ENV, 'touch x', { home: false }), ['~/x'], 'a quoted ~');
  const homes = [...new Set(['/h', accountHome()])];
  for (const text of ['$HOME/x', '${HOME}/x', '~/x']) assert.deepEqual(homeReadings(text, ENV, 'env -i true'), [...homes.map((home) => `${home}/x`), '${HOME}/x'], text);
  assert.deepEqual(homeReadings('~/x', ENV, 'env -i true', { home: false }), ['~/x'], 'a quoted ~ on such a line');
  assert.deepEqual(homeReadings('$TMPDIR/x', ENV, 'env -i true'), ['/t/x'], 'TMPDIR keeps its reading');
  assert.deepEqual(homeReadings('$HOME/x', {}, 'env -i true'), [`${accountHome()}/x`, '${HOME}/x'], 'no hook HOME');
  assert.equal(expandKnown('$HOME/x', ENV, 'env -i true'), '/h/x', 'expandKnown keeps main\'s reading');
});
