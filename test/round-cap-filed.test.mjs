import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs), its writer: a review stopped at its round
// limit merges with no Human answer once its open findings, each medium or lower at its peak and none a security
// finding, are filed as one follow-up issue that `aidrian pr file-findings` records. round-cap-filed-merge.test.mjs reads
// it at merge.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { appendToRun, LEDGER_CAP, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { fileableAtCap, filedFor, ROUND_CAP_FILED, runFileFindings, SUBSTITUTE_LABEL, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as findingsFiled, REASON } from '../plugins/aidrian/lib/rules/findings-filed.mjs';
import { card, CHECKS, HEAD, OLD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { capped, ENTRY, finding, IDS, ISSUE, ISSUE_URL, LATER, OPEN, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

// The writer over a fake forge: the pull request at HEAD, `issue` as #9, `trail` the review trail; `fail` makes the
// label or the comment write throw. Returns the code, what it printed, and what it wrote to the forge.
async function file(t, r, project, { issue = ISSUE, trail = passedTrail(r, [card()]), fail = {}, args = ['--issue', '9'] } = {}) {
  const writes = { labels: [], comments: [] };
  const forge = {
    visibility: () => 'PRIVATE',
    pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null),
    reviewTrail: () => trail,
    addLabels: (name, n, labels) => {
      if (fail.labels) throw new Error('HTTP 403');
      writes.labels.push([n, labels]);
    },
    postComment: (name, n, body) => {
      if (fail.comment) throw new Error('HTTP 502');
      writes.comments.push(body);
      return { id: 101 };
    },
    conversationComments: () => [],
    editComment: () => {},
    viewer: () => 'adrian',
  };
  const log = t.mock.method(console, 'log', () => {});
  try {
    const code = await runFileFindings(['7', ...args], project, loadConfig(project).config, { forge, repo: 'acme/notes', prefix: '' });
    return { code, out: JSON.parse(log.mock.calls.at(-1).arguments[0]), writes };
  } finally {
    log.mock.restore();
  }
}

test('fileableAtCap: open findings of medium or lower at their peak, none a security finding, and nothing else stopping the review', () => {
  const at = (edit) => {
    const state = emptyState(7, 'acme/notes');
    edit(state);
    return fileableAtCap(state, HEAD);
  };
  assert.deepEqual(at(capped()), { ok: true, ids: IDS });
  assert.match(at(capped([...OPEN, finding('R2-3', 'high')])).why, /finding R2-3 is high/u, 'an open high');
  assert.match(at(capped([...OPEN, finding('R2-3', 'critical')])).why, /finding R2-3 is critical/u, 'an open critical');
  assert.match(at(capped([finding('R2-1', 'medium', { security: true })])).why, /finding R2-1 is marked security/u, 'a security-flagged medium');
  // A finding medium now, high when an earlier round reported it: its peak keeps it the Human's.
  assert.match(at(capped(OPEN, { earlier: [finding('R2-1', 'high')] })).why, /finding R2-1 was high at its peak, above medium/u);
  // A finding of a security pass, whatever its severity and mark.
  assert.match(at((state) => {
    capped()(state);
    state.planNote = { passes: { 'agent:code-reviewer': { security: true } } };
  }).why, /finding R2-1 is a security finding/u);
  assert.match(at((state) => {
    capped()(state);
    state.outcome.status = 'extension_check';
  }).why, /not stopped at its round limit/u, 'a check still waiting for its judge');
  assert.match(at((state) => {
    capped()(state);
    state.outcome.cap.human = ['payments'];
  }).why, /a flow the Human signs off/u);
  assert.match(at((state) => {
    capped()(state);
    state.index = { 'R1-9': { id: 'R1-9', state: 'open', severity: 'low' } };
  }).why, /finding R1-9 is open in the finding index but not in the round's list/u);
});

test('aidrian pr file-findings records the stand-in, labels the pull request and the issue, and posts the comment', async (t) => {
  const r = repo(t, team());
  r.record(capped());
  const { code, out, writes } = await file(t, r, optIn(r, true));
  assert.equal(code, 0);
  assert.deepEqual(out.substitute, { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, findings: IDS, comment: 101 });
  assert.match(out.next, /--match-head-commit abcdef1234567890abcdef1234567890abcdef12/u);
  assert.deepEqual(writes.labels, [[7, [SUBSTITUTE_LABEL]], [9, [SUBSTITUTE_LABEL]]]);
  assert.equal(writes.comments.length, 1);
  assert.ok(writes.comments[0].startsWith(`<!-- aidrian-substitute:${ROUND_CAP_FILED} ${HEAD} -->`), writes.comments[0]);
  assert.match(writes.comments[0], /R2-1, R2-2 are filed as acme\/notes#9/u);
  const saved = filedFor(readLocalState(r.project, 7), HEAD);
  assert.deepEqual({ ...saved, at: null, by: null }, { ...ENTRY, at: null, by: null });
  // The posted copy keeps what the audit needs, and withholds who recorded it.
  const copy = postedCopy({ ...emptyState(7, 'acme/notes'), substitutes: [ENTRY] }, { reading: { visibility: 'PUBLIC', inside: true }, names: [] }).copy;
  assert.deepEqual(copy.substitutes, [{ kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, findings: IDS, comment: 101, at: LATER }]);
});

test('aidrian pr file-findings refuses, and writes nothing to the record or the forge, wherever the Human still decides', async (t) => {
  const cases = [
    // The issue's own checks, read again at merge, are round-cap-filed-merge.test.mjs's.
    ['full autonomy off', { enabled: false }, {}, /full autonomy is off/u],
    ['a closed issue', {}, { issue: { ...ISSUE, state: 'closed' } }, /issue acme\/notes#9 is closed/u],
    ['no pass of the review bot on the head', {}, { trail: 'none' }, /no stand-in counts without the review bot's pass of head abcdef1/u],
    ['a label that fails', {}, { fail: { labels: true } }, /could not label the pull request and issue acme\/notes#9 aidrian-substitute/u],
    ['a comment that fails to post', {}, { fail: { comment: true } }, /could not post the comment that names the stand-in.*nothing is recorded, and the merge waits/u],
    // Last: the record keeps a security mark once written, and these cases share one record.
    ['an open high', { findings: [...OPEN, finding('R2-3', 'high')] }, {}, /finding R2-3 is marked security.*The Human decides at the cap/u],
    ['a security-flagged medium', { findings: [finding('R2-1', 'medium', { security: true }), finding('R2-2', 'low')] }, {}, /finding R2-1 is marked security/u],
  ];
  const r = repo(t, team());
  // With no review bot set on the branches, no stand-in counts.
  const unbotted = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  r.record(capped());
  await assert.rejects(file(t, r, optIn(r, true), { trail: trailOf(unbotted, { comments: [card()] }) }), /no review bot is set/u);
  assert.equal(readLocalState(r.project, 7).substitutes, undefined);
  for (const [name, { enabled = true, findings = OPEN }, options, pattern] of cases) {
    r.record(capped(findings));
    const trail = options.trail === 'none' ? passedTrail(r, []) : options.trail;
    await assert.rejects(file(t, r, optIn(r, enabled), { ...options, trail: trail ?? passedTrail(r, [card()]) }), pattern, name);
    assert.equal(readLocalState(r.project, 7).substitutes, undefined, `${name}: nothing recorded`);
  }
});

test('a subagent never records the stand-in', (t) => {
  const r = repo(t, team());
  for (const command of ['aidrian pr file-findings 7 --issue 9', "bash -c 'aidrian pr file-findings 7 --issue 9'", 'node plugins/aidrian/lib/cli.mjs pr file-findings 7 --issue 9', "echo 'aidrian pr file-findings 7' | bash"]) {
    assert.equal(findingsFiled(command, { cwd: r.dir, input: { agent_id: 'agent-1' } }), REASON, command);
    assert.equal(findingsFiled(command, { cwd: r.dir, input: {} }), null, `${command}: the main session runs it`);
  }
  assert.equal(findingsFiled('aidrian pr delegate 7 --issue 9', { cwd: r.dir, input: { agent_id: 'agent-1' } }), null);
});

test('a project run`s merge on the stand-in writes a `substituted` row to the run`s ledger', (t) => {
  const fx = runFixture(t);
  const substitute = { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS };
  assert.equal(substitutedRow({ home: fx.project, run: 'launch', pr: 7, head: HEAD, substitute }), null);
  const rows = fx.rows().filter((row) => row.event === 'substituted');
  assert.deepEqual(rows.map(({ at, ...row }) => row), [{ event: 'substituted', kind: ROUND_CAP_FILED, pr: 7, head: HEAD, issue: 'acme/notes#9', findings: IDS }]);
  assert.match(substitutedRow({ home: fx.project, run: null, pr: 7, head: HEAD, substitute }), /cannot be written to its ledger/u);
  assert.match(substitutedRow({ home: fx.project, run: 'nope', pr: 7, head: HEAD, substitute }), /the ledger of project run nope cannot be read/u);
});

test('a `substituted` row the ledger has no room for refuses the merge, and writes nothing', (t) => {
  const fx = runFixture(t);
  const file = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl');
  const pad = (bytes) => ({ event: 'note', at: new Date().toISOString(), pad: 'x'.repeat(bytes) });
  const lineOf = (row) => Buffer.byteLength(`${JSON.stringify(row)}\n`);
  // Fill the ledger to 50 bytes under the most a run reads: appendToRun then refuses the row without throwing.
  appendToRun(fx.state, 'launch', () => ({ rows: [pad(LEDGER_CAP - statSync(file).size - lineOf(pad(0)) - 50)] }));
  const substitute = { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS };
  assert.match(substitutedRow({ home: fx.project, run: 'launch', pr: 7, head: HEAD, substitute }) ?? '', /the stand-in cannot be written to the ledger of project run launch: the ledger of run launch would pass 8388608 bytes/u);
  assert.deepEqual(fx.rows().filter((row) => row.event === 'substituted'), []);
});

test('filedFor takes the last entry for the head, recorded at or after the outcome', () => {
  const state = { ...emptyState(7, 'acme/notes'), substitutes: [ENTRY] };
  assert.equal(filedFor(state, HEAD), null, 'no outcome: its time cannot be read');
  capped(OPEN, { entry: ENTRY })(state);
  assert.deepEqual(filedFor(state, HEAD), ENTRY);
  assert.equal(filedFor({ ...state, substitutes: [{ ...ENTRY, at: '2026-11-18T08:00:00.000Z' }] }, HEAD), null, 'recorded before the outcome');
  assert.equal(filedFor(state, OLD), null, 'another head');
});
