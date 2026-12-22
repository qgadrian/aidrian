// `aidrian test changed` with `testing.changedAlso` (lib/test-changed.mjs alsoTests): the tests a rule adds for changed
// paths that no test names. test/check-runs.test.mjs holds the rest of the selection.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { alsoTests, changedFiles, patternsOf, touchedTests } from '../plugins/aidrian/lib/test-changed.mjs';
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
  // process-proof: the change is what git itself lists, an untracked file beside a real commit, with a base that moved on.
  const git = (...args) => execFileSync('git', args, { cwd: dir });
  for (const args of [['init', '-q', '-b', 'work'], ['add', '-A'], ['commit', '-q', '-m', 'first'], ['switch', '-q', '-c', 'base']]) git(...args);
  write('lib/merged-by-others.mjs', '');
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'second'], ['switch', '-q', 'work']]) git(...args);
  const changed = (...args) => cliCall(['test', 'changed', '--base', 'HEAD', ...args], { cwd: dir, env: process.env });

  // A new test file: nothing names it, and the check that reads the whole folder runs beside it.
  write('test/new.test.mjs', '');
  assert.deepEqual(changedFiles(dir, 'base'), ['test/new.test.mjs'], 'what others merged into the base since is no part of the change');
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

// A checkout of `files` with no git: the two calls touchedTests makes, answered from the texts.
function checkout(t, files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-touched-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  const calls = [];
  const git = (args) => {
    calls.push(args[0]);
    if (args[0] === 'ls-files') return { status: 0, stdout: Object.keys(files).join('\n') };
    const needles = args.filter((_, i) => args[i - 1] === '-e');
    const found = Object.keys(files).filter((file) => needles.some((needle) => files[file].includes(needle)));
    return { status: found.length ? 0 : 1, stdout: found.join('\n') };
  };
  return { calls, touched: (changed, options) => touchedTests(dir, changed, git, options) };
}

test('a changed file with a short common name selects the tests that name it as a file, not those that hold the word', (t) => {
  const { calls, touched } = checkout(t, {
    'lib/call.mjs': '',
    'test/hook-call.mjs': 'export const hookCall = 1;\n',
    'test/word.test.mjs': "import { hookCall } from './hook-call.mjs';\n// a call of call\nconst call = hookCall; call('a call');\n",
    'test/import.test.mjs': "import { call } from '../lib/call.mjs';\n",
    'test/bare.test.mjs': "import { call } from '../lib/call';\n",
    'test/joined.test.mjs': "path.join(LIB, 'call.mjs');\n",
    'test/template.test.mjs': 'import(`${LIB}call.${kind}`);\n',
    'test/fixture.mjs': "import '../lib/call.mjs';\n",
    'test/through.test.mjs': "import './fixture.mjs';\n",
  });
  assert.deepEqual(touched(['lib/call.mjs'], { nodeOnly: true }),
    ['bare', 'fixture', 'import', 'joined', 'template', 'through'].map((name) => `test/${name}${name === 'fixture' ? '' : '.test'}.mjs`), 'a test reaches the file through its fixture too');
  assert.deepEqual(calls, ['ls-files', 'grep'], 'one search, whatever it finds');
});

test('a name is matched as each language writes it', () => {
  const names = (file, text) => patternsOf(file).some((pattern) => new RegExp(pattern, 'u').test(text));
  for (const [file, text] of [
    ['app/models.py', 'from app.models import User'], ['app/models.py', 'import models'], ['src/parser.rs', 'use crate::parser::parse;'],
    ['src/Order.java', 'new Order(1)'], ['lib/order.rb', "require_relative '../lib/order'"], ['src/useAuth.ts', "import { useAuth } from '../src'"],
    ['src/Button.tsx', "jest.mock('../src/Button')"], ['src/page.ts', "import page from './page.js'"], ['src/hosts/index.ts', "from '../src/hosts/index'"],
    ['scripts/sync.sh', 'sh scripts/sync.sh --all'], ['test/fixtures/a.json', "read('a.json')"], ['test/fixtures/notes.md', 'node run.mjs notes.md'],
  ]) assert.ok(names(file, text), `${file} in ${text}`);
  for (const [file, text] of [
    ['app/models.py', 'supermodels = 1'], ['src/Order.java', 'new OrderLine(1)'], ['src/useAuth.ts', 'reuseAuthor()'], ['src/page.ts', 'the page; homepage.js'],
    ['src/page.ts', "from './page-title'"], ['lib/call.mjs', "from './hook-call.mjs'"],
  ]) assert.ok(!names(file, text), `${file} not in ${text}`);
});

test('a search git could not finish stops the command, and never reads as no test', (t) => {
  const { touched } = checkout(t, { 'lib/call.mjs': '' });
  assert.deepEqual(touched(['lib/call.mjs']), []);
  for (const failing of ['ls-files', 'grep']) {
    assert.throws(() => touchedTests('/', ['lib/call.mjs'], (args) => (args[0] === failing ? { status: null, stdout: '' } : { status: 0, stdout: '' })), /git could not/u);
  }
});
