import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { loadTable } from '../plugins/aidrian/lib/finding-disposition.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { passInput } from '../plugins/aidrian/lib/review/dispatch.mjs';
import { reviewPrompt, runExec } from '../plugins/aidrian/lib/review/reviewers.mjs';
import { lateResiduals, recordPass, reviewStep } from '../plugins/aidrian/lib/review/run.mjs';
import { reviewProblem, stepProblems } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { capProblem } from '../plugins/aidrian/lib/review/waiver.mjs';
import { bodyAccepts, contextFindings, heldWaiver as heldWaiverOf, MAX_RESIDUAL_CHARS, MAX_RESIDUALS, MAX_SETTLED, namedBy, offeredCarried, recordSettled, residualTexts, RULED_HEADING, ruledLines, settledBrief, settledEntries, splitRuled, withEndedWaivers } from '../plugins/aidrian/lib/review/settled.mjs';
import { emptyState, prunePasses, readLocalState, recordFile, summaryBody, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { blocks, execReading, freshId, recordFindings, repeatStands, stepAcceptedHeld } from '../plugins/aidrian/lib/review/findings.mjs';
import { releaseHolds } from '../plugins/aidrian/lib/review/holds.mjs';
import { fillWithheld, postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';

const body = (items, section = 'Accepted residuals') => `## Summary\n\nWhy.\n\n## ${section}\n\n${items.map((item) => `- ${item}`).join('\n')}\n\n## Tests\n\n- npm test\n`;

test('residualTexts: the body section\'s items as trimmed texts, capped in count and length, each once', () => {
  assert.deepEqual(residualTexts(body(['The retry loop has no cap', '  The retry loop has no cap ', 'Slow on cold start'])), ['The retry loop has no cap', 'Slow on cold start']);
  assert.deepEqual(residualTexts(body(['Mine'], 'Known gaps'), 'Known gaps'), ['Mine'], 'the configured section name');
  assert.deepEqual(residualTexts(body(['Mine'], 'Known gaps'), null), [], 'another section is not the residuals');
  assert.deepEqual(residualTexts('## Summary\n\nNothing.\n'), []);
  assert.deepEqual(residualTexts(undefined), []);
  const many = residualTexts(body(Array.from({ length: MAX_RESIDUALS + 5 }, (_, i) => `residual ${i}`)));
  assert.equal(many.length, MAX_RESIDUALS);
  assert.equal(residualTexts(body(['x'.repeat(MAX_RESIDUAL_CHARS + 50)]))[0].length, MAX_RESIDUAL_CHARS);
});

test('recordSettled: accepted findings of any pass that no longer block, then the last rulings on a prior finding, each once', () => {
  const state = {
    passes: {
      'agent:code-reviewer': { head: 'h1', list: [
        { title: 'Accepted', file: 'a.js', severity: 'low', likelihood: 'routine', affects: 'users', state: 'accepted', disposition: 'drop_unless_cited' },
        { title: 'Labelled accepted', file: 'a.js', severity: 'critical', state: 'accepted', disposition: 'fix_now' },
        { title: 'Open', file: 'a.js', severity: 'low', state: 'open', disposition: 'drop_unless_cited' },
        { title: 'Fixed', file: 'a.js', severity: 'low', state: 'fixed', disposition: 'drop_unless_cited' },
      ] },
      'engine:codex-local': { head: 'h1', list: [{ title: 'Codex open', file: 'a.js', line: 2, severity: 'high' }] },
    },
  };
  const prior = { head: 'h1', ruled: [
    { title: 'Same cause, new words', file: 'b.js', line: 4, severity: 'low', already_ruled: 'Root finding', from: 'prior' },
    { title: 'Residual repeat', file: 'b.js', line: 5, severity: 'low', already_ruled: 'The retry loop has no cap', from: 'residual' },
    { title: 'Accepted again', file: 'a.js', line: 1, severity: 'low', already_ruled: 'Accepted', from: 'prior' },
  ] };
  const settled = recordSettled(state, prior);
  assert.deepEqual(settled.map((each) => [each.title, each.file, each.state]), [['Accepted', 'a.js', 'accepted'], ['Root finding', 'b.js', 'accepted']],
    'a blocking, open, fixed, or unclassified entry settles nothing; a residual ruling is not carried; a duplicate is kept once');
  assert.equal(settled[0].likelihood, 'routine', 'an accepted finding keeps its axes');
  assert.equal(settled[0].settled_by, 'agent:code-reviewer', 'an accepted finding names the pass that accepted it');
  assert.deepEqual(settledEntries({ priorFindings: settled }), [{ title: 'Accepted', file: 'a.js', severity: 'low', settled_by: 'agent:code-reviewer' }, { title: 'Root finding', file: 'b.js', severity: 'low' }]);
  assert.deepEqual(recordSettled({}, null), []);
  const lots = { passes: { p: { list: Array.from({ length: MAX_SETTLED + 10 }, (_, i) => ({ title: `t${i}`, file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' })) } } };
  assert.equal(recordSettled(lots, null).length, MAX_SETTLED);
});

// The step context passInput reads, for one pass on one head with no git history to walk.
const INSIDE = { author_association: 'MEMBER', base: { repo: { fork: false } } };
// A summary written on a private repository, from inside the team, whose checks pass every string.
const OPEN = { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } };
// A recorded entry without the engine's own keys: its id, mint mark, the id it repeats, and its security mark, which
// test/review-findings.test.mjs pins.
const bare = ({ id: _id, mint: _mint, ruled_id: _ruled, security: _security, aliases: _aliases, ...entry }) => entry;
function context({ state, map, info, residuals = null, cross = false, pull = () => INSIDE }) {
  return {
    forge: { change: () => ({ isCrossRepository: cross }), pull },
    config: { github: { reviewGate: { enabled: false }, pullRequest: { residuals } } },
    root: '/nowhere', repo: 'o/r', n: 7, head: 'h1', base: 'b1', baseTip: 'b1', changes: [], scope: null, state, plan: { flows: [] },
    resultFor: () => null, sameFiles: () => true, verdictsFor: () => [], visual: null, manifest: null, isVisual: () => false, map, info,
  };
}

test('passInput: an exec pass reads the body\'s residuals and the record\'s settled findings; an agent pass reads neither', () => {
  const state = { ...emptyState(7, 'o/r'), passes: {
    'engine:codex-local': { head: 'h1', files: null, list: [{ title: 'Codex open', file: 'a.js', line: 2, severity: 'high' }], ruled: [{ title: 'Again', file: 'b.js', line: 4, severity: 'low', already_ruled: 'Root finding', from: 'prior' }] },
    'agent:code-reviewer': { head: 'h1', files: null, list: [{ title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }] },
  } };
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  const s = context({ state, map, info: { body: body(['The retry loop has no cap']) } });
  const stage = { name: 'independent', passes: [] };
  const exec = passInput(s, { id: 'engine:codex-local', reviewer: 'codex-local', files: null }, stage);
  assert.deepEqual(exec.acceptedResiduals, ['The retry loop has no cap']);
  assert.deepEqual(exec.priorFindings.map((each) => each.title), ['Codex open', 'Accepted', 'Root finding'], 'its own last findings, then what is settled');
  assert.deepEqual(settledEntries(exec), [
    { title: 'Accepted', file: 'a.js', severity: 'low', settled_by: 'agent:code-reviewer' },
    { title: 'Root finding', file: 'b.js', severity: 'low' },
    { title: 'The retry loop has no cap' },
  ]);
  const custom = passInput(context({ state, map, info: { body: body(['Mine'], 'Known gaps') }, residuals: { section: 'Known gaps' } }), { id: 'engine:codex-local', reviewer: 'codex-local', files: null }, stage);
  assert.deepEqual(custom.acceptedResiduals, ['Mine'], 'github.pullRequest.residuals.section names the section');
  const agent = passInput(s, { id: 'agent:code-reviewer', reviewer: 'code-reviewer', kind: 'agent', files: null }, { name: 'local', passes: [] });
  assert.ok(!('acceptedResiduals' in agent));
  assert.deepEqual(agent.priorFindings.map((each) => each.title), ['Accepted']);
});

test('a ruling on a prior finding holds on the next head, after the finding it named has left the record', () => {
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  const pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null };
  const stage = { name: 'independent', passes: [pass] };
  const answer = [{ file: 'a.js', line: 3, title: 'The same cause', body: 'b', severity: 'low', already_ruled: 'Accepted' }];
  const state = { ...emptyState(7, 'o/r'), passes: {
    'agent:code-reviewer': { head: 'h1', files: null, list: [{ title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }] },
  } };
  const first = splitRuled(answer, settledEntries(passInput(context({ state, map, info: { body: '' } }), pass, stage)));
  assert.deepEqual(first.ruled.map((each) => [each.title, each.already_ruled, each.from, each.settled_by]), [['The same cause', 'Accepted', 'prior', 'agent:code-reviewer']]);
  // The next head: the code-reviewer re-ran and no longer lists the finding; codex-local's record holds its ruling.
  state.passes['agent:code-reviewer'] = { head: 'h2', files: null, list: [] };
  state.passes['engine:codex-local'] = { head: 'h1', files: null, list: first.findings, ruled: first.ruled };
  const second = splitRuled(answer, settledEntries(passInput(context({ state, map, info: { body: '' } }), pass, stage)));
  assert.deepEqual(second.findings, [], 'the ruled finding is not re-raised on the next round');
  assert.deepEqual(second.ruled.map((each) => [each.already_ruled, each.settled_by]), [['Accepted', 'agent:code-reviewer']], 'the carried ruling still names the pass that accepted it');
});

// codex-local's answer on h1, with the code-reviewer's record on h1 holding `accepted`; then the next head's settled list.
function nextHead(accepted, h1Answer, h2List) {
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  const pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null };
  const stage = { name: 'independent', passes: [pass] };
  const state = { ...emptyState(7, 'o/r'), passes: { 'agent:code-reviewer': { head: 'h1', files: null, list: [accepted] } } };
  const first = splitRuled(h1Answer, settledEntries(passInput(context({ state, map, info: { body: '' } }), pass, stage)));
  state.passes['agent:code-reviewer'] = { head: 'h2', files: null, list: h2List };
  state.passes['engine:codex-local'] = { head: 'h1', files: null, list: first.findings, ruled: first.ruled };
  return { first, settled: settledEntries(passInput(context({ state, map, info: { body: '' } }), pass, stage)) };
}

test('a carried ruling keeps the settled finding\'s severity as its cap, not the repeat\'s', () => {
  const accepted = { title: 'Accepted', file: 'a.js', severity: 'medium', likelihood: 'contrived', affects: 'users', state: 'accepted', disposition: 'accepted_residual' };
  const { first, settled } = nextHead(accepted, [{ file: 'a.js', line: 3, title: 'Low repeat', body: 'b', severity: 'low', already_ruled: 'Accepted' }], []);
  assert.deepEqual(first.ruled.map((each) => [each.severity, each.settled_severity]), [['low', 'medium']]);
  const medium = splitRuled([{ file: 'a.js', line: 4, title: 'Medium repeat', body: 'b', severity: 'medium', already_ruled: 'Accepted' }], settled);
  assert.deepEqual(medium.findings, [], 'a medium repeat is still waived after the original left the record');
  assert.deepEqual(medium.ruled.map((each) => [each.title, each.settled_severity]), [['Medium repeat', 'medium']]);
});

test('a carried ruling is dropped once any pass holds its source as fixed or open, or blocking', () => {
  const accepted = { title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' };
  const answer = [{ file: 'a.js', line: 3, title: 'The same cause', body: 'b', severity: 'low', already_ruled: 'Accepted' }];
  for (const [label, source] of [
    ['fixed', { title: 'Accepted', file: 'a.js', state: 'fixed' }],
    ['reopened', { title: 'Accepted', file: 'a.js', severity: 'low', state: 'open', disposition: 'drop_unless_cited' }],
    ['fix_now', { title: 'Accepted', file: 'a.js', severity: 'critical', state: 'accepted', disposition: 'fix_now' }],
  ]) {
    const { first, settled } = nextHead(accepted, answer, [source]);
    assert.equal(first.ruled.length, 1, `${label}: the ruling was made on h1`);
    const again = splitRuled(answer, settled);
    assert.deepEqual(again.findings.map((each) => each.title), ['The same cause'], `${label}: the repeat is new again`);
    assert.deepEqual(again.ruled, [], `${label}: nothing is waived`);
  }
  const { settled } = nextHead(accepted, answer, [{ title: 'Accepted', file: 'b.js', state: 'open' }]);
  assert.equal(splitRuled(answer, settled).ruled.length, 1, 'the same title in another file leaves the ruling standing');
});

test('a direct acceptance settles nothing while any pass lists that title in that file as fixed, open, or blocking', () => {
  const accepted = { title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' };
  const answer = [{ file: 'a.js', line: 3, title: 'The same cause', body: 'b', severity: 'low', already_ruled: 'Accepted' }];
  for (const [label, other] of [
    ['fixed', { title: 'Accepted', file: 'a.js', state: 'fixed' }],
    ['open', { title: 'Accepted', file: 'a.js', severity: 'low', state: 'open', disposition: 'drop_unless_cited' }],
    ['fix_now', { title: 'Accepted', file: 'a.js', severity: 'critical', state: 'accepted', disposition: 'fix_now' }],
    ['no state', { title: 'Accepted', file: 'a.js', severity: 'low' }],
  ]) {
    const state = { passes: { 'agent:code-reviewer': { head: 'h1', list: [accepted] }, 'agent:security-reviewer': { head: 'h1', list: [other] } } };
    const settled = settledEntries({ priorFindings: recordSettled(state, null) });
    assert.deepEqual(settled, [], `${label}: the acceptance is not offered`);
    assert.deepEqual(splitRuled(answer, settled).findings.map((each) => each.title), ['The same cause'], `${label}: the repeat is new`);
  }
  const elsewhere = { passes: { 'agent:code-reviewer': { head: 'h1', list: [accepted] }, 'agent:security-reviewer': { head: 'h1', list: [{ title: 'Accepted', file: 'b.js', state: 'open' }] } } };
  assert.equal(splitRuled(answer, settledEntries({ priorFindings: recordSettled(elsewhere, null) })).ruled.length, 1, 'the same title in another file leaves the acceptance standing');
});

// An exec pass's own last result holding an acceptance, as an itemized re-attestation or the late-round rule writes it.
const OWN_ACCEPTANCES = [
  ['re-attested', { title: 'Accepted', file: 'a.js', line: 3, body: 'Why.', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }],
  ['late round', { title: 'Accepted', file: 'a.js', line: 3, body: 'Why.', severity: 'low', state: 'accepted', disposition: 'acceptable_as_is', accepted_by: 'late-round' }],
];
const STANDINGS = [['inside', {}], ['outside', { cross: true }]];
const ownInput = (own, other, over, pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null }) => {
  const passes = { 'engine:codex-local': { head: 'h1', files: null, list: [own] }, ...(other ? { 'agent:security-reviewer': { head: 'h1', files: null, list: [other] } } : {}) };
  const state = { ...emptyState(7, 'o/r'), passes };
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  return { state, input: passInput(context({ state, map, info: { body: '' }, ...over }), pass, { name: 'independent', passes: [] }) };
};
const ownRepeat = [{ file: 'a.js', line: 3, title: 'The same cause', body: 'b', severity: 'low', already_ruled: 'Accepted' }];

test('passInput: an acceptance on the pass\'s own prior list settles nothing while another pass lists it fixed, open, or blocking, inside or outside', () => {
  for (const [kind, own] of OWN_ACCEPTANCES) {
    for (const [standing, over] of STANDINGS) {
      for (const [label, other] of [
        ['fixed', { title: 'Accepted', file: 'a.js', state: 'fixed' }],
        ['open', { title: 'Accepted', file: 'a.js', severity: 'low', state: 'open', disposition: 'drop_unless_cited' }],
        ['open fix_now', { title: 'Accepted', file: 'a.js', severity: 'critical', state: 'open', disposition: 'fix_now' }],
        ['accepted fix_now', { title: 'Accepted', file: 'a.js', severity: 'critical', state: 'accepted', disposition: 'fix_now' }],
        ['no state', { title: 'Accepted', file: 'a.js', severity: 'low' }],
      ]) {
        const name = `${kind}, ${standing}, ${label}`;
        const { input } = ownInput(own, other, over);
        assert.deepEqual(settledEntries(input), [], `${name}: the raw copy offers nothing`);
        const split = splitRuled(ownRepeat, settledEntries(input));
        assert.deepEqual([split.ruled, split.findings.map((each) => each.title)], [[], ['The same cause']], `${name}: no waiver, the repeat is new`);
      }
    }
  }
});

test('passInput: a direct acceptance with no conflict still settles, through the record, inside or outside', () => {
  for (const [kind, own] of OWN_ACCEPTANCES) {
    for (const [standing, over] of STANDINGS) {
      const name = `${kind}, ${standing}`;
      const { input } = ownInput(own, null, over);
      const acceptedBy = own.accepted_by ? { accepted_by: own.accepted_by } : {};
      assert.deepEqual(settledEntries(input), [{ title: 'Accepted', file: 'a.js', severity: 'low', settled_by: 'engine:codex-local', ...acceptedBy }], `${name}: once, from the record`);
      const split = splitRuled(ownRepeat, settledEntries(input));
      assert.deepEqual([split.findings, split.ruled.map((each) => [each.already_ruled, each.from, each.settled_by])], [[], [['Accepted', 'prior', 'engine:codex-local']]], `${name}: the repeat is waived`);
    }
  }
  const elsewhere = ownInput(OWN_ACCEPTANCES[0][1], { title: 'Accepted', file: 'b.js', state: 'open', disposition: 'drop_unless_cited' }, {});
  assert.equal(splitRuled(ownRepeat, settledEntries(elsewhere.input)).ruled.length, 1, 'the same title in another file leaves the acceptance standing');
});

test('passInput: an exec pass\'s prior findings stay as context with nothing that settles, and the record keeps its acceptance', () => {
  const [, own] = OWN_ACCEPTANCES[0];
  const { state, input } = ownInput(own, { title: 'Accepted', file: 'a.js', state: 'fixed' }, {});
  assert.deepEqual(input.priorFindings, [{ title: 'Accepted', file: 'a.js', line: 3, body: 'Why.', severity: 'low' }], 'the title, place, words, and severity stay; the acceptance goes');
  assert.equal(state.passes['engine:codex-local'].list[0].state, 'accepted', 'the input is a copy: the record is untouched');
  const agent = ownInput(own, null, {}, { id: 'engine:codex-local', reviewer: 'code-reviewer', kind: 'agent', files: null });
  assert.equal(agent.input.priorFindings[0].state, 'accepted', 'an agent pass settles nothing, and reads the finding as recorded');

  const printed = { ...own, title: 'Marked', already_ruled: 'Marked', carried: true, residual: 'Marked: why', settled_by: 'someone' };
  const marked = ownInput(printed, { title: 'Marked', file: 'a.js', state: 'open', disposition: 'drop_unless_cited' }, {});
  assert.deepEqual(settledEntries(marked.input), [], 'a list entry marked as settled offers nothing');
  assert.deepEqual(offeredCarried(marked.input), [], 'nor is it offered as a carried ruling');
  for (const key of ['already_ruled', 'carried', 'residual', 'settled_by']) assert.ok(!(key in marked.input.priorFindings[0]), `the marked copy holds no ${key}`);
  assert.deepEqual(contextFindings([{ title: 'Open', state: 'open' }, { title: 'Fixed', state: 'fixed' }, { title: 'New' }, null, 'junk']), [{ title: 'Open', state: 'open' }, { title: 'Fixed', state: 'fixed' }, { title: 'New' }], 'another state stays, and a malformed entry goes');
});

test('contextFindings: a copy whose state was accepted keeps no acceptance wording, and a fix_now stays', () => {
  const copy = { title: 'Accepted', file: 'a.js', line: 3, body: 'Why.', severity: 'low' };
  for (const [kind, own] of OWN_ACCEPTANCES) {
    assert.deepEqual(contextFindings([own]), [copy], kind);
    assert.deepEqual(ownInput(own, { title: 'Accepted', file: 'a.js', state: 'fixed' }, {}).input.priorFindings, [copy], `${kind}: as the pass reads it`);
  }
  for (const disposition of ['accepted_residual', 'acceptable_as_is', 'drop_unless_cited']) assert.deepEqual(contextFindings([{ ...copy, state: 'accepted', disposition, accepted_by: 'late-round' }]), [copy], disposition);
  assert.deepEqual(contextFindings([{ ...copy, state: 'accepted', disposition: 'fix_now', accepted_by: 'late-round' }]), [{ ...copy, disposition: 'fix_now' }], 'fix_now is no acceptance');
  assert.deepEqual(contextFindings([{ ...copy, state: 'open', disposition: 'drop_unless_cited' }]), [{ ...copy, state: 'open', disposition: 'drop_unless_cited' }], 'another state keeps its disposition');
});

test('passInput: a fallback pass\'s kept findings stay as context too, and settle nothing', () => {
  const kept = { title: 'Kept', file: 'a.js', severity: 'high', state: 'accepted', disposition: 'fix_now' };
  const state = { ...emptyState(7, 'o/r'), passes: { 'agent:stopped': { head: 'h1', files: null, open: 1, list: [kept] } } };
  const pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null, fallback: { kept: ['agent:stopped'] } };
  const input = passInput(context({ state, map: { 'codex-local': { kind: 'exec' } }, info: { body: '' } }), pass, { name: 'independent', passes: [] });
  assert.deepEqual(input.priorFindings, [{ title: 'Kept', file: 'a.js', severity: 'high', disposition: 'fix_now', pass: 'agent:stopped' }]);
  assert.deepEqual(settledEntries(input), []);
});

test('a carried ruling yields to its source while any pass lists it: re-attested lower, the source\'s severity governs', () => {
  const accepted = { title: 'Accepted', file: 'a.js', severity: 'medium', likelihood: 'contrived', affects: 'users', state: 'accepted', disposition: 'accepted_residual' };
  const lower = { title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' };
  const { first, settled } = nextHead(accepted, [{ file: 'a.js', line: 3, title: 'Low repeat', body: 'b', severity: 'low', already_ruled: 'Accepted' }], [lower]);
  assert.equal(first.ruled[0].settled_severity, 'medium', 'the ruling on h1 carries a medium cap');
  assert.deepEqual(settled.filter((each) => each.title === 'Accepted'), [{ title: 'Accepted', file: 'a.js', severity: 'low', settled_by: 'agent:code-reviewer' }], 'only the source, at its severity now');
  const medium = splitRuled([{ file: 'a.js', line: 4, title: 'Medium repeat', body: 'b', severity: 'medium', already_ruled: 'Accepted' }], settled);
  assert.deepEqual(medium.findings.map((each) => each.title), ['Medium repeat'], 'a medium repeat stays new');
  assert.deepEqual(medium.ruled, []);
});

test('offeredCarried: the carried rulings of an input, as ruled entries of a prior finding; nothing else', () => {
  const input = { priorFindings: [
    { title: 'Accepted', file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited', settled_by: 'agent:code-reviewer' },
    { title: 'Root', file: 'b.js', line: 4, severity: 'medium', state: 'accepted', already_ruled: 'Root', carried: true, settled_by: 'agent:code-reviewer' },
    { title: 'Codex open', file: 'a.js', line: 2, severity: 'high' },
  ] };
  assert.deepEqual(offeredCarried(input), [{ title: 'Root', file: 'b.js', line: 4, severity: 'medium', already_ruled: 'Root', from: 'prior', settled_severity: 'medium', settled_by: 'agent:code-reviewer' }]);
  assert.deepEqual(offeredCarried({}), []);
});

test('ruledLines: the waived count and titles per pass, one line each, opening no HTML comment', () => {
  const state = { passes: {
    'engine:codex-local': { head: 'abcdef1234', ruled: [{ title: 'Retry <!-- x', file: 'a.js', line: 1, severity: 'low', already_ruled: 'The retry loop has no cap', from: 'residual' }] },
    'agent:code-reviewer': { head: 'abcdef1234', list: [] },
  } };
  assert.deepEqual(ruledLines(state), ['', RULED_HEADING, '- engine:codex-local on `abcdef1`: 1 waived as already ruled, never counted open: `Retry &lt;!-- x` (`a.js`, low, repeats `The retry loop has no cap`, settled by an accepted residual)']);
  const byPass = { passes: { p: { head: 'h', ruled: [
    { title: 'Ping @team', file: '@scope/a.js', line: 1, severity: 'low', already_ruled: 'Ask @org/owners', from: 'prior', settled_by: 'agent:code-reviewer' },
    { title: 'Old record', file: 'a.js', line: 2, severity: 'low', already_ruled: 'R', from: 'prior' },
  ] } } };
  const line = ruledLines(byPass)[2];
  assert.equal(line, '- p on `h`: 2 waived as already ruled, never counted open: `Ping @\u200dteam` (`@\u200dscope/a.js`, low, repeats `Ask @\u200dorg/owners`, settled by `agent:code-reviewer`); `Old record` (`a.js`, low, repeats `R`, settled by a prior finding)');
  assert.doesNotMatch(line, /@[A-Za-z]/u, 'no title, file, or name mentions anyone');
  assert.deepEqual(ruledLines({ passes: {} }), []);
  const many = { passes: { p: { head: 'h', ruled: Array.from({ length: 12 }, (_, i) => ({ title: `t${i}`, file: 'a.js', already_ruled: 'R' })) } } };
  assert.match(ruledLines(many)[2], /^- p on `h`: 12 waived as already ruled, never counted open: .*`t9` \(`a\.js`, repeats `R`, settled by a prior finding\); and 2 more$/u);
  assert.ok(summaryBody({ ...emptyState(7, 'o/r'), ...state }, null, 'fix_required', OPEN).includes(RULED_HEADING), 'the summary comment shows them');
});

test('ruledLines: reviewer text renders as code, never as a link, an image, an autolink, or emphasis', () => {
  const state = { passes: { p: { head: 'h', ruled: [{
    title: 'See [the fix](https://evil.example/x) and *this*', file: '![pixel](https://evil.example/p.png)', line: 1, severity: 'low',
    already_ruled: 'Read https://evil.example/y `now`', from: 'prior', settled_by: '<https://evil.example/z>',
  }] } } };
  const line = ruledLines(state)[2];
  assert.equal(line, "- p on `h`: 1 waived as already ruled, never counted open: `See [the fix](https://evil.example/x) and *this*` (`![pixel](https://evil.example/p.png)`, low, repeats `Read https://evil.example/y 'now'`, settled by `<https://evil.example/z>`)");
  // Outside the code spans, nothing reviewer-supplied is left.
  assert.doesNotMatch(line.replace(/`[^`]*`/gu, ''), /evil|\[|\]|\*|<|>/u);
});

// A repository whose feat branch changes one file, reviewed by codex-local at depth single, with GitHub faked in memory.
function repo(t, firstBody, github = {}, { rule = { depth: 'single' }, review = {}, pull = () => INSIDE, cross = false } = {}) {
  let prBody = firstBody;
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-settled-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  write('.aidrian/config.json', JSON.stringify({ version: 1, github, review: { rules: [{ when: { lines: { over: 0 } }, ...rule }], ...review } }));
  write('src/a.js', '0\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('switch', '-q', '-c', 'feat');
  write('src/a.js', '1\n2\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'change');
  const comments = [];
  // A private repository: the summary comment carries the whole record, text included (publish.mjs postedCopy).
  const forge = {
    visibility: () => 'PRIVATE',
    change: () => ({ number: 7, headRefOid: git('rev-parse', 'HEAD'), baseRefName: 'main', body: prBody, isCrossRepository: cross }),
    pull,
    repo: () => 'o/r',
    conversationComments: () => comments,
    reviews: () => [],
    reviewComments: () => [],
    postComment: (_repo, _n, text) => comments.push({ id: comments.length + 1, body: text, author_association: 'MEMBER' }),
    editComment: (_repo, id, text) => (comments.find((comment) => comment.id === id).body = text),
  };
  const view = forge.change;
  // process-proof: the forge's base commit follows main's tip at every read, as the forge's does once main moves on.
  forge.change = (...args) => ({ ...view(...args), baseRefOid: git('rev-parse', 'main') });
  const project = projectAt(dir);
  const step = (exec, deps = {}) => reviewStep({ pr: '7' }, { project, config: loadConfig(project).config, forge, exec, codex: () => ({ ok: true }), ...deps });
  // A new head on feat: the file changes again.
  const push = (text) => {
    write('src/a.js', text);
    git('add', '-A');
    git('commit', '-q', '-m', text.trim());
  };
  const add = (file, text) => {
    write(file, text);
    git('add', '-A');
    git('commit', '-q', '-m', file);
  };
  return { dir, git, project, comments, step, push, add, head: () => git('rev-parse', 'HEAD'), setBody: (text) => (prBody = text) };
}

test('the review step: codex-local reads the body\'s residuals, its waived repeat stays on the record as ruled, out of open, and shows in the summary comment', async (t) => {
  const r = repo(t, body(['The retry loop has no cap']));
  const script = path.join(r.dir, '..', `${path.basename(r.dir)}-reviewer.mjs`);
  t.after(() => rmSync(script, { force: true }));
  const printed = [
    { file: 'src/a.js', line: 1, title: 'Retry loop unbounded', body: 'b', severity: 'low', already_ruled: 'The retry loop has no cap' },
    { file: 'src/a.js', line: 2, title: 'Retry loop unbounded, worse', body: 'b', severity: 'medium', already_ruled: 'The retry loop has no cap' },
    { file: 'src/a.js', line: 3, title: 'Retry loop unbounded, rated', body: 'b', severity: 'low', likelihood: 'routine', affects: 'users', cost: 'bounded', already_ruled: 'The retry loop has no cap' },
    // A repeat marked security is never ruled, rated or not.
    { file: 'src/a.js', line: 1, title: 'Retry loop logs the token', body: 'b', severity: 'low', security: true, already_ruled: 'The retry loop has no cap' },
  ];
  writeFileSync(script, `process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({findings:${JSON.stringify(printed)},verdicts:[],contracts:[],cross_notes:[]})))`);
  const inputs = [];
  // The real runExec, with codex-local's Codex run swapped for the script.
  const exec = (reviewer, input, opts) => {
    inputs.push(input);
    return runExec({ ...reviewer, builtIn: undefined, command: [process.execPath, script], timeoutSec: 10 }, input, opts);
  };
  const result = await r.step(exec);
  assert.equal(result.status, 'fix_required', 'the medium repeat of a residual stays a new, blocking finding');
  assert.deepEqual(inputs[0].acceptedResiduals, ['The retry loop has no cap']);
  const record = readLocalState(r.project, 7).passes['engine:codex-local'];
  assert.deepEqual([record.findings, record.open], [4, 3], 'the waived repeat counts among the findings, never as open');
  assert.deepEqual(record.list.map((each) => each.title), ['Retry loop unbounded, worse', 'Retry loop unbounded, rated', 'Retry loop logs the token'], 'a repeat the table says to fix on its own rating, or marked security, stays new');
  assert.ok(record.dropped.some((note) => /Retry loop unbounded, rated" names a settled finding, but its own rating does not let it stand/u.test(note)));
  assert.deepEqual(record.ruled.map(bare), [{ title: 'Retry loop unbounded', file: 'src/a.js', line: 1, severity: 'low', already_ruled: 'The retry loop has no cap', from: 'residual' }], 'an unrated security repeat is not ruled');
  assert.ok(record.dropped.some((note) => /Retry loop unbounded, worse" names an accepted residual, which settles only a low finding/u.test(note)));
  const summary = r.comments.at(-1).body;
  assert.ok(summary.includes(RULED_HEADING) && summary.includes('1 waived as already ruled') && summary.includes('`Retry loop unbounded` (`src/a.js`'), 'the summary comment names the waived count and title');
});

test('the review step: a carried ruling outlives a head where codex-local does not repeat it', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 5 });
  const script = path.join(r.dir, '..', `${path.basename(r.dir)}-reviewer.mjs`);
  const answers = `${script}.json`;
  t.after(() => rmSync(script, { force: true }));
  t.after(() => rmSync(answers, { force: true }));
  writeFileSync(script, `import fs from 'node:fs';process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({findings:JSON.parse(fs.readFileSync(${JSON.stringify(answers)},'utf8')),verdicts:[],contracts:[],cross_notes:[]})))`);
  const exec = (reviewer, input, opts) => runExec({ ...reviewer, builtIn: undefined, command: [process.execPath, script], timeoutSec: 10 }, input, opts);
  const repeat = [{ file: 'src/a.js', line: 1, title: 'Same cause, new words', body: 'b', severity: 'low', already_ruled: 'Accepted' }];
  const edit = (change) => {
    const state = readLocalState(r.project, 7);
    change(state);
    writeLocalState(r.project, state);
  };
  // h1: a code-reviewer pass accepted the finding; codex-local repeats it.
  const seeded = emptyState(7, 'o/r');
  seeded.passes['agent:code-reviewer'] = { head: 'h0', reviewer: 'code-reviewer', files: null, findings: 1, open: 0, list: [{ title: 'Accepted', file: 'src/a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }] };
  writeLocalState(r.project, seeded);
  writeFileSync(answers, JSON.stringify(repeat));
  await r.step(exec);
  assert.equal(readLocalState(r.project, 7).passes['engine:codex-local'].ruled.length, 1, 'h1: the repeat is waived');
  // h2: the source leaves the record, and codex-local does not repeat it.
  edit((state) => delete state.passes['agent:code-reviewer']);
  r.push('1\n2\n3\n');
  writeFileSync(answers, '[]');
  await r.step(exec);
  const h2 = readLocalState(r.project, 7).passes['engine:codex-local'];
  assert.ok(!('ruled' in h2), 'h2: nothing repeated');
  assert.deepEqual(h2.carried.map(bare), [{ title: 'Accepted', file: 'src/a.js', line: 1, severity: 'low', already_ruled: 'Accepted', from: 'prior', settled_severity: 'low', settled_by: 'agent:code-reviewer' }], 'h2: the offered ruling stays on the record');
  // h3: codex-local repeats it again, and it is still waived.
  r.push('1\n2\n3\n4\n');
  writeFileSync(answers, JSON.stringify(repeat));
  const result = await r.step(exec);
  const h3 = readLocalState(r.project, 7).passes['engine:codex-local'];
  assert.deepEqual([h3.findings, h3.open], [1, 0], 'h3: the repeat is not re-raised');
  assert.deepEqual(h3.ruled.map((each) => [each.already_ruled, each.settled_by]), [['Accepted', 'agent:code-reviewer']]);
  assert.equal(result.status, 'received');
});

const RAISED = 'The retry loop has no cap';
// A residual line as the pull request body template writes it: `<defect>: <why>; the code comment that marks it`.
const RESIDUAL = `${RAISED}: every caller already times out first; the comment at src/a.js marks it`;
const codexFinding = (over) => ({ file: 'a.js', line: 2, title: RAISED, body: 'b', severity: 'medium', ...over });
const repeatOf = (over) => ({ file: 'a.js', line: 3, title: 'Retry loop unbounded', body: 'b', severity: 'medium', already_ruled: RAISED, ...over });
// The settled list of the next head, with codex-local's record holding `list` and the code-reviewer's holding `others`.
const settledOn = ({ list = [codexFinding()], carried, others = [], residuals = [RESIDUAL] } = {}) => {
  const state = { passes: {
    'engine:codex-local': { head: 'h1', list, ...(carried ? { carried } : {}) },
    'agent:code-reviewer': { head: 'h1', list: others },
  } };
  return settledEntries({ priorFindings: recordSettled(state, state.passes['engine:codex-local'], residuals), acceptedResiduals: residuals });
};

test('namedBy: a residual names a finding only by its exact title, a colon, and a reason, the longest title winning', () => {
  const title = (each) => ({ title: each });
  assert.deepEqual(namedBy(RESIDUAL, [title(RAISED)]), [title(RAISED)], 'the line the body template writes');
  for (const bare of [RAISED, `${RAISED}:`, `${RAISED}:   `]) assert.deepEqual(namedBy(bare, [title(RAISED)]), [], `no reason names nothing: "${bare}"`);
  for (const near of [
    `${RAISED.toLowerCase()}: why`, `**${RAISED}**: why`, `\`${RAISED}\`: why`, `${RAISED}. Why`, `${RAISED} - why`, `${RAISED} really: why`, `Why: ${RAISED}`, `${RAISED}, and another: why`,
  ]) assert.deepEqual(namedBy(near, [title(RAISED)]), [], `a near copy names nothing: ${near}`);
  assert.deepEqual(namedBy('A: b: why', [title('A'), title('A: b')]), [title('A: b')], 'a title that opens another does not name its finding');
  const twoFiles = [{ title: RAISED, file: 'src/a.js' }, { title: RAISED, file: 'src/b.js' }];
  assert.deepEqual(namedBy(`${RAISED}: every caller times out first`, twoFiles), [], 'one title in two files, no path in the line: neither');
  assert.deepEqual(namedBy(`${RAISED}: only \`src/b.js\` retries`, twoFiles), [twoFiles[1]], 'the file whose path the line holds');
  assert.deepEqual(namedBy(`${RAISED}: src/a.js and src/b.js both time out`, twoFiles), twoFiles, 'every file whose path the line holds');
  assert.deepEqual(namedBy(`${RAISED}: see lib/src/a.js and src/b.json and src/a.js.map`, twoFiles), [], 'a path inside a longer path is not that path');
  assert.deepEqual(namedBy(`${RAISED}: every caller times out first`, [twoFiles[0]]), [twoFiles[0]], 'one file raised needs no path');
  assert.deepEqual(namedBy(`${RAISED}; Other title: why`, [title(RAISED), title('Other title')]), [], 'one line opening with two titles names neither: the body takes one line each');
});

test('namedBy: `<title> (<file>): <why>` names the finding in exactly that file, and a near copy of it names nothing (#753)', () => {
  const one = [{ title: RAISED, file: 'src/a.js' }];
  assert.deepEqual(namedBy(`${RAISED} (src/a.js): every caller times out first`, one), one, 'the finding\'s own file in parentheses');
  assert.deepEqual(namedBy(`${RAISED} ( src/a.js ): why`, [{ title: ` ${RAISED} `, file: ' src/a.js ' }]), [], 'the file as trimmed, character for character');
  assert.deepEqual(namedBy(`${RAISED} (src/a.js): why`, [{ title: ` ${RAISED} `, file: ' src/a.js ' }]).length, 1, 'title and file are trimmed as the plain shape trims the title');
  for (const near of [
    `${RAISED} (src/b.js): why`, `${RAISED} (lib/src/a.js): why`, `${RAISED} (a.js): why`, `${RAISED} (\`src/a.js\`): why`, `\`${RAISED}\` (src/a.js): why`,
    `${RAISED.toLowerCase()} (src/a.js): why`, `${RAISED} [src/a.js]: why`, `${RAISED}(src/a.js): why`, `${RAISED} (src/a.js) - why`, `${RAISED} (R1-3): why`, `R1-3: why`,
  ]) assert.deepEqual(namedBy(near, one), [], `a near copy names nothing: ${near}`);
  for (const bare of [`${RAISED} (src/a.js)`, `${RAISED} (src/a.js):`, `${RAISED} (src/a.js):   `]) assert.deepEqual(namedBy(bare, one), [], `no reason names nothing: "${bare}"`);
  assert.deepEqual(namedBy(`${RAISED} (src/a.js): why`, [{ title: RAISED }]), [], 'a finding with no file has no file form');
  const twoFiles = [{ title: RAISED, file: 'src/a.js' }, { title: RAISED, file: 'src/b.js' }];
  assert.deepEqual(namedBy(`${RAISED} (src/b.js): every caller times out first`, twoFiles), [twoFiles[1]], 'one title in two files: only the file in parentheses');
  assert.deepEqual(namedBy(`${RAISED} (src/a.js): src/b.js retries too`, twoFiles), [twoFiles[0]], 'a path in the reason does not widen the file form');
  const nested = [{ title: RAISED, file: 'a' }, { title: RAISED, file: 'a): b' }];
  assert.deepEqual(namedBy(`${RAISED} (a): b): why`, nested), [nested[0]], 'a file holding `):` has no file form: the line opens `a`\'s form alone');
  assert.deepEqual(namedBy(`${RAISED} (a): b): why`, [nested[1]]), [], 'raised only in a file holding `):`, the file form names nothing');
  assert.deepEqual(namedBy(`${RAISED}: why`, [nested[1]]), [nested[1]], 'and the plain form still names it');
  assert.deepEqual(namedBy(`${RAISED} (src/a.js): why`, [...twoFiles, { title: `${RAISED} (src/a.js)`, file: 'src/c.js' }]), [{ title: `${RAISED} (src/a.js)`, file: 'src/c.js' }], 'the longest title still wins');
});

test('a `<title> (<file>): <why>` line anchors a medium finding in that file, and nothing for another file (#753)', () => {
  const line = `${RAISED} (a.js): every caller already times out first`;
  const settled = settledOn({ residuals: [line] });
  assert.deepEqual(settled, [
    { title: RAISED, file: 'a.js', severity: 'medium', residual: line },
    { title: line, file: 'a.js', severity: 'medium', residual: line, raised: RAISED },
  ]);
  assert.deepEqual(splitRuled([repeatOf()], settled).findings, [], 'the medium repeat in that file is waived');
  assert.deepEqual(settledOn({ residuals: [`${RAISED} (b.js): why`] }), [{ title: `${RAISED} (b.js): why` }], 'another file in parentheses anchors nothing');
  assert.deepEqual(settledOn({ residuals: [`\`${RAISED}\` (a.js): why`] }), [{ title: `\`${RAISED}\` (a.js): why` }], 'backticks anchor nothing');
});

test('residualTexts: a residual whose why runs onto continuation lines still names the finding by its opening words', () => {
  const [text] = residualTexts(`## Accepted residuals\n\n- ${RAISED}: every caller\n  already times out first\n\n## Tests\n`);
  assert.equal(text, `${RAISED}: every caller already times out first`);
  const settled = settledOn({ residuals: [text] });
  assert.deepEqual(splitRuled([repeatOf()], settled).findings, []);
});

test('an anchored residual settles a repeat up to the raised finding\'s severity, by the title or by the residual\'s text', () => {
  const settled = settledOn();
  assert.deepEqual(settled, [
    { title: RAISED, file: 'a.js', severity: 'medium', residual: RESIDUAL },
    { title: RESIDUAL, file: 'a.js', severity: 'medium', residual: RESIDUAL, raised: RAISED },
  ], 'codex-local\'s own state-less entry is the anchor, under both names');
  const ruled = { title: 'Retry loop unbounded', file: 'a.js', line: 3, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL };
  assert.deepEqual(splitRuled([repeatOf()], settled), { findings: [], ruled: [ruled], notes: [] });
  assert.deepEqual(splitRuled([repeatOf({ already_ruled: RESIDUAL })], settled), { findings: [], ruled: [ruled], notes: [] }, 'either name records the raised title');
  assert.deepEqual(settledOn({ residuals: [RAISED] }), [{ title: RAISED }], 'a title with no reason anchors nothing, and stays at low');
});

test('a residual naming no raised finding waives nothing above low', () => {
  const unnamed = 'A defect only the body mentions: why';
  for (const [label, record] of [
    ['nothing raised', { list: [] }],
    ['another finding raised', { list: [codexFinding({ title: 'Something else' })] }],
    ['no file', { list: [{ title: 'A defect only the body mentions', severity: 'medium' }] }],
  ]) {
    const settled = settledOn({ ...record, residuals: [unnamed] });
    assert.deepEqual(settled, [{ title: unnamed }], `${label}: the bare residual`);
    const medium = splitRuled([repeatOf({ already_ruled: unnamed })], settled);
    assert.deepEqual(medium.ruled, [], `${label}: a medium repeat stays new`);
    assert.match(medium.notes[0], /names an accepted residual, which settles only a low finding/u);
    assert.equal(splitRuled([repeatOf({ already_ruled: 'A defect only the body mentions' })], settled).ruled.length, 0, `${label}: its bare title names nothing`);
    assert.equal(splitRuled([repeatOf({ already_ruled: unnamed, severity: 'low' })], settled).ruled.length, 1, `${label}: a low repeat is still waived`);
  }
});

test('a low ruling on an unanchored residual never becomes an anchor on a later head', () => {
  const unnamed = 'A defect only the body mentions: why';
  const low = { title: 'A defect only the body mentions', file: 'a.js', line: 1, severity: 'low', already_ruled: unnamed, from: 'residual' };
  const state = { passes: { 'engine:codex-local': { head: 'h2', list: [], ruled: [low], carried: [{ ...low, settled_severity: 'low' }] } } };
  const settled = settledEntries({ priorFindings: recordSettled(state, state.passes['engine:codex-local'], [unnamed]), acceptedResiduals: [unnamed] });
  assert.deepEqual(settled, [{ title: unnamed }], 'only a kept anchor with its `residual` counts as raised');
});

test('an anchored residual never settles a repeat in another file, one more severe than the raised finding, or one above medium', () => {
  const settled = settledOn();
  for (const [label, repeat, note] of [
    ['another file, by title', repeatOf({ file: 'b.js' }), /in another file/u],
    ['another file, by title, low', repeatOf({ file: 'b.js', severity: 'low' }), /in another file/u],
    ['another file, by the residual\'s text, low', repeatOf({ file: 'b.js', severity: 'low', already_ruled: RESIDUAL }), /in another file/u],
    ['more severe', repeatOf({ severity: 'high' }), /less severe than it/u],
  ]) {
    const split = splitRuled([repeat], settled);
    assert.deepEqual(split.ruled, [], `${label}: nothing is waived`);
    assert.match(split.notes[0], note, label);
  }
  const low = settledOn({ list: [codexFinding({ severity: 'low' })] });
  assert.deepEqual(splitRuled([repeatOf()], low).ruled, [], 'a medium repeat of a raised low finding is new');
  assert.equal(splitRuled([repeatOf({ severity: 'low' })], low).ruled.length, 1);
  for (const severity of ['high', 'critical']) {
    const kept = [{ title: RAISED, file: 'a.js', line: 2, severity, already_ruled: RAISED, from: 'residual', settled_severity: severity, residual: RESIDUAL }];
    for (const [phase, record] of [['listed', { list: [codexFinding({ severity })] }], ['kept', { list: [], carried: kept }]]) {
      const raisedHigh = settledOn(record);
      assert.deepEqual(raisedHigh, [{ title: RESIDUAL }], `${severity}, ${phase}: it anchors nothing, and the line is a bare residual`);
      for (const repeat of [repeatOf({ severity }), repeatOf(), repeatOf({ already_ruled: RESIDUAL })]) {
        assert.deepEqual(splitRuled([repeat], raisedHigh).ruled, [], `${severity}, ${phase}: a ${repeat.severity} repeat is weighed again`);
      }
      assert.equal(splitRuled([repeatOf({ severity: 'low', already_ruled: RESIDUAL })], raisedHigh).ruled.length, 1, `${severity}, ${phase}: the bare residual still waives a low repeat`);
    }
  }
});

test('a fix or a blocking listing ends the anchor, on the raised list and on the kept one; the state-less entry never does', () => {
  const kept = [{ title: RAISED, file: 'a.js', line: 2, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL }];
  for (const [label, other] of [
    ['fixed', { title: RAISED, file: 'a.js', state: 'fixed' }],
    ['open and blocking', { title: RAISED, file: 'a.js', severity: 'medium', state: 'open', disposition: 'accepted_residual' }],
    ['open with no disposition', { title: RAISED, file: 'a.js', severity: 'medium', state: 'open' }],
    ['accepted but fix_now', { title: RAISED, file: 'a.js', severity: 'critical', state: 'accepted', disposition: 'fix_now' }],
  ]) {
    for (const [phase, record] of [['raised', { list: [codexFinding()] }], ['kept', { list: [], carried: kept }]]) {
      const settled = settledOn({ ...record, others: [other] });
      assert.deepEqual(settled, [{ title: RESIDUAL }], `${label}, ${phase}: only the bare residual is left`);
      const split = splitRuled([repeatOf()], settled);
      assert.deepEqual(split.findings.map((each) => each.title), ['Retry loop unbounded'], `${label}, ${phase}: the repeat is new`);
      assert.deepEqual(split.ruled, []);
    }
  }
  const onA = `${RAISED}: every caller of a.js already times out first`;
  const elsewhere = settledOn({ others: [{ title: RAISED, file: 'b.js', state: 'fixed' }], residuals: [onA] });
  assert.equal(splitRuled([repeatOf()], elsewhere).ruled.length, 1, 'the same title in another file leaves a line that names its file standing');
  const asIs = settledOn({ list: [], carried: kept, others: [{ title: RAISED, file: 'a.js', severity: 'low', state: 'open', disposition: 'acceptable_as_is' }] });
  assert.deepEqual(asIs.map((each) => each.severity), ['low', 'low'], 'a listing that does not block governs at its own severity, over the kept anchor');
  assert.equal(splitRuled([repeatOf()], settledOn({ list: [], carried: kept })).ruled.length, 1, 'with no listing, the kept anchor holds');
});

test('the summary names the residual that settled a waiver, and the prompt states the rule with its texts only in the JSON input', () => {
  const state = { passes: { 'engine:codex-local': { head: 'abcdef1234', ruled: [
    { title: 'Retry loop unbounded', file: 'a.js', line: 3, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL },
    { title: 'Bare', file: 'a.js', line: 4, severity: 'low', already_ruled: 'Bare text', from: 'residual' },
  ] } } };
  const line = ruledLines(state)[2];
  assert.ok(line.includes(`repeats \`${RAISED}\`, settled by the accepted residual \`${RESIDUAL.slice(0, 80)}\``), line);
  assert.ok(line.includes('repeats `Bare text`, settled by an accepted residual'), 'a residual naming nothing keeps its line');
  const mention = ruledLines({ passes: { p: { head: 'h', ruled: [{ title: 't', file: 'a.js', already_ruled: 'x', from: 'residual', residual: 'See [it](https://evil.example) @team' }] } } })[2];
  assert.ok(mention.includes('`See [it](https://evil.example) @‍team`'), 'the residual renders as code, mentioning nobody');

  const input = { base: 'b1', head: 'h1', flows: [], files: ['a.js'], priorFindings: recordSettled({ passes: { p: { list: [codexFinding()] } } }, null, [RESIDUAL]), acceptedResiduals: [RESIDUAL] };
  const [brief, json] = reviewPrompt(input).split('Input (JSON):');
  assert.match(brief, /A `priorFindings` entry with a `residual` field is a finding a reviewer raised on this pull request, named by that residual: the prior finding's rule applies to it and to that residual's text, in the entry's `file` only, and that residual settles nothing else\./u);
  assert.match(brief, /Any other residual names no raised finding, and keeps the residual's rule\./u);
  assert.ok(!brief.includes(RAISED) && !brief.includes(RESIDUAL), 'no finding or residual text in the instructions');
  assert.ok(json.includes(RESIDUAL) && json.includes(RAISED));
  assert.equal(settledBrief(settledEntries(input)), brief.split('\n').find((each) => each.startsWith('Settled findings:')));
});

test('passInput: an exec pass reads the anchored entry only while the body names the raised finding; an agent pass never does', () => {
  const state = { ...emptyState(7, 'o/r'), passes: { 'engine:codex-local': { head: 'h1', files: null, list: [codexFinding()] } } };
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  const pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null };
  const stage = { name: 'independent', passes: [pass] };
  const anchoredOf = (input) => input.priorFindings.filter((each) => each.residual);
  assert.deepEqual(anchoredOf(passInput(context({ state, map, info: { body: body([RESIDUAL]) } }), pass, stage)).map((each) => [each.title, each.file, each.severity, each.residual]), [[RAISED, 'a.js', 'medium', RESIDUAL]]);
  assert.deepEqual(anchoredOf(passInput(context({ state, map, info: { body: body(['Another residual: why']) } }), pass, stage)), []);
  assert.deepEqual(anchoredOf(passInput(context({ state, map, info: { body: body([RESIDUAL]) } }), { id: 'agent:code-reviewer', reviewer: 'code-reviewer', kind: 'agent', files: null }, { name: 'local', passes: [] })), []);
});

// A review step of `r` with codex-local swapped for a script that prints the findings `run` is given, its inputs kept:
// what every pass answers, or a function of a pass's input that gives its answer.
function scripted(t, r, deps = {}) {
  const script = path.join(r.dir, '..', `${path.basename(r.dir)}-reviewer.mjs`);
  t.after(() => rmSync(script, { force: true }));
  writeFileSync(script, "process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({findings:JSON.parse(process.argv[2]),verdicts:[],contracts:[],cross_notes:[]})))");
  const inputs = [];
  let answer = [];
  const exec = (reviewer, input, opts) => {
    inputs.push(input);
    const findings = typeof answer === 'function' ? answer(input) : answer;
    return runExec({ ...reviewer, builtIn: undefined, command: [process.execPath, script, JSON.stringify(findings)], timeoutSec: 10 }, input, opts);
  };
  const run = async (findings, text) => {
    if (text) r.push(text);
    answer = findings;
    const result = await r.step(exec, deps);
    return { result, record: readLocalState(r.project, 7).passes['engine:codex-local'] };
  };
  return { run, inputs };
}

const FILE_REPEAT = { file: 'src/a.js', line: 1, title: 'Retry loop unbounded', body: 'b', severity: 'medium', already_ruled: RAISED };
const FILE_RAISED = { file: 'src/a.js', line: 2, title: RAISED, body: 'b', severity: 'medium', already_ruled: '' };

test('the review step: a medium codex-local finding the body lists as an accepted residual stays waived on heads 2, 3, and 4, across one with no repeat', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run, inputs } = scripted(t, r);
  const h1 = await run([FILE_RAISED]);
  assert.equal(h1.result.status, 'fix_required', 'head 1: the finding blocks');
  assert.deepEqual(h1.record.list.map((each) => [each.title, each.state]), [[RAISED, undefined]], 'head 1: it sits on the record with no state');
  assert.ok(!('carried' in h1.record), 'head 1: no residual yet, so no anchor');

  r.setBody(body([RESIDUAL]));
  const h2 = await run([FILE_REPEAT], '1\n2\n3\n');
  assert.equal(h2.result.status, 'received', 'head 2: the repeat does not block');
  assert.deepEqual([h2.record.findings, h2.record.open, h2.record.list], [1, 0, []], 'head 2: the repeat is not open, and leaves the list');
  assert.deepEqual(h2.record.ruled.map(bare), [{ title: 'Retry loop unbounded', file: 'src/a.js', line: 1, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL }]);
  const summary = r.comments.at(-1).body;
  assert.ok(summary.includes(`settled by the accepted residual \`${RESIDUAL.slice(0, 80)}\``), 'head 2: the summary comment names the residual');

  const h3 = await run([], '1\n2\n3\n4\n');
  assert.ok(!('ruled' in h3.record), 'head 3: Codex does not repeat it');
  assert.deepEqual(h3.record.carried.map((each) => [each.already_ruled, each.from, each.settled_severity, each.residual]), [[RAISED, 'residual', 'medium', RESIDUAL]], 'head 3: the anchor stays on the record');
  assert.equal(h3.result.status, 'received');

  const h4 = await run([{ ...FILE_REPEAT, already_ruled: RESIDUAL }], '1\n2\n3\n4\n5\n');
  assert.equal(h4.result.status, 'received', 'head 4: the repeat is still waived, named by the residual\'s text this time');
  assert.deepEqual([h4.record.open, h4.record.ruled.map((each) => [each.already_ruled, each.residual])], [0, [[RAISED, RESIDUAL]]]);
  assert.ok(inputs.at(-1).priorFindings.some((each) => each.title === RAISED && each.residual === RESIDUAL), 'head 4: the input still offers it, with nothing on any list');
});

test('the review step: removing the residual from the body ends the waiver on the next head', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r);
  await run([FILE_RAISED]);
  r.setBody(body([RESIDUAL]));
  assert.equal((await run([FILE_REPEAT], '1\n2\n3\n')).record.open, 0, 'waived while the body lists it');
  r.setBody(body([]));
  const h3 = await run([FILE_REPEAT], '1\n2\n3\n4\n');
  assert.equal(h3.result.status, 'fix_required', 'the repeat blocks again');
  assert.deepEqual([h3.record.open, h3.record.list.map((each) => each.title)], [1, ['Retry loop unbounded']], 'it comes back as new');
  assert.deepEqual(h3.record.carried.map((each) => [each.already_ruled, each.ended]), [[RAISED, true]], 'the anchor ends, and only the hold stays');
  assert.match(h3.record.dropped.join('\n'), /names no settled finding/u);
});

// Round 1's medium finding, then on round 2 the body's line on it and a waived repeat: the record holds a waiver above low.
async function waivedAboveLow(t, { line = RESIDUAL, github = { maxReviewRounds: 7 }, deps = {}, options = {} } = {}) {
  const r = repo(t, body([]), github, options);
  const { run, inputs } = scripted(t, r, deps);
  await run([FILE_RAISED]);
  r.setBody(body([line]));
  const waived = await run([FILE_REPEAT], '1\n2\n3\n');
  assert.equal(waived.result.status, 'received', 'the repeat is waived');
  const hold = () => reviewProblem(readLocalState(r.project, 7), r.head());
  assert.match(hold() ?? '', /waived a finding above low severity/u, 'the waiver holds the merge');
  return { r, run, inputs, hold };
}
const COMMENT_PUSH = '1\n2\n3\n// a comment\n';
const endedOn = (record) => (record.carried ?? []).filter((each) => each.ended).map((each) => [each.already_ruled, each.settled_severity, each.residual]);
const contextCopies = (input) => input.priorFindings.filter((each) => each.title === RAISED && each.state === undefined);

test('the auto-merge hold stays after a waiver above low ends without a fix', async (t) => {
  for (const maxReviewRounds of [7, 2]) {
    const { r, run, inputs, hold } = await waivedAboveLow(t, { github: { maxReviewRounds } });
    const rounds = readLocalState(r.project, 7).rounds.length;
    r.setBody(body([]));
    const h3 = await run([], COMMENT_PUSH);
    assert.equal(h3.result.status, 'received');
    assert.equal(readLocalState(r.project, 7).rounds.length, rounds, 'the push opens no round');
    assert.match(hold() ?? '', /waived a finding above low severity and no listing holds it fixed, so the merge waits for the Human/u);
    assert.deepEqual(endedOn(h3.record), [[RAISED, 'medium', RESIDUAL]]);
    assert.deepEqual(contextCopies(inputs.at(-1)).map(({ title, file, severity, ...rest }) => [title, file, severity, Object.keys(rest).filter((key) => key !== 'line')]), [[RAISED, 'src/a.js', 'medium', []]], 'the input names the finding, with nothing that settles');
    assert.deepEqual(settledEntries(inputs.at(-1)), [], 'it settles nothing');
    assert.deepEqual(offeredCarried(inputs.at(-1)), [], 'and it is offered as nothing');

    const h4 = await run([], '1\n2\n3\n// a comment\n// another\n');
    assert.equal(h4.result.status, 'received');
    assert.match(hold() ?? '', /no listing holds it fixed/u, 'it stays on the next head');
    assert.deepEqual(endedOn(h4.record), [[RAISED, 'medium', RESIDUAL]], 'as one entry');
    assert.equal(contextCopies(inputs.at(-1)).length, 1, 'and the next input names it again');
    assert.doesNotMatch(ruledLines(readLocalState(r.project, 7)).join('\n'), /standing on an accepted residual/u, 'the summary does not call it standing');
  }
});

test('the auto-merge hold ends when a listing holds that finding`s id as fixed, and a listing of its title and file under another id ends nothing', async (t) => {
  for (const [pass, reviewer] of [['agent:code-reviewer', 'code-reviewer'], ['engine:codex-local', 'codex-local']]) {
    const { r, run, inputs, hold } = await waivedAboveLow(t);
    r.setBody(body([]));
    await run([], COMMENT_PUSH);
    assert.ok(hold());
    const attest = (file) => recordPass(r.project, { pr: 7, repo: 'o/r', pass, head: r.head(), reviewer, findingsText: JSON.stringify([{ title: RAISED, file, state: 'fixed', severity: 'medium', likelihood: 'plausible', affects: 'internal', cost: 'bounded' }]) });
    attest('src/b.js');
    assert.ok(hold(), 'a listing of another file ends nothing');
    attest('src/a.js');
    // Every hold keys on the id a ruling names: a listing of the same title and file under another id is another finding.
    assert.ok(hold(), `a listing under ${pass} of that title and file, with another id, ends nothing`);
    const state = readLocalState(r.project, 7);
    const named = heldWaiverOf(state).ruled_id;
    assert.match(named, /^R\d+-\d+$/u, 'the waiver names its finding by id');
    state.passes[pass].list = state.passes[pass].list.map((finding) => ({ ...finding, id: named }));
    writeLocalState(r.project, state);
    assert.equal(hold(), null, `the hold ends once a listing under ${pass} holds that id as fixed`);
    const h4 = await run([], '1\n2\n3\n// a comment\n// another\n');
    assert.equal(h4.result.status, 'received');
    assert.deepEqual([endedOn(h4.record), contextCopies(inputs.at(-1))], [[], []], 'the entry leaves the record and the input');
    assert.equal(hold(), null, 'and the hold stays ended');
  }
});

test('a hold and a waiver that name an old id still apply through its alias once the finding takes a fresh id', async (t) => {
  const { r, run, hold } = await waivedAboveLow(t);
  r.setBody(body([]));
  await run([], COMMENT_PUSH);
  const state = readLocalState(r.project, 7);
  const named = heldWaiverOf(state).ruled_id;
  assert.match(named, /^R\d+-\d+$/u);
  const fresh = freshId(state, named);
  assert.ok(fresh && fresh !== named, 'the finding the waiver names took a fresh id');
  writeLocalState(r.project, state);
  assert.ok(hold(), 'the waiver that names the old id still holds auto-merge');
  assert.equal(heldWaiverOf(readLocalState(r.project, 7))?.ruled_id, named);
  // A listing that holds the finding, now under its fresh id, as fixed ends the hold: the old id is its alias.
  const after = readLocalState(r.project, 7);
  const pass = Object.keys(after.passes).find((id) => (after.passes[id].list ?? []).some((finding) => finding.id === fresh))
    ?? Object.keys(after.passes).find((id) => Array.isArray(after.passes[id].list));
  after.passes[pass].list = [...(after.passes[pass].list ?? []).filter((finding) => finding.id !== fresh), { id: fresh, aliases: [named], title: 'x', state: 'fixed', severity: 'medium', disposition: 'fix_now' }];
  writeLocalState(r.project, after);
  assert.equal(hold(), null, 'the hold ends once a listing holds the finding as fixed under its fresh id');
});

test('the auto-merge hold stays after a waiver above low ends without a fix: the residual limit', async (t) => {
  const { r, run, hold } = await waivedAboveLow(t);
  r.setBody(body([...Array.from({ length: MAX_RESIDUALS }, (_, i) => `Unrelated ${i}: why`), RESIDUAL]));
  const h3 = await run([], COMMENT_PUSH);
  assert.equal(h3.result.status, 'received');
  assert.deepEqual(endedOn(h3.record), [[RAISED, 'medium', RESIDUAL]]);
  assert.match(hold() ?? '', /no listing holds it fixed/u);
});

test('the auto-merge hold stays after a waiver above low ends without a fix: a lower listing', async (t) => {
  const { run, inputs, hold } = await waivedAboveLow(t, { deps: { dispositionTable: SECOND_ROUND_TABLE } });
  const h3 = await run([{ ...FILE_RAISED, severity: 'low' }], '1\n2\n3\n4\n');
  assert.equal(h3.result.status, 'received');
  assert.ok(hold());
  const h4 = await run([], '1\n2\n3\n4\n5\n');
  assert.equal(h4.result.status, 'received');
  assert.deepEqual(endedOn(h4.record), [[RAISED, 'medium', RESIDUAL]], 'the lower anchor does not replace it');
  assert.ok(h4.record.carried.some((each) => !each.ended && each.settled_severity === 'low'), 'the line now anchors at low');
  assert.match(hold() ?? '', /no listing holds it fixed/u);
  assert.ok(contextCopies(inputs.at(-1)).some((each) => each.severity === 'medium'), 'the input names it at the severity it was waived at');
  const h5 = await run([FILE_REPEAT], '1\n2\n3\n4\n5\n6\n');
  assert.deepEqual([h5.result.status, h5.record.open, h5.record.ruled], ['fix_required', 1, undefined], 'and it waives no medium repeat');
});

test('the auto-merge hold stays after a waiver above low ends without a fix: a second file', async (t) => {
  const { r, run, hold } = await waivedAboveLow(t, { line: `${RAISED}: every caller already times out first`, deps: { dispositionTable: SECOND_ROUND_TABLE } });
  // A finding's file is recorded only as a path git tracks at the head (findings.mjs recordFindings).
  r.add('src/b.js', '1\n2\n');
  await run([{ ...FILE_RAISED, file: 'src/b.js', severity: 'low' }], '1\n2\n3\n4\n');
  const h4 = await run([], '1\n2\n3\n4\n5\n');
  assert.equal(h4.result.status, 'received');
  assert.deepEqual(endedOn(h4.record).map(([title, cap]) => [title, cap]), [[RAISED, 'medium']]);
  assert.match(hold() ?? '', /no listing holds it fixed/u);
});

for (const [label, answer] of [
  ['an unread standing', () => { throw new Error('forge down'); }],
  ['an outside standing', () => ({ author_association: 'NONE', base: { repo: { fork: false } } })],
]) {
  test(`the auto-merge hold stays after a waiver above low ends without a fix: ${label}`, async (t) => {
    let standing = () => INSIDE;
    const { run, inputs, hold } = await waivedAboveLow(t, { options: { pull: () => standing() } });
    standing = answer;
    const h3 = await run([], COMMENT_PUSH);
    assert.equal(h3.result.status, 'received');
    assert.deepEqual(endedOn(h3.record), [[RAISED, 'medium', RESIDUAL]]);
    assert.match(hold() ?? '', /no listing holds it fixed/u);
    assert.deepEqual(inputs.at(-1).acceptedResiduals, [], 'no residual reaches the pass');

    const repeat = await run([FILE_REPEAT], '1\n2\n3\n// a comment\n// another\n');
    assert.deepEqual([repeat.result.status, repeat.record.open, repeat.record.ruled], ['fix_required', 1, undefined], 'the ended entry settles nothing');
    assert.deepEqual(settledEntries(inputs.at(-1)), [], 'and anchors nothing');
    assert.deepEqual(endedOn(repeat.record), [[RAISED, 'medium', RESIDUAL]]);

    standing = () => INSIDE;
    const back = await run([FILE_REPEAT], '1\n2\n3\n4\n');
    assert.equal(back.result.status, 'received', 'the line stands again once the author reads as inside');
    assert.deepEqual(endedOn(back.record), [], 'so the offered anchor holds it');
    assert.match(hold() ?? '', /waived a finding above low severity, so the merge waits for the Human/u);
  });
}

test('the auto-merge hold stays after a waiver above low ends without a fix: the settled limit', async (t) => {
  const { run, inputs, hold } = await waivedAboveLow(t, { deps: { dispositionTable: SECOND_ROUND_TABLE } });
  const many = Array.from({ length: MAX_SETTLED }, (_, i) => ({ file: 'src/a.js', line: 2, title: `nit ${i}`, body: 'b', severity: 'low', already_ruled: '' }));
  assert.equal((await run(many, '1\n2\n3\n4\n')).result.status, 'received');
  const h4 = await run([], '1\n2\n3\n4\n5\n');
  assert.equal(h4.result.status, 'received');
  assert.ok(settledEntries(inputs.at(-1)).some((each) => each.residual === RESIDUAL), 'the anchor is still offered');
  assert.ok(hold());
});

test('an ended waiver settles nothing, anchors nothing, and shadows no round entry', () => {
  const ended = { title: 'Retry loop unbounded', file: 'a.js', line: 1, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL, ended: true };
  const noted = { title: RAISED, file: 'a.js', line: 2, severity: 'medium' };
  const input = (rounds, residuals) => {
    const state = { rounds, passes: { 'engine:codex-local': { head: 'h3', list: [], carried: [ended] } } };
    return { priorFindings: recordSettled(state, state.passes['engine:codex-local'], residuals), acceptedResiduals: residuals };
  };
  const copy = { title: RAISED, file: 'a.js', line: 1, severity: 'medium' };
  assert.deepEqual(input([], []).priorFindings, [copy], 'with no line, a context copy alone');
  assert.deepEqual(settledEntries(input([], [])), []);
  assert.deepEqual(offeredCarried(input([], [])), []);
  assert.deepEqual(input([], [RESIDUAL]).priorFindings, [copy], 'with the line back and nothing raised, it anchors nothing');
  assert.deepEqual(settledEntries(input([], [RESIDUAL])), [{ title: RESIDUAL }], 'so the line stays capped at low');
  assert.deepEqual(settledEntries(input([{ head: 'h1', findings: [{ ...noted, severity: 'high' }] }], [RESIDUAL])), [{ title: RESIDUAL }], 'a more severe round entry governs: it shadows nothing');
  const onRound = input([{ head: 'h1', findings: [noted] }], [RESIDUAL]);
  assert.deepEqual(settledEntries(onRound).map((each) => [each.title, each.severity]), [[RAISED, 'medium'], [RESIDUAL, 'medium']], 'a round entry anchors as it would with no ended entry');
  assert.deepEqual(contextCopies(onRound), [], 'and the anchor stands for the copy');
  const lower = input([{ head: 'h1', findings: [{ ...noted, severity: 'low' }] }], [RESIDUAL]);
  assert.deepEqual([...new Set(settledEntries(lower).map((each) => each.severity))], ['low'], 'a lower round entry stays lower');
  assert.deepEqual(contextCopies(lower), [copy], 'and the copy stays');
  const fromPrior = { passes: { p: { head: 'h3', carried: [{ ...ended, from: 'prior' }] } } };
  assert.deepEqual(recordSettled(fromPrior, null).filter((each) => each.state), [], 'whatever its `from` says');
  assert.doesNotMatch(ruledLines({ passes: { p: { head: 'h3', carried: [ended] } } }).join('\n'), /standing/u, 'and no summary line calls it standing');
});

test('the summary comment names a waiver that ended without a fix', async (t) => {
  const anchor = { title: RAISED, file: 'a.js', line: 2, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL };
  const ended = { ...anchor, title: 'Retry loop unbounded', severity: 'low', ended: true };
  const named = `\`${RAISED}\` (\`a.js\`, medium, once waived by the accepted residual \`${RESIDUAL.slice(0, 80)}\`)`;
  assert.deepEqual(ruledLines({ passes: { p: { head: 'abcdef1234', carried: [ended] } } }), ['', RULED_HEADING, `- p on \`abcdef1\`: 1 ended without a fix: ${named}`], 'by the raised title, at the severity it was waived at');
  const both = ruledLines({ passes: { p: { head: 'abcdef1234', carried: [{ ...anchor, title: 'Other', already_ruled: 'Other' }, ended] } } });
  assert.deepEqual(both.slice(2).map((line) => line.includes('standing') ? 'standing' : line.includes('ended without a fix') ? 'ended' : 'other'), ['standing', 'ended'], 'a line apart from the standing one');
  assert.deepEqual(ruledLines({ passes: { p: { head: 'h', carried: [{ title: 'Prior', file: 'a.js', from: 'prior', ended: true }] } } }), [], 'an entry with no residual is no waiver');

  const listing = (title, file, state = 'fixed') => ({ head: 'h', list: [{ title, file, state }] });
  const withListing = (other) => ruledLines({ passes: { p: { head: 'abcdef1234', carried: [ended] }, a: other } });
  assert.deepEqual(withListing(listing(RAISED, 'a.js')), [], 'a listing of its title and file as fixed: it did not end without a fix');
  for (const other of [listing('Retry loop unbounded', 'a.js'), listing(RAISED, 'b.js'), listing(RAISED, 'a.js', 'open')]) assert.match(withListing(other).join('\n'), /1 ended without a fix/u, 'no other listing');

  const hostile = ruledLines({ passes: { p: { head: 'h', carried: [{ ...ended, already_ruled: '[x](https://evil.example) @team', file: '<!-- a.js', residual: '![y](https://evil.example)' }] } } })[2];
  assert.ok(hostile.includes('`[x](https://evil.example) @\u200dteam`') && hostile.includes('`![y](https://evil.example)`') && !hostile.includes('<!--'), 'reviewer text stays code, mentions nobody, and opens no comment');

  const { r, run } = await waivedAboveLow(t);
  assert.doesNotMatch(r.comments.at(-1).body, /ended without a fix/u, 'a standing waiver is not named so');
  r.setBody(body([]));
  await run([], COMMENT_PUSH);
  assert.match(r.comments.at(-1).body, new RegExp(`1 ended without a fix: \`${RAISED}\` \\(\`src/a\\.js\`, medium, once waived by`, 'u'), 'the review step posts it');
});

test('a pass record keeps its waivers when a result is attested over it', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run, inputs } = scripted(t, r);
  const hold = () => reviewProblem(readLocalState(r.project, 7), r.head());
  await run([FILE_RAISED]);
  r.setBody(body([RESIDUAL]));
  const h2 = await run([FILE_REPEAT, { file: 'src/b.js', line: 1, title: 'A different defect', body: 'b', severity: 'medium', already_ruled: '' }], '1\n2\n3\n');
  assert.equal(h2.result.status, 'fix_required', 'the other finding blocks');
  const attest = (fields) => recordPass(r.project, { pr: 7, repo: 'o/r', pass: 'engine:codex-local', head: r.head(), reviewer: 'codex-local', ...fields });

  const attested = attest({ findings: 1, fixed: 0, accepted: 1 });
  assert.deepEqual([attested.findings, attested.open], [1, 0], 'the counts are the result\'s own, and the waivers change neither');
  assert.deepEqual([attested.ruled, attested.carried], [h2.record.ruled, h2.record.carried], 'the waivers stay');
  const asked = inputs.length;
  const h3 = await run([]);
  assert.equal(h3.result.status, 'received');
  assert.equal(inputs.length, asked, 'the reviewer does not run again on that head');
  assert.match(hold() ?? '', /waived a finding above low severity, so the merge waits for the Human/u);

  r.setBody(body([]));
  attest({ findingsText: JSON.stringify([{ title: RAISED, file: 'src/a.js', state: 'fixed', severity: 'medium', likelihood: 'plausible', affects: 'internal', cost: 'bounded' }]) });
  assert.match(hold() ?? '', /so the merge waits for the Human/u, 'a standing waiver holds until the pass runs again');
  const h4 = await run([], '1\n2\n3\n// a comment\n');
  assert.equal(h4.result.status, 'received');
  assert.deepEqual(endedOn(h4.record), [], 'and a fixed listing leaves nothing to hold');
  assert.equal(hold(), null);
});

// A finding the table accepts above low, as the engine returns it, and what a test reads and attests on the record of r.
const TABLED = { file: 'src/a.js', line: 2, title: 'Cache key collides', body: 'b', severity: 'medium', likelihood: 'contrived', affects: 'users', cost: 'bounded' };
const PASS = 'engine:codex-local';
const heldIn = (state) => stepAcceptedHeld(state).map((each) => each.ruled_id ?? each.id);
const holder = (r) => ({
  held: () => heldIn(readLocalState(r.project, 7)),
  gate: () => reviewProblem(readLocalState(r.project, 7), r.head()),
  attest: (list, { pass = PASS, head = r.head() } = {}) => recordPass(r.project, { pr: 7, repo: 'o/r', pass, head, reviewer: 'codex-local', ...(Array.isArray(list) ? { findingsText: JSON.stringify(list) } : list) }),
});

test('with no attest over the pass, a silent review of the fix ends the hold of a finding the table accepted', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run } = scripted(t, r);
  const { held, gate } = holder(r);
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  assert.deepEqual(held(), [id]);
  const fixed = await run([], '1\n2\n3\n4\n');
  assert.deepEqual([fixed.result.status, held(), gate(), fixed.record.carried], ['received', [], null, undefined]);
});

test('a finding the table accepted holds the merge through every attest that leaves it out and the silent step after, until its release', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run, inputs } = scripted(t, r);
  const { held, gate, attest } = holder(r);
  const older = r.head();
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  const raisedAt = r.head();
  const fixed = { ...TABLED, id, state: 'fixed' };
  const refuses = (attempt, why) => {
    const before = JSON.stringify(readLocalState(r.project, 7));
    assert.throws(attempt, why);
    assert.equal(JSON.stringify(readLocalState(r.project, 7)), before, 'a refused attest records nothing');
  };
  refuses(() => attest([fixed]), new RegExp(`finding ${id} holds the merge and cannot be recorded as fixed, so nothing was recorded: the review of this head reports it: push the fix`, 'u'));
  refuses(() => attest([fixed], { pass: 'agent:code-reviewer' }), /agent:code-reviewer does not hold it: attest it over engine:codex-local/u);
  for (const [label, list, head] of [['counts', { findings: 0, fixed: 0 }, older], ['an empty listing', []], ['its title, lower', [{ ...TABLED, severity: 'low', state: 'accepted' }]], ['a listing that blocks', [{ ...TABLED, likelihood: 'routine', state: 'open' }]], ['its title as fixed', [{ ...TABLED, state: 'fixed' }]], ['an empty listing again', []]]) {
    const recorded = attest(list, { head });
    assert.deepEqual([held(), recorded.carried.map((each) => [each.id, each.attested])], [[id], [[id, raisedAt]]], `${label}: held once`);
    assert.deepEqual(lateResiduals([{ id: PASS }], () => recorded).map((each) => each.id), recorded.open ? [] : [id], `${label}: one residual row, none while it blocks`);
  }
  // Both copies another machine reads keep the mark and its head, so its next step keeps the hold too.
  for (const visibility of ['PRIVATE', 'PUBLIC']) assert.equal(postedCopy(readLocalState(r.project, 7), { reading: { visibility, inside: true }, root: r.dir }).copy.passes[PASS].carried[0].attested, raisedAt, visibility);

  const silent = await run([], '1\n2\n3\n4\n');
  assert.deepEqual([silent.result.status, held(), silent.record.list], ['received', [id], []], 'the engine says nothing of it: the hold stays');
  assert.match(gate() ?? '', new RegExp(`accepted finding ${id} as a residual .* so the merge waits for the Human, or, .* over ${PASS}, the pass that holds it, listing ${id} as fixed by its id$`, 'u'));
  const asked = inputs.length;
  assert.deepEqual([attest([fixed]).list[0].id, held(), gate(), readLocalState(r.project, 7).index[id].state], [id, [], null, 'fixed'], 'its release ends the hold');
  assert.deepEqual([(await run([])).result.status, inputs.length], ['received', asked], 'and the review of the head stands');
  await run([], '1\n2\n3\n4\n5\n');
  assert.deepEqual([held(), settledEntries(inputs.at(-1))], [[], []], 'the next step neither offers it nor holds it again');
});

test('a hold kept as a ruling on the finding outlives an attest of its title and a silent step, and one reported again is held once', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run } = scripted(t, r);
  const { held, attest } = holder(r);
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  const h2 = await run([{ ...TABLED, title: 'Same key twice', already_ruled: TABLED.title }], '1\n2\n3\n4\n');
  assert.deepEqual([h2.record.list, h2.record.ruled.map((each) => each.ruled_id)], [[], [id]], 'held only as a ruling');
  attest([{ ...TABLED, state: 'fixed' }]);
  const h3 = await run([], '1\n2\n3\n4\n5\n');
  assert.deepEqual([h3.result.status, held()], ['received', [id]]);
  const h4 = await run([{ ...TABLED, title: 'Same key twice', already_ruled: '' }], '1\n2\n3\n4\n5\n6\n');
  assert.equal(h4.record.carried.filter((each) => each.ruled_id === id).length, 1);
  attest([{ ...TABLED, id, state: 'fixed' }]);
  assert.ok(!held().includes(id));
});

// The body line the session writes for the table's residual, as the body template gives it.
const TABLED_LINE = `${TABLED.title}: contrived for users; marked in src/a.js`;
for (const [label, line] of [['with no body line', null], ['with its line in the body\'s Accepted residuals', TABLED_LINE]]) {
test(`a ruling on a finding the table accepted above low is weighed again on each later head: a review that no longer reports it ends the hold, one that still does keeps it, ${label} (#836)`, async (t) => {
  // process-proof: the hold ends only through real review steps over pushed heads, whose record and gate read the repository
  const r = repo(t, body([]), { maxReviewRounds: 9 });
  const { run, inputs } = scripted(t, r);
  const { held, gate } = holder(r);
  const repeat = { ...TABLED, title: 'Same key twice', already_ruled: TABLED.title };
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  if (line) r.setBody(body([line]));
  const h2 = await run([repeat], '1\n2\n3\n4\n');
  assert.deepEqual([h2.record.ruled.map((each) => each.ruled_id), held()], [[id], [id]], 'head 2: the engine repeats it, and the ruling holds');
  // Head 3: the engine is given it to weigh again and still sees it.
  const h3 = await run([repeat], '1\n2\n3\n4\n5\n');
  const offered = inputs.at(-1);
  assert.deepEqual([h3.result.status, held().length], ['received', 1], 'head 3: reported again, the hold stays');
  // Head 4, the fix: the engine weighs it again and no longer reports it.
  const h4 = await run([], '1\n2\n3\n4\n5\n6\n');
  assert.deepEqual([h4.result.status, held(), gate()], ['received', [], null], 'head 4: the review of the fix ends the hold');
  // How head 3 offered it: as context, with nothing that settles it, so a report of it is a new finding the table accepts.
  assert.ok(!settledEntries(offered).some((each) => each.title === TABLED.title), 'head 3: it is no settled finding a repeat may name');
  assert.ok(offered.priorFindings.some((each) => each.title === TABLED.title && each.file === TABLED.file && each.severity === 'medium' && !each.carried && !each.already_ruled), 'head 3: it is offered as context');
  assert.deepEqual([h3.record.ruled, h3.record.list.map((each) => [each.title, each.accepted_by])], [undefined, [['Same key twice', 'table']]], 'head 3: the report is a new finding the table accepts');
  if (!line) return;
  // The line describes the residual and settles no repeat above low: no waiver takes the hold's place, while the body
  // lists it or after it drops it.
  assert.ok(!settledEntries(offered).some((each) => each.residual), 'head 3: the line anchors on no finding the table accepted');
  const h5 = await run([], '1\n2\n3\n4\n5\n6\n7\n');
  assert.deepEqual([h5.result.status, held(), gate()], ['received', [], null], 'head 5: nothing holds the merge');
  // After the hold ended, the line still only describes: the pass input offers it as no bare residual a low repeat may name.
  const after = inputs.at(-1);
  assert.deepEqual([after.acceptedResiduals, settledEntries(after).filter((each) => each.residual)], [[], []], 'head 5: the line is no accepted residual and anchors nothing');
  r.setBody(body([]));
  const h6 = await run([], '1\n2\n3\n4\n5\n6\n7\n8\n');
  assert.deepEqual([h6.result.status, held(), gate()], ['received', [], null], 'head 6: the body dropped the line, and nothing holds the merge');
});
}

test('a delta review with no file list weighs a table-accepted ruling again only when its range changed the finding\'s file (#836)', async (t) => {
  // process-proof: coverage comes from the real range git reads between the pushed heads
  const r = repo(t, body([]), { maxReviewRounds: 9 });
  const { run, inputs } = scripted(t, r);
  const { held } = holder(r);
  const repeat = { ...TABLED, title: 'Same key twice', already_ruled: TABLED.title };
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  assert.deepEqual([(await run([repeat], '1\n2\n3\n4\n')).record.ruled.map((each) => each.ruled_id), held()], [[id], [id]], 'head 2: repeated, the ruling holds');
  // Head 3 changes only src/b.js: the delta pass reviews that file alone, so its silence says nothing of src/a.js.
  r.add('src/b.js', 'b\n');
  const h3 = await run([]);
  const delta = inputs.at(-1);
  assert.deepEqual([delta.context, delta.files], ['delta', null], 'head 3: a delta pass with no file list');
  assert.deepEqual([h3.result.status, held()], ['received', [id]], 'head 3: a range that left src/a.js alone keeps the hold');
  assert.deepEqual(offeredCarried(delta).map((each) => [each.already_ruled, each.accepted_by]), [[TABLED.title, 'table']], 'head 3: the ruling is carried as settled');
  // Head 4 changes src/a.js: the delta covers the file, and a review that no longer reports it ends the hold.
  const h4 = await run([], '1\n2\n3\n4\n5\n');
  assert.deepEqual([inputs.at(-1).context, h4.result.status, held()], ['delta', 'received', []], 'head 4: a range over src/a.js weighs it again and ends the hold');
});

test('recordSettled offers a ruling the table accepted above low as context to weigh again, and keeps every other ruling settled (#836)', () => {
  const ruling = { title: 'Same key twice', file: 'src/a.js', line: 3, severity: 'medium', already_ruled: TABLED.title, from: 'prior', settled_severity: 'medium', accepted_by: 'table', ruled_id: 'R1-1' };
  const offered = (each) => {
    const settled = recordSettled({ passes: { [PASS]: { head: 'h2', list: [], ruled: [each] }, other: { head: 'h2', list: [], carried: [{ ...each, carried: true }] } } }, null, []);
    return settled.filter((entry) => entry.title === TABLED.title).map(({ title, file, line, severity, carried, already_ruled: name }) => ({ title, file, line, severity, ...(carried ? { carried, already_ruled: name } : {}) }));
  };
  assert.deepEqual(offered(ruling), [{ title: TABLED.title, file: 'src/a.js', line: 3, severity: 'medium' }], 'above low: one context copy, at the severity it settled at, which settles nothing');
  assert.deepEqual(offered({ ...ruling, severity: 'low' }), [{ title: TABLED.title, file: 'src/a.js', line: 3, severity: 'medium' }], 'a low repeat of a medium acceptance holds at its cap, so it is weighed again too');
  const kept = (each) => [{ title: TABLED.title, file: 'src/a.js', line: 3, severity: each.settled_severity, carried: true, already_ruled: TABLED.title }];
  for (const [label, each] of [['marked security', { ...ruling, security: true }], ['at low', { ...ruling, severity: 'low', settled_severity: 'low' }], ['the late-round rule\'s', { ...ruling, accepted_by: 'late-round' }], ['with no accepted_by', { ...ruling, accepted_by: undefined }]]) {
    assert.deepEqual(offered(each), kept(each), `${label}: still carried as settled`);
  }
});

test('passInput weighs a table-accepted ruling again only on a pass that covers its file, and its body line waives no repeat at all (#836)', () => {
  const ruling = { title: 'Same key twice', file: 'src/a.js', line: 3, severity: 'medium', already_ruled: TABLED.title, from: 'prior', settled_severity: 'medium', accepted_by: 'table', ruled_id: 'R1-1' };
  const state = { ...emptyState(7, 'o/r'), index: { 'R1-1': { id: 'R1-1', title: TABLED.title, file: 'src/a.js', severity: 'medium', state: 'accepted', disposition: 'accepted_residual', accepted_by: 'table', pass: PASS } },
    passes: { [PASS]: { head: 'h0', files: null, list: [], ruled: [ruling] } } };
  const map = { 'codex-local': { kind: 'exec' } };
  const inputOf = (files) => passInput(context({ state, map, info: { body: body([TABLED_LINE, 'The retry loop has no cap']) } }), { id: PASS, reviewer: 'codex-local', files }, { name: 'independent', passes: [] });
  const settledTitles = (input) => settledEntries(input).map((each) => each.title);
  // A pass over other files only, as a delta that merged the base branch can be: it cannot weigh the finding, so the
  // ruling stays carried, and its silence ends nothing.
  const elsewhere = inputOf(['src/b.js']);
  assert.ok(settledTitles(elsewhere).includes(TABLED.title), 'over other files: still carried as settled');
  assert.deepEqual(offeredCarried(elsewhere).map((each) => [each.already_ruled, each.accepted_by]), [[TABLED.title, 'table']], 'so the pass record keeps the hold');
  const covering = inputOf(['src/a.js', 'src/b.js']);
  assert.ok(!settledTitles(covering).includes(TABLED.title), 'over its file: weighed again');
  assert.deepEqual(offeredCarried(covering), []);
  for (const [label, input] of [['over other files', elsewhere], ['over its file', covering]]) {
    assert.deepEqual(input.acceptedResiduals, ['The retry loop has no cap'], `${label}: the line that describes the residual is no accepted residual`);
    const low = { title: 'Key collides', file: 'src/a.js', line: 2, severity: 'low', already_ruled: TABLED_LINE };
    assert.deepEqual(splitRuled([low], settledEntries(input)).ruled, [], `${label}: a low repeat naming the line is not settled`);
  }
});

test('passInput: a delta pass whose range git fails to read covers no file, and a slice only its listed files the range changed, so a table-accepted ruling stays carried (#836)', (t) => {
  // process-proof: passInput asks git whether the earlier head is an ancestor before it reads a delta range
  const r = repo(t, body([]));
  const earlier = r.head();
  r.push('1\n2\n3\n');
  const ruling = { title: 'Same key twice', file: 'src/a.js', line: 3, severity: 'medium', already_ruled: TABLED.title, from: 'prior', settled_severity: 'medium', accepted_by: 'table', ruled_id: 'R1-1' };
  const prior = { head: earlier, files: null, list: [], ruled: [ruling], open: 0 };
  const state = { ...emptyState(7, 'o/r'), index: { 'R1-1': { id: 'R1-1', title: TABLED.title, file: 'src/a.js', severity: 'medium', state: 'accepted', disposition: 'accepted_residual', accepted_by: 'table', pass: PASS } },
    passes: { [PASS]: prior } };
  const inputOf = (delta) => passInput({ ...context({ state, map: { 'codex-local': { kind: 'exec' } }, info: { body: body([TABLED_LINE]) } }), root: r.dir, head: r.head(), resultFor: () => prior, delta },
    { id: PASS, reviewer: 'codex-local', files: null }, { name: 'independent', passes: [] });
  const carried = (input) => offeredCarried(input).map((each) => [each.already_ruled, each.accepted_by]);
  assert.deepEqual(carried(inputOf(() => [{ file: 'src/a.js', status: 'M', added: 1, removed: 0 }])), [], 'a readable range over src/a.js weighs it again');
  let input;
  assert.doesNotThrow(() => {
    input = inputOf(() => {
      throw new Error('git diff failed: timed out');
    });
  }, 'a failed range read does not stop the step');
  assert.equal(input.context, 'delta');
  assert.deepEqual(carried(input), [[TABLED.title, 'table']], 'an unreadable range covers no file: the hold stays');
  // A slice listing both files, on a delta that changed only src/b.js: src/a.js has no diff to review, so the hold stays.
  const slice = (delta) => passInput({ ...context({ state, map: { 'codex-local': { kind: 'exec' } }, info: { body: body([TABLED_LINE]) } }), root: r.dir, head: r.head(), resultFor: () => prior, delta },
    { id: PASS, reviewer: 'codex-local', files: ['src/a.js', 'src/b.js'] }, { name: 'independent', passes: [] });
  const onlyB = slice(() => [{ file: 'src/b.js', status: 'M', added: 1, removed: 0 }]);
  assert.deepEqual([onlyB.context, onlyB.files], ['delta', ['src/a.js', 'src/b.js']]);
  assert.deepEqual(carried(onlyB), [[TABLED.title, 'table']], 'a slice whose delta left src/a.js alone keeps the hold');
  assert.deepEqual(carried(slice(() => [{ file: 'src/a.js', status: 'M', added: 1, removed: 0 }])), [], 'a slice whose delta changed src/a.js weighs it again');
});

// `heads` is what the passes answer on each head that raises the finding and repeats it. In the split review the cross
// pass repeats what the slice raises on the same head.
const RAISE = { ...TABLED, already_ruled: '' };
const REPEAT = { ...TABLED, title: 'Same key twice', already_ruled: TABLED.title };
const inSplit = (input) => {
  if (input.role === 'cross') return [REPEAT];
  return input.files?.includes(TABLED.file) ? [RAISE] : [];
};
for (const [label, options, heads] of [
  ['one reviewer', {}, [[RAISE], [REPEAT]]],
  ['a split review', { rule: { depth: 'split' }, review: { split: { sliceLines: 20, maxSlices: 4 } } }, [inSplit]],
]) {
  test(`a repeat holds the finding raised anew under a released one's title and file, not the released one: ${label}`, async (t) => {
    const r = repo(t, body([]), { maxReviewRounds: 9 }, options);
    if (options.rule) for (const file of ['lib/b.js', 'web/c.js']) r.add(file, 'b\n'.repeat(15));
    const { run } = scripted(t, r);
    const { held, attest } = holder(r);
    let lines = 15;
    const review = async (answers) => {
      for (const answer of answers) {
        lines += 1;
        let { result } = await run(answer, '1\n'.repeat(lines));
        // A split review takes one step for its slices and one for its cross pass.
        if (result.status === 'running') ({ result } = await run(answer));
        assert.equal(result.status, 'received');
      }
    };
    await review(heads);
    const [first] = held();
    const [pass] = Object.entries(readLocalState(r.project, 7).passes).find(([, each]) => [...(each.list ?? []), ...(each.ruled ?? [])].some((hold) => (hold.ruled_id ?? hold.id) === first));
    // An attest that leaves it out keeps the hold through the silent head after, so only its release ends it.
    attest([], { pass });
    await review([[]]);
    assert.deepEqual(held(), [first]);
    attest([{ ...TABLED, id: first, state: 'fixed' }], { pass });
    assert.deepEqual(held(), []);
    await review(heads);
    const second = held();
    assert.equal(second.length, 1);
    assert.notEqual(second[0], first);
    await review([[], []]);
    assert.deepEqual(held(), [], 'the review of the fix weighed it again and no longer reports it (#836)');
  });
}

// `during` runs once, while the slices of the step that repacks are reviewed.
const CROSS = 'cross:codex-local';
for (const [label, during] of [
  ['with no other writer', null],
  ['with an attest over the cross pass saved while the step that repacks runs', ({ attest }, head) => attest([], { pass: CROSS, head })],
]) {
  test(`a hold an attest kept in a slice outlives the push that repacks the slice, ${label}, until its release over the pass the gate names`, async (t) => {
    const file = 'src/deep/x.js';
    const r = repo(t, body([]), { maxReviewRounds: 7 }, { rule: { depth: 'split' }, review: { split: { sliceLines: 800, maxSlices: 8 } } });
    r.add(file, '1\n2\n3\n');
    const { run, inputs } = scripted(t, r);
    const { held, gate, attest } = holder(r);
    const passes = () => readLocalState(r.project, 7).passes;
    // One step for the slices and one for the cross pass.
    const review = async (answer) => {
      assert.equal((await run(answer)).result.status, 'running');
      const { result } = await run(answer);
      assert.equal(result.status, 'received');
      return result;
    };
    const raised = { ...TABLED, file };
    await review((input) => (input.role === 'slice' && input.files.includes(file) ? [{ ...raised, already_ruled: '' }] : []));
    const [id] = held();
    const raisedAt = r.head();
    const [slice] = Object.entries(passes()).find(([, result]) => result.list.some((each) => each.id === id));
    const { at } = attest([], { pass: slice });
    // A package root above the folder changes the key of the file's slice, and so its id.
    r.add('src/package.json', '{}\n');
    let todo = during;
    const { residuals } = await review(() => {
      todo?.({ attest }, raisedAt);
      todo = null;
      return [];
    });
    const { recording: _recording, ...kept } = passes()[slice] ?? {};
    assert.deepEqual([held(), Object.keys(kept), kept.at, kept.carried?.map((each) => [each.id, each.attested])], [[id], ['head', 'at', 'files', 'carried'], at, [[id, raisedAt]]], 'nobody released it: the slice keeps it, with its mark, and nothing else');
    assert.equal(residuals, undefined, 'and is judged as no pass of the plan');
    if (during) {
      // The slice's id comes back, with its file as the slice reviewed it.
      r.git('rm', '-q', 'src/package.json');
      r.git('commit', '-q', '-m', 'back');
      const asked = inputs.length;
      await review([]);
      const again = inputs.slice(asked).filter((input) => input.role === 'slice' && input.files.includes(file));
      assert.deepEqual([again.length, settledEntries(again[0]), passes()[slice].head, held()], [1, [], r.head(), [id]], 'the slice runs again, is offered nothing settled, and the hold stands');
    }
    assert.equal(/for `aidrian pr attest` over (\S+), the pass that holds it/u.exec(gate() ?? '')?.[1], slice);
    attest([{ ...raised, id, state: 'fixed' }], { pass: slice });
    assert.deepEqual([held(), gate()], [[], null], 'its release ends the hold');
    if (during) return;
    r.add(file, '1\n2\n');
    await review([]);
    assert.deepEqual([held(), slice in passes()], [[], false], 'it does not come back, and the slice leaves the record');
  });
}

test('a release is refused while the review the head stands on reports the finding, after an empty attest and across clean base merges too', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run, inputs } = scripted(t, r);
  const { held, attest } = holder(r);
  const [{ id }] = (await run([{ ...TABLED, already_ruled: '' }], '1\n2\n3\n')).record.list;
  const refused = (label) => {
    assert.throws(() => attest([{ ...TABLED, id, state: 'fixed' }]), /the review of this head reports it: push the fix/u, label);
    assert.deepEqual(held(), [id], label);
  };
  const again = await run([{ ...TABLED, title: 'Same key twice', already_ruled: TABLED.title }], '1\n2\n3\n4\n');
  assert.deepEqual([again.result.status, again.record.ruled.map((each) => each.ruled_id)], ['received', [id]]);
  refused('a repeat on the fix head');
  attest([]);
  refused('after an empty attest');
  const asked = inputs.length;
  for (const file of ['one.txt', 'two.txt']) {
    r.git('switch', '-q', 'main');
    r.add(file, '1\n');
    r.git('switch', '-q', 'feat');
    r.git('merge', '-q', '--no-edit', 'main');
    const merged = await run([]);
    assert.deepEqual([merged.result.status, typeof merged.result.carried_from, inputs.length], ['received', 'string', asked], file);
    refused(`a base merge that adds ${file}`);
  }
  await run([], '1\n2\n3\n4\n5\n');
  attest([{ ...TABLED, id, state: 'fixed' }]);
  assert.deepEqual(held(), [], 'a later head whose review says nothing of it takes the release');
});

const OLD = 'c'.repeat(40);
// A record of pull request pr whose last step ended status on the head HEAD, where the passes hold the finding R1-1:
// listed on the head `at`, or, with `hold.attested`, kept there by an attest.
const heldRecord = (r, pr, { status = 'received', security = false, dispatched = {}, hold = {}, passes = [PASS], at = OLD }) => {
  const HEAD = r.head();
  const finding = { id: 'R1-1', mint: '00000001', title: TABLED.title, severity: 'medium', disposition: 'accepted_residual', state: 'accepted', accepted_by: 'table', ...hold };
  const planNote = { head: HEAD, current: [PASS, 'agent:ux'], passes: { [PASS]: { reviewer: 'codex-local', stage: 'independent', security } } };
  const first = hold.attested ? { list: [], carried: [finding] } : { list: [finding] };
  const results = Object.fromEntries(passes.map((pass, i) => [pass, { head: at, open: 0, files: ['src/a.js'], verdicts: [{ flow: 'f', invariant: 'i', verdict: 'holds', evidence: 'src/a.js:1' }], ...(i ? { list: [], carried: [{ ...finding, id: `R1-${i + 1}`, mint: `0000000${i + 1}`, already_ruled: TABLED.title, ruled_id: 'R1-1', from: 'prior' }] } : first) }]));
  writeLocalState(r.project, { ...emptyState(pr, 'o/r'), floored: true, idCounter: 9, rounds: [{ head: OLD }, { head: HEAD }], planNote, dispatched, passes: results, outcome: { status, head: HEAD } }, { repo: 'o/r' });
  const read = () => readLocalState(r.project, pr);
  return { read, held: () => heldIn(read()), release: (pass = PASS) => recordPass(r.project, { pr, repo: 'o/r', pass, head: HEAD, reviewer: 'x', findingsText: JSON.stringify([{ title: 'Gone', severity: 'medium', likelihood: 'contrived', affects: 'users', cost: 'bounded', id: 'R1-1', state: 'fixed' }]) }) };
};

test('a release is taken only once the step finished its review of the head or gave the pass to an agent there, and ends the hold in every pass', (t) => {
  const r = repo(t, body([]));
  for (const status of ['incomplete', 'running', 'fix_required', 'dispatch']) {
    const { held, release } = heldRecord(r, 7, { status, dispatched: { 'agent:ux': { head: r.head() }, [PASS]: { head: OLD } } });
    assert.throws(release, /no review of this head finished: run `aidrian pr review` until it does/u, status);
    assert.deepEqual(held(), ['R1-1'], status);
  }
  const kept = { at: r.head(), hold: { attested: OLD } };
  const given = { ...kept, dispatched: { [PASS]: { head: r.head() } } };
  for (const [pr, record] of [[8, kept], [10, {}], [9, { ...given, status: 'dispatch' }], [11, { ...given, status: 'extension_check' }], [12, { ...given, status: 'round_limit' }]]) {
    const { read, held, release } = heldRecord(r, pr, { ...record, passes: [PASS, 'slice:a', 'cross:a'] });
    const { verdicts, files } = read().passes[PASS];
    const recorded = release();
    assert.deepEqual([held(), read().index['R1-1'].state], [[], 'fixed'], 'one release ends it in all three');
    assert.deepEqual([recorded.verdicts, recorded.files], [verdicts, files], 'and what the pass judged on the head stays');
  }
  // Two findings two writers gave one id.
  const twice = heldRecord(r, 13, { passes: [PASS, 'agent:ux'] }).read();
  Object.assign(twice.passes['agent:ux'].carried[0], { id: 'R1-1', mint: '0000000b' });
  assert.throws(() => releaseHolds(twice, PASS, r.head(), [{ returned_id: 'R1-1', state: 'fixed' }]), /the record holds two findings under that id/u);
});

test('a step that read the record before a release keeps it in every pass, with its own newer result and each recording', (t) => {
  const r = repo(t, body([]));
  const OTHERS = ['slice:a', 'cross:a'];
  const { read, held, release } = heldRecord(r, 7, { passes: [PASS, ...OTHERS, 'agent:ux'] });
  const recorded = read();
  for (const id of [PASS, 'slice:a', 'agent:ux']) Object.assign(recorded.passes[id], { at: '2026-01-02T03:04:05.678Z', recording: id });
  recorded.passes['agent:ux'].carried = [];
  writeLocalState(r.project, recorded, { repo: 'o/r' });
  const [step, rerun] = [read(), read()];
  assert.equal(step.passes['cross:a'].at, undefined, 'as an older release recorded it');
  release();
  const after = read();
  assert.deepEqual(after.passes['agent:ux'], step.passes['agent:ux'], 'a pass that held nothing is not touched');
  assert.equal(after.passes['slice:a'].recording, 'slice:a', 'the rulings on its verdicts stand');
  writeLocalState(r.project, step, { repo: 'o/r' });
  assert.deepEqual([held(), OTHERS.map((id) => read().passes[id].carried)], [[], [[], []]], 'the hold stays ended');
  const [hold] = rerun.passes['slice:a'].carried;
  const newer = { ...rerun.passes['slice:a'], at: '2026-01-02T03:09:00.000Z', recording: 'rerun', carried: [{ ...hold, attested: OLD }], open: 1 };
  rerun.passes['slice:a'] = newer;
  const releasedRecord = readFileSync(recordFile(r.project, 7, 'o/r'), 'utf8');
  assert.throws(() => writeLocalState(r.project, rerun, { repo: 'o/r' }), /changed pass/u);
  assert.equal(readFileSync(recordFile(r.project, 7, 'o/r'), 'utf8'), releasedRecord, 'the refusal changes no persisted bytes');
  const retry = read();
  retry.passes['slice:a'] = newer;
  writeLocalState(r.project, retry, { repo: 'o/r' });
  assert.deepEqual([held(), read().passes['slice:a']], [[], { ...newer, carried: [] }], 'a result recorded after the one the release changed is kept, without the hold it carried');
  // Another finding a second writer gave the id, then a report of the released one that the release never read.
  for (const [label, entry, group] of [['another finding', { id: 'R1-1', mint: '0000000b', ruled_id: undefined, attested: OLD }, 'carried'], ['a later report', {}, 'ruled']]) {
    const state = read();
    state.passes['slice:a'] = { ...newer, carried: [], [group]: [{ ...hold, ...entry }] };
    writeLocalState(r.project, state, { repo: 'o/r' });
    assert.deepEqual([held(), read().passes['slice:a'][group].length], [['R1-1'], 1], `${label} holds`);
  }
  assert.equal(read().index['R1-1'].released, undefined, 'and the report voids the release');
});

test('a step that repacks the slice that holds a finding saves over no attest made while it ran, and the slice goes once released', (t) => {
  const r = repo(t, body([]));
  // A record of its own each, since a write takes in a release the file before it holds.
  let pr = 20;
  const attest = (pass) => () => recordPass(r.project, { pr, repo: 'o/r', pass, head: r.head(), reviewer: 'codex-local', findingsText: '[]' });
  const SLICE = 'slice:codex-local:0123456789';
  const repacked = (state) => prunePasses(state, [{ key: 'src', files: ['src/a.js'] }], new Set([CROSS]));
  const during = (change, hold = { attested: OLD }, passes = [SLICE]) => {
    const record = heldRecord(r, pr += 1, { hold, passes });
    const step = record.read();
    const opened = structuredClone(step);
    change(record);
    const before = record.read();
    const bytes = readFileSync(recordFile(r.project, pr, 'o/r'), 'utf8');
    const candidate = repacked(step);
    if (JSON.stringify(candidate.passes[SLICE]) !== JSON.stringify(opened.passes[SLICE])) {
      // A stale deletion meets a concurrent attest/release of the same pass.
      if (JSON.stringify(before.passes[SLICE]) !== JSON.stringify(opened.passes[SLICE])) {
        assert.throws(() => writeLocalState(r.project, candidate, { repo: 'o/r' }), /changed pass/u);
        assert.deepEqual(record.read(), before, 'refusal leaves the recorded release and security marks intact');
        assert.equal(readFileSync(recordFile(r.project, pr, 'o/r'), 'utf8'), bytes, 'refusal changes no persisted bytes');
        writeLocalState(r.project, repacked(record.read()), { repo: 'o/r' });
      } else writeLocalState(r.project, candidate, { repo: 'o/r' });
    } else writeLocalState(r.project, candidate, { repo: 'o/r' });
    return [record.held(), SLICE in repacked(record.read()).passes];
  };
  assert.deepEqual(during(attest(CROSS)), [['R1-1'], true], 'an attest over the cross pass');
  assert.deepEqual(during(attest(SLICE)), [['R1-1'], true], 'an attest over the slice');
  assert.deepEqual(during(attest(SLICE), {}), [['R1-1'], true], 'the first attest over the slice, which the step drops as unmarked');
  assert.deepEqual(during(({ release }) => release(SLICE)), [[], false], 'a release over the slice');
  assert.deepEqual(during(({ release }) => release(CROSS), { attested: OLD }, [SLICE, CROSS]), [[], false], 'a release over another pass that holds it');
  // Once repacked, the slice takes the release of any finding but a security one.
  for (const [hold, refused] of [[{}, null], [{ security: true }, /it is a security finding, and slice:codex-local:0123456789 is no security pass of this head's plan: the merge waits for the Human/u]]) {
    const { read, held, release } = heldRecord(r, pr += 1, { hold: { attested: OLD, ...hold }, passes: [SLICE] });
    writeLocalState(r.project, repacked(read()), { repo: 'o/r' });
    if (refused) assert.throws(() => release(SLICE), refused);
    else release(SLICE);
    assert.deepEqual([held(), SLICE in repacked(read()).passes], refused ? [['R1-1'], true] : [[], false]);
  }
});

test('a release stays on this machine: a newer copy of the record that still holds the finding holds the merge', (t) => {
  const r = repo(t, body([]));
  const { read, release } = heldRecord(r, 7, {});
  const theirs = read();
  release();
  assert.ok(read().index['R1-1'].released);
  for (const visibility of ['PRIVATE', 'PUBLIC']) {
    const { copy } = postedCopy(read(), { reading: { visibility, inside: true }, root: r.dir });
    assert.deepEqual([copy.index['R1-1'].state, copy.index['R1-1'].released, heldIn(copy)], ['fixed', undefined, []], visibility);
  }
  recordFindings(fillWithheld(theirs, read()), null, null);
  assert.deepEqual(heldIn(theirs), ['R1-1']);
});

test('only a security pass of the head\'s plan releases a security finding, whatever an older dispatch said', (t) => {
  const r = repo(t, body([]));
  const hold = { severity: 'low', security: true, disposition: 'acceptable_as_is', accepted_by: 'late-round' };
  const other = heldRecord(r, 7, { hold, dispatched: { [PASS]: { head: r.head(), security: true } } });
  assert.throws(other.release, /it is a security finding, and engine:codex-local is no security pass of this head's plan/u);
  assert.deepEqual(other.held(), ['R1-1']);
  const planned = heldRecord(r, 7, { hold, security: true });
  planned.release();
  assert.deepEqual(planned.held(), []);
});

test('a hold with no id never multiplies when a write only gives ids to the result', () => {
  const hold = { ...TABLED, disposition: 'accepted_residual', state: 'accepted', accepted_by: 'table' };
  const state = { ...emptyState(7, 'o/r'), passes: { p: { head: 'h', open: 0, list: [hold] } } };
  recordFindings(state, 'p', { head: 'h', open: 0, list: [] }, { released: new Set() });
  assert.match([...stepProblems(state)].join(), /accepted a finding with no id as a residual .* so the merge waits for the Human$/u, 'with no id, no release to name');
  for (let i = 0; i < 2; i += 1) recordFindings(state, 'p', state.passes.p, { mint: true, kept: true });
  assert.deepEqual([heldIn(state), state.passes.p.carried.length], [['R1-1'], 1]);
});

test('withEndedWaivers: each waiver above low a pass was not offered, once, and nothing else', () => {
  const entry = { title: RAISED, file: 'a.js', severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL };
  const passes = (...carried) => ({ passes: { p: { head: 'h2', carried }, q: { head: 'h2', ruled: carried } } });
  assert.deepEqual(withEndedWaivers(passes(entry), [], []), [{ ...entry, ended: true }], 'read from every record, once');
  assert.deepEqual(withEndedWaivers(passes({ ...entry, accepted_by: 'late-round', settled_by: 'p' }), [], []), [{ ...entry, ended: true }], 'with no row or settler of its own');
  assert.deepEqual(withEndedWaivers(passes(entry), [], [entry]), [entry], 'an offered anchor stays as it is');
  assert.deepEqual(withEndedWaivers(passes(entry), [{ ...entry, severity: 'low' }], []), [], 'a low repeat under the anchor holds it');
  const low = { ...entry, severity: 'low', settled_severity: 'low' };
  assert.deepEqual(withEndedWaivers(passes(entry), [], [low]), [low, { ...entry, ended: true }], 'a lower anchor does not replace it');
  assert.deepEqual(withEndedWaivers(passes(low), [], []), [], 'a waiver at low holds nothing');
  assert.deepEqual(withEndedWaivers(passes({ ...entry, residual: undefined, from: 'prior' }), [], []), [], 'nor does a ruling on a prior finding');
  const fixed = { passes: { ...passes(entry).passes, a: { head: 'h2', list: [{ title: RAISED, file: 'a.js', state: 'fixed' }] } } };
  assert.deepEqual(withEndedWaivers(fixed, [], []), [], 'a fixed listing ends it');
  assert.deepEqual(lateResiduals([{ id: 'p' }], () => ({ carried: withEndedWaivers(passes({ ...entry, accepted_by: 'late-round' }), [], []) })), [], 'it is no late-round row');
});

test('the settled list never cuts an anchored entry', () => {
  const lows = Array.from({ length: MAX_SETTLED + 10 }, (_, i) => ({ title: `t${i}`, file: 'a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }));
  const state = { passes: { p: { head: 'h1', list: [...lows, codexFinding()] } } };
  const settled = recordSettled(state, null, [RESIDUAL]);
  assert.equal(settled.length, MAX_SETTLED, 'the list keeps its cap');
  assert.deepEqual(settled.at(-1).residual, RESIDUAL, 'the anchored entry stays, last');
  assert.equal(settled.filter((each) => each.residual).length, 1);
  assert.deepEqual(settledEntries({ priorFindings: settled, acceptedResiduals: [RESIDUAL] }).filter((each) => each.title === RESIDUAL).map((each) => each.severity), ['medium']);
});

test('the review step: an agent pass listing the finding as fixed ends the waiver on the next head', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r);
  await run([FILE_RAISED]);
  r.setBody(body([RESIDUAL]));
  assert.equal((await run([FILE_REPEAT], '1\n2\n3\n')).record.open, 0);
  const state = readLocalState(r.project, 7);
  state.passes['agent:code-reviewer'] = { head: 'h2', reviewer: 'code-reviewer', files: null, findings: 1, open: 0, list: [{ title: RAISED, file: 'src/a.js', state: 'fixed' }] };
  writeLocalState(r.project, state);
  const h3 = await run([FILE_REPEAT], '1\n2\n3\n4\n');
  assert.equal(h3.result.status, 'fix_required');
  assert.deepEqual([h3.record.open, h3.record.list.map((each) => each.title)], [1, ['Retry loop unbounded']], 'the repeat comes back as new');
});

test('the body template opens a residual line with the finding\'s exact title, a colon, and the reason, which is what names it', () => {
  const template = readFileSync(new URL('../plugins/aidrian/skills/pr-write/references/body-template.md', import.meta.url), 'utf8');
  const [line] = template.split('## Accepted residuals\n\n')[1].split('\n');
  assert.match(line, /^- <the finding's exact title\b[^>]*>: <why\b/u, line);
  const raised = [{ title: RAISED }];
  assert.deepEqual(namedBy(line.replace(/^- <[^>]*>/u, RAISED), raised), raised, 'the shape the template writes is the shape namedBy reads');
  const shape = template.match(/`<title> \(<file>\): <why>`/u)?.[0];
  assert.ok(shape, 'the template gives the file form');
  const inFile = [{ title: RAISED, file: 'src/a.js' }];
  assert.deepEqual(namedBy(shape.slice(1, -1).replace('<title>', RAISED).replace('<file>', 'src/a.js'), inFile), inFile, 'and namedBy reads it');
});

test('a later second file ends a line that names no path; a line that names a path keeps its own file', () => {
  const noPath = `${RAISED}: every caller already times out first`;
  const named = `${RAISED}: every caller of a.js already times out first`;
  const later = [codexFinding(), codexFinding({ file: 'b.js' })];
  assert.deepEqual(settledOn({ residuals: [noPath] }).map((each) => each.file), ['a.js', 'a.js'], 'one file raised: anchored there');
  assert.deepEqual(settledOn({ list: later, residuals: [noPath] }), [{ title: noPath }], 'a second file raised: the line names neither');
  assert.deepEqual(splitRuled([repeatOf()], settledOn({ list: later, residuals: [noPath] })).ruled, [], 'and the repeat is new again');
  const pathed = settledOn({ list: later, residuals: [named] });
  assert.deepEqual([...new Set(pathed.map((each) => each.file))], ['a.js'], 'only the file the line holds');
  assert.equal(splitRuled([repeatOf()], pathed).ruled.length, 1);
  assert.deepEqual(splitRuled([repeatOf({ file: 'b.js' })], pathed).ruled, []);
});

test('the summary gives each waiver\'s severity and cap, and lists a carried anchored residual as standing on each head', () => {
  const anchor = { title: RAISED, file: 'a.js', line: 2, severity: 'medium', already_ruled: RAISED, from: 'residual', settled_severity: 'medium', residual: RESIDUAL };
  const state = { passes: {
    p: { head: 'abcdef1234', ruled: [{ ...anchor, title: 'Low repeat', severity: 'low' }], carried: [anchor, { title: 'Prior', file: 'a.js', severity: 'low', already_ruled: 'Prior', from: 'prior', settled_severity: 'low' }] },
    q: { head: 'abcdef1234', carried: [anchor] },
  } };
  const by = `settled by the accepted residual \`${RESIDUAL.slice(0, 80)}\``;
  assert.deepEqual(ruledLines(state), [
    '', RULED_HEADING,
    `- p on \`abcdef1\`: 1 waived as already ruled, never counted open: \`Low repeat\` (\`a.js\`, low, settled at medium, repeats \`${RAISED}\`, ${by})`,
    `- p on \`abcdef1\`: 1 standing on an accepted residual: \`${RAISED}\` (\`a.js\`, medium, settled at medium, ${by})`,
    `- q on \`abcdef1\`: 1 standing on an accepted residual: \`${RAISED}\` (\`a.js\`, medium, settled at medium, ${by})`,
  ], 'a pass with no repeat still shows the anchor, and a carried ruling on a prior finding is not a residual');
  assert.deepEqual(ruledLines({ passes: { p: { head: 'h', carried: [{ title: 'Prior', file: 'a.js', from: 'prior' }] } } }), []);
});

test('an outside pull request\'s residuals waive nothing, and an answer that cannot be read counts as outside', () => {
  const state = { ...emptyState(7, 'o/r'), passes: { 'engine:codex-local': { head: 'h1', files: null, list: [codexFinding()] } } };
  const map = { 'codex-local': { kind: 'exec' } };
  const pass = { id: 'engine:codex-local', reviewer: 'codex-local', files: null };
  const stage = { name: 'independent', passes: [pass] };
  const info = { body: body([RESIDUAL]) };
  const inputOf = (over) => passInput(context({ state, map, info, ...over }), pass, stage);
  assert.deepEqual(inputOf({}).acceptedResiduals, [RESIDUAL], 'inside: the body\'s line reaches the pass');
  for (const [label, over] of [
    ['a fork\'s branch', { cross: true }],
    ['no standing', { pull: () => ({ ...INSIDE, author_association: 'NONE' }) }],
    ['a base that is a fork', { pull: () => ({ ...INSIDE, base: { repo: { fork: true } } }) }],
    ['the pull read fails', { pull: () => { throw new Error('gh: 502'); } }],
    ['the pull answer is unreadable', { pull: () => ({}) }],
    ['the view answer is unreadable', { cross: null }],
  ]) {
    const input = inputOf(over);
    assert.deepEqual(input.acceptedResiduals, [], `${label}: no residuals`);
    assert.deepEqual(input.priorFindings.filter((each) => each.residual), [], `${label}: no anchors`);
    assert.deepEqual(splitRuled([repeatOf({ severity: 'low', already_ruled: RESIDUAL })], settledEntries(input)).ruled, [], `${label}: not even a low repeat`);
  }
});

test('passInput reads the author\'s standing once a step, and never for an agent pass', () => {
  const state = emptyState(7, 'o/r');
  const map = { 'codex-local': { kind: 'exec' }, 'code-reviewer': { kind: 'agent' } };
  let reads = 0;
  const s = context({ state, map, info: { body: body([RESIDUAL]) }, pull: () => {
    reads += 1;
    return INSIDE;
  } });
  const stage = { name: 'independent', passes: [] };
  passInput(s, { id: 'agent:code-reviewer', reviewer: 'code-reviewer', kind: 'agent', files: null }, stage);
  assert.equal(reads, 0);
  for (let i = 0; i < 2; i += 1) passInput(s, { id: 'engine:codex-local', reviewer: 'codex-local', files: null }, stage);
  assert.equal(reads, 1);
});

test('the review step: an outside author\'s line naming a raised finding waives nothing', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 }, { pull: () => ({ ...INSIDE, author_association: 'NONE' }) });
  const { run, inputs } = scripted(t, r);
  await run([FILE_RAISED]);
  r.setBody(body([RESIDUAL]));
  const h2 = await run([FILE_REPEAT], '1\n2\n3\n');
  assert.equal(h2.result.status, 'fix_required', 'the repeat blocks');
  assert.deepEqual(inputs.at(-1).acceptedResiduals, []);
  assert.deepEqual([h2.record.open, h2.record.list.map((each) => each.title)], [1, ['Retry loop unbounded']]);
  assert.ok(!('ruled' in h2.record) && !('carried' in h2.record));
});

test('the review step: a stopped finding\'s reason reaches the fix_required list, with no key on a pass that has none', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r);
  const { result } = await run([FILE_REPEAT]);
  assert.equal(result.status, 'fix_required');
  const [entry] = result.open;
  assert.equal(entry.dropped.length, 1);
  assert.match(entry.dropped[0], /finding "Retry loop unbounded" names no settled finding .*kept as a new finding/u);
  const clean = repo(t, body([]), { maxReviewRounds: 6 });
  const { result: plain } = await scripted(t, clean).run([FILE_RAISED]);
  assert.ok(!('dropped' in plain.open[0]), 'nothing dropped: no key');
});

test('the review step: an acceptance that stays listed on a head with no repeat keeps its ruling for the head it leaves', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r);
  const repeat = [{ file: 'src/a.js', line: 1, title: 'Same cause, new words', body: 'b', severity: 'medium', already_ruled: 'Accepted' }];
  const seeded = emptyState(7, 'o/r');
  seeded.passes['agent:code-reviewer'] = { head: 'h0', reviewer: 'code-reviewer', files: null, findings: 1, open: 0, list: [{ title: 'Accepted', file: 'src/a.js', severity: 'medium', likelihood: 'contrived', affects: 'users', state: 'accepted', disposition: 'accepted_residual' }] };
  writeLocalState(r.project, seeded);
  const h1 = await run(repeat);
  assert.equal(h1.record.ruled.length, 1, 'head 1: the repeat is waived');
  const h2 = await run([], '1\n2\n3\n');
  assert.ok(!('ruled' in h2.record), 'head 2: nothing repeated, the acceptance still listed');
  assert.deepEqual(h2.record.carried.map(bare), [{ title: 'Accepted', file: 'src/a.js', severity: 'medium', already_ruled: 'Accepted', from: 'prior', settled_severity: 'medium', settled_by: 'agent:code-reviewer' }], 'head 2: the ruling stays on the record');
  const state = readLocalState(r.project, 7);
  delete state.passes['agent:code-reviewer'];
  writeLocalState(r.project, state);
  const h3 = await run(repeat, '1\n2\n3\n4\n');
  assert.equal(h3.result.status, 'received', 'head 3: the acceptance left the record, and the repeat is still waived');
  assert.deepEqual([h3.record.open, h3.record.ruled.map((each) => [each.already_ruled, each.settled_severity])], [0, [['Accepted', 'medium']]]);
});

test('rulings are read from every pass record: a slice whose file list changed keeps them', () => {
  const ruling = { title: 'Same cause', file: 'a.js', line: 3, severity: 'low', already_ruled: 'Root', from: 'prior', settled_severity: 'medium' };
  const state = { passes: { 'slice:codex-local:0123456789': { head: 'h1', files: ['a.js', 'b.js'], list: [], ruled: [ruling] } } };
  const fresh = recordSettled(state, null);
  assert.deepEqual(fresh.map((each) => [each.title, each.file, each.severity, each.carried]), [['Root', 'a.js', 'medium', true]], 'no prior result of its own, and the ruling still holds');
  assert.equal(splitRuled([repeatOf({ severity: 'medium', already_ruled: 'Root' })], settledEntries({ priorFindings: fresh })).ruled.length, 1);
});

test('the review step: fields a reviewer prints on an exec finding settle nothing, on the record or on the next head', async (t) => {
  const printed = { state: 'accepted', disposition: 'acceptable_as_is', accepted_by: 'late-round', residual: RESIDUAL, carried: true, settled_severity: 'medium' };
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run, inputs } = scripted(t, r);
  const h1 = await run([{ ...FILE_RAISED, ...printed }]);
  assert.equal(h1.result.status, 'fix_required', 'head 1: a printed acceptance does not close it');
  assert.equal(h1.record.open, 1);
  for (const key of Object.keys(printed)) assert.ok(!(key in h1.record.list[0]), `${key} never reaches the record`);
  const h2 = await run([{ ...FILE_REPEAT, ...printed }], '1\n2\n3\n');
  assert.equal(h2.result.status, 'fix_required', 'head 2: with no line in the body, the repeat blocks');
  assert.deepEqual(h2.record.ruled, undefined);
  assert.ok(!('carried' in h2.record));
  assert.deepEqual(inputs.at(-1).priorFindings.filter((each) => each.state === 'accepted' || each.residual || each.carried), [], 'head 2: nothing it printed is offered as settled');
  assert.match(h2.record.dropped.join('\n'), /names no settled finding/u);
});

// The disposition table with the late-round rule on from the first round.
const LATE_TABLE = { ...loadTable(), lateRoundFrom: 1 };
const LATE_FINDING = { file: 'src/a.js', line: 2, title: 'Late nit', body: 'b', severity: 'low', already_ruled: '' };
const LATE_REPEAT = { file: 'src/a.js', line: 1, title: 'Late nit, new words', body: 'b', severity: 'low', already_ruled: 'Late nit' };
const lateRow = (line) => ({ pass: 'engine:codex-local', title: 'Late nit', file: 'src/a.js', line, severity: 'low' });

test('a late-round residual stays in residuals, once, when a reviewer returns it as already ruled or the pass only carries it', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r, { dispositionTable: LATE_TABLE });
  const h1 = await run([LATE_FINDING]);
  assert.deepEqual([h1.result.status, h1.result.residuals?.map(bare)], ['received', [lateRow(2)]], 'head 1: listed');
  const h2 = await run([LATE_REPEAT], '1\n2\n3\n');
  assert.deepEqual([h2.record.list, h2.record.ruled.map((each) => each.accepted_by)], [[], ['late-round']], 'head 2: ruled, off the list');
  assert.deepEqual(h2.result.residuals?.map(bare), [lateRow(1)], 'head 2: under the title the record accepted');
  const h3 = await run([], '1\n2\n3\n4\n');
  assert.deepEqual([h3.record.ruled, h3.record.carried.map((each) => each.accepted_by)], [undefined, ['late-round']], 'head 3: carried, with no repeat');
  assert.deepEqual(h3.result.residuals?.map(bare), [lateRow(1)], 'head 3: still named');
  const h4 = await run([LATE_REPEAT], '1\n2\n3\n4\n5\n');
  assert.deepEqual([h4.record.ruled.length, h4.record.carried.length], [1, 1], 'head 4: both ruled and carried');
  assert.deepEqual(h4.result.residuals?.map(bare), [lateRow(1)], 'head 4: one row');
});

// A residual line as the session writes it from a late row, naming the finding by its title.
const LATE_LINE = 'Late nit: only reached at boot; the comment at src/a.js marks it';

test('a late-round residual whose line the body holds may leave residuals: the line holds it, and a low repeat stays waived', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r, { dispositionTable: LATE_TABLE });
  const h1 = await run([LATE_FINDING]);
  assert.deepEqual([h1.result.status, h1.result.residuals?.map(bare)], ['received', [lateRow(2)]], 'head 1: the row names it for the body');
  r.setBody(body([LATE_LINE]));
  const h2 = await run([], '1\n2\n3\n');
  assert.equal(h2.result.status, 'received');
  assert.equal(h2.result.residuals, undefined, 'head 2: the row goes');
  assert.deepEqual(h2.record.carried.map((each) => [each.already_ruled, each.from, each.settled_severity, each.residual]), [['Late nit', 'residual', 'low', LATE_LINE]], 'head 2: the line holds it');
  const h3 = await run([LATE_REPEAT], '1\n2\n3\n4\n');
  assert.deepEqual([h3.result.status, h3.record.open, h3.record.ruled.map((each) => each.residual)], ['received', 0, [LATE_LINE]], 'head 3: the repeat is waived on the line');
  assert.equal(h3.result.residuals, undefined, 'head 3: no row comes back');
  r.setBody(body([]));
  const h4 = await run([], '1\n2\n3\n4\n5\n');
  assert.equal(h4.record.carried, undefined, 'head 4: dropping the line ends it');
});

// The late-round rule on from the second round, so a first round's medium finding blocks and a low one after it is accepted.
const SECOND_ROUND_TABLE = { ...loadTable(), lateRoundFrom: 2 };
// A medium finding on round 1, a low of its title and file the late-round rule accepts on round 2, the body's line on it
// with no repeat on round 3: the record then holds a carried low anchor and a round entry at medium.
async function lowAcceptedOverMedium(t) {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run, inputs } = scripted(t, r, { dispositionTable: SECOND_ROUND_TABLE });
  const h1 = await run([FILE_RAISED]);
  assert.equal(h1.result.status, 'fix_required', 'round 1: the medium finding blocks');
  const h2 = await run([{ ...FILE_RAISED, severity: 'low' }], '1\n2\n3\n');
  assert.deepEqual([h2.result.status, h2.record.list.map((each) => each.accepted_by)], ['received', ['late-round']], 'round 2: the rule accepts the low');
  assert.deepEqual(h2.result.residuals.map((each) => [each.title, each.severity]), [[RAISED, 'low']], 'round 2: its row names it');
  r.setBody(body([RESIDUAL]));
  const h3 = await run([], '1\n2\n3\n4\n');
  assert.deepEqual(h3.record.carried.map((each) => [each.already_ruled, each.settled_severity, each.residual]), [[RAISED, 'low', RESIDUAL]], 'round 3: the line anchors at low');
  assert.deepEqual(readLocalState(r.project, 7).rounds.flatMap((round) => round.findings ?? []).map((each) => [each.title, each.severity]), [[RAISED, 'medium']], 'the round entry still holds the medium');
  return { run, inputs, r };
}

test('a line on a late-round low anchors at low: an earlier round entry at medium waives no medium repeat', async (t) => {
  const { run, inputs } = await lowAcceptedOverMedium(t);
  const h4 = await run([FILE_REPEAT], '1\n2\n3\n4\n5\n');
  assert.deepEqual([h4.result.status, h4.record.open, h4.record.ruled], ['fix_required', 1, undefined], 'the medium repeat blocks');
  assert.deepEqual([...new Set(settledEntries(inputs.at(-1)).map((each) => each.severity))], ['low'], 'the input offers it at low alone');
  assert.match(h4.record.dropped.join('\n'), /less severe than it/u);
});

test('a line on a late-round low still waives a low repeat, with an earlier round entry at medium', async (t) => {
  const { run } = await lowAcceptedOverMedium(t);
  const h4 = await run([{ ...FILE_REPEAT, severity: 'low' }], '1\n2\n3\n4\n5\n');
  assert.deepEqual([h4.result.status, h4.record.open], ['received', 0]);
  assert.deepEqual(h4.record.ruled.map((each) => [each.already_ruled, each.settled_severity, each.residual]), [[RAISED, 'low', RESIDUAL]]);
});

// A second finding of another title, which blocks a head on its own.
const FILE_OTHER = { file: 'src/a.js', line: 4, title: 'Another defect', body: 'b', severity: 'medium', already_ruled: '' };
const LOW_REPEAT = { ...FILE_REPEAT, severity: 'low' };
const LOW_FINDING = { ...FILE_RAISED, severity: 'low' };
// Round 1's medium finding, round 2's low of its title and file, which the late-round rule accepts, and round 3's reviewer
// returning the low as already ruled, all with no line in the body: the record then holds a ruling at low and a round entry
// at medium. `extraHead` adds a head that only carries the ruling; `other` makes round 2 block on another finding.
async function lowRuledOverMedium(t, { extraHead = false, other = false } = {}) {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  const { run, inputs } = scripted(t, r, { dispositionTable: SECOND_ROUND_TABLE });
  assert.equal((await run([FILE_RAISED])).result.status, 'fix_required', 'round 1: the medium finding blocks');
  const h2 = await run([LOW_FINDING, ...(other ? [FILE_OTHER] : [])], '1\n2\n3\n');
  assert.deepEqual([h2.result.status, h2.record.list[0].accepted_by], [other ? 'fix_required' : 'received', 'late-round'], 'round 2: the rule accepts the low');
  const h3 = await run([LOW_REPEAT], '1\n2\n3\n4\n');
  assert.deepEqual([h3.result.status, h3.record.list, h3.record.ruled.map((each) => [each.already_ruled, each.from, each.settled_severity, each.accepted_by])], ['received', [], [[RAISED, 'prior', 'low', 'late-round']]], 'round 3: ruled, off the list');
  if (extraHead) {
    const h4 = await run([], '1\n2\n3\n4\n5\n');
    assert.deepEqual([h4.record.ruled, h4.record.carried.map((each) => [each.already_ruled, each.from, each.settled_severity])], [undefined, [[RAISED, 'prior', 'low']]], 'a head that only carries the ruling');
  }
  assert.deepEqual(readLocalState(r.project, 7).rounds.flatMap((round) => round.findings ?? []).filter((each) => each.title === RAISED).map((each) => each.severity), ['medium'], 'the round entry still holds the medium');
  r.setBody(body([RESIDUAL]));
  return { run, inputs, r };
}

for (const [label, options] of [
  ['the ruling made on the head before the line', {}],
  ['a head that only carries the ruling', { extraHead: true }],
  ['the low\'s head blocked on another finding', { other: true }],
]) {
  test(`a line on a low the record holds as a ruling stays at low over a medium round entry: ${label}`, async (t) => {
    const { run, inputs } = await lowRuledOverMedium(t, options);
    const repeat = await run([FILE_REPEAT], '1\n2\n3\n4\n5\n6\n');
    assert.deepEqual([repeat.result.status, repeat.record.open, repeat.record.ruled], ['fix_required', 1, undefined], 'the medium repeat blocks');
    assert.deepEqual([...new Set(settledEntries(inputs.at(-1)).filter((each) => each.file).map((each) => each.severity))], ['low'], 'the input offers it at low alone');
    assert.match(repeat.record.dropped.join('\n'), /less severe than it/u);
  });

  test(`a line on a low the record holds as a ruling still waives a low repeat: ${label}`, async (t) => {
    const { run } = await lowRuledOverMedium(t, options);
    const repeat = await run([LOW_REPEAT], '1\n2\n3\n4\n5\n6\n');
    assert.deepEqual([repeat.result.status, repeat.record.open, repeat.record.ruled.map((each) => each.settled_severity)], ['received', 0, ['low']]);
    assert.deepEqual(repeat.result.residuals.map((each) => [each.title, each.severity]), [[RAISED, 'low']], 'the ruling keeps its row, which a session skips');
  });
}

test('a medium raised over a low the record holds governs the line that names it, here a reworded one', async (t) => {
  const reworded = `${RAISED}: every caller times out first, and the comment at src/a.js marks it`;
  for (const start of [lowAcceptedOverMedium, lowRuledOverMedium]) {
    const { run, r: held } = await start(t);
    const raised = await run([FILE_RAISED], '1\n2\n3\n4\n5\n6\n');
    assert.deepEqual([raised.result.status, raised.record.open], ['fix_required', 1], 'the new medium blocks');
    held.setBody(body([reworded]));
    const waived = await run([FILE_REPEAT], '1\n2\n3\n4\n5\n6\n7\n');
    assert.deepEqual([waived.result.status, waived.record.ruled.map((each) => [each.already_ruled, each.settled_severity, each.residual])], ['received', [[RAISED, 'medium', reworded]]], 'the listing governs at medium');
    const again = await run([FILE_REPEAT], '1\n2\n3\n4\n5\n6\n7\n8\n');
    assert.deepEqual([again.result.status, again.record.ruled.map((each) => each.settled_severity)], ['received', ['medium']], 'and the anchor keeps its severity on the next head');
  }
});

test('any ruling on a prior finding governs over a round entry, in ruled or carried; a ruling on an unnamed residual does not', () => {
  const noted = { title: RAISED, file: 'a.js', line: 2, severity: 'medium' };
  const ruling = { title: 'Other words', file: 'a.js', line: 3, severity: 'low', already_ruled: RAISED, from: 'prior', settled_severity: 'low' };
  const severities = (record) => {
    const state = { rounds: [{ head: 'h1', findings: [noted] }], passes: { 'engine:codex-local': { head: 'h2', list: [], ...record } } };
    return [...new Set(settledEntries({ priorFindings: recordSettled(state, state.passes['engine:codex-local'], [RESIDUAL]), acceptedResiduals: [RESIDUAL] }).filter((each) => each.file).map((each) => each.severity))];
  };
  assert.deepEqual(severities({}), ['medium'], 'with no ruling, the round entry anchors');
  assert.deepEqual(severities({ ruled: [ruling] }), ['low'], 'a ruling the pass made');
  assert.deepEqual(severities({ carried: [ruling] }), ['low'], 'a ruling the pass carries');
  assert.deepEqual(severities({ ruled: [{ ...ruling, accepted_by: 'late-round' }] }), ['low'], 'a late-round ruling');
  assert.deepEqual(severities({ ruled: [{ ...ruling, settled_severity: undefined }] }), ['low'], 'with no cap on record, the ruling\'s own severity');
  assert.deepEqual(severities({ ruled: [{ ...ruling, from: 'residual' }] }), ['medium'], 'a ruling on a residual with no text is no anchor');
  assert.deepEqual(severities({ ruled: [null, 'x'], carried: 'x' }), ['medium'], 'malformed entries read as nothing');
});

test('a repeat that carries its reviewer\'s axes counts as ruled only when its own rating would let the step accept it now', () => {
  const prior = [{ title: 'Cache key collides', file: 'a.js', severity: 'medium', accepted_by: 'table' }];
  const repeat = (over) => ({ title: 'Cache key collision', file: 'a.js', line: 4, severity: 'medium', likelihood: 'contrived', affects: 'users', cost: 'bounded', already_ruled: 'Cache key collides', ...over });
  const stands = (more = {}) => (finding) => repeatStands(finding, { round: 2, ...more });
  const ruled = splitRuled([repeat()], prior, stands());
  assert.deepEqual([ruled.findings, ruled.ruled.map((each) => each.accepted_by)], [[], ['table']], 'still contrived: ruled');
  for (const [label, over, more] of [['now routine for users', { likelihood: 'routine' }], ['now marked security', { security: true }], ['on a security pass', {}, { securityPass: true }]]) {
    const split = splitRuled([repeat(over)], prior, stands(more));
    assert.deepEqual([split.ruled, split.findings.map((each) => each.title)], [[], ['Cache key collision']], `${label}: a new finding`);
    assert.match(split.notes[0], /names a settled finding, but its own rating does not let it stand: kept as a new finding/u, label);
  }
  const { likelihood: _l, affects: _a, cost: _c, ...unrated } = repeat();
  assert.equal(splitRuled([unrated], prior, stands()).ruled.length, 1, 'a repeat with no axes keeps main\'s rules');
  assert.equal(splitRuled([unrated], prior, stands({ securityPass: true })).ruled.length, 0, 'but not on a security pass');
  assert.equal(splitRuled([{ ...unrated, security: true }], prior, stands()).ruled.length, 0, 'nor marked security');
});

test('a late low the late-round rule accepted stays accepted, and keeps auto-merge waiting for the Human once it is marked security', () => {
  const N = loadTable().lateRoundFrom;
  const HEAD = 'a'.repeat(40);
  const paths = { tracked: () => true, lines: () => 40 };
  const low = { file: 'src/a.js', line: 3, title: 'Token in a debug line', body: 'b', severity: 'low' };
  const recorded = (finding, { securityPass = false, twin = null } = {}) => {
    const state = { ...emptyState(7, 'o/r'), rounds: Array.from({ length: N }, () => ({ head: HEAD })), outcome: { status: 'received', head: HEAD } };
    const read = execReading(finding, { round: N, securityPass });
    recordFindings(state, 'engine:codex-local', { head: HEAD, list: [read], open: [read].filter(blocks).length }, { mint: true, paths, securityPass });
    if (twin) recordFindings(state, 'agent:security-engineer', { head: HEAD, list: [twin], open: 0 }, { mint: true, paths });
    return state;
  };
  const held = /the late-round rule accepted finding R\d+-\d+, a low finding marked security, as a residual, so the merge waits for the Human/u;
  for (const [label, state] of [
    ['marked by its reviewer', recorded({ ...low, security: true })],
    ['on a security pass', recorded(low, { securityPass: true })],
    ['marked since by a twin', recorded(low, { twin: { ...low, severity: 'high', state: 'fixed', disposition: 'fix_now' } })],
  ]) {
    const [kept] = state.passes['engine:codex-local'].list;
    assert.deepEqual([kept.accepted_by, kept.security, state.passes['engine:codex-local'].open], ['late-round', true, 0], `${label}: still accepted, so the review passes`);
    assert.match(reviewProblem(state, HEAD) ?? '', held, `${label}: auto-merge waits`);
    assert.equal(capProblem(state, HEAD), 'the late-round rule accepted a low finding marked security, and only the Human lets that merge', `${label}: no judge's waiver stands`);
  }
  const plain = recorded(low);
  assert.deepEqual([plain.passes['engine:codex-local'].list[0].accepted_by, reviewProblem(plain, HEAD)], ['late-round', null], 'a late low with no security mark still auto-merges');
  const ruling = { title: 'Token logged again', file: 'src/a.js', line: 5, severity: 'low', security: true, already_ruled: 'Token in a debug line', from: 'prior', settled_severity: 'low', accepted_by: 'late-round', ruled_id: 'R5-1' };
  const repeat = { ...emptyState(7, 'o/r'), passes: { 'engine:codex-local': { head: HEAD, list: [], ruled: [ruling] } }, outcome: { status: 'received', head: HEAD } };
  assert.match(reviewProblem(repeat, HEAD) ?? '', /finding R5-1, a low finding marked security/u, 'a repeat ruled on it holds as well');
});

test('a clean security pass that only carries a ruling marks nothing: an unrelated late residual still auto-merges', () => {
  const N = loadTable().lateRoundFrom;
  const HEAD = 'a'.repeat(40);
  const paths = { tracked: () => true, lines: () => 40 };
  const build = (carriedOver = {}) => {
    const state = { ...emptyState(7, 'o/r'), rounds: Array.from({ length: N }, () => ({ head: HEAD })), outcome: { status: 'received', head: HEAD } };
    const read = execReading({ file: 'src/a.js', line: 3, title: 'Retry delay is fixed', body: 'b', severity: 'low' }, { round: N });
    const ruling = { title: 'Retry delay never grows', file: 'src/a.js', line: 4, severity: 'low', already_ruled: 'Retry delay is fixed', from: 'prior', settled_severity: 'low', accepted_by: 'late-round' };
    recordFindings(state, 'engine:codex-local', { head: HEAD, list: [read], ruled: [ruling], open: 0 }, { mint: true, paths });
    // The security pass reports nothing; its record only carries the ruling it was offered.
    const carried = { ...ruling, carried: true, ...carriedOver };
    recordFindings(state, 'engine:codex-local:security', { head: HEAD, list: [], carried: [carried], open: 0 }, { mint: true, paths, securityPass: true });
    return state;
  };
  const clean = build();
  assert.equal(clean.passes['engine:codex-local:security'].carried[0].security, undefined, 'the pass-derived mark goes on no automatic copy');
  assert.equal(clean.passes['engine:codex-local'].list[0].security, undefined, 'nor, through a twin, on the original');
  assert.equal(reviewProblem(clean, HEAD), null, 'so the record still auto-merges');
  const marked = build({ security: true });
  assert.equal(marked.passes['engine:codex-local:security'].carried[0].security, true, 'a genuine mark on a carried ruling stays');
  assert.match(reviewProblem(marked, HEAD) ?? '', /a low finding marked security, as a residual, so the merge waits for the Human/u, 'and holds');
});

test('a finding the table accepted on its reviewer\'s axes is a residual row, and keeps auto-merge waiting for the Human above low', () => {
  const HEAD = 'a'.repeat(40);
  const accepted = { id: 'R1-1', mint: '00000001', title: 'Cache key collides', file: 'a.js', line: 4, severity: 'medium', likelihood: 'contrived', affects: 'users', state: 'accepted', disposition: 'accepted_residual', accepted_by: 'table' };
  const record = (list, more = {}) => ({ ...emptyState(7, 'o/r'), passes: { 'engine:codex-local': { head: HEAD, list, ...more } }, outcome: { status: 'received', head: HEAD } });
  assert.deepEqual(lateResiduals([{ id: 'p' }], () => ({ list: [accepted] })), [{ pass: 'p', id: 'R1-1', title: 'Cache key collides', file: 'a.js', line: 4, severity: 'medium' }]);
  assert.deepEqual(lateResiduals([{ id: 'p' }], () => ({ list: [{ ...accepted, security: true }] })), [], 'one that blocks again is no row');
  assert.deepEqual(lateResiduals([{ id: 'p' }], () => ({ list: [{ ...accepted, disposition: 'acceptable_as_is' }] })), [], 'acceptable as-is needs no line');
  assert.match(reviewProblem(record([accepted]), HEAD) ?? '', /the disposition table accepted finding R1-1 as a residual on its reviewer's axes, above low severity, so the merge waits for the Human/u);
  const repeat = { title: 'Collision on the cache key', file: 'a.js', line: 5, severity: 'medium', already_ruled: 'Cache key collides', from: 'prior', settled_severity: 'medium', accepted_by: 'table', ruled_id: 'R1-1' };
  assert.match(reviewProblem(record([], { ruled: [repeat] }), HEAD) ?? '', /finding R1-1/u, 'a repeat ruled on it holds as well');
  assert.equal(reviewProblem(record([], { carried: [{ ...repeat, ended: true }] }), HEAD), null, 'an ended entry holds nothing');
  assert.equal(reviewProblem(record([{ ...accepted, severity: 'low' }]), HEAD), null, 'a low one lets it through');
  assert.match(capProblem(record([accepted]), HEAD) ?? '', /the disposition table accepted a finding above low severity on its reviewer's axes, and only the Human lets that merge/u, 'no judge\'s waiver at the round cap stands');
});

test('a late-round residual two arrays or two passes hold is one row per title and file, named for the first pass holding it', () => {
  const late = { file: 'a.js', severity: 'low', accepted_by: 'late-round' };
  const ruled = { ...late, title: 'Other words', line: 7, already_ruled: 'Late', settled_severity: 'low', from: 'prior' };
  const carried = { ...late, title: 'Late', line: 8, already_ruled: 'Late', settled_severity: 'low', from: 'prior' };
  const records = { a: { list: [{ ...late, title: 'Late', line: 6, state: 'accepted', disposition: 'accepted_residual' }], ruled: [ruled], carried: [carried] }, b: { list: null, carried: [carried] } };
  const passes = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(lateResiduals(passes, (pass) => records[pass.id]), [{ pass: 'a', title: 'Late', file: 'a.js', line: 6, severity: 'low' }]);
  assert.deepEqual(lateResiduals(passes.slice(1), (pass) => records[pass.id]), [{ pass: 'b', title: 'Late', file: 'a.js', line: 8, severity: 'low' }]);
  assert.deepEqual(lateResiduals([{ id: 'c' }], () => ({ carried: [{ ...late, title: 'Repeat', line: 9, already_ruled: 'Capped', settled_severity: 'medium', from: 'prior' }] })), [{ pass: 'c', title: 'Capped', file: 'a.js', line: 9, severity: 'medium' }], 'a row names the severity the record accepted, not the repeat\'s');
  assert.deepEqual(lateResiduals(passes, () => null), [], 'a pass with no result names nothing');
  assert.deepEqual(lateResiduals([{ id: 'c' }], () => ({ ruled: [{ title: 'Earlier', file: 'a.js', severity: 'low', already_ruled: 'Earlier', from: 'prior' }, null] })), [], 'a ruling with no accepted_by is no late residual');
});

test('accepted_by reaches a ruling only from the record\'s accepted entry, never from what a reviewer prints', () => {
  const printed = { ...ownRepeat[0], accepted_by: 'late-round' };
  const [[, attested], [, late]] = OWN_ACCEPTANCES;
  const fromRecord = (own) => settledEntries(ownInput(own, null, {}).input);
  assert.deepEqual(splitRuled([printed], fromRecord(attested)).ruled.map((each) => each.accepted_by), [undefined], 'a printed value on a repeat of another acceptance');
  assert.deepEqual(splitRuled(ownRepeat, fromRecord(late)).ruled.map((each) => each.accepted_by), ['late-round'], 'the record\'s own');
  assert.deepEqual(splitRuled([{ ...printed, accepted_by: 'someone' }], fromRecord(late)).ruled.map((each) => each.accepted_by), ['late-round'], 'a printed value replaces nothing');
  assert.deepEqual(settledEntries({ priorFindings: contextFindings([late]) }), [], 'the context copy offers no acceptance to take it from');
  const state = { passes: { p: { head: 'h1', list: [], ruled: [{ title: 'Repeat', file: 'a.js', line: 1, severity: 'low', already_ruled: 'Late', from: 'prior', settled_severity: 'low', accepted_by: 'late-round' }] } } };
  const offered = recordSettled(state, null);
  assert.deepEqual(offered.map((each) => each.accepted_by), ['late-round'], 'a ruling carries the acceptance it recorded');
  assert.deepEqual(offeredCarried({ priorFindings: offered }).map((each) => each.accepted_by), ['late-round']);
  assert.deepEqual(settledEntries({ priorFindings: offered }).map((each) => each.accepted_by), ['late-round']);
});

test('the review step: a printed accepted_by reaches no residuals, on a new finding or on a repeat of an acceptance', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 6 });
  const { run } = scripted(t, r);
  const seeded = emptyState(7, 'o/r');
  seeded.passes['agent:code-reviewer'] = { head: 'h0', reviewer: 'code-reviewer', files: null, findings: 1, open: 0, list: [{ title: 'Accepted', file: 'src/a.js', severity: 'low', state: 'accepted', disposition: 'drop_unless_cited' }] };
  writeLocalState(r.project, seeded);
  const { record, result } = await run([
    { file: 'src/a.js', line: 1, title: 'Same cause', body: 'b', severity: 'low', already_ruled: 'Accepted', accepted_by: 'late-round' },
    { file: 'src/a.js', line: 2, title: 'New', body: 'b', severity: 'low', already_ruled: '', accepted_by: 'late-round' },
  ]);
  assert.equal(result.residuals, undefined);
  assert.deepEqual(record.ruled.map((each) => [each.already_ruled, each.accepted_by]), [['Accepted', undefined]]);
  assert.deepEqual(record.list.map((each) => [each.title, each.accepted_by, each.state]), [['New', undefined, undefined]]);
});

test('the review step: a printed state, disposition, or acceptance settles nothing, and a late-round acceptance on the record still settles', async (t) => {
  const printed = { state: 'accepted', disposition: 'acceptable_as_is', accepted_by: 'late-round' };
  const answer = { file: 'src/a.js', line: 2, title: 'Printed', body: 'b', severity: 'low', ...printed };
  const inputs = [];
  // An exec outcome that still holds the printed fields, so this reads the step's own rule, not the output cleaner's.
  const exec = async (_reviewer, input) => {
    inputs.push(input);
    return { status: 'done', findings: [answer], ruled: [], carried: [], verdicts: [], contracts: [], cross_notes: [], dropped: [] };
  };
  const early = repo(t, body([]), { maxReviewRounds: 6 });
  const first = await early.step(exec);
  assert.equal(first.status, 'fix_required', 'before the late rounds a low finding blocks, whatever it prints');
  const [kept] = readLocalState(early.project, 7).passes['engine:codex-local'].list;
  for (const key of Object.keys(printed)) assert.ok(!(key in kept), `${key} never reaches the record`);
  early.push('1\n2\n3\n');
  await early.step(exec);
  assert.deepEqual(settledEntries(inputs.at(-1)), [], 'a printed value settles nothing on the next head');

  const late = repo(t, body([]), { maxReviewRounds: 6 });
  const deps = { dispositionTable: LATE_TABLE };
  assert.equal((await late.step(exec, deps)).status, 'received');
  late.push('1\n2\n3\n');
  await late.step(exec, deps);
  const entries = settledEntries(inputs.at(-1));
  assert.deepEqual(entries, [{ title: 'Printed', file: 'src/a.js', severity: 'low', settled_by: 'engine:codex-local', accepted_by: 'late-round' }], 'the rule\'s own acceptance settles, through the record');
  assert.deepEqual(inputs.at(-1).priorFindings[0], { file: 'src/a.js', line: 2, title: 'Printed', body: 'b', severity: 'low' }, 'its context copy shows no acceptance, and no id: an accepted finding is listed to no pass');
  assert.equal(splitRuled([{ file: 'src/a.js', line: 3, title: 'Same cause', body: 'b', severity: 'low', already_ruled: 'Printed' }], entries).ruled.length, 1);
});

test('the review step at depth split: a repack deletes the slice before the exec pass runs, and the round entry still anchors the line', async (t) => {
  const file = 'src/deep/x.js';
  const r = repo(t, body([]), { maxReviewRounds: 6 }, {
    rule: { depth: 'split', require: ['agent:code-reviewer'] }, review: { split: { sliceLines: 800, parallel: 8, maxSlices: 8 } },
  });
  r.add(file, '1\n');
  const script = path.join(r.dir, '..', `${path.basename(r.dir)}-reviewer.mjs`);
  const answers = `${script}.json`;
  t.after(() => rmSync(script, { force: true }));
  t.after(() => rmSync(answers, { force: true }));
  // A slice holding the file answers with the findings written; every other pass finds nothing.
  writeFileSync(script, `import fs from 'node:fs';let text='';process.stdin.on('data',(chunk)=>text+=chunk);process.stdin.on('end',()=>{const input=JSON.parse(text);const here=input.role==='slice'&&input.files.includes(${JSON.stringify(file)});console.log(JSON.stringify({findings:here?JSON.parse(fs.readFileSync(${JSON.stringify(answers)},'utf8')):[],verdicts:[],contracts:[],cross_notes:[]}))})`);
  const inputs = [];
  const exec = (reviewer, input, opts) => {
    inputs.push(input);
    return runExec({ ...reviewer, builtIn: undefined, command: [process.execPath, script], timeoutSec: 10 }, input, opts);
  };
  const passes = () => readLocalState(r.project, 7).passes;
  // Attests each dispatched agent with no findings and steps until the head has its answer; `onDispatch` runs at the first one.
  const settle = async (onDispatch = () => {}) => {
    let result = await r.step(exec);
    while (['dispatch', 'running'].includes(result.status)) {
      if (result.status === 'dispatch') {
        onDispatch();
        for (const each of result.dispatch) recordPass(r.project, { pr: 7, repo: 'o/r', pass: each.pass, head: result.head, reviewer: each.pass.replace('agent:', ''), findings: 0, fixed: 0 });
      }
      result = await r.step(exec);
    }
    return result;
  };

  writeFileSync(answers, JSON.stringify([{ ...FILE_RAISED, file }]));
  const first = await settle();
  assert.equal(first.status, 'fix_required', 'head 1: the finding blocks');
  const slice = Object.keys(passes()).find((id) => id.startsWith('slice:') && passes()[id].files.includes(file));
  assert.ok(passes()[slice].list.some((each) => each.title === RAISED), 'head 1: its slice lists it');
  assert.deepEqual(readLocalState(r.project, 7).rounds[0].findings.map((each) => [each.title, each.file, each.severity]), [[RAISED, file, 'medium']], 'head 1: its round entry holds it');

  // A package root above the folder changes the key of the file's slice, so that slice's record goes when the agent is dispatched.
  r.setBody(body([RESIDUAL]));
  r.add('src/package.json', '{}\n');
  writeFileSync(answers, JSON.stringify([{ ...FILE_REPEAT, file }]));
  inputs.length = 0;
  let pruned = null;
  const second = await settle(() => (pruned ??= !(slice in passes())));
  assert.equal(pruned, true, 'head 2: the old slice left the record before any exec pass ran');
  assert.equal(second.status, 'received', 'head 2: the repeat is waived on the round entry\'s word');
  const here = inputs.find((input) => input.role === 'slice' && input.files.includes(file));
  assert.ok(here.priorFindings.some((each) => each.title === RAISED && each.file === file && each.residual === RESIDUAL), 'head 2: the pass was offered the anchor');
  const record = Object.values(passes()).find((each) => each.ruled);
  assert.deepEqual(record.ruled.map((each) => [each.already_ruled, each.settled_severity, each.residual]), [[RAISED, 'medium', RESIDUAL]]);
});

test('a round entry anchors only while no pass lists it, under the same cap, and not when capped to nothing', () => {
  const round = (findings) => ({ head: 'h1', findings });
  const noted = { title: RAISED, file: 'a.js', line: 2, severity: 'medium' };
  const settledWith = (rounds, list = []) => {
    const state = { rounds, passes: { 'engine:codex-local': { head: 'h2', list } } };
    return settledEntries({ priorFindings: recordSettled(state, state.passes['engine:codex-local'], [RESIDUAL]), acceptedResiduals: [RESIDUAL] });
  };
  assert.deepEqual(settledWith([round([noted])]).map((each) => [each.title, each.severity]), [[RAISED, 'medium'], [RESIDUAL, 'medium']]);
  assert.deepEqual(settledWith([round([{ ...noted, severity: 'high' }])]), [{ title: RESIDUAL }], 'above medium anchors nothing');
  assert.deepEqual(settledWith([round(null), round([null, 'x', { title: 'flow f: invariant i violated', file: null, line: null, severity: null }])]), [{ title: RESIDUAL }], 'null or malformed entries read as nothing');
  assert.deepEqual(settledWith([round(null)]), [{ title: RESIDUAL }], 'a pass counted without its findings leaves none');
  const lower = settledWith([round([noted])], [codexFinding({ severity: 'low' })]);
  assert.deepEqual([...new Set(lower.map((each) => each.severity))], ['low'], 'a listing governs over the round entry');
  const fixed = settledWith([round([noted])], [{ title: RAISED, file: 'a.js', state: 'fixed' }]);
  assert.deepEqual(fixed, [{ title: RESIDUAL }], 'a fix listing ends it while it stands');
});

test('a residual\'s file scope is resolved against every raised finding before anchor eligibility is applied', () => {
  const other = codexFinding({ file: 'b.js' });
  for (const [label, record] of [
    ['too severe', { list: [codexFinding({ severity: 'high' }), other] }],
    ['fixed', { list: [codexFinding(), other], others: [{ title: RAISED, file: 'a.js', state: 'fixed' }] }],
    ['blocking', { list: [codexFinding(), other], others: [{ title: RAISED, file: 'a.js', severity: 'medium', state: 'open' }] }],
  ]) {
    for (const [shape, line] of [['a line on a.js', `${RAISED}: accepted only in a.js`], ['a line on no file', `${RAISED}: every caller already times out first`]]) {
      const settled = settledOn({ ...record, residuals: [line] });
      assert.deepEqual(settled, [{ title: line }], `${label}, ${shape}: only the bare residual is left`);
      assert.deepEqual(splitRuled([repeatOf({ file: 'b.js' })], settled).ruled, [], `${label}, ${shape}: a medium repeat in the other file stays new`);
    }
  }
  const held = settledOn({ list: [codexFinding(), codexFinding({ file: 'b.js', severity: 'high' })], residuals: [`${RAISED}: accepted only in a.js`] });
  assert.deepEqual([...new Set(held.map((each) => each.file))], ['a.js'], 'the line still anchors on its own file while that file can');
});

test('the review step: a residual\'s file scope holds across heads, before and after its own file is fixed', async (t) => {
  const r = repo(t, body([]), { maxReviewRounds: 7 });
  r.add('src/b.js', '1\n');
  const { run } = scripted(t, r);
  const line = `${RAISED}: accepted only in src/a.js`;
  const inB = { ...FILE_REPEAT, file: 'src/b.js' };
  await run([FILE_RAISED, { ...FILE_RAISED, file: 'src/b.js' }]);
  r.setBody(body([line]));
  assert.equal((await run([inB], '1\n2\n3\n')).result.status, 'fix_required', 'the other file\'s repeat blocks while the line stands on its own file');
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: 'agent:code-reviewer', head: r.head(), reviewer: 'code-reviewer', findingsText: JSON.stringify([{ title: RAISED, file: 'src/a.js', state: 'fixed', severity: 'medium', likelihood: 'plausible', affects: 'internal', cost: 'bounded' }]) });
  const after = await run([inB], '1\n2\n3\n4\n');
  assert.equal(after.result.status, 'fix_required', 'it still blocks once the line\'s own file is fixed');
  assert.deepEqual(after.record.ruled ?? [], []);
});

test('every hold keys on the id a ruling names: on a record with no text, a fixed listing ends only the waiver that names it', () => {
  const waiver = (id, ruled) => ({ id, mint: '0000000a', ruled_id: ruled, file: 'src/a.js', severity: 'medium', settled_severity: 'medium', residual: true, ended: true, from: 'residual' });
  const state = { ...emptyState(7, 'o/r'), passes: {
    'engine:codex-local': { head: 'h', list: [], carried: [waiver('R2-3', 'R1-1'), waiver('R2-4', 'R1-2')] },
    'agent:code-reviewer': { head: 'h', list: [{ id: 'R1-1', file: 'src/a.js', state: 'fixed', severity: 'medium' }] },
  } };
  assert.equal(heldWaiverOf(state)?.ruled_id, 'R1-2', 'the waiver no listing names still holds');
  const problem = reviewProblem({ ...state, outcome: { status: 'received', head: 'a'.repeat(40) } }, 'a'.repeat(40));
  assert.match(problem, /an accepted residual waived finding R1-2, above low severity and no listing holds it fixed/u, 'the hold names the id where it has no text');
  state.passes['agent:code-reviewer'].list.push({ id: 'R1-2', file: 'src/a.js', state: 'fixed', severity: 'medium' });
  assert.equal(heldWaiverOf(state), null);
  // With no ids and no text, nothing a listing holds can match: the hold stays.
  const bare = { ...emptyState(7, 'o/r'), passes: { p: { head: 'h', list: [{ file: 'src/a.js', state: 'fixed' }], carried: [{ file: 'src/a.js', severity: 'medium', residual: true, ended: true }] } } };
  assert.ok(heldWaiverOf(bare));
  assert.deepEqual(ruledLines(state).length, 0, 'every waiver ended with a listing: no line');
});

test('the auto-merge gate judges only the waivers the body still accepts: one the body dropped stops holding once the review of the head re-weighed it (#623)', () => {
  const HEAD = 'b'.repeat(40);
  const OLDER = 'c'.repeat(40);
  const RESIDUAL_TEXT = 'Preserve citations: only `cites` is a citation';
  // As #623's record held it: the body dropped the residual, so the pass that reviewed the head carries it ended.
  const ended = { id: 'R5-11', mint: 'eb765f86', title: 'Preserve citations', already_ruled: 'Preserve citations', from: 'residual', severity: 'medium', settled_severity: 'medium', residual: RESIDUAL_TEXT, ended: true, file: 'src/a.js', line: 3, ruled_id: 'R1-1' };
  const { ended: _ended, ...standing } = ended;
  // The finding index names the pass that raised each finding: the release reads the ended copy on that pass only.
  const index = { 'R1-1': { id: 'R1-1', title: 'Preserve citations', file: 'src/a.js', severity: 'medium', state: 'accepted', pass: 'engine:codex-local' } };
  // A round entry keeps each raised finding, which a residual line names by the review pass's own rules (raisedOf).
  const raised = (...findings) => [{ head: OLDER, findings: [{ title: 'Preserve citations', file: 'src/a.js', line: 3, severity: 'medium' }, ...findings] }];
  const record = (passes, more = {}, rounds = raised()) => ({ ...emptyState(7, 'o/r'), index: { ...index, ...more }, rounds, passes, outcome: { status: 'received', head: HEAD, at: '2026-11-24T11:31:20.832Z' } });
  const bodyWith = (lines) => `## Summary\n\nx\n\n## Accepted residuals\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`;
  const dropped = { accepts: bodyAccepts(bodyWith(['Another: reason']), undefined) };
  const gate = (state, reads = dropped) => reviewProblem(state, HEAD, {}, reads);
  const onHead = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] }, 'engine:pr-bot': { head: HEAD, bot: true } });
  assert.equal(gate(onHead), null, 'the body dropped it, and the review of the head was given it to weigh again');
  assert.equal(heldWaiverOf(onHead, { head: HEAD, ...dropped }), null);
  assert.match(reviewProblem(onHead, HEAD) ?? '', /and no listing holds it fixed, so the merge waits for the Human$/u, 'with no body read, the hold stays');
  assert.ok(heldWaiverOf(onHead), 'as a judge\'s verdict at the round cap reads it, the hold stays');
  for (const line of [RESIDUAL_TEXT, 'Preserve citations: reworded, the same finding']) {
    assert.match(gate(onHead, { accepts: bodyAccepts(bodyWith([line]), undefined) }) ?? '', /no listing holds it fixed/u, `a body that still lists it holds, whatever ended it on the pass: ${line}`);
  }
  const past = bodyWith([...Array.from({ length: MAX_RESIDUALS }, (_, i) => `Unrelated ${i}: why`), RESIDUAL_TEXT]);
  assert.ok(gate(onHead, { accepts: bodyAccepts(past, undefined) }), 'past the residual limit, the body still lists it');
  assert.ok(gate(onHead, { accepts: bodyAccepts(`## Residuals\n\n- ${RESIDUAL_TEXT}\n`, 'Residuals') }), 'under the team\'s own section');
  const earlier = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] }, 'agent:code-reviewer': { head: OLDER, list: [], ruled: [standing] } });
  assert.equal(gate(earlier), null, 'an earlier head\'s standing entry of that finding ends with it');
  const stillOffered = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [standing] } });
  assert.match(gate(stillOffered) ?? '', /^the accepted residual "Preserve citations: only `cites` is a citation" waived a finding above low severity, so the merge waits for the Human$/u, 'a waiver the head\'s pass still carries holds');
  const notReweighed = record({ 'engine:codex-local': { head: OLDER, list: [], carried: [ended] } });
  assert.match(gate(notReweighed) ?? '', /no listing holds it fixed/u, 'ended on another head only: no review of this head weighed it');
  const another = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [{ ...ended, ruled_id: 'R1-2', id: 'R5-12' }] }, 'agent:code-reviewer': { head: OLDER, list: [], ruled: [standing] } });
  assert.ok(gate(another), 'the head ended another finding, not this one');
  // Only the pass that raised it, over its file, on this head: never a slice over other files, nor a slice result reused
  // from an earlier head while a slice for an unrelated file ran on this one.
  const slices = record({ 'engine:codex-local#2': { head: HEAD, list: [], files: ['src/b.js'], carried: [ended] }, 'engine:codex-local': { head: OLDER, list: [], files: ['src/a.js'], ruled: [standing] } });
  assert.ok(gate(slices), 'another slice ran on the head, and the one that raised it was reused from an earlier head');
  const narrowed = record({ 'engine:codex-local': { head: HEAD, list: [], files: ['src/b.js'], carried: [ended] } });
  assert.ok(gate(narrowed), 'the raising pass ran over other files on this head');
  const covering = record({ 'engine:codex-local': { head: HEAD, list: [], files: ['src/a.js', 'src/b.js'], carried: [ended] } });
  assert.equal(gate(covering), null, 'it ran over the finding\'s file');
  assert.ok(gate(record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] } }, { 'R1-1': { ...index['R1-1'], pass: 'agent:docs-reviewer' } })), 'another pass raised it');
  assert.ok(gate({ ...onHead, index: {} }), 'no index entry names who raised it');
  // The index files the carried copy under the pass that wrote it: the copy's own id never names the raiser.
  const crossOnly = record({ 'engine:codex-local:cross': { head: HEAD, list: [], carried: [ended] }, 'engine:codex-local#1': { head: OLDER, list: [], files: ['src/a.js'], ruled: [standing] } },
    { 'R1-1': { ...index['R1-1'], pass: 'engine:codex-local#1' }, 'R5-11': { id: 'R5-11', title: 'Preserve citations', file: 'src/a.js', severity: 'medium', state: 'accepted', pass: 'engine:codex-local:cross' } });
  assert.ok(gate(crossOnly), 'a cross pass on the head carries it, and the slice that raised it was reused from an earlier head');
  const { ruled_id: _ruled, ...unnamed } = ended;
  assert.ok(gate(record({ 'engine:codex-local': { head: HEAD, list: [], carried: [unnamed] } }, { 'R5-11': { ...index['R1-1'], id: 'R5-11' } })), 'no ruling id: no raiser');
  // A line names a finding as the review pass reads it (namedBy over raisedOf): the longest title wins, a title needs a
  // reason, and a title raised in two files is named only where the line holds the path.
  const longer = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] } }, {}, raised({ title: 'Preserve citations: ordering', file: 'src/a.js', line: 9, severity: 'low' }));
  assert.equal(gate(longer, { accepts: bodyAccepts(bodyWith(['Preserve citations: ordering: needs follow-up']), undefined) }), null, 'the longer title takes the line');
  assert.ok(gate(longer, { accepts: bodyAccepts(bodyWith(['Preserve citations: still waived, for a reason']), undefined) }));
  assert.equal(gate(onHead, { accepts: bodyAccepts(bodyWith(['Preserve citations:']), undefined) }), null, 'the title and a colon alone name nothing');
  const twinRecord = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] } }, {}, raised({ title: 'Preserve citations', file: 'src/z.js', line: 1, severity: 'medium' }));
  assert.equal(gate(twinRecord, { accepts: bodyAccepts(bodyWith(['Preserve citations: src/z.js keeps it, for a reason']), undefined) }), null, 'a line for the other file keeps this one dropped');
  assert.ok(gate(twinRecord, { accepts: bodyAccepts(bodyWith(['Preserve citations: src/a.js keeps it, for a reason']), undefined) }), 'a line holding this file\'s path still lists it');
  assert.equal(gate(twinRecord, { accepts: bodyAccepts(bodyWith(['Preserve citations: kept, for a reason']), undefined) }), null, 'a line with no path names neither, as the review pass reads it');
  assert.ok(gate(twinRecord, { accepts: bodyAccepts(bodyWith([RESIDUAL_TEXT]), undefined) }), 'the residual\'s own text still lists it');
  assert.ok(gate(twinRecord, { accepts: bodyAccepts(bodyWith(['Preserve citations (src/a.js): kept, for a reason']), undefined) }), 'the file form for this file still lists it');
  assert.equal(gate(twinRecord, { accepts: bodyAccepts(bodyWith(['Preserve citations (src/z.js): kept, for a reason']), undefined) }), null, 'the file form for the other file keeps this one dropped');
  const lost = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended] } }, {}, [{ head: OLDER, findings: null }]);
  assert.ok(gate(lost, { accepts: bodyAccepts(bodyWith(['Preserve citations: a reworded reason']), undefined) }), 'a round that kept no findings loses no hold: the waiver names its own finding');
  assert.equal(gate(lost), null, 'and a body that dropped it still lets it go');
  // Two lost findings of one title in two files: a line resolves by path over both together, as the review pass would.
  const second = { ...ended, id: 'R5-12', ruled_id: 'R1-9', file: 'src/z.js', residual: 'Preserve citations: the other file' };
  const bothLost = record({ 'engine:codex-local': { head: HEAD, list: [], carried: [ended, second] } }, { 'R1-9': { ...index['R1-1'], id: 'R1-9', file: 'src/z.js' } }, [{ head: OLDER, findings: null }]);
  assert.match(gate(bothLost, { accepts: bodyAccepts(bodyWith(['Preserve citations: src/z.js, reworded']), undefined) }) ?? '', /the other file/u, 'a line for the second file holds the second alone');
  assert.equal(gate(bothLost, { accepts: bodyAccepts(bodyWith(['Preserve citations: reworded, with no path']), undefined) }), null, 'a line with no path names neither');
  let reads = 0;
  assert.equal(reviewProblem(stillOffered, HEAD, {}, { accepts: () => { reads += 1; return false; } }) !== null, true);
  assert.equal(reads, 0, 'the body is read only for a waiver the head\'s pass ended');
  assert.throws(() => reviewProblem(onHead, HEAD, {}, { accepts: () => { throw new Error('could not read the body'); } }), /could not read the body/u);
});

test('splitRuled keeps a repeat`s security flag, so a low security finding a residual waives posts no place', () => {
  const settled = settledEntries({ priorFindings: [], acceptedResiduals: ['Token in the log'] });
  const split = splitRuled([{ file: 'src/a.js', line: 2, title: 'Token logged', body: 'b', severity: 'low', security: true, already_ruled: 'Token in the log' }], settled);
  assert.deepEqual([split.ruled.length, split.ruled[0].security], [1, true]);
  const head = 'a'.repeat(40);
  const state = { ...emptyState(7, 'o/r'), rounds: [{ head }], planNote: { head, passes: { 'engine:codex-local': { stage: 'independent', reviewer: 'codex-local', security: false } }, pairs: [] } };
  const recorded = recordFindings(state, 'engine:codex-local', { head, list: [], ruled: split.ruled }, { mint: true, paths: { tracked: () => true, lines: () => 10 } });
  assert.equal(recorded.ruled[0].security, true, 'no earlier security finding seeds it: the flag does');
  const { copy } = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, names: [] });
  assert.deepEqual([copy.passes['engine:codex-local'].ruled[0].file, copy.passes['engine:codex-local'].ruled[0].line], [undefined, undefined]);
});


test('passInput: the open entries listed to a pass reach it with their ids, a cut`s handed-on entry too, and the prompt asks for the id back', () => {
  const head = 'h2';
  const state = { ...emptyState(7, 'o/r'), floored: true, rounds: [{ head: 'h1' }] };
  const old = 'slice:codex-local:aaaaaaaaaa';
  recordFindings(state, old, { head: 'h1', reviewer: 'codex-local', list: [{ title: 'Moved along', file: 'a.js', line: 2, body: 'why', severity: 'medium' }] }, { mint: true, paths: { tracked: () => true, lines: () => 50 }, stage: 'independent' });
  const id = state.passes[old].list[0].id;
  const pass = { id: 'slice:codex-local:bbbbbbbbbb', reviewer: 'codex-local', files: ['a.js'] };
  const map = { 'codex-local': { kind: 'exec' } };
  const s = { ...context({ state, map, info: { body: '' } }), head, plan: { flows: [], stages: [{ name: 'independent', passes: [pass] }] } };
  const input = passInput(s, pass, { name: 'independent', passes: [pass] });
  const [listed] = input.priorFindings;
  assert.equal(listed.id, state.passes[old].list[0].id, 'the id it carries is the recorded finding`s own');
  assert.deepEqual(listed, { id, title: 'Moved along', file: 'a.js', line: 2, body: 'why', severity: 'medium', state: 'open' }, 'with its id and its text, and none of the engine`s other keys');
  assert.deepEqual(contextFindings([{ id, mint: '00000001', title: 't', state: 'open', security: true }], new Set([id])), [{ id, title: 't', state: 'open' }]);
  assert.deepEqual(contextFindings([{ id, mint: '00000001', title: 't', state: 'open' }]), [{ title: 't', state: 'open' }], 'an id not listed to the pass is not shown');
  assert.match(reviewPrompt(input), /A `priorFindings` entry with an `id` is a finding this review already raised/u);
  const agent = passInput({ ...s, plan: { flows: [], stages: [{ name: 'independent', passes: [{ ...pass, reviewer: 'code-reviewer' }] }] } }, { ...pass, reviewer: 'code-reviewer', kind: 'agent' }, { name: 'independent', passes: [] });
  assert.deepEqual(agent.priorFindings, [], 'another reviewer`s pass is listed none of it');
});


test('passInput shows an id only on the findings listed to the pass: one of its last list closed as fixed, and one listed to another pass, reach it as context with no id', () => {
  const state = { ...emptyState(7, 'o/r'), floored: true, rounds: [{ head: 'h1' }] };
  const mine = { id: 'slice:codex-local:aaaaaaaaaa', reviewer: 'codex-local', files: ['a.js', 'b.js'] };
  const other = { id: 'slice:codex-local:bbbbbbbbbb', reviewer: 'codex-local', files: ['b.js'] };
  const paths = { tracked: () => true, lines: () => 50 };
  recordFindings(state, mine.id, { head: 'h1', reviewer: 'codex-local', files: ['a.js', 'b.js'], list: [
    { title: 'Still open', file: 'a.js', line: 2, body: 'b', severity: 'medium' },
    { title: 'Fixed since', file: 'a.js', line: 4, body: 'b', severity: 'medium', state: 'fixed' },
    { title: 'Handed on', file: 'b.js', line: 6, body: 'b', severity: 'medium' },
  ] }, { mint: true, paths, stage: 'independent' });
  const [open, fixed, handed] = state.passes[mine.id].list.map((each) => each.id);
  state.index[handed].pass = other.id;
  const stage = { name: 'independent', passes: [mine, other] };
  const s = { ...context({ state, map: { 'codex-local': { kind: 'exec' } }, info: { body: '' } }), head: 'h2', plan: { flows: [], stages: [stage] } };
  for (const [label, input] of [['exec', passInput(s, mine, stage)], ['agent', passInput({ ...s, map: { 'codex-local': { kind: 'agent' } } }, { ...mine, kind: 'agent' }, stage)]]) {
    const byTitle = Object.fromEntries(input.priorFindings.filter((each) => each.file && !each.already_ruled).map((each) => [each.title, each.id]));
    assert.deepEqual(byTitle, { 'Still open': open, 'Fixed since': undefined, 'Handed on': undefined }, label);
  }
  assert.equal(state.index[fixed].state, 'fixed');
  assert.deepEqual(passInput(s, other, stage).priorFindings.map((each) => [each.title, each.id]), [['Handed on', handed]], 'the pass it is listed to sees its id');
});
