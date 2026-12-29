import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appendToRun } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { chooseRecovery, runFixture, STARTED } from './project-start-fixture.mjs';

for (const present of [false, true]) test(`100-file ${present ? 'present' : 'absent'} retry fits the original whole-operation budget`, t => {
  const files = Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`file-${n}.js`, `value ${n}\n`]));
  // process-proof: genuine driver preparation, retention and publication exercise the entire production-depth budget.
  const made = withGitFacts(() => runFixture(t, { files }));
  const fx = { ...made, cmd: (...args) => withGitFacts(() => made.cmd(...args)) };
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  if (present) {
    // process-proof: publish the exact source tip, preserving genuine remote observation.
    fx.git('-C', fx.bare, 'fetch', '-q', path.join(old, 'git'), 'feat/eng-1-export:refs/heads/feat/eng-1-export');
  }
  fs.writeFileSync(path.join(old, 'work', 'file-0.js'), 'unfinished\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at },
    { event: 'issue', key: 'ENG-1', state: 'open', at },
  ] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  if (!present) chooseRecovery(fx);
  const retry = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(retry.exitCode, 0, retry.err.join('\n'));
  const fresh = attemptFolder(fx.state, 'launch', 'ENG-1', 2);
  const offered = path.join(fresh, 'cache', 'unfinished-files');
  const manifest = JSON.parse(fs.readFileSync(path.join(offered, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files.map(file => file.path), ['file-0.js']);
  assert.equal(fs.readFileSync(path.join(offered, manifest.files[0].payload), 'utf8'), 'unfinished\n');
  for (const [file, body] of Object.entries(files)) {
    assert.equal(fs.readFileSync(path.join(fresh, 'work', file), 'utf8'), body);
    assert.equal(fs.readFileSync(path.join(old, 'work', file), 'utf8'), file === 'file-0.js' ? 'unfinished\n' : body);
  }
  assert.equal(fx.claude.starts().length, 2);
});
