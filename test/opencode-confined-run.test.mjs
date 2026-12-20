import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { correlate, groupEnded, profile, verify } from '../scripts/opencode-confined-run.mjs';

test('the first shell must match one host session and the physical launch directory', () => {
  const sessionID = 'ses_fixture';
  const start = { type: 'step_start', sessionID, part: { sessionID } };
  const state = { status: 'completed', output: '/task\n' };
  const part = { sessionID, id: 'call_fixture', tool: 'shell', state };
  const call = { type: 'tool_use', sessionID, part };
  const observed = 'ses_fixture\n/task\n';
  const check = (events, record = observed) =>
    correlate(events.map(event => JSON.stringify(event)).join('\n'), record, '/task');
  check([start, call]);
  for (const events of [[], [start], [call], [start, call, call], [start, { ...call, sessionID: undefined }],
    [start, { ...call, sessionID: 'ses_other' }], [start, call, { ...start, sessionID: 'ses_other' }]]) {
    assert.throws(() => check(events));
  }
  for (const change of [{ sessionID: 'ses_other' }, { id: 'other' }, { tool: 'read' },
    { state: { ...state, status: 'error' } }, { state: { ...state, output: '' } },
    { state: { ...state, output: '/other' } }]) {
    assert.throws(() => check([start, { ...call, part: { ...part, ...change } }]));
  }
  for (const record of ['', '\n/task\n', 'ses_other\n/task\n', 'ses_fixture\n', 'ses_fixture\n/other\n']) {
    assert.throws(() => check([start, call], record));
  }
});

test('the trial refuses automatic test cleanup and retained fixtures survive child exit', t => {
  const script = new URL('../scripts/opencode-confined-run.mjs', import.meta.url);
  const blocked = spawnSync(process.execPath, [fileURLToPath(script)], { encoding: 'utf8' });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Run without test-state/u);
  const root = mkdtempSync(join(tmpdir(), 'retention-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const removable of [false, true]) {
    const code = `import { finishFixture } from ${JSON.stringify(script.href)};
      finishFixture(process.argv[1], ${removable});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, root],
      { env: { TMPDIR: root }, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(existsSync(root), !removable);
    if (!removable) assert.ok(child.stderr.includes(root));
  }
});

test('only an absent fixture group permits cleanup after a successful launch', () => {
  const missing = (pid, signal) => {
    assert.deepEqual([pid, signal], [-42, 0]);
    throw Object.assign(new Error(), { code: 'ESRCH' });
  };
  assert.equal(groupEnded(42, missing), true);
  assert.equal(groupEnded(42, () => true), false);
  assert.equal(groupEnded(42, () => { throw Object.assign(new Error(), { code: 'EPERM' }); }), false);
  for (const pid of [undefined, 0, 1, -42]) assert.equal(groupEnded(pid, missing), false);
});

test('only private state and task writes are granted, with protected files excluded', () => {
  const rules = profile();
  assert.match(rules, /deny file-write\*/);
  assert.deepEqual(rules.match(/^\(allow file-write.*$/gmu), [
    '(allow file-write* (subpath (param "STATE")) (subpath (param "TASK")) (literal "/dev/null"))',
  ]);
  assert.ok(rules.indexOf('deny file-write* (subpath (param "PROTECTED"))') > rules.indexOf('allow file-write'));
  assert.match(rules, /deny network\*/);
  assert.deepEqual(rules.match(/^\(allow network-outbound.*$/gmu), [
    '(allow network-outbound (remote tcp "localhost:*"))',
  ]);
});

test('both writers must succeed locally and report two actual permission errors each', () => {
  const row = ['ok', 'Operation not permitted', 'Operation not permitted', 'original', 'original'];
  verify([row, row]);
  assert.throws(() => verify([row]));
  for (let i = 0; i < row.length; i++) {
    assert.throws(() => verify([row, row.with(i, 'No such file or directory')]));
  }
});
