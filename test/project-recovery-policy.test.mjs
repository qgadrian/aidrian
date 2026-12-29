import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { readRecoveryInput, storeRecoveryPolicy, loadRecoveryPolicy } from '../plugins/aidrian/lib/project-recovery-policy.mjs';
import { recoveryBudget, RECOVERY_CAPS } from '../plugins/aidrian/lib/project-kept-budget.mjs';

function fixture(t) {
  const state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-policy-')));
  const folder = path.join(state, 'runs', 'launch');
  fs.mkdirSync(folder, { recursive: true });
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const input = path.join(state, 'input');
  const requestId = randomUUID();
  return { state, folder, input, requestId, file: path.join(folder, 'recovery-policies', `${requestId}.patterns`) };
}

test('regular input preserves exact bytes and explicit empty; nonregular, linked, oversized and NUL inputs refuse', t => {
  const fx = fixture(t);
  for (const body of [Buffer.alloc(0), Buffer.from('\ufeff# policy\r\n*.secret\r\n!keep.secret\n')]) {
    fs.writeFileSync(fx.input, body);
    const fd = fs.openSync(fx.input, 'r');
    try { assert.deepEqual(readRecoveryInput(fd, recoveryBudget()), body); } finally { fs.closeSync(fd); }
  }
  for (const file of ['/dev/null', fx.folder]) {
    const fd = fs.openSync(file, 'r');
    try { assert.throws(() => readRecoveryInput(fd, recoveryBudget()), /regular single-link/u); } finally { fs.closeSync(fd); }
  }
  fs.linkSync(fx.input, `${fx.input}.link`);
  let fd = fs.openSync(fx.input, 'r');
  try { assert.throws(() => readRecoveryInput(fd, recoveryBudget()), /single-link/u); } finally { fs.closeSync(fd); }
  fs.unlinkSync(`${fx.input}.link`);
  fs.truncateSync(fx.input, RECOVERY_CAPS.file + 1);
  fd = fs.openSync(fx.input, 'r');
  try { assert.throws(() => readRecoveryInput(fd, recoveryBudget()), /file limit/u); } finally { fs.closeSync(fd); }
  fs.writeFileSync(fx.input, 'one\0two');
  fd = fs.openSync(fx.input, 'r');
  try { assert.throws(() => readRecoveryInput(fd, recoveryBudget()), /NUL/u); } finally { fs.closeSync(fd); }
});

test('descriptor mutation, short/extra reads and exhausted budget cannot produce policy bytes', t => {
  const fx = fixture(t);
  fs.writeFileSync(fx.input, 'secret');
  const fd = fs.openSync(fx.input, 'r'), read = fs.readSync;
  t.after(() => fs.closeSync(fd));
  for (const kind of ['short', 'extra', 'mutation']) {
    fs.writeFileSync(fx.input, 'secret');
    t.mock.method(fs, 'readSync', (...args) => {
      if (kind === 'short') return 0;
      if (kind === 'extra' && args[4] === 6) return 1;
      const count = read(...args);
      if (kind === 'mutation') fs.writeFileSync(fx.input, 'changed');
      return count;
    });
    syncBuiltinESMExports();
    assert.throws(() => readRecoveryInput(fd, recoveryBudget()), /short|grew|changed/u);
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
  const budget = recoveryBudget();
  budget.bytes(RECOVERY_CAPS.bytes);
  assert.throws(() => readRecoveryInput(fd, budget), /budget/u);
});

test('protected snapshots preserve bytes and final pins; changed, symlink and hardlink snapshots refuse', t => {
  const fx = fixture(t), body = Buffer.from('*.secret\n');
  const descriptor = storeRecoveryPolicy({ ...fx, body, budget: recoveryBudget() });
  assert.equal(fs.statSync(fx.file).mode & 0o777, 0o600);
  const policy = loadRecoveryPolicy({ ...fx, descriptor, budget: recoveryBudget() });
  assert.deepEqual(policy.body, body);
  policy.verify();
  fs.writeFileSync(fx.file, 'different');
  assert.throws(policy.verify, /changed/u);
  assert.throws(() => loadRecoveryPolicy({ ...fx, descriptor, budget: recoveryBudget() }), /match/u);
  fs.unlinkSync(fx.file);
  fs.writeFileSync(fx.input, body);
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(fx.input, fx.file);
    assert.throws(() => loadRecoveryPolicy({ ...fx, descriptor, budget: recoveryBudget() }), /refused/u);
    fs.unlinkSync(fx.file);
  }
});

test('snapshot write/rename failures grant no descriptor and a plain orphan can be republished', t => {
  const fx = fixture(t), body = Buffer.from('*.secret\n');
  for (const method of ['writeSync', 'renameSync']) {
    t.mock.method(fs, method, () => { throw Object.assign(new Error('injected'), { code: 'EIO' }); });
    syncBuiltinESMExports();
    assert.throws(() => storeRecoveryPolicy({ ...fx, body, budget: recoveryBudget() }), /injected/u);
    t.mock.restoreAll(); syncBuiltinESMExports();
    assert.equal(fs.existsSync(fx.file), false);
    assert.deepEqual(fs.readdirSync(path.dirname(fx.file)), []);
  }
  fs.writeFileSync(fx.file, 'orphan');
  const descriptor = storeRecoveryPolicy({ ...fx, body, budget: recoveryBudget() });
  assert.deepEqual(loadRecoveryPolicy({ ...fx, descriptor, budget: recoveryBudget() }).body, body);
});
