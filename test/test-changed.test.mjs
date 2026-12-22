// `aidrian test changed` with `testing.changedAlso` (lib/test-changed.mjs alsoTests): the tests a rule adds for changed
// paths that no test names. test/check-runs.test.mjs holds the rest of the selection.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { alsoTests } from '../plugins/aidrian/lib/test-changed.mjs';
import { cliCall } from './cli-call.mjs';

const RULES = [
  { paths: ['test/**/*.test.mjs'], tests: ['test/setup.test.mjs'] },
  { paths: ['skills/**', 're:^docs/.*\\.md$'], tests: ['test/setup.test.mjs', 'test/text.test.mjs'] },
];

test('a rule adds its tests, each once, when one of its paths matches a changed file', () => {
  assert.deepEqual(alsoTests(['test/new.test.mjs'], RULES), ['test/setup.test.mjs']);
  assert.deepEqual(alsoTests(['test/new.test.mjs', 'skills/a/SKILL.md'], RULES), ['test/setup.test.mjs', 'test/text.test.mjs']);
  assert.deepEqual(alsoTests(['docs/deep/a.md'], RULES), ['test/setup.test.mjs', 'test/text.test.mjs']);
  assert.deepEqual(alsoTests(['lib/a.mjs', 'docs/a.txt'], RULES), []);
  assert.deepEqual([alsoTests([], [{ paths: ['**'], tests: ['test/setup.test.mjs'] }]), alsoTests(['a'], undefined)], [[], []], 'no change, or no rule, adds nothing');
});

test('aidrian test changed lists and runs the tests testing.changedAlso adds, and stops on a rule it cannot follow', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-changed-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const config = (changedAlso, more = {}) => write('.aidrian/config.json', JSON.stringify({ version: 1, testing: { changedAlso, ...more } }));
  config(RULES);
  write('package.json', JSON.stringify({ scripts: { test: 'exit 7' } }));
  write('test/setup.test.mjs', '');
  write('test/text.test.mjs', '');
  // process-proof: the change is what git itself lists, an untracked file beside a real commit.
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'first']]) execFileSync('git', args, { cwd: dir });
  const changed = (...args) => cliCall(['test', 'changed', '--base', 'HEAD', ...args], { cwd: dir, env: process.env });

  // A new test file: nothing names it, and the check that reads the whole folder runs beside it.
  write('test/new.test.mjs', '');
  assert.deepEqual(await changed('--list'), { status: 0, stdout: 'test/new.test.mjs\ntest/setup.test.mjs\n', stderr: '' });
  write('skills/a/SKILL.md', 'x\n');
  assert.equal((await changed('--list')).stdout, 'test/new.test.mjs\ntest/setup.test.mjs\ntest/text.test.mjs\n');
  // A configured command gets them after the touched ones, and its status is the run's.
  config(RULES, { changedCommand: 'test 3 = 4 #' });
  const ran = await changed();
  assert.deepEqual([ran.status, ran.stderr], [1, 'aidrian test changed: exit 1\n'], 'the last line is the real exit status');
  assert.match(ran.stdout, /: test 3 = 4 # test\/new\.test\.mjs test\/setup\.test\.mjs test\/text\.test\.mjs$/mu);

  config([{ paths: ['**'], tests: ['test/setup.test.mjs', 'test/gone.test.mjs'] }]);
  for (const args of [['--list'], []]) {
    const gone = await changed(...args);
    assert.deepEqual([gone.status, gone.stdout], [2, ''], 'a rule whose test is gone never passes in silence');
    assert.match(gone.stderr, /testing\.changedAlso names test\/gone\.test\.mjs, which is no file here/u);
  }
  for (const rules of [{}, [{ paths: ['**'] }], [{ paths: [], tests: ['a'] }], [{ paths: ['re:('], tests: ['a'] }], [{ paths: ['**'], tests: ['../a'] }], [{ paths: ['**'], tests: ['/a'] }], [{ paths: ['**'], tests: ['a'], when: 1 }]]) {
    config(rules);
    const bad = await changed('--list');
    assert.notEqual(bad.status, 0, JSON.stringify(rules));
    assert.match(bad.stderr, /"testing\.changedAlso" must be a list of \{ "paths": \[globs\], "tests": \[test files\] \}/u, JSON.stringify(rules));
  }
});
