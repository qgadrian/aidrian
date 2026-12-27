import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runEvidence } from '../scripts/run-evidence.mjs';

test('sibling runs retain separate whole output and both see an overlapping interval', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  let time = 10;
  const options = { temp, now: () => time };
  const first = runEvidence({ ...options, cwd: '/fixture/first' });
  time = 11;
  const second = runEvidence({ ...options, cwd: '/fixture/second' });
  first.append('first\n');
  second.append('second\n');
  first.append('finished\n');
  assert.notEqual(first.file, second.file);
  assert.equal(readFileSync(first.file, 'utf8'), 'first\nfinished\n');
  assert.equal(readFileSync(second.file, 'utf8'), 'second\n');
  time = 12;
  assert.deepEqual(first.finish(), { overlaps: 1, unreadable: 0 });
  time = 13;
  assert.deepEqual(second.finish(), { overlaps: 1, unreadable: 0 });
  time = 14;
  const later = runEvidence(options);
  assert.deepEqual(later.finish(), { overlaps: 0, unreadable: 0 });
  assert.equal(JSON.parse(readFileSync(path.join(path.dirname(first.file), 'run.json'))).cwd, '/fixture/first');
  assert.equal(statSync(first.file).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(first.file)).mode & 0o777, 0o700);
});

test('unreadable overlap records are unknown, not an assurance of an uncontended run', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const first = runEvidence({ temp });
  const second = runEvidence({ temp });
  writeFileSync(path.join(path.dirname(first.file), 'run.json'), '{');
  assert.deepEqual(second.finish(), { overlaps: 0, unreadable: 1 });
});

test('evidence never follows a shared-root symlink', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const elsewhere = path.join(temp, 'elsewhere');
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, path.join(temp, `aidrian-test-runs-${process.getuid()}`));
  assert.throws(() => runEvidence({ temp }), /not private/u);
});
