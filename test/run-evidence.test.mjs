import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runEvidence } from '../scripts/run-evidence.mjs';
import { macAcl } from '../scripts/mac-acl.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

test('ACL inspection errors refuse either evidence root before any run is created', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const outputDir = path.join(temp, 'output');
  for (const failed of [temp, outputDir]) {
    assert.throws(() => runEvidence({ temp, outputDir }, dir => macAcl(dir, () => {
      if (path.dirname(dir) === failed) throw new Error('ACL inspection failed');
      return 'drwx------ 2 owner group 64 Dec 19 10:00 root\n';
    }, 'darwin')), /ACL inspection failed/u);
    assert.ok(!readdirSync(temp, { recursive: true }).some(name => path.basename(name).startsWith('run-')));
  }
});

test('inherited macOS ACLs refuse temporary and configured roots before sensitive writes', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  const base = mkdtempSync(path.join(tmpdir(), 'evidence-acl-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const target of ['temp', 'output']) {
    const temp = path.join(base, target, 'temp');
    const outputDir = path.join(base, target, 'output');
    for (const dir of [temp, outputDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const shared = target === 'temp' ? temp : outputDir;
    // process-proof: native inheritance must survive mode 0700 on the newly created evidence root.
    execFileSync('/bin/chmod', ['+a', 'everyone allow read,execute,file_inherit,directory_inherit', shared]);
    const root = path.join(shared, `aidrian-test-runs-${process.getuid()}`);
    mkdirSync(root, { mode: 0o700 });
    // process-proof: a real extended attribute masks the ACL marker without removing inherited entries.
    execFileSync('/usr/bin/xattr', ['-w', 'test.evidence', 'fixture', root]);
    assert.equal(statSync(root).mode & 0o777, 0o700);
    assert.equal(macAcl(root), true, 'the fixture has an inherited ACL despite owner-only mode');
    assert.throws(() => runEvidence({ temp, outputDir, cwd: '/private/invocation', args: ['private argument'] }), /not private/u);
    assert.ok(!readdirSync(path.join(base, target), { recursive: true }).some(name => path.basename(name).startsWith('run-')),
      'neither root contains a run folder, output or invocation metadata');
  }
});

test('ACL-free configured output retains output and interval records', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const outputDir = path.join(temp, 'output');
  const evidence = runEvidence({ temp, outputDir });
  evidence.append('private output\n');
  assert.ok(evidence.file.startsWith(outputDir + path.sep));
  assert.equal(readFileSync(evidence.file, 'utf8'), 'private output\n');
  assert.deepEqual(evidence.finish(), { overlaps: 0, unreadable: 0 });
  const records = readdirSync(temp, { recursive: true }).filter(name => path.basename(name) === 'run.json');
  const root = `aidrian-test-runs-${process.getuid()}`;
  assert.deepEqual(records.map(record => path.dirname(path.dirname(record))).sort(), [root, path.join('output', root)].sort());
  for (const record of records) assert.equal(typeof JSON.parse(readFileSync(path.join(temp, record))).ended, 'number');
});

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
