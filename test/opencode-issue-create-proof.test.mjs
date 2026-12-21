import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { creation } from '../scripts/opencode-issue-create-fixture.mjs';
import { draft } from '../scripts/opencode-issue-draft-proof.mjs';
import { completedDispatch } from '../scripts/opencode-plan-review-proof.mjs';

const text = draft('src/retry.mjs', 'export const shouldRetry = attempt => attempt < 2;');

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-create-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, 'checkout', name);
  mkdirSync(file('.aidrian'), { recursive: true });
  mkdirSync(file('bin'));
  symlinkSync(process.execPath, file('bin/node'));
  const trial = creation(file);
  const run = command => execFileSync('/bin/sh', ['-c', command], {
    cwd: file('.'), env: { HOME: file('.'), PATH: file('bin') }, encoding: 'utf8',
  });
  const [, { path: config }] = trial([], text);
  const results = [readFileSync(config, 'utf8')];
  return { trial, results, run, state: file('../tracker.json') };
}

test('creation requires exact tracker receipts, persisted inputs and the dispatched writer completion', t => {
  const { trial, results, run, state } = fixture(t);
  for (let i = 0; i < 5; i++) {
    const [, { command }] = trial(results, text);
    results.push(run(command));
  }
  const identity = trial(results, text);
  assert.equal(identity, 'Created #8 https://example.invalid/issues/8 under #7');
  for (const i of results.keys()) assert.throws(() => trial(results.with(i, ''), text));
  assert.throws(() => trial(results, text.replace('Blocked by #12', 'Blocked by #7')));
  const label = 'Create retry limit change';
  const completion = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_8" state="completed" description="${label}">
${identity}
</background-result>` };
  const receipt = { role: 'tool', tool_call_id: 'call_1', content: 'The subagent is working in the background (sessionID: ses_8).' };
  const delivered = messages => completedDispatch(messages, 'call_1', identity, label);
  assert.ok(delivered([receipt, completion]));
  assert.ok(!delivered([completion]));
  assert.ok(!delivered([receipt]));
  assert.ok(!delivered([receipt, { ...completion, content: completion.content.replace('#8', '#9') }]));
  const original = JSON.parse(readFileSync(state));
  for (const mutate of [
    db => db.child.labels.pop(),
    db => { db.child.milestone.title = 'Other'; },
    db => { db.child.body += '\n'; },
    db => { db.parent.body = db.parent.body.trim(); },
    db => { db.parent.body += '- [ ] #8\n'; },
    db => { db.calls[1].input += '\n'; },
    db => db.calls[1].args.pop(),
    db => db.calls.pop(),
  ]) {
    const db = structuredClone(original);
    mutate(db);
    writeFileSync(state, JSON.stringify(db));
    assert.throws(() => trial(results, text));
  }
});

test('unexpected operations fail and remain in the recorder log', t => {
  const { run, state } = fixture(t);
  assert.throws(() => run('gh issue delete 7'));
  const db = JSON.parse(readFileSync(state));
  assert.deepEqual(db.calls, [{ args: ['issue', 'delete', '7'], input: '' }]);
  assert.equal(db.child, undefined);
});
