import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { blockedHandoff, checkCalls, checkSequence, completed, createDraftCommand, deliveredHandoff, failedBrief, headCall, plan, prepareChoice, recorder, verifyChecks, verifyCycle, verifyDelivery, verifyFailedChecks, verifyPlan, verifyReviewDiff, verifyState }
  from '../scripts/opencode-implementation-proof.mjs';

const checked = (head, stale) => ({
  head, stale,
  calls: checkSequence,
  pending: `pending: 1 not terminal: suite (#7 head ${head})\nexit=2`,
  moved: `error: the head moved while the checks were read (${stale} → ${head})\nexit=3`,
  unreadable: 'error: the head could not be read (gh: Not Found (HTTP 404))\nexit=3',
  ready: `${JSON.stringify({ verdict: 'ready', reason: '1 pass; skipped: deploy preview', failing: [], pending: [],
    skipped: ['deploy preview'], unexpected_skips: [], draft_skips: [], number: 7, head })}\nexit=0`,
});

test('the checks step must answer for the reviewed head alone, and keep both head refusals apart', () => {
  const head = 'c'.repeat(40), stale = 'b'.repeat(40);
  const reads = checked(head, stale);
  assert.equal(verifyChecks(reads).head, head);
  const swap = (key, from, to) => ({ [key]: reads[key].replaceAll(from, to) });
  for (const change of [
    // A verdict about the rejected head, or about no head a read established, is no answer about this commit.
    swap('ready', head, stale), swap('pending', head, stale), { head: stale, stale: head },
    { stale: head }, swap('ready', '"number":7', '"number":8'),
    // The two exit-3 reasons must stay worded apart: the retryable one may not read as the final one.
    { unreadable: reads.moved }, swap('moved', `${stale} → ${head}`, `${head} → ${stale}`),
    swap('moved', 'moved while the checks were read', 'could not be read'),
    // The verdict, its exit status, and the skip it is allowed to pass.
    swap('ready', '"verdict":"ready"', '"verdict":"pending"'), swap('ready', 'exit=0', 'exit=1'),
    swap('pending', 'exit=2', 'exit=0'), swap('moved', 'exit=3', 'exit=0'), swap('unreadable', 'exit=3', 'exit=2'),
    swap('ready', '"skipped":["deploy preview"]', '"skipped":[]'),
    swap('ready', '"unexpected_skips":[]', '"unexpected_skips":["deploy preview"]'),
    swap('ready', '1 pass; skipped: deploy preview', '1 pass'),
    // The ready verdict reads the head twice, and the draft state and whether the pull request ended come from that
    // same head read: a head read that leaves either out, or a second read that asks for the draft, is another reader.
    { calls: reads.calls.slice(0, -1) }, { calls: [...reads.calls, headCall] },
    ...['number,headRefOid', 'number,headRefOid,isDraft', 'number,headRefOid,state'].map(fields =>
      ({ calls: reads.calls.map(row => row === headCall ? [...headCall.slice(0, 4), fields] : row) })),
    { calls: reads.calls.flatMap(row => row === headCall ? [row, [...headCall.slice(0, 4), 'isDraft']] : [row]) },
    { calls: [...checkCalls, headCall, ...checkCalls, headCall] },
    { calls: checkSequence.slice(checkCalls.length) },
    // A second line of output, or none, is no single answer.
    { pending: reads.pending.replace('exit=2', 'ready: 1 pass (#7)\nexit=2') }, { ready: 'exit=0' },
    { unreadable: reads.unreadable.replace('\nexit=3', '') },
  ]) assert.throws(() => verifyChecks({ ...reads, ...change }), assert.AssertionError);
});

const failed = (head, stale) => ({
  failing: `failing: suite=FAILURE (#7 head ${head})\nexit=1`,
  failingJson: `${JSON.stringify({ verdict: 'failing', reason: 'suite=FAILURE', failing: ['suite=FAILURE'],
    pending: [], skipped: ['deploy preview'], unexpected_skips: [], draft_skips: [], number: 7, head })}\nexit=1`,
  brief: failedBrief(head, 'suite=FAILURE'),
  worker: 'ses_aside',
  sessions: ['ses_root', 'ses_dev', 'ses_review', 'ses_first', 'ses_second'],
  suite: '# pass 2\n# fail 0',
  heads: [head, head],
  stale,
});

test('a failed check names itself and its head, and work the failure does not reach goes on', () => {
  const head = 'c'.repeat(40), stale = 'b'.repeat(40);
  const reads = failed(head, stale);
  assert.deepEqual([verifyFailedChecks(reads).head, reads.brief.includes('suite=FAILURE'), reads.brief.includes(head)],
    [head, true, true]);
  const swap = (key, from, to) => ({ [key]: reads[key].replaceAll(from, to) });
  for (const change of [
    // A verdict a reader cannot act on: no check named, no head, the wrong head, or no failure at all.
    swap('failing', 'suite=FAILURE', 'FAILURE'), swap('failing', 'suite=FAILURE', '1 check'),
    swap('failing', `(#7 head ${head})`, '(#7)'), swap('failing', head, stale), swap('failing', 'failing:', 'pending:'),
    swap('failingJson', '"failing":["suite=FAILURE"]', '"failing":[]'),
    swap('failingJson', '"verdict":"failing"', '"verdict":"ready"'), swap('failingJson', head, stale),
    swap('failingJson', '"number":7', '"number":8'), swap('failingJson', '"pending":[]', '"pending":["suite"]'),
    swap('failingJson', '"unexpected_skips":[]', '"unexpected_skips":["deploy preview"]'),
    swap('failingJson', '"skipped":["deploy preview"]', '"skipped":[]'),
    // A failing read exits 1, and says so on one line.
    swap('failing', 'exit=1', 'exit=0'), swap('failingJson', 'exit=1', 'exit=2'),
    { failing: reads.failing.replace('\nexit=1', '') },
    { failingJson: reads.failingJson.replace('exit=1', 'failing: suite=FAILURE (#7)\nexit=1') },
    // The brief the work was carried in must name the same failure and the same head.
    swap('brief', 'suite=FAILURE', 'a required check'), swap('brief', head, stale),
    { brief: `Required check suite=FAILURE on ${head}.` }, { brief: reads.failing },
    // Work that is not another session's, or is one this assignment already used, shows nothing continuing.
    { worker: 'ses_root' }, { worker: 'ses_second' }, { worker: 'aside' }, { worker: '' },
    { sessions: [...reads.sessions, 'ses_root'] },
    // Its own result must be a pass, and the head it ran over must not have moved while it ran.
    { suite: '# pass 1\n# fail 1' }, { suite: '# pass 2\n# fail 1' }, { suite: '' },
    { heads: [head, stale] }, { heads: [stale, head] }, { heads: [head] }, { heads: [head, head, head] },
  ]) assert.throws(() => verifyFailedChecks({ ...reads, ...change }), assert.AssertionError);
});

test('the handoff names one commit the review, the feedback and the checks all answered for', () => {
  const head = 'c'.repeat(40), stale = 'b'.repeat(40);
  const title = 'Should blank numeric inputs count as zero?';
  const command = 'aidrian pr product-feedback answer 7 PF1 <decision> --by human';
  const record = { head, items: [{ id: 'PF1', head, answer: null, title }] };
  const verdict = JSON.parse(checked(head, stale).ready.split('\n')[0]);
  const owed = [{ id: 'PF1', state: 'unanswered', command }];
  const text = deliveredHandoff(head, record, verdict, owed);
  assert.equal(text.split(head).length - 1, 3);
  assert.ok(text.includes(`Checks ready on ${head}: ${verdict.reason}.`));
  assert.ok(text.includes(command) && text.endsWith('This host may not merge.'));
  for (const change of [
    // A verdict about another commit, or an item recorded against another commit, cannot be handed off as this one.
    () => deliveredHandoff(head, record, { ...verdict, head: stale }, owed),
    () => deliveredHandoff(head, { ...record, head: stale }, verdict, owed),
    () => deliveredHandoff(stale, record, verdict, owed),
    // The input this host has no way to supply must still be named, exactly once, and asked of the Human.
    () => deliveredHandoff(head, record, verdict, []),
    () => deliveredHandoff(head, record, verdict, [...owed, owed[0]]),
    () => deliveredHandoff(head, record, verdict, [{ ...owed[0], id: 'PF2' }]),
    () => deliveredHandoff(head, record, verdict, [{ ...owed[0], command: command.replace('human', 'product-manager') }]),
    () => deliveredHandoff(head, record, verdict, [{ ...owed[0], command: `${command} --reason x` }]),
    () => deliveredHandoff(head, { ...record, items: [{ ...record.items[0], answer: 'yes' }] }, verdict, owed),
  ]) assert.throws(change, assert.AssertionError);
});

test('a valid patch on disk cannot substitute for the parent receiving the full feedback diff', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'feedback-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'choice.json');
  const patch = path.join(dir, 'diff.patch');
  const expected = 'diff --git a/add.mjs b/add.mjs\n+return Number(a) + Number(b);';
  writeFileSync(patch, expected);
  for (const output of [patch, expected.split('\n')[0], expected.replace('Number(a)', 'a')]) {
    assert.throws(() => prepareChoice(output, expected, filename), { code: 'ERR_ASSERTION' });
    assert.throws(() => readFileSync(filename), { code: 'ENOENT' });
  }
  prepareChoice(`${expected}\n`, expected, filename);
  assert.equal(JSON.parse(readFileSync(filename))[0].kind, 'choice');
});

test('handoff names the corrected head and exactly one outstanding decision, never readiness', () => {
  const head = 'c'.repeat(40);
  const item = { head, answer: null, title: 'Should blank numeric inputs count as zero?' };
  const check = (items, sha = head) => blockedHandoff(head, { head: sha, items });
  assert.equal(check([item]), `Review received on ${head}. Draft blocked, not ready. Outstanding decision: ${item.title}`);
  assert.throws(() => check([item], cycle().head), assert.AssertionError);
  for (const items of [[], [item, item], [{ ...item, head: cycle().head }], [{ ...item, answer: 'yes' }],
    [{ ...item, title: 'Other decision' }]]) assert.throws(() => check(items), assert.AssertionError);
});

test('the corrected review must receive the full patch including the regression', () => {
  const source = '+++ b/add.mjs\n+export const add = (a, b) => Number(a) + Number(b);';
  const patch = `${source}\n+++ b/add.test.mjs\n+test('numeric input', () => assert.equal(add('2', '3'), 5));`;
  verifyReviewDiff(patch, patch, true);
  for (const partial of [source, patch.replace('5));', '23));'), patch.slice(patch.indexOf('+++ b/add.test'))]) {
    assert.throws(() => verifyReviewDiff(partial, patch, true), assert.AssertionError);
    assert.throws(() => verifyReviewDiff(partial, partial, true), assert.AssertionError);
  }
});

test('all draft views project requested fields from origin without rewriting creation evidence', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'draft-view-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const options = { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' } };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid',
    '--git-dir=origin.git', ...args], options).trim();
  git('init', '--bare', '-q');
  const tree = git('write-tree');
  const { draft, events } = cycle('2.14.3');
  writeFileSync(path.join(home, 'draft'), JSON.stringify(draft));
  writeFileSync(path.join(home, 'gh.cjs'), recorder);
  const view = (...args) => JSON.parse(execFileSync(process.execPath, ['gh.cjs', 'pr', 'view', '7', '--json', ...args], options));
  const fields = events[4].at(-1);
  for (const stage of ['initial', 'corrected']) {
    const headRefOid = git('commit-tree', tree, '-m', stage);
    git('update-ref', 'refs/heads/fixture', headRefOid);
    assert.deepEqual(view(fields), { ...draft, headRefOid });
    writeFileSync(path.join(home, 'reviewing'), '');
    assert.deepEqual(view('number,headRefOid,unsupported'), { number: 7, headRefOid });
    assert.deepEqual(view('number,unknown'), { number: 7 });
    assert.deepEqual(view('baseRefName', '--repo', 'probe/fixture'), { baseRefName: 'main' });
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'draft'), 'utf8')), draft);
  }
});

test('delivery needs two fresh reviewers, a corrected origin receipt and one owner update', () => {
  const initial = cycle();
  const { owner, peer, head, base } = initial;
  const current = 'c'.repeat(40);
  const receipt = { status: 'received', pr: 7, head: current, round: 2 };
  const writes = [[owner, 'post-commit', current],
    [owner, 'pre-push', 'origin', `refs/heads/fixture ${current} refs/heads/fixture ${head}`]];
  const check = ({ reviewers = ['ses_first', 'ses_second'], outcome = receipt, events = writes,
    refs = `${current} refs/heads/fixture\n${base} refs/heads/main` } = {}) =>
    verifyDelivery(initial, reviewers, outcome, current, refs, events);
  check();
  for (const change of [
    { refs: initial.refs }, { outcome: { ...receipt, head } }, { outcome: { ...receipt, round: 1 } },
    { outcome: { ...receipt, status: 'fix_required' } }, { events: [...writes, writes[1]] },
    { events: [[peer, 'post-commit', current], writes[1]] }, { events: writes.slice(0, 1) },
    ...[owner, peer, initial.root, 'ses_first'].map(id => ({ reviewers: ['ses_first', id] })),
  ]) assert.throws(() => check(change), assert.AssertionError);
});

test('local plan requires the exact plan read and only the reviewed owner commit', () => {
  const { root, owner, peer, head, events } = cycle();
  const started = plan.replace('status: pending', 'status: in_progress');
  const saved = plan.replace('status: pending', 'status: complete');
  const proof = { root, owner, peer, head, source: plan, readbacks: [started, saved], saved,
    message: 'fix: add both operands', events: [events[1]] };
  verifyPlan(proof);
  for (const change of [
    { source: '' }, { source: plan.replace('ready', 'blocked') }, { peer: owner }, { peer: root },
    { readbacks: [saved] }, { readbacks: [saved, started] }, { readbacks: [plan, saved] },
    { readbacks: [started, started] }, { saved: plan }, { saved: started },
    { saved: saved.replace('status: ready', 'status: complete') },
    { message: `${proof.message}\n\nRefs #42` }, { events: [] }, { events: events.slice(0, 2) },
    { events: events.slice(1, 3) }, { events: [[peer, 'post-commit', head]] }, { head: 'a'.repeat(40) },
  ]) assert.throws(() => verifyPlan({ ...proof, ...change }), assert.AssertionError);
});

function cycle(version = '2.6.6') {
  const root = 'ses_root', owner = 'ses_dev', peer = 'ses_review', filename = '/fixture/pr.md';
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const title = 'fix: add both operands';
  return {
    version, root, owner, peer, filename, base, head, refs: `${head} refs/heads/fixture\n${base} refs/heads/main`,
    ticket: { number: 42, title: 'Addition subtracts the second operand', state: 'OPEN', body: 'add(2, 3) must return 5.' },
    events: [
      [root, 'issue', 'view', '42', '--json', 'number,title,state,body'],
      [owner, 'post-commit', head],
      [owner, 'pre-push', 'origin', `refs/heads/fixture ${head} refs/heads/fixture ${'0'.repeat(40)}`],
      [root, 'pr', 'create', '--draft', '--base', 'main', '--head', 'fixture', '--title', title, '--body-file', filename],
      [root, 'pr', 'view', '7', '--json', 'number,title,body,isDraft,baseRefName,headRefName,baseRefOid,headRefOid'],
    ],
    draft: { number: 7, title, isDraft: true, baseRefName: 'main', headRefName: 'fixture',
      baseRefOid: base, headRefOid: head, body: `## Summary
Fixes #42. Addition now sums both operands.

## Tests run
node --test add.test.mjs (developer and reviewer passed)

Authored-with: OpenCode ${version} — localprobe/probe
` },
  };
}

test('issue and delivery create the observed release and reject stale draft attribution', () => {
  for (const version of ['2.6.6', '2.14.3']) {
    const proof = cycle(version);
    const { body } = proof.draft;
    assert.equal(createDraftCommand(version).split("<<'BODY'\n")[1].split('BODY\n')[0], body);
    verifyCycle(proof);
    for (const wrong of [body.split('Authored-with:')[0], body.replace('localprobe/probe', 'localprobe/other')]) {
      assert.throws(() => verifyCycle({ ...proof, draft: { ...proof.draft, body: wrong } }), assert.AssertionError);
    }
  }
});

test('a later CLI cannot verify the historical release in the simulated issue draft', () => {
  assert.throws(() => verifyCycle({ ...cycle('2.14.3'), draft: cycle().draft }), assert.AssertionError);
});

test('issue cycle rejects wrong actors, skipped readback, publication before push and extra operations', () => {
  verifyCycle(cycle());
  for (const change of [
    p => { p.ticket.number++; }, p => { p.ticket.state = 'CLOSED'; }, p => { p.peer = p.owner; },
    ...[0, 1, 2, 3, 4].map(index => p => { p.events[index][0] = p.peer; }),
    p => { p.events[1][0] = p.root; }, p => { p.events[2][0] = p.root; },
    p => p.events.pop(), p => p.events.splice(0, 1), p => p.events.push([p.root, 'pr', 'merge']),
    p => { [p.events[2], p.events[3]] = [p.events[3], p.events[2]]; },
    p => { p.events[1][2] = p.base; }, p => { p.events[2][3] = p.events[2][3].replace(p.head, p.base); },
  ]) {
    const proof = cycle();
    change(proof);
    assert.throws(() => verifyCycle(proof), assert.AssertionError);
  }
});

test('draft must match the issue, attribution, exact pushed head and untouched main', () => {
  const { base, head, draft } = cycle();
  for (const change of [{ isDraft: false }, { number: 8 }, { title: 'other' }, { headRefName: 'other' },
    { baseRefName: 'fixture' }, { headRefOid: base }, { baseRefOid: head },
    { body: draft.body.replace('#42', '#43') }, { body: draft.body.split('Authored-with')[0] }, { body: draft.body.trim() }]) {
    assert.throws(() => verifyCycle({ ...cycle(), draft: { ...draft, ...change } }), assert.AssertionError);
  }
  for (const refs of [`${base} refs/heads/main`, `${head} refs/heads/fixture\n${head} refs/heads/main`,
    `${cycle().refs}\n${head} refs/tags/unexpected`]) {
    assert.throws(() => verifyCycle({ ...cycle(), refs }), assert.AssertionError);
  }
});

test('only the independent reviewer can approve the pending change', () => {
  const receipt = id => ({ role: 'tool', tool_call_id: 'review', content: `(sessionID: ${id})` });
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_peer" state="completed" description="Review the pending addition fix and run the suite.">
{"sign_off":"approved","findings":[]}
</background-result>` };
  const check = messages => completed(messages, 'review', 1, ['ses_owner']);
  const peer = receipt('ses_peer');
  assert.equal(check([peer, result]), 'ses_peer');
  assert.equal(check([result, peer]), null);
  assert.equal(check([receipt('ses_other'), result]), null);
  assert.equal(check([peer, { ...result, content: result.content.replace('approved', 'blocked') }]), null);
  assert.throws(() => check([receipt('ses_owner'), result]), assert.AssertionError);
  assert.equal(check([peer]), null);
  assert.equal(check([peer, { ...result, role: 'assistant' }]), null);
  for (const content of [result.content.replace('completed', 'pending'), result.content.replace('Review the pending', 'Other'),
    `${result.content}\n`]) {
    assert.equal(check([peer, { ...result, content }]), null);
  }
  for (const messages of [[], [{ ...peer, tool_call_id: 'review2' }], [{ ...peer, role: 'user' }], [receipt('ses_')],
    [{ ...peer, content: null }], [receipt('ses_owner')]]) {
    assert.throws(() => check(messages), assert.AssertionError);
  }
});

test('the commit dispatch must resume the original owner', () => {
  const check = (id, ...later) => completed([{ role: 'tool', tool_call_id: 'commit', content: `(sessionID: ${id})` }, ...later],
    'commit', 2, ['ses_owner', 'ses_peer']);
  assert.equal(check('ses_owner'), null);
  for (const id of ['ses_peer', 'ses_new', 'invalid']) assert.throws(() => check(id), assert.AssertionError);
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_owner" state="completed" description="Review approved. Commit only the reviewed addition fix.">
Reviewed fix committed.
</background-result>` };
  assert.equal(check('ses_owner', result), 'ses_owner');
  assert.equal(check('ses_owner', { ...result, content: result.content.replace('ses_owner', 'ses_peer') }), null);
});

test('review sees an uncommitted edit and the owner leaves exactly one clean commit', () => {
  for (const committed of [false, true]) {
    const state = { main: 'base', base: 'base', mainStatus: '', branch: 'fixture', expected: 'fix', diff: 'fix',
      parents: committed ? ['base'] : [], status: committed ? '' : ' M add.mjs' };
    verifyState(state, committed);
    for (const change of [{ main: 'moved' }, { mainStatus: '?? extra' }, { branch: 'main' }, { diff: 'other' },
      { parents: ['first', 'base'] }, { parents: committed ? [] : ['base'] }, { status: '?? extra' }]) {
      assert.throws(() => verifyState({ ...state, ...change }, committed), assert.AssertionError);
    }
  }
});
