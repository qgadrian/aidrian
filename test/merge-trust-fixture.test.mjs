import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { configOf, repo } from './merge-trust-fixture.mjs';

test('merge repositories isolate edits, commits, remotes and machine settings from existing and later copies', (t) => {
  const changed = repo(t);
  const sibling = repo(t);
  writeFileSync(path.join(changed.dir, '.aidrian.local.json'), '{}');
  writeFileSync(path.join(changed.dir, '.aidrian/config.json'), '{}');
  changed.git('remote', 'remove', 'origin');
  changed.git('commit', '-qam', 'change the policy');
  assert.notEqual(changed.git('rev-parse', 'HEAD'), changed.commit);

  for (const copy of [sibling, repo(t)]) {
    assert.equal(copy.git('rev-parse', 'HEAD'), changed.commit);
    assert.equal(copy.git('status', '--porcelain'), '');
    assert.equal(copy.git('remote', 'get-url', 'origin'), 'git@github.com:acme/notes.git');
    const local = JSON.parse(readFileSync(path.join(copy.dir, '.aidrian.local.json'), 'utf8'));
    assert.equal(local.github.autoMerge, 'on');
  }
});

test('changing and restoring the team policy keeps each checkout at its own committed config', (t) => {
  const config = configOf();
  const original = JSON.stringify(config);
  const first = repo(t, config);
  config.review = { record: 'local' };
  const second = repo(t, config);
  const restored = repo(t);
  for (const [copy, expected] of [[first, original], [second, JSON.stringify(config)], [restored, original]]) {
    assert.equal(copy.text, expected);
    assert.equal(copy.git('show', 'HEAD:.aidrian/config.json'), expected);
    assert.equal(readFileSync(path.join(copy.dir, '.aidrian/config.json'), 'utf8'), expected);
  }
});
