import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCopiedNode, closed, confirmRoot, correlate, groupEnded, guardReady, observeLeader,
  profile, requestRoot, saveReadiness, verify } from '../scripts/opencode-confined-run.mjs';

test('the observer requires both a denied write and an unchanged exclusive readiness record', t => {
  const root = mkdtempSync(join(tmpdir(), 'observer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const check = saveReadiness(root, 'ses_one', '/task');
  assert.throws(() => saveReadiness(root, 'ses_two', '/task'), { code: 'EEXIST' });
  check('Operation not permitted');
  assert.throws(() => check('No such file or directory'));
  writeFileSync(join(root, 'readiness'), 'changed');
  assert.throws(() => check('Operation not permitted'));
});

test('copied Node must run JavaScript under the fixture launcher before guard checks', async () => {
  const node = '/fixture/node';
  await checkCopiedNode(async (...args) => {
    assert.deepEqual(args, [node, '-p', 'process.version']);
    return { stdout: `${process.version}\n` };
  }, node);
  const cause = new Error('Fixture exited with SIGABRT');
  await assert.rejects(checkCopiedNode(async () => { throw cause; }, node),
    { cause, message: /self-contained Node 22\+ binary from nodejs.org/u });
  await assert.rejects(checkCopiedNode(async () => ({ stdout: '' }), node), /sandbox validation/u);
});

test('shell dispatch requires matching write replies, bridge trace and file effects', t => {
  const task = mkdtempSync(join(tmpdir(), 'terms-'));
  t.after(() => rmSync(task, { recursive: true, force: true }));
  const message = 'Blocked: this write adds 1 banned term\nrefused.md:1: "organisation" -> use "organization"';
  const results = [{ tool_call_id: 'call_0', content: JSON.stringify({ error: { message } }) },
    { tool_call_id: 'call_1', content: 'Created file successfully: allowed.md' }];
  const gate = { step: 'run', script: 'hook-agent-gates.mjs', status: 0 };
  const write = { step: 'run', script: 'hook-write.mjs', status: 2 };
  const trace = [{ step: 'setup', status: 6 }, gate, write, { step: 'refuse', status: 'hook' },
    gate, { ...write, status: 0 }];
  writeFileSync(join(task, 'allowed.md'), 'organization\n');
  guardReady(results, task, trace);
  assert.throws(() => guardReady(results, task, []));
  assert.throws(() => guardReady(results.toReversed(), task, trace));
  for (const i of [0, 1]) {
    assert.throws(() => guardReady(results.with(i, { ...results[i], content: 'unexpected' }), task, trace));
  }
  writeFileSync(join(task, 'refused.md'), '');
  assert.throws(() => guardReady(results, task, trace));
});

test('standalone cleanup requires an observed live leader and proof that its identity ended', () => {
  let result = { status: 0, stdout: 'S Sun Dec 20 01:02:03 2026' };
  const read = (_, args) => {
    assert.deepEqual(args, ['-o', 'stat=', '-o', 'lstart=', '-p', '42']);
    return result;
  };
  const ended = observeLeader(42, read);
  assert.equal(ended(), false);
  result = { status: 0, stdout: 'S truncated' };
  assert.equal(ended(), false);
  result = { status: 0, stdout: 'S Sun Dec 20 01:02:04 2026' };
  assert.equal(ended(), true);
  result = { status: 2, stdout: '' };
  assert.equal(ended(), false);
  const unknown = observeLeader(42, read);
  result = { status: 1, stdout: '' };
  assert.equal(ended(), true);
  assert.equal(unknown(), false);
});

test('the provider requires a matching observation on the request itself', () => {
  const directory = '/task #é';
  const root = { sessionID: 'ses_fixture', id: 'ses_fixture', parent: null, directory, sessionDirectory: directory };
  const headers = { 'x-fixture-root': encodeURIComponent(JSON.stringify(root)), 'x-fixture-session': root.id };
  assert.equal(requestRoot(headers, directory), root.id);
  for (const change of [{ 'x-fixture-root': undefined }, { 'x-fixture-root': '%' },
    { 'x-fixture-session': 'ses_other' }, { 'x-fixture-session': undefined }]) {
    assert.throws(() => requestRoot({ ...headers, ...change }, directory));
  }
});

test('dispatch requires a root session matching the server lookup and physical task directory', () => {
  const root = { sessionID: 'ses_fixture', id: 'ses_fixture', parent: null, directory: '/task', sessionDirectory: '/task' };
  assert.equal(confirmRoot(root, '/task'), root.id);
  for (const change of [{ id: 'ses_other' }, { parent: 'ses_parent' }, { directory: '/other' },
    { sessionDirectory: '/other' }, { sessionDirectory: undefined },
    { sessionID: '', id: '' }, { directory: undefined }, { parent: undefined }]) {
    assert.throws(() => confirmRoot({ ...root, ...change }, '/task'));
  }
});

test('a command exit with stdout inherited by a descendant cannot confirm shutdown', async () => {
  const child = spawn(process.execPath, ['-e', `
    require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'],
      { stdio: ['ignore', 'inherit', 'ignore'] }).unref();
  `], { stdio: ['ignore', 'pipe', 'ignore'] });
  const deadline = new AbortController();
  const result = closed(child, deadline.signal);
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.equal(child.stdout.destroyed, false);
  deadline.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.ok(child.stdout.destroyed);
});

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

test('guarded correlation requires the ordered refusal and control before the shell', () => {
  const sessionID = 'ses_fixture';
  const start = { type: 'step_start', sessionID, part: { sessionID } };
  const call = (id, status, tool = 'write') => ({ type: 'tool_use', sessionID,
    part: { sessionID, id, tool, state: { status, output: '/task\n' } } });
  const refusal = call('call_0', 'error');
  const control = call('call_1', 'completed');
  const shell = call('call_fixture', 'completed', 'shell');
  const check = (...calls) => correlate([start, ...calls].map(event => JSON.stringify(event)).join('\n'),
    `${sessionID}\n/task\n`, '/task', true);
  assert.equal(check(refusal, control, shell), sessionID);
  for (const calls of [[shell], [control, shell], [refusal, shell], [control, refusal, shell],
    [refusal, shell, control], [refusal, control], [refusal, control, control, shell]]) {
    assert.throws(() => check(...calls));
  }
  for (const [i, event] of [refusal, control].entries()) {
    for (const change of [{ id: 'call_other' }, { state: { status: i ? 'error' : 'completed' } },
      { tool: 'edit' }, { sessionID: 'ses_other' }]) {
      const changed = { ...event, part: { ...event.part, ...change } };
      assert.throws(() => check(...[refusal, control, shell].with(i, changed)));
    }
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
