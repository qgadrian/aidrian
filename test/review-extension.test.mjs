import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { DEFAULT_REVIEWER, exitCodeFor, runAwaitReview } from '../plugins/aidrian/lib/pr-await-review.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { extensionSummary, formatExtensions } from '../plugins/aidrian/lib/report-reviews.mjs';
import {
  askQuestion, atCap, BLOAT_MIN_LINES, botRounds, buildHistory, findingTitle, grantedRounds, normalizeTitle, ownDelta, parseExtend, recordHuman, recordVerdict, retireChecks, revalidate, runExtend, signals,
} from '../plugins/aidrian/lib/review/extension.mjs';
import { listedTo, recordFindings, twinMatch } from '../plugins/aidrian/lib/review/findings.mjs';
import { emptyState, HELD_LINE, heldRevision, readLocalState, recordFile, stateFromComment, summaryBody, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { approved, check, mismatch, transcriptAnswers } from '../plugins/aidrian/lib/rules/review-extend.mjs';
import { transcriptTyped } from '../plugins/aidrian/lib/rules/review-extend.mjs';
import { promptEntry } from '../plugins/aidrian/lib/transcript-prompts.mjs';
import { cliScript, cliScriptWordsFirst, inlineForms, pythonBrief, tableScript, tableScriptWordsFirst, textOnly } from './inline-script-forms.mjs';

test('Stop, reply and strict typed-grant policies retain their distinct provenance', () => {
  const base = { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', message: { content: 'grant up to 5 review rounds on acme/notes#7' } };
  for (const [extra, expected] of [
    [{}, [true, true, true]],
    [{ origin: undefined }, [true, true, false]],
    [{ origin: { kind: 'agent' } }, [false, true, false]],
    [{ isMeta: true }, [false, false, false]],
    [{ isSidechain: true }, [false, true, false]],
    [{ isCompactSummary: true }, [false, true, false]],
    [{ toolUseResult: null }, [true, true, false]],
    [{ message: { content: [] } }, [false, false, true]],
    [{ message: { content: [{ type: 'text', text: '[Request interrupted]' }] } }, [false, false, true]],
    [{ type: 'attachment', attachment: { type: 'queued_command' } }, [true, false, false]],
  ]) {
    const entry = { ...base, ...extra };
    assert.deepEqual(['stop', 'reply', 'strict'].map(policy => promptEntry(entry, policy)), expected);
    assert.equal(transcriptTyped(JSON.stringify(entry)).length, Number(expected[2]));
  }
});

// A summary written on a private repository, from inside the team, whose checks pass every string: these tests read
// the whole record back (test/review-state.test.mjs holds what other readings post).
const OPEN = { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } };
// What a fake forge answers for a private repository and a pull request from inside the team (publish.mjs readReading).
const PRIVATE_PR = { visibility: () => 'PRIVATE' };
const INSIDE = { author_association: 'MEMBER', base: { ref: 'main', repo: { fork: false } } };

const finding = (file, line, title) => ({ file, line, title });
const round = (n, head, findings, fix = null) => ({ round: n, head, open: findings.length, findings, fix });

test('signals: converging is fewer open findings than the round before, and anything else is a red flag', () => {
  const fewer = signals({ rounds: [round(1, 'a', [finding('x.js', 1, 'one'), finding('y.js', 9, 'two')]), round(2, 'b', [finding('z.js', 40, 'three')])] });
  assert.equal(fewer.converging, true);
  assert.ok(!fewer.reasons.some((reason) => reason.startsWith('not converging')));
  const same = signals({ rounds: [round(1, 'a', [finding('x.js', 1, 'first problem')]), round(2, 'b', [finding('z.js', 40, 'another thing')])] });
  assert.equal(same.converging, false);
  assert.match(same.reasons[0], /^not converging: round 2 left 1 open finding, round 1 left 1$/u);
  assert.equal(signals({ rounds: [round(1, 'a', [])] }).converging, null, 'one round has no trend');
});

test('signals: a round whose count is a floor decides converging only where the floor proves it', () => {
  const floor = (n, head, open) => ({ round: n, head, open, floor: true, findings: null, fix: null });
  const two = [finding('x.js', 1, 'one'), finding('y.js', 9, 'two')];
  // A bot answer counted as one, then two itemized findings: the bot round may have held three.
  const afterFloor = signals({ rounds: [round(1, 'a', two), floor(2, 'b', 1), round(3, 'c', two)] });
  assert.equal(afterFloor.converging, null);
  assert.ok(afterFloor.unknown.includes('converging'));
  assert.ok(!afterFloor.reasons.some((reason) => reason.startsWith('not converging')));
  assert.equal(signals({ rounds: [floor(1, 'a', 3), round(2, 'b', two)] }).converging, true, 'two exact under a floor of three is fewer');
  const atLeast = signals({ rounds: [round(1, 'a', two), floor(2, 'b', 2)] });
  assert.equal(atLeast.converging, false, 'a floor at the previous exact count is not converging');
  assert.match(atLeast.reasons[0], /^not converging: round 2 left 2 open findings, round 1 left 2$/u);
  assert.equal(signals({ rounds: [round(1, 'a', two), floor(2, 'b', 1)] }).converging, null, 'a floor under an exact count cannot tell');
  assert.equal(signals({ rounds: [floor(1, 'a', 2), floor(2, 'b', 1)] }).converging, null, 'two floors cannot tell');
});

test('signals: looping is a finding back at the same place, or under the same title, after a fix', () => {
  const place = signals({ rounds: [round(1, 'a', [finding('src/a.js', 10, 'null check missing'), finding('src/b.js', 1, 'other')]), round(2, 'b', [{ ...finding('src/a.js', 12, 'race on save'), id: 'R2-3' }])] });
  assert.deepEqual([place.looping, place.evidence.looping[0].match, place.evidence.looping[0].earlier_round, place.evidence.looping[0].id], [true, 'place', 1, 'R2-3']);
  // A reason names the finding by its id, never by its title.
  assert.match(place.reasons.find((reason) => reason.startsWith('looping')), /such as R2-3 at src\/a\.js:12 in round 2, first in round 1/u);
  assert.doesNotMatch(place.reasons.find((reason) => reason.startsWith('looping')), /race on save/u);
  const title = signals({ rounds: [round(1, 'a', [finding('src/a.js', 10, '**Guard the `refund` total**'), finding('q.js', 1, 'q')]), round(2, 'b', [finding('src/c.js', 99, 'guard the refund total')])] });
  assert.deepEqual([title.looping, title.evidence.looping[0].match], [true, 'title']);
  const fresh = signals({ rounds: [round(1, 'a', [finding('src/a.js', 10, 'null check'), finding('q.js', 1, 'q')]), round(2, 'b', [finding('src/a.js', 30, 'race on save')])] });
  assert.equal(fresh.looping, false, 'a new finding in the same file, far away, is not the same place');
  const noFix = signals({ rounds: [round(1, 'a', [finding('src/a.js', 10, 'null check'), finding('q.js', 1, 'q')]), round(2, 'a', [finding('src/a.js', 10, 'null check')])] });
  assert.equal(noFix.looping, false, 'the same head again had no fix between');
  assert.equal(signals({ rounds: [{ round: 1, head: 'a', open: 2, findings: null }, { round: 2, head: 'b', open: 1, findings: null }] }).looping, null, 'counts alone cannot tell');
});

// The issue's sequence: one repository-binding finding back in three rounds at lines 49, 42 and 72, each time under a
// new title and a new id, its body reworded.
const BOUND = [
  [49, 'R1-1', 'Remote reader ignores the repo flag', 'The remote reader binds every request to the origin repository instead of the repository passed by the caller; resolve the repository from the caller\'s argument before building the request.'],
  [42, 'R2-1', 'Calls always target origin', 'Every request the remote reader builds still binds to the origin repository, not the repository the caller passed; resolve the repository from the caller argument first.'],
  [72, 'R3-1', 'Binding to the wrong project', 'Binding: requests from the remote reader reach the origin repository whatever repository the caller passed. Resolve the repository from the caller\'s argument before any request is built.'],
];
const boundRounds = (withBody) => BOUND.map(([line, id, title, body], k) => round(k + 1, 'abc'[k], [{ id, file: 'src/remote.mjs', line, title, ...(withBody ? { excerpt: body } : {}) }]));

test('signals: a finding reworded at a moved line in the same file loops by its body', () => {
  const titles = new Set(BOUND.map(([, , title]) => normalizeTitle(title)));
  assert.equal(titles.size, 3, 'three titles, no two the same words');
  const looped = signals({ rounds: boundRounds(true) });
  assert.equal(looped.looping, true);
  assert.deepEqual(looped.evidence.looping.map((each) => [each.round, each.earlier_round, each.id, each.match]), [[2, 1, 'R2-1', 'body'], [3, 1, 'R3-1', 'body']]);
  assert.ok(looped.evidence.looping.every((each) => !('body' in each) && !('excerpt' in each)), 'the evidence names the finding, never its body');
  assert.equal(signals({ rounds: boundRounds(false) }).looping, false, 'without the bodies nothing ties them: the body decides');
});

test('twinMatch by body: the same file, at least 6 words of five letters or more, and 60% of the smaller body shared', () => {
  const ten = 'apple banana cherry damson elderberry guava lemon mango melon olive';
  const at = (line, body, file = 'src/a.js') => ({ file, line, title: line < 50 ? 'Unchecked input' : 'Stale cache', excerpt: body });
  assert.equal(twinMatch(at(1, ten), at(90, 'apple banana cherry damson elderberry guava peach plums quince raisin')), 'body', 'six of ten shared is 60%');
  assert.equal(twinMatch(at(1, ten), at(90, 'apple banana cherry damson elderberry peach plums quince raisin sultana')), null, 'five of ten shared is under 60%');
  assert.equal(twinMatch(at(1, ten), at(90, ten, 'src/b.js')), null, 'the same body in another file');
  assert.equal(twinMatch(at(1, ten), { file: 'src/a.js', line: 90, title: 'other' }), null, 'a finding with no body');
  assert.equal(twinMatch(at(1, ten, null), at(90, ten, null)), null, 'no file');
  const five = 'apple banana cherry damson elderberry with this that from when';
  assert.equal(twinMatch(at(1, five), at(90, five)), null, 'a body under 6 words of five letters matches nothing');
  assert.equal(twinMatch(at(1, `${five} guava`), at(90, `${five} guava`)), 'body', 'six such words are enough');
  // A word counts its letters: six shared ids pair nothing (R4-11), while the same bodies' real words still do.
  const ids = '10231 10232 10233 10234 10235 10236';
  assert.equal(twinMatch(at(1, `retry loop drops ${ids}`), at(90, `invoice total wrong ${ids}`)), null, 'shared numeric ids alone');
  assert.equal(twinMatch(at(1, `${ten} ${ids}`), at(90, `${ten} ${ids}`)), 'body', 'real words beside the ids');
  // The earlier pairings keep their order when the bodies match too.
  assert.equal(twinMatch({ ...at(1, ten), id: 'R1-1' }, { ...at(90, ten), id: 'R1-1' }), 'id');
  assert.equal(twinMatch(at(1, ten), at(3, ten)), 'place');
  assert.equal(twinMatch({ ...at(1, ten), title: 'Same words' }, { ...at(90, ten), title: 'same WORDS' }), 'title');
});

test('the judge`s copy of the round history carries no finding body; the signals still read it', () => {
  const history = () => ({ ...passing(), rounds: boundRounds(true) });
  const check = atCap({ state: emptyState(7, 'o/r'), source: 'plan', round: 3, head: 'c', policy: { mode: 'ask', max: 2 }, history, pr: 7 });
  assert.equal(check.status, 'extension_check');
  assert.deepEqual(check.extension.history.map((each) => each.findings.map((finding) => Object.keys(finding).includes('excerpt'))), [[false], [false], [false]]);
  assert.deepEqual(check.extension.history.map((each) => each.findings[0].id), ['R1-1', 'R2-1', 'R3-1']);
  assert.equal(check.extension.signals.looping, true, 'the signals read the bodies before the copy drops them');
});

test('signals: drifting is a later finding outside the files the pull request first changed', () => {
  const rounds = [round(1, 'a', [finding('src/a.js', 1, 'one'), finding('lib/caller.js', 5, 'two')]), round(2, 'b', [finding('src/new-helper.js', 3, 'three')])];
  const drift = signals({ rounds, originalFiles: ['src/a.js'] });
  assert.deepEqual([drift.drifting, drift.evidence.drifting.map((each) => each.file)], [true, ['src/new-helper.js']]);
  assert.match(drift.reasons.find((reason) => reason.startsWith('drifting')), /after round 1 sit outside the files the pull request first changed, such as src\/new-helper\.js/u);
  const inside = signals({ rounds, originalFiles: ['src/a.js', 'src/new-helper.js'] });
  assert.equal(inside.drifting, false, 'round 1 may name a caller; only later rounds drift');
  assert.equal(signals({ rounds }).drifting, null, 'no original diff, no verdict');
});

test('signals: bloating is fixes adding more than half the first diff, and never under the line floor', () => {
  const rounds = (added) => [round(1, 'a', [finding('a.js', 1, 'x'), finding('a.js', 50, 'y')], { added, removed: 0, files: ['a.js'] }), round(2, 'b', [finding('a.js', 90, 'z')], { added: 0, removed: 0, files: [] })];
  const big = signals({ rounds: rounds(120), originalAdded: 200 });
  assert.deepEqual([big.bloating, big.evidence.bloating], [true, { fix_added: 120, fix_added_all: 120, original_added: 200, limit: 100 }]);
  assert.match(big.reasons.find((reason) => reason.startsWith('bloating')), /added 120 lines of code, past 100 \(50% of the 200 lines/u);
  assert.equal(signals({ rounds: rounds(90), originalAdded: 200 }).bloating, false);
  assert.equal(signals({ rounds: rounds(BLOAT_MIN_LINES), originalAdded: 10 }).bloating, false, 'a small change may need a fix its own size');
  assert.equal(signals({ rounds: rounds(BLOAT_MIN_LINES + 1), originalAdded: 10 }).bloating, true);
});

test('signals: doc lines a fix adds are no bloat; only code_added counts', () => {
  const docs = [round(1, 'a', [finding('a.md', 1, 'x')], { added: 601, code_added: 0, removed: 0, files: ['a.md'] }), round(2, 'b', [], { added: 0, code_added: 0, removed: 0, files: [] })];
  const read = signals({ rounds: docs, originalAdded: 454 });
  assert.deepEqual([read.bloating, read.evidence.bloating], [false, { fix_added: 0, fix_added_all: 601, original_added: 454, limit: 227 }]);
});

test('signals: a history with no readable signal stops', () => {
  const blind = signals({ rounds: [{ round: 1, head: null, open: null, findings: null, fix: null }] });
  assert.deepEqual(blind.unknown, ['converging', 'looping', 'drifting', 'bloating']);
  assert.match(blind.reasons.at(-1), /^no signal could be read/u);
});

test('titles: markup, badges, and word order do not make two titles different', () => {
  assert.equal(normalizeTitle('**<sub>![P1 Badge](https://x)</sub> Guard the `refund` total**'), normalizeTitle('total: guard the refund'));
  assert.equal(findingTitle('**<sub><sub>![P2 Badge](https://img)</sub></sub>  Keep the cap**\n\nbody'), 'Keep the cap');
  const rounds = botRounds(
    [{ id: 2, user: { login: 'bot' }, submitted_at: '2026-01-02', commit_id: 'bbb' }, { id: 1, user: { login: 'bot' }, submitted_at: '2026-01-01', commit_id: 'aaa' }, { id: 3, user: { login: 'person' }, submitted_at: '2026-01-03' }],
    [{ pull_request_review_id: 1, path: 'a.js', line: 4, body: 'One' }, { pull_request_review_id: 1, path: 'a.js', line: 4, body: 'reply', in_reply_to_id: 9 }, { pull_request_review_id: 2, path: 'b.js', original_line: 7, body: 'Two' }],
    'bot',
  );
  assert.deepEqual(rounds, [
    { round: 1, head: 'aaa', open: 1, findings: [{ title: 'One', file: 'a.js', line: 4 }] },
    { round: 2, head: 'bbb', open: 1, findings: [{ title: 'Two', file: 'b.js', line: 7 }] },
  ]);
  // A review whose findings sit in its body holds at least one: one inline finding after it cannot tell.
  const bare = botRounds(
    [{ id: 1, user: { login: 'bot' }, submitted_at: '2026-01-01', commit_id: 'aaa' }, { id: 2, user: { login: 'bot' }, submitted_at: '2026-01-02', commit_id: 'bbb' }],
    [{ pull_request_review_id: 2, path: 'b.js', line: 7, body: 'Two' }],
    'bot',
  );
  assert.deepEqual(bare[0], { round: 1, head: 'aaa', open: 1, floor: true, findings: null });
  assert.equal(signals({ rounds: bare }).converging, null);
  // Two body-only reviews and no diff to read: no signal, which is a red flag itself.
  const blind = botRounds([{ id: 1, user: { login: 'bot' }, submitted_at: '2026-01-01', commit_id: 'aaa' }, { id: 2, user: { login: 'bot' }, submitted_at: '2026-01-02', commit_id: 'bbb' }], [], 'bot');
  assert.deepEqual(signals({ rounds: blind }).unknown, ['converging', 'looping', 'drifting', 'bloating']);
  // An approval with no inline comment is an exact zero: after one finding, it converges.
  const approved = botRounds(
    [{ id: 1, user: { login: 'bot' }, submitted_at: '2026-01-01', commit_id: 'aaa' }, { id: 2, user: { login: 'bot' }, submitted_at: '2026-01-02', commit_id: 'bbb', state: 'APPROVED' }],
    [{ pull_request_review_id: 1, path: 'a.js', line: 4, body: 'One' }],
    'bot',
  );
  assert.deepEqual(approved[1], { round: 2, head: 'bbb', open: 0, findings: [] });
  assert.equal(signals({ rounds: approved }).converging, true);
});

const passing = () => ({ rounds: [round(1, 'a', [finding('a.js', 1, 'one'), finding('a.js', 50, 'two')]), round(2, 'b', [finding('a.js', 90, 'three')])], originalFiles: ['a.js'], originalAdded: 10, files: ['a.js'] });

test('atCap: off, and the ceiling, stop without reading the history; a grant counts only as its mode allows', () => {
  const unread = () => assert.fail('the history is not read');
  const state = emptyState(7, 'o/r');
  assert.deepEqual(atCap({ state, source: 'plan', round: 3, head: 'h', policy: { mode: 'off', max: 2 }, history: unread, pr: 7 }), { status: 'round_limit', extension: { status: 'off', mode: 'off' } });
  state.extensions = [{ source: 'plan', round: 3, status: 'granted', by: 'judge' }, { source: 'bot', round: 3, status: 'granted', by: 'judge' }];
  assert.equal(grantedRounds(state, 'plan', { mode: 'auto', max: 2 }), 1);
  assert.equal(grantedRounds(state, 'plan', { mode: 'ask', max: 2 }), 0, 'under "ask" a grant needs the Human');
  assert.equal(grantedRounds(state, 'plan', { mode: 'auto', max: 0 }), 0, 'the ceiling clamps');
  const ceiling = atCap({ state, source: 'plan', round: 4, head: 'h', policy: { mode: 'auto', max: 1 }, history: unread, pr: 7 });
  assert.deepEqual([ceiling.status, ceiling.extension.by], ['round_limit', 'ceiling']);
  // With the repository known, a round_limit carries the one question the review-rounds rule reads as the grant.
  const named = atCap({ state, source: 'plan', round: 4, head: 'h', policy: { mode: 'auto', max: 1 }, history: unread, pr: 7, repo: 'o/r', repoArg: ' --repo o/r' });
  assert.deepEqual([named.question, named.options[0], named.raise], [
    'Pull request o/r#7 reached its review-round cap. Allow one more review round, with --max-rounds 4?',
    'Approve one more round (--max-rounds 4)',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 7 --max-rounds 4 --repo o/r',
  ], 'four rounds ran, one of them granted: --max-rounds 4 plus that grant allows a fifth');
  const off = atCap({ state, source: 'bot', round: 3, head: 'h', policy: { mode: 'off', max: 2 }, history: unread, pr: 7, repo: 'o/r' });
  assert.equal(off.raise, 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 7 --request --max-rounds 4 --repo o/r');
});

// A bot decision is for the reviewer whose history it read. A checkout configured for bot B never takes bot A's
// question or grant, and a configured bot never inherits one an override, or an older version, recorded with no reviewer:
// the cap is checked afresh for it.
test('atCap, revalidate, and grantedRounds take a bot decision only for its own reviewer', () => {
  const state = emptyState(7, 'o/r');
  const asked = { source: 'bot', round: 3, head: 'h', reviewer: 'a-bot[bot]', status: 'asking', by: 'judge', reasons: ['valid'], judge: { verdict: 'extend', reason: 'valid', head: 'h', at: '2026-11-01T10:00:00.000Z' } };
  state.extensions = [asked, { source: 'bot', round: 2, head: 'g', reviewer: 'a-bot[bot]', status: 'granted', by: 'judge', reasons: [] }];
  const policy = { mode: 'auto', max: 2 };
  assert.equal(grantedRounds(state, 'bot', policy, 'a-bot[bot]'), 1);
  assert.equal(grantedRounds(state, 'bot', policy, 'b-bot[bot]'), 0, 'bot B counts no grant of bot A');
  const b = atCap({ state, source: 'bot', round: 3, head: 'h', policy: { mode: 'ask', max: 2 }, history: passing, pr: 7, reviewer: 'b-bot[bot]' });
  assert.equal(b.status, 'extension_check', 'bot B reaches its own check, not bot A`s question');
  assert.deepEqual(state.extensions.map((entry) => [entry.reviewer, entry.round, entry.status]), [['a-bot[bot]', 3, 'asking'], ['a-bot[bot]', 2, 'granted'], ['b-bot[bot]', 3, 'judging']]);
  assert.equal(revalidate({ state, source: 'bot', round: 3, head: 'moved', history: passing, reviewer: 'c-bot[bot]' }), null, 'no entry of bot C to revalidate');
  assert.equal(asked.head, 'h', 'bot A`s decision stays on its head');

  // An entry with no reviewer, as an override or an older version wrote it, is no configured bot's.
  const inherited = emptyState(7, 'o/r');
  inherited.extensions = [{ source: 'bot', round: 3, head: 'h', status: 'granted', by: 'human', reasons: [], human: { answer: 'approve' } }];
  assert.equal(grantedRounds(inherited, 'bot', { mode: 'ask', max: 2 }, DEFAULT_REVIEWER), 0);
  const fresh = atCap({ state: inherited, source: 'bot', round: 3, head: 'h', policy: { mode: 'ask', max: 2 }, history: passing, pr: 7, reviewer: DEFAULT_REVIEWER });
  assert.equal(fresh.status, 'extension_check', 'a fresh check for the configured bot');
  // The plan's entries name no reviewer, and keep matching as before.
  const plan = emptyState(7, 'o/r');
  plan.extensions = [{ source: 'plan', round: 3, status: 'granted', by: 'judge' }];
  assert.equal(grantedRounds(plan, 'plan', { mode: 'auto', max: 2 }), 1);
});

// The reviewer a bot check read rides in the summary comment's record, which another machine continues from on a
// private pull request; on a public one the record is published sanitized, the login kept. Two bots' checks waiting at
// once take a verdict or an answer only through the `--check` their commands name.
test('the published record keeps a bot check`s reviewer, and two bots` waiting checks refuse a verdict', () => {
  const state = emptyState(42, 'o/r');
  state.extensions = [
    { source: 'bot', round: 3, head: 'a'.repeat(40), reviewer: 'a-bot[bot]', status: 'judging', by: null, reasons: [] },
    { source: 'bot', round: 3, head: 'a'.repeat(40), reviewer: 'b bot; rm', status: 'stopped', by: 'judge', reasons: [] },
  ];
  for (const [where, post] of [['private', OPEN], ['public', { ...OPEN, reading: { visibility: 'PUBLIC', inside: true } }]]) {
    const read = stateFromComment(summaryBody(state, null, 'extension_check', post), 42);
    assert.equal(read.extensions[0].reviewer, 'a-bot[bot]', `${where}: the login is kept`);
    if (where === 'public') assert.equal(read.extensions[1].reviewer, undefined, 'public: anything but a login is dropped');
  }
  state.extensions.push({ source: 'bot', round: 3, head: 'a'.repeat(40), reviewer: 'c-bot[bot]', status: 'judging', by: null, reasons: [] });
  assert.throws(() => recordVerdict(state, { verdict: 'extend', reason: 'r' }), /checks bot:a-bot\[bot\] and bot:c-bot\[bot\] both wait for a verdict: name the one with --check <id>/u);
  // Each check's command names it, so each verdict lands on its own check, the other left waiting.
  const a = recordVerdict(state, { verdict: 'stop', reason: 'r', check: 'bot:a-bot[bot]' });
  assert.deepEqual([a.reviewer, a.status], ['a-bot[bot]', 'stopped']);
  assert.equal(state.extensions[2].status, 'judging', 'bot C still waits');
  assert.equal(recordVerdict(state, { verdict: 'extend', reason: 'r' }).reviewer, 'c-bot[bot]', 'one left waiting needs no --check');
  assert.throws(() => recordVerdict(state, { verdict: 'extend', reason: 'r', check: 'bot:a-bot[bot]' }), /no extension check waits for a verdict/u, 'a delayed verdict for a settled check lands on no other');
  // The judge's record command and the Human's names the check, quoted for any shell.
  const fresh = emptyState(42, 'o/r');
  const check = atCap({ state: fresh, source: 'bot', round: 3, head: 'h', policy: { mode: 'ask', max: 2 }, history: passing, pr: 42, reviewer: 'a-bot[bot]' });
  assert.match(check.dispatch[0].record, / --head h --check 'bot:a-bot\[bot\]'$/u);
  assert.deepEqual(parseExtend(['42', '--human', 'approve', '--check', 'bot:a-bot[bot]']).check, 'bot:a-bot[bot]');
  // A quote in a configured reviewer stays inside the one argument.
  const quoted = atCap({ state: emptyState(42, 'o/r'), source: 'bot', round: 3, head: 'h', policy: { mode: 'ask', max: 2 }, history: passing, pr: 42, reviewer: "o'bot" });
  assert.match(quoted.dispatch[0].record, / --check 'bot:o'\\''bot'$/u);
});

test('atCap: the judge`s verdict and the Human`s answer move one entry, and only a waiting one', () => {
  const state = emptyState(7, 'o/r');
  const rows = [];
  const first = atCap({ state, source: 'plan', round: 2, head: 'abcdef1234', policy: { mode: 'ask', max: 2 }, history: passing, pr: 7, log: (row) => rows.push(row) });
  assert.equal(first.status, 'extension_check');
  assert.throws(() => recordHuman(state, { answer: 'approve', by: 'x' }), /no extension waits for the Human/u, 'no Human answer before the judge');
  assert.throws(() => recordVerdict(state, { verdict: 'extend', reason: 'r', head: '1234567' }), /the check was for abcdef1, not 1234567/u);
  recordVerdict(state, { verdict: 'extend', reason: 'valid', head: 'abcdef1' });
  const ask = atCap({ state, source: 'plan', round: 2, head: 'abcdef1234', policy: { mode: 'ask', max: 2 }, history: passing, pr: 7 });
  assert.equal(ask.status, 'extension_ask');
  recordHuman(state, { answer: 'deny', by: 'Tester' });
  const denied = atCap({ state, source: 'plan', round: 2, head: 'abcdef1234', policy: { mode: 'ask', max: 2 }, history: passing, pr: 7 });
  assert.deepEqual([denied.status, denied.extension.status, denied.extension.by], ['round_limit', 'denied', 'human']);
  assert.deepEqual(rows, [{ event: 'review_extension', source: 'plan', round: 2, outcome: 'judging', by: null, signals: [] }]);
});

test('a check a catch-up retired reopens under the policy in force: a judge\'s extend asks or grants as that policy says', () => {
  for (const [before, after, status] of [['ask', 'auto', 'granted'], ['auto', 'ask', 'asking']]) {
    const state = emptyState(7, 'o/r');
    assert.equal(atCap({ state, source: 'plan', round: 2, head: 'b', policy: { mode: before, max: 2 }, history: passing, pr: 7 }).status, 'extension_check', before);
    retireChecks(state, { source: 'plan', head: 'c0ffee1234' });
    const [entry] = state.extensions;
    assert.deepEqual([entry.status, entry.by, entry.superseded_by], ['stopped', 'catch_up', 'c0ffee1234'], before);
    // The base branch's github.extraRounds changed meanwhile; a later step at the cap is no catch-up.
    assert.equal(atCap({ state, source: 'plan', round: 2, head: 'b', policy: { mode: after, max: 3 }, history: passing, pr: 7 }).status, 'extension_check', after);
    assert.deepEqual([entry.status, entry.mode, entry.max, entry.superseded_by], ['judging', after, 3, undefined], `${before} to ${after}: the policy in force`);
    recordVerdict(state, { verdict: 'extend', reason: 'a.js:90 was a valid high finding' });
    assert.equal(entry.status, status, `${before} to ${after}: an extend ${status === 'granted' ? 'needs no Human' : 'asks the Human'}`);
  }
});

test('atCap on a head no round reviewed: the judge is told, the question names the fix, and a stop says so', () => {
  const fix = { added: 3, removed: 1, files: ['a.js'] };
  const history = () => ({ ...passing(), rounds: [round(1, 'a', [finding('a.js', 1, 'one'), finding('a.js', 50, 'two')]), round(2, 'b', [finding('a.js', 90, 'three')], fix)] });
  const reviewed = atCap({ state: emptyState(7, 'o/r'), source: 'plan', round: 2, head: 'b', policy: { mode: 'ask', max: 2 }, history, pr: 7 });
  assert.equal(reviewed.status, 'extension_check');
  assert.ok(!('unreviewed_head' in reviewed.extension), 'the last round reviewed this head');

  const state = emptyState(7, 'o/r');
  const check = atCap({ state, source: 'plan', round: 2, head: 'c0ffee1234', policy: { mode: 'ask', max: 2 }, history, pr: 7 });
  assert.equal(check.status, 'extension_check');
  assert.deepEqual(check.extension.unreviewed_head, { head: 'c0ffee1234', from: 'b', fix });
  assert.deepEqual(state.extensions[0].unreviewed, { head: 'c0ffee1234', from: 'b' });
  assert.match(check.dispatch[0].brief, /`extension\.unreviewed_head`/u);

  recordVerdict(state, { verdict: 'extend', reason: 'a.js:90 was a valid high finding; the fix is small' });
  const ask = atCap({ state, source: 'plan', round: 2, head: 'c0ffee1234', policy: { mode: 'ask', max: 2 }, history, pr: 7 });
  assert.equal(ask.status, 'extension_ask');
  assert.match(ask.question, /fix head c0ffee1 is reviewed by no pass/u);
  assert.equal((ask.question.match(/round \d/gu) ?? []).length, 1, 'the question names one round, the one it grants');
  const answer = JSON.stringify({ type: 'user', timestamp: 't', toolUseResult: { answers: { [ask.question]: ask.options[0] } } });
  assert.equal(approved(transcriptAnswers(answer), { pr: 7, round: 3 }), true, 'the review-extend rule still reads the approval');
  assert.equal(approved(transcriptAnswers(answer), { pr: 7, round: 2 }), false);

  recordHuman(state, { answer: 'deny', by: 'Tester' });
  const denied = atCap({ state, source: 'plan', round: 2, head: 'c0ffee1234', policy: { mode: 'ask', max: 2 }, history, pr: 7 });
  assert.deepEqual([denied.status, denied.unreviewed_head], ['round_limit', true]);
  assert.match(summaryBody(state, null, 'round_limit', OPEN), /- round 2 on `c0ffee1`: denied[^\n]*\n- fix head `c0ffee1`, pushed after round 2 on `b`, is reviewed by no pass/u);
});

test('revalidate: a push that bloats an open decision sends it back to the judge with the red flag, and names the fix as unreviewed', () => {
  const bloated = () => ({ ...passing(), rounds: [round(1, 'a', [finding('a.js', 1, 'one'), finding('a.js', 50, 'two')]), round(2, 'b', [finding('a.js', 90, 'three')], { added: 100, removed: 0, files: ['a.js'] })] });
  for (const status of ['asking', 'granted']) {
    const state = emptyState(7, 'o/r');
    state.extensions = [{ source: 'plan', round: 2, head: 'b', status, by: 'judge', reasons: ['valid'], mode: 'auto', max: 2 }];
    const back = atCap({ state, source: 'plan', round: 2, head: 'c0ffee1234', policy: { mode: 'ask', max: 2 }, history: bloated, pr: 7 });
    assert.deepEqual([back.status, back.extension.by, back.extension.signals.bloating, back.extension.unreviewed_head?.head], ['extension_check', null, true, 'c0ffee1234'], status);
    assert.match(back.extension.red_flags[0], /^bloating/u, status);
    assert.equal(state.extensions[0].human, undefined, 'an approval for the head before does not carry over');
  }
});

test('atCap at the ceiling: no history is read, and lastReviewed alone says the head is a fix no round reviewed', () => {
  const unread = () => assert.fail('the history is not read');
  const atCeiling = (lastReviewed, head = 'c0ffee1234') => {
    const state = emptyState(7, 'o/r');
    state.extensions = [{ source: 'plan', round: 2, status: 'granted', by: 'judge' }];
    return [state, atCap({ state, source: 'plan', round: 3, head, policy: { mode: 'auto', max: 1 }, history: unread, lastReviewed, pr: 7 })];
  };
  const [state, fix] = atCeiling(() => 'b');
  assert.deepEqual([fix.status, fix.extension.by, fix.unreviewed_head], ['round_limit', 'ceiling', true]);
  assert.match(summaryBody(state, null, 'round_limit', OPEN), /- round 3 on `c0ffee1`: stopped by the ceiling[^\n]*\n- fix head `c0ffee1`, pushed after round 3 on `b`, is reviewed by no pass/u);
  const [, same] = atCeiling(() => 'c0ffee1234');
  assert.deepEqual([same.status, 'unreviewed_head' in same], ['round_limit', false], 'the last round reviewed this head');
});

test('the summary: a fix head a plan round reviewed since is not listed as unreviewed', () => {
  const state = emptyState(7, 'o/r');
  state.extensions = [{ source: 'plan', round: 2, head: 'c0ffee1234', status: 'stopped', by: 'judge', reasons: ['nit'], unreviewed: { head: 'c0ffee1234', from: 'b' } }];
  assert.match(summaryBody(state, null, 'round_limit', OPEN), /is reviewed by no pass/u);
  state.rounds = [{ head: 'a' }, { head: 'b' }, { head: 'c0ffee1234' }];
  assert.doesNotMatch(summaryBody(state, null, 'round_limit', OPEN), /is reviewed by no pass/u);
});

test('aidrian pr extend: its arguments are checked before anything is recorded', () => {
  assert.deepEqual(parseExtend(['#12', '--verdict', 'extend', '--reason', ' a.js:3 is real ', '--head', 'abc1234']), { pr: 12, verdict: 'extend', reason: 'a.js:3 is real', head: 'abc1234', human: null, repo: null, check: null, judge: null });
  assert.deepEqual(parseExtend(['12', '--human', 'deny']), { pr: 12, verdict: null, reason: null, head: null, human: 'deny', repo: null, check: null, judge: null });
  assert.equal(parseExtend(['12', '--human', 'deny', '--repo', 'Up/Notes']).repo, 'up/notes');
  assert.deepEqual([parseExtend(['12', '--verdict', 'land', '--reason', 'x', '--judge', 'j-1']).judge, parseExtend(['12', '--verdict', 'stop', '--reason', 'x', '--judge', 'j-1']).verdict], ['j-1', 'stop']);
  for (const [args, error] of [
    [[], /needs a pull request number/u],
    [['12'], /exactly one of --verdict or --human/u],
    [['12', '--verdict', 'extend', '--human', 'approve'], /exactly one of --verdict or --human/u],
    [['12', '--verdict', 'maybe', '--reason', 'x'], /--verdict must be extend, stop, or land/u],
    [['12', '--verdict', 'land', '--reason', 'x'], /--verdict land needs --judge with the judge's agent id/u],
    [['12', '--verdict', 'extend', '--reason', 'x', '--judge', 'j-1'], /--judge goes with --verdict land or stop/u],
    [['12', '--verdict', 'land', '--reason', 'x', '--judge', '$(id)'], /--judge must be the judge's agent id/u],
    [['12', '--human', 'deny', '--judge', 'j-1'], /--judge goes with --verdict/u],
    [['12', '--verdict', 'stop'], /--verdict needs --reason/u],
    [['12', '--verdict', 'stop', '--reason', '  '], /--verdict needs --reason/u],
    [['12', '--human', 'yes'], /--human must be approve or deny/u],
    [['12', '--human', 'approve', '--head', 'abc1234'], /--head goes with --verdict/u],
    [['12', '--verdict', 'stop', '--reason', 'x', '--head', 'main'], /--head must be a commit SHA/u],
    [['12', '--force'], /unknown argument: --force/u],
    [['12', '--reason'], /--reason needs a value/u],
  ]) assert.throws(() => parseExtend(args), error, JSON.stringify(args));
});

// A project with a review record whose round-2 check waits for the Human, and a transcript file for the hook payload.
function guarded(t, { asking = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-extend-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  const project = projectAt(dir);
  const state = emptyState(12, 'o/r');
  state.extensions = [{ source: 'plan', round: 2, head: 'abc', status: asking ? 'asking' : 'judging', judge: asking ? { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } : undefined }];
  writeLocalState(project, state);
  const transcript = path.join(dir, 'transcript.jsonl');
  const answer = (question, label, timestamp = '2026-11-01T10:05:00.000Z') => JSON.stringify({ type: 'user', timestamp, toolUseResult: { questions: [{ question }], answers: { [question]: label } } });
  const write = (...lines) => writeFileSync(transcript, `${lines.join('\n')}\n`);
  return { dir, project, transcript, answer, write, run: (command) => check(command, { cwd: dir, input: { transcript_path: transcript } }) };
}

const QUESTION = 'Pull request #12 reached its review-round cap. Grant one extra review round, round 3?';

test('the review-extend rule reads the call inside a shell string, eval, or a heredoc fed to a shell', (t) => {
  const g = guarded(t);
  g.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: QUESTION }] } }));
  for (const command of [
    'bash -c "aidrian pr extend 12 --human approve"',
    "sh -c 'aidrian pr extend 12 --human=approve'",
    'eval "aidrian pr extend 12 --human approve"',
    'eval -- "aidrian pr extend 12 --human approve"',
    "bash <<'EOF'\naidrian pr extend 12 --human approve\nEOF",
    'echo "aidrian pr extend 12 --human approve" | bash',
  ]) assert.match(g.run(command) ?? '', /holds no such answer/u, command);
  assert.equal(g.run("bash -c 'echo hi'"), null, 'an ordinary shell string');
  assert.equal(g.run('bash -c "aidrian pr extend 12 --human deny"'), null, 'deny always runs, wrapped too');
  g.write(g.answer(QUESTION, 'Approve round 3'));
  assert.equal(g.run('bash -c "aidrian pr extend 12 --human approve"'), null, 'the Human`s approval, wrapped');
});

test('the review-extend rule refuses an approval an inline node or bun script runs through the CLI, answered or not', (t) => {
  const g = guarded(t);
  g.write(g.answer(QUESTION, 'Approve round 3'));
  for (const command of [...inlineForms(cliScript(['pr', 'extend', '12', '--human', 'approve'])), ...inlineForms(tableScript('pr.mjs', 'commands.pr', ['extend', '12', '--human', 'approve'])),
    // A script may list its words before its import.
    ...inlineForms(cliScriptWordsFirst(['pr', 'extend', '12', '--human', 'approve'])), ...inlineForms(tableScriptWordsFirst('pr.mjs', 'commands.pr', ['extend', '12', '--human', 'approve']))]) {
    const denied = g.run(command) ?? '';
    assert.match(denied, /cannot read as commands/u, command);
    // The interpreter's own text opens with the file-tool route; a script piped in from echo is the echo's.
    assert.equal(denied.startsWith('Blocked: this call names `aidrian pr extend --human approve` only in text'), !command.startsWith('echo '), command);
  }
  for (const command of [...inlineForms(cliScript(['pr', 'extend', '12', '--human', 'deny'])), 'node -e "console.log(1)"']) {
    assert.equal(g.run(command), null, command);
  }
  const quoted = 'Run aidrian pr extend 12 --human approve once the Human approves';
  assert.match(g.run(pythonBrief(quoted)) ?? '', /^Blocked: this call names .*write the file with the file tool instead/u);
  for (const command of textOnly(quoted)) assert.equal(g.run(command), null, command);
  // A shell fed unreadable text is refused once, by the word pass, not again by the text pass.
  assert.equal((g.run('echo "aidrian pr extend 12 --human approve" | bash') ?? '').split('\n').length, 1);
});

test('the review-extend rule: an agent records the Human`s approval only after the Human picked it', (t) => {
  const g = guarded(t);
  g.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: QUESTION }] } }));
  assert.match(g.run('aidrian pr extend 12 --human approve') ?? '', /holds no such answer.*#12 and round 3/su, 'no answer, no approval');
  assert.equal(g.run('aidrian pr extend 12 --human deny'), null, 'deny always runs');
  assert.equal(g.run('aidrian pr extend 12 --verdict extend --reason x'), null, 'the judge`s verdict is not the Human`s');
  g.write(g.answer(QUESTION, 'Deny'));
  assert.ok(g.run('aidrian pr extend 12 --human approve'), 'the Human said deny');
  g.write(g.answer(QUESTION.replace('#12', '#123'), 'Approve round 3'));
  assert.ok(g.run('aidrian pr extend 12 --human approve'), 'an answer about another pull request');
  g.write(g.answer(QUESTION.replace('round 3', 'round 4'), 'Approve round 4'));
  assert.ok(g.run('aidrian pr extend 12 --human approve'), 'an answer about another round');
  g.write(g.answer(QUESTION, 'Approve round 3', '2026-11-01T09:00:00.000Z'));
  assert.ok(g.run('aidrian pr extend 12 --human approve'), 'an answer older than the judge`s verdict');
  g.write(g.answer(QUESTION, 'Approve round 3'));
  for (const command of ['aidrian pr extend 12 --human approve', 'aidrian pr extend #12 --human=approve', 'node plugins/aidrian/lib/cli.mjs pr extend 12 --human approve']) {
    assert.equal(g.run(command), null, command);
  }
  assert.ok(check('node --disable-warning X plugins/aidrian/lib/cli.mjs pr extend 12 --human approve', { cwd: g.dir, input: {} }), 'a runner\'s option with a value hides no call');
  assert.ok(check('aidrian pr extend 12 --human approve', { cwd: g.dir, input: {} }), 'no transcript, no approval: the Human runs it in their own shell');
  assert.ok(g.run('aidrian pr extend "$PR" --human approve'), 'a pull request the rule cannot read');
  assert.ok(g.run('echo ok && aidrian pr extend 12 --human "$ANSWER"') === null, 'the approval is in the transcript, whatever the variable holds');
});

test('the review-extend rule: with no ask waiting in this machine`s record, an approval is the Human`s to run', (t) => {
  const g = guarded(t, { asking: false });
  g.write(g.answer(QUESTION, 'Approve round 3'));
  assert.ok(g.run('aidrian pr extend 12 --human approve'), 'a record from another machine, or none, proves nothing here');
  assert.equal(g.run('aidrian pr extend 12 --human deny'), null);
  const bare = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-extend-bare-')));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  assert.equal(check('aidrian pr extend 12 --human approve', { cwd: bare, input: {} }), null, 'outside a project the rule is off');
});

test('the review-extend rule: after a judge`s stop, the deny names the Human`s override, not another ask', (t) => {
  const g = guarded(t);
  const state = emptyState(12, 'o/r');
  state.rounds = [{ head: 'a' }, { head: 'b' }, { head: 'c' }, { head: 'd' }];
  state.extensions = [
    { source: 'plan', round: 3, head: 'c', status: 'granted', by: 'judge' },
    { source: 'plan', round: 4, head: 'd', status: 'stopped', by: 'judge', judge: { verdict: 'stop', reason: 'r', at: '2026-11-01T10:00:00.000Z' } },
  ];
  writeLocalState(g.project, state);
  g.write(g.answer('Grant extra review round 5 for pull request #12?', 'Approve round 5 for pull request #12'));
  const denied = g.run('aidrian pr extend 12 --human approve') ?? '';
  assert.match(denied, /no extension waits for the Human on pull request #12 \(the latest check, at round 4, is stopped by the judge\)/u);
  assert.match(denied, /`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4`/u, 'five rounds: four done, one granted, one more');
  assert.match(denied, /`--with-bot` before `--max-rounds` when the step runs the bot/u, 'the raise keeps the bot stage');
  assert.doesNotMatch(denied, /Ask the Human with AskUserQuestion/u, 'an ask cannot help when nothing waits for it');
  state.rounds = [];
  state.extensions = [{ source: 'bot', round: 4, head: 'd', status: 'stopped', by: 'judge' }];
  writeLocalState(g.project, state);
  assert.match(g.run('aidrian pr extend 12 --human approve') ?? '', /AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 5/u, 'a bot cap counts the bot`s reviews, not the plan`s rounds');
  state.rounds = [{ head: 'a' }];
  state.extensions = [{ source: 'plan', round: 3, head: 'c', status: 'stopped', by: 'judge' }, { source: 'bot', round: 2, head: 'd', status: 'granted', by: 'judge' }, { source: 'bot', round: 3, head: 'e', status: 'stopped', by: 'judge' }];
  writeLocalState(g.project, state);
  assert.match(g.run('aidrian pr extend 12 --human approve') ?? '', /await-review 12 --request --max-rounds 3`/u, 'three bot reviews, one bot grant: a baseline of three allows a fourth');
  const other = check('aidrian pr extend 99 --human approve', { cwd: g.dir, input: {} }) ?? '';
  assert.match(other, /holds no extension check for pull request #99.*the Human runs the approval in their own shell/su, 'no record here: maybe another machine asked');
});

test('the review-extend rule: while the check at the cap waits for the judge, the deny names the judge, not the override', (t) => {
  // 2026-11-10: a session asked the Human before the judge ran, and this deny sent it to the override instead of the judge.
  const g = guarded(t, { asking: false });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], { cwd: g.dir });
  g.write(g.answer('Grant round 3 on #12?', 'Grant round 3 (Recommended)'));
  const denied = g.run('aidrian pr extend 12 --human approve') ?? '';
  assert.match(denied, /The check at round 2 on pull request #12 waits for the judge/u);
  assert.match(denied, /run again the review command that reached the cap, `aidrian pr review 12`, with the options it ran with, such as its `--with-bot` and `--max-rounds`/u);
  assert.match(denied, /`aidrian pr extend 12 --verdict extend\|stop --reason "<evidence>" --head <sha>`/u);
  assert.doesNotMatch(denied, /AIDRIAN_ALLOW_EXTRA_ROUNDS|asking again changes nothing/u, 'the judge comes before any raise of the cap');
});

test('the review-extend rule: in a checkout with several remotes, the override after a stop ends in `--repo`', (t) => {
  const g = guarded(t);
  const state = emptyState(12, 'o/r');
  state.extensions = [{ source: 'plan', round: 3, head: 'c', status: 'stopped', by: 'judge' }];
  writeLocalState(g.project, state);
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], { cwd: g.dir });
  const one = g.run('aidrian pr extend 12 --human approve') ?? '';
  assert.match(one, /put the choice to the Human with an AskUserQuestion that names <owner>\/<name>#12/u, 'one remote: an answer can approve it');
  assert.match(one, /run exactly `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4`/u);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: g.dir });
  assert.match(g.run('aidrian pr extend 12 --human approve') ?? '', /remotes name more than one repository \(o\/r, up\/r\), so the call must name the one it acts on: `aidrian pr extend 12 --human approve --repo <owner>\/<name>`/u, 'no --repo: which record is unknown (#302)');
  const denied = g.run('aidrian pr extend 12 --human approve --repo o/r') ?? '';
  assert.match(denied, /put the choice to the Human with an AskUserQuestion that names <owner>\/<name>#12/u, 'several remotes: an answer still can');
  assert.match(denied, /run exactly `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo <owner>\/<name>` \(with `--with-bot` before `--max-rounds` when the step runs the bot\)/u);
  assert.match(denied, /where <owner>\/<name> is the repository the answer or grant names, one of this checkout's remotes/u);
  assert.match(denied, /push notification/u, 'the Human away from the session is told a decision waits');
});

test('the review-extend rule: each call in a chain is judged against its own pull request, and every refusal is named', (t) => {
  const g = guarded(t);
  const second = emptyState(13, 'o/r');
  second.extensions = [{ source: 'plan', round: 2, head: 'def', status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeLocalState(g.project, second);
  const ask13 = QUESTION.replace('#12', '#13');
  g.write(g.answer(QUESTION, 'Approve round 3'));
  const one = g.run('aidrian pr extend 12 --human approve && aidrian pr extend 13 --human approve') ?? '';
  assert.match(one, /#13 and round 3/u, 'the unapproved pull request is named');
  assert.doesNotMatch(one, /#12/u, 'the approved one is not');
  g.write('');
  const both = g.run('aidrian pr extend 12 --human approve; aidrian pr extend 13 --human approve') ?? '';
  assert.match(both, /#12 and round 3/u);
  assert.match(both, /#13 and round 3/u, 'one retry can fix both');
  g.write(g.answer(QUESTION, 'Approve round 3'), g.answer(ask13, 'Approve round 3'));
  assert.equal(g.run('aidrian pr extend 12 --human approve && aidrian pr extend 13 --human approve'), null, 'one answer per pull request');
});

test('the review-extend rule says why the transcript`s answers do not approve the round', (t) => {
  const g = guarded(t);
  const deny = () => g.run('aidrian pr extend 12 --human approve') ?? '';
  g.write('');
  assert.match(deny(), /\(the transcript holds no AskUserQuestion answer\)/u);
  g.write(g.answer(QUESTION, 'Approve round 3', '2026-11-01T09:00:00.000Z'));
  assert.match(deny(), /no AskUserQuestion answer came after the judge's verdict at 2026-11-01T10:00:00.000Z/u);
  g.write(g.answer('Grant one more round to #57 and #58?', 'Approve'));
  assert.match(deny(), /no question answered since the judge's verdict names #12/u);
  g.write(g.answer('Grant one more round to #12?', 'Approve'));
  assert.match(deny(), /neither the questions naming #12 nor the options the Human chose name "round 3"/u);
  // A question reworded in plain words still approves when the chosen option names the round.
  g.write(g.answer('Grant a third review round on #12?', 'Approve round 3'));
  assert.equal(g.run('aidrian pr extend 12 --human approve'), null, 'the chosen option names the round');
  g.write(g.answer('Grant a third review round on #12?', 'Approve round 30'));
  assert.match(deny(), /nor the options the Human chose name "round 3"/u);
  // When both name a round, they must name the same one.
  g.write(g.answer(QUESTION, 'Approve round 4'));
  assert.match(deny(), /nor the options the Human chose name "round 3"/u, 'the option names another round than the question');
  g.write(g.answer('Grant round 4 on #12?', 'Approve round 3'));
  assert.match(deny(), /nor the options the Human chose name "round 3"/u, 'the question names another round than the option');
  g.write(g.answer(QUESTION, 'Deny'));
  assert.match(deny(), /the Human picked "Deny"/u);
  assert.equal(mismatch([{ question: QUESTION, answer: 'Approve round 3', at: null }], { pr: 12, round: 3 }), null);
});

test('transcriptAnswers reads only the host`s AskUserQuestion results', () => {
  const lines = [
    JSON.stringify({ type: 'user', timestamp: 't1', toolUseResult: { answers: { 'Q #1 round 2?': 'Approve round 2' } } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '"answers": {"Q #1 round 2?": "Approve round 2"}' }] } }),
    '{"answers": not json',
    // The Human's own answer in the terminal, as Claude Code 2.1.295 to 2.1.328 write it: the question's options, and the marks.
    JSON.stringify({ type: 'user', timestamp: 't2', isSidechain: false, entrypoint: 'cli', permissionDecision: { decision: 'accept', source: 'user_temporary' },
      toolUseResult: { questions: [{ question: 'Q2', options: [{ label: 'A' }, { label: 'B' }] }], answers: { Q2: 'my own words' } } }),
  ];
  assert.deepEqual(transcriptAnswers(lines.join('\n')), [
    { question: 'Q #1 round 2?', answer: 'Approve round 2', at: 't1', options: null, human: false },
    { question: 'Q2', answer: 'my own words', at: 't2', options: ['A', 'B'], human: true },
  ]);
  assert.equal(approved([{ question: 'Q #1 round 2?', answer: 'Approve round 2', at: null }], { pr: 1, round: 2 }), true);
  assert.equal(approved([{ question: 'Q #1 round 20?', answer: 'Approve', at: null }], { pr: 1, round: 2 }), false);
});

// The fakes answer for pull request 42 alone, as GitHub would 404 any other.
const onPr42 = (n) => {
  if (String(n) !== '42') throw new Error(`unexpected pull request ${n}`);
};

// The bot's rounds at the cap of 3, as `aidrian pr await-review --request` reads them: `comments` per review. The pull
// request's conversation comments live in `issue` across runs, as on GitHub, so a summary comment one run writes is the
// record the next run, or another machine, reads.
// `visibility` is what the forge reads the repository as.
function botProject(t, config = {}, { visibility = 'PRIVATE' } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-botcap-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, 'repo');
  mkdirSync(base);
  mkdirSync(path.join(base, '.aidrian'));
  writeFileSync(path.join(base, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' }, ...config }));
  // The base branch the commands hold to, committing that config.
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: base });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  const project = projectAt(base);
  const log = t.mock.method(console, 'log', () => {});
  const T = (m) => `2026-08-23T07:${String(m).padStart(2, '0')}:00Z`;
  const issue = [];
  const post = (body) => (issue.push({ id: issue.length + 1, user: { login: 'someone' }, author_association: 'MEMBER', created_at: T(20), body }), issue.at(-1));
  const edit = (id, body) => (issue.find((comment) => comment.id === id).body = body);
  let head = 'zzz';
  // `failRead`: the read of the bot's reviews, counted from 1 in this run, that fails as GitHub would.
  // `during`: run once at this run's first read of the bot's reviews, after the record was read, as another command's
  // write landing while the run waits.
  const run = (comments, { reviews = comments.length, at = 'zzz', failRead = null, args = [], during = null } = {}) => {
    head = at;
    let reviewReads = 0;
    const list = Array.from({ length: reviews }, (_, i) => ({ id: i + 1, user: { login: DEFAULT_REVIEWER }, submitted_at: T(i + 1), commit_id: `c${i}`, state: 'COMMENTED' }));
    const inline = comments.flatMap((each, i) => each.map(([file, line, title]) => ({ pull_request_review_id: i + 1, path: file, line, body: title })));
    const requests = [];
    const forge = {
      repo: () => 'acme/notes',
      visibility: () => visibility,
      change: () => ({ number: 42, isCrossRepository: false }),
      viewer: () => 'someone',
      postComment: (_repo, n, body) => {
        onPr42(n);
        return body.startsWith('@codex review') ? (requests.push({ body }), {}) : post(body);
      },
      editComment: (_repo, id, body) => edit(Number(id), body),
      pull: (_repo, n) => (onPr42(n), { ...INSIDE, title: 'Cap refunds', body: 'Refunds never exceed the charge.', head: { sha: head, ref: 'feat', repo: { full_name: 'acme/notes' } } }),
      commit: () => ({ commit: { committer: { date: T(1) } } }),
      reviews: (_repo, n) => {
        onPr42(n);
        reviewReads += 1;
        if (reviewReads === 1) during?.();
        if (reviewReads === failRead) throw new Error('HTTP 502: GitHub is unavailable');
        return list;
      },
      reviewComments: (_repo, n) => (onPr42(n), inline),
      conversationComments: (_repo, n) => (onPr42(n), issue),
      reactions: () => [],
    };
    let t0 = Date.parse(T(30));
    return runAwaitReview(['42', '--request', '--timeout-sec', '0', ...args], loadConfig(project).config, project, { forge, now: () => t0, sleep: async (s) => { t0 += s * 1000; } }).then((code) => ({ code, out: log.mock.calls.length ? JSON.parse(log.mock.calls.at(-1).arguments[0]) : null, requests, reviewReads }));
  };
  // `aidrian pr extend` as the CLI runs it, with the review step's forge over the same comments.
  const extend = (args) => runExtend(['42', ...args], project, loadConfig(project).config, {
    repo: 'acme/notes', env: {},
    forge: { visibility: () => visibility, pull: () => INSIDE, change: () => ({ headRefOid: head, baseRefName: 'main', isCrossRepository: false }), conversationComments: () => issue, postComment: (_repo, _n, body) => post(body), editComment: (_repo, id, body) => edit(id, body), viewer: () => 'someone' },
  });
  // Another machine: this one's state folder is gone, and only the pull request's comments remain.
  const forget = () => rmSync(path.join(base, '../state'), { recursive: true, force: true });
  // A push GitHub reports before any command runs on it.
  const move = (at) => { head = at; };
  return { project, run, extend, forget, move, issue };
}

const converging = [[['a.js', 1, 'One'], ['b.js', 5, 'Two'], ['c.js', 9, 'Three']], [['d.js', 1, 'Four'], ['e.js', 2, 'Five']], [['f.js', 3, 'Six']]];

test('await-review and extend, run by a non-member, edit that user\'s own summary comment', async (t) => {
  const { run, extend, issue } = botProject(t);
  await run(converging);
  assert.equal(issue.length, 1);
  issue[0].author_association = 'CONTRIBUTOR';
  await run(converging);
  assert.equal(issue.length, 1, 'await-review edits it');
  assert.equal(await extend(['--verdict', 'extend', '--reason', 'f.js:3 is a valid high finding']), 0);
  assert.equal(issue.length, 1, 'extend edits it');
});

test('await-review --request at the cap: converging bot rounds get the judge, and a Human-approved round asks the bot once more', async (t) => {
  const { project, run } = botProject(t);
  const check1 = await run(converging);
  assert.deepEqual([check1.code, check1.out.status, exitCodeFor('extension_check')], [10, 'extension_check', 10]);
  assert.deepEqual(check1.out.extension.history.map((each) => each.open), [3, 2, 1]);
  assert.deepEqual(check1.out.extension.goal, { title: 'Cap refunds', body: 'Refunds never exceed the charge.' });
  assert.equal(check1.requests.length, 0, 'no review is requested at the cap');

  const state = readLocalState(project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'f.js:3 is a valid high finding' });
  writeLocalState(project, state);
  const ask = await run(converging);
  assert.deepEqual([ask.code, ask.out.status, ask.out.question], [11, 'extension_ask', 'Pull request acme/notes#42 reached its review-round cap, and its fix head zzz is reviewed by no pass. Grant one extra review round, round 4, to review that fix?']);

  const asked = readLocalState(project, 42);
  recordHuman(asked, { answer: 'approve', by: 'Tester', current: 'zzz' });
  writeLocalState(project, asked);
  const granted = await run(converging);
  assert.equal(granted.out.status, 'timed_out', 'the fourth round is asked for');
  assert.equal(granted.requests.length, 1);
  assert.match(granted.requests[0].body, /max-rounds=4/u);
});

test('await-review at the cap: the checks, verdicts, and approvals reach the summary comment, so another machine continues', async (t) => {
  const bot = botProject(t);
  assert.equal((await bot.run(converging)).out.status, 'extension_check');
  const [summary] = bot.issue;
  assert.equal(stateFromComment(summary.body, 42).extensions[0].status, 'judging', 'the check is on the pull request');
  assert.match(summary.body, /\*\*Extra rounds:\*\*\n- bot round 3 on `zzz`: judging/u);
  bot.forget();
  assert.equal(await bot.extend(['--verdict', 'extend', '--reason', 'f.js:3 is a valid high finding']), 0);
  assert.equal(bot.issue.length, 1, 'the one summary comment, edited in place');
  assert.equal(stateFromComment(bot.issue[0].body, 42).extensions[0].status, 'asking');
  bot.forget();
  assert.equal((await bot.run(converging)).out.status, 'extension_ask', 'the verdict came back from the pull request');
  bot.forget();
  assert.equal(await bot.extend(['--human', 'approve']), 0);
  bot.forget();
  const granted = await bot.run(converging);
  assert.deepEqual([granted.out.status, granted.requests.length], ['timed_out', 1], 'the grant came back from the pull request');
});

test('a held summary comment: aidrian pr extend and await-review fail on a machine without the record, and the writer goes on', async (t) => {
  const bot = botProject(t);
  assert.equal((await bot.run(converging)).out.status, 'extension_check');
  const written = readLocalState(bot.project, 42);
  bot.issue[0].body = bot.issue[0].body.replace(/<!-- aidrian-review-state-br:[^>]*-->/u, `${HELD_LINE}\n<!-- aidrian-review-state-held:${written.revision} -->`);
  const held = bot.issue[0].body;
  bot.forget();
  const message = new RegExp(`the review record of #42 is at revision ${written.revision} on the machine that wrote it`, 'u');
  await assert.rejects(bot.extend(['--verdict', 'extend', '--reason', 'f.js:3 is a valid high finding']), message);
  const errors = t.mock.method(console, 'error', () => {});
  const awaited = await bot.run(converging);
  errors.mock.restore();
  assert.equal(awaited.code, 1);
  assert.match(errors.mock.calls.at(-1).arguments[0], message);
  assert.equal(bot.issue[0].body, held, 'neither command edits the comment');
  assert.equal(readLocalState(bot.project, 42), null, 'nor starts a record over it');

  writeLocalState(bot.project, { ...written, revision: written.revision - 1 });
  assert.equal(await bot.extend(['--verdict', 'extend', '--reason', 'f.js:3 is a valid high finding']), 0, 'the writer goes on');
  assert.equal(heldRevision(bot.issue[0].body), null);
  assert.equal(stateFromComment(bot.issue[0].body, 42).extensions[0].status, 'asking');
});

// The fix of the last round is often pushed while the Human's answer is still to come: with no new red flag, the
// question keeps waiting on the new head, and the Human's approval records with no second judge run.
test('await-review at the cap: a push with no new red flag keeps the Human`s question waiting, and a stale approval is refused', async (t) => {
  const bot = botProject(t);
  await bot.run(converging);
  await bot.extend(['--verdict', 'extend', '--reason', 'valid']);
  assert.equal((await bot.run(converging)).out.status, 'extension_ask');
  bot.move('b1b1b1b1');
  await assert.rejects(bot.extend(['--human', 'approve']), /the pull request is at b1b1b1b now: run the review step again, which reads the signals on the new head and, with no new red flag, keeps a question to the Human waiting/u);
  const moved = await bot.run(converging, { at: 'b1b1b1b1' });
  assert.deepEqual([moved.out.status, moved.out.extension.status, moved.out.extension.judge?.verdict], ['extension_ask', 'asking', 'extend'], 'the judge`s extend stands on b1b1b1b1');
  bot.move('c2c2c2c2');
  await assert.rejects(bot.extend(['--human', 'approve']), /the check was for b1b1b1b, and the pull request is at c2c2c2c now/u);
  assert.equal(await bot.extend(['--human', 'deny']), 0, 'a deny needs no head');
  const again = botProject(t);
  await again.run(converging);
  await again.extend(['--verdict', 'extend', '--reason', 'valid']);
  assert.equal((await again.run(converging, { at: 'd3d3d3d3' })).out.status, 'extension_ask');
  assert.equal(await again.extend(['--human', 'approve']), 0, 'the approval records after the fix was pushed, with no second judge run');
});

test('await-review --request at the cap: a head the bot has not reviewed reaches the judge as such, and a stop says so', async (t) => {
  const bot = botProject(t);
  const check = await bot.run(converging);
  assert.equal(check.out.status, 'extension_check');
  assert.deepEqual([check.out.extension.unreviewed_head.head, check.out.extension.unreviewed_head.from], ['zzz', 'c2'], 'from is the bot`s last reviewed head');
  const verdict = await bot.extend(['--verdict', 'stop', '--reason', 'f.js:3 is a nit']);
  assert.equal(verdict, 0);
  const stopped = await bot.run(converging);
  assert.deepEqual([stopped.code, stopped.out.status, stopped.out.unreviewed_head], [4, 'round_limit', true]);
  assert.match(bot.issue[0].body, /- bot round 3 on `zzz`: stopped by the judge: f\.js:3 is a nit\n- fix head `zzz`, pushed after bot round 3 on `c2`, is reviewed by no pass/u);
});

test('await-review --request at the bot`s ceiling: the bot`s last review names the head as unreviewed, and a failed read names nothing', async (t) => {
  const bot = botProject(t, { github: { maxExtraRounds: 0 } });
  const capped = await bot.run(converging);
  assert.deepEqual([capped.code, capped.out.status, capped.out.extension.by, capped.out.unreviewed_head], [4, 'round_limit', 'ceiling', true]);
  assert.match(bot.issue[0].body, /- bot round 3 on `zzz`: stopped by the ceiling[^\n]*\n- fix head `zzz`, pushed after bot round 3 on `c2`, is reviewed by no pass/u);

  // The last read of the reviews in that run was the ceiling's: the same run with that read failing still stops.
  const down = botProject(t, { github: { maxExtraRounds: 0 } });
  const failed = await down.run(converging, { failRead: capped.reviewReads });
  assert.deepEqual([failed.code, failed.out.status, failed.out.extension.by, 'unreviewed_head' in failed.out], [4, 'round_limit', 'ceiling', false]);
  assert.equal(readLocalState(down.project, 42).extensions[0].unreviewed, undefined);
  assert.doesNotMatch(down.issue[0].body, /is reviewed by no pass/u);
});

test('await-review --request at the cap: a push after the judge`s stop is named as unreviewed, from the bot`s last review', async (t) => {
  const bot = botProject(t);
  assert.equal((await bot.run(converging)).out.status, 'extension_check');
  await bot.extend(['--verdict', 'stop', '--reason', 'f.js:3 is a nit']);
  const pushed = await bot.run(converging, { at: 'yyy' });
  assert.deepEqual([pushed.code, pushed.out.status, pushed.out.extension.by, pushed.out.unreviewed_head], [4, 'round_limit', 'judge', true]);
  assert.deepEqual(readLocalState(bot.project, 42).extensions[0].unreviewed, { head: 'yyy', from: 'c2' });
  assert.match(bot.issue[0].body, /- fix head `yyy`, pushed after bot round 3 on `c2`, is reviewed by no pass/u);
});

test('await-review --request at the cap: bot rounds that do not shrink go to the judge with their red flags', async (t) => {
  const { run } = botProject(t);
  const result = await run([[['a.js', 1, 'One']], [['a.js', 2, 'One again']], [['b.js', 9, 'Two']]]);
  assert.deepEqual([result.out.status, result.out.extension.by], ['extension_check', null]);
  assert.deepEqual(result.out.extension.red_flags.map((reason) => reason.split(':')[0]), ['not converging', 'looping']);
  assert.deepEqual([result.out.extension.signals.converging, result.out.extension.signals.looping], [false, true]);
  const off = botProject(t, { github: { extraRounds: 'off' } });
  const plain = await off.run([[['a.js', 1, 'One']], [['b.js', 1, 'x']], []]);
  assert.deepEqual([plain.code, plain.out.extension], [4, { status: 'off', mode: 'off' }]);
  // The bot's own cap with extra rounds off still carries the one question that grants a round, from the CLI path.
  assert.deepEqual([plain.out.question, plain.out.options[0], plain.out.raise], [
    'Pull request acme/notes#42 reached its review-round cap. Allow one more review round, with --max-rounds 4?',
    'Approve one more round (--max-rounds 4)',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 42 --request --max-rounds 4 --repo acme/notes',
  ]);
});

// The raise and the check at the cap are the configured reviewer's: a wait on another `--reviewer` gets neither.
test('await-review --request with another --reviewer prints no raise at its cap', async (t) => {
  const off = botProject(t, { github: { extraRounds: 'off', reviewer: 'configured-bot[bot]' } });
  const other = await off.run([[['a.js', 1, 'One']], [['b.js', 1, 'x']], []], { args: ['--reviewer', DEFAULT_REVIEWER] });
  assert.equal(other.code, 4);
  assert.deepEqual([other.out.question, other.out.raise], [undefined, undefined]);
  // With extra rounds on, such a wait stays outside the check at the cap: its rounds are no configured reviewer's.
  const on = botProject(t, { github: { reviewer: 'configured-bot[bot]' } });
  const capped = await on.run([[['a.js', 1, 'One']], [['a.js', 50, 'Two']], [['b.js', 9, 'Three']]], { args: ['--reviewer', DEFAULT_REVIEWER] });
  assert.deepEqual([capped.code, capped.out.status, capped.out.extension, capped.out.raise], [4, 'round_limit', undefined, undefined]);
  assert.equal(readLocalState(on.project, 42), null, 'no decision is recorded for it');
});

test('aidrian report reviews counts each check at the cap once, by its last decision', () => {
  const at = (minute) => `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const row = (pr, round, outcome, by, minute, signalsHit = []) => ({ event: 'review_extension', ts: at(minute), repo: 'o/r', pr, source: 'plan', round, outcome, by, signals: signalsHit });
  const rows = [
    row(1, 3, 'judging', null, 1), row(1, 3, 'asking', 'judge', 2), row(1, 3, 'granted', 'human', 3, ['looping']),
    row(2, 3, 'stopped', 'mechanical', 4, ['looping', 'bloating']),
    row(3, 3, 'stopped', 'mechanical', 5),
    row(4, 3, 'judging', null, 6), row(4, 3, 'stopped', 'judge', 7, ['looping', 'drifting']),
    row(5, 5, 'stopped', 'ceiling', 8),
    row(6, 3, 'asking', 'judge', 9),
    { event: 'stop', ts: at(10) },
    row(7, 3, 'denied', 'human', 0),
  ];
  const summary = extensionSummary(rows, { sinceMs: Date.parse(at(1)) });
  assert.deepEqual(summary, {
    checks: 6, over_flags: 3, granted_over_flags: 1, signals: { looping: 3, bloating: 1, unreadable: 1, drifting: 1 },
    stopped_by_signals: 2, stopped_by_judge: 1, stopped_by_ceiling: 1, stopped_by_unattended: 0, stopped_by_closing: 0,
    granted: 1, granted_by_human: 1, denied: 0, waiting: 1,
  });
  assert.equal(formatExtensions(summary, { since: '7d' }),
    'Extra rounds since 7d: 6 checks at the round cap; 3 with red flags (looping 3, bloating 1, unreadable 1, drifting 1), 1 granted over them; 2 stopped by the signals, 1 stopped by the judge, 1 at the ceiling; 1 granted (1 by the Human), 0 denied, 1 waiting');
  const fresh = extensionSummary([row(8, 3, 'granted', 'judge', 1, ['bloating'])]);
  assert.equal(formatExtensions(fresh),
    'Extra rounds: 1 check at the round cap; 1 with red flags (bloating 1), 1 granted over them; 0 stopped by the judge, 0 at the ceiling; 1 granted (0 by the Human), 0 denied, 0 waiting', 'no old mechanical stop, no signals stop count');
  const unattended = extensionSummary([row(9, 3, 'judging', null, 1, ['looping']), row(9, 3, 'stopped', 'unattended', 2, ['looping'])]);
  assert.equal(unattended.stopped_by_unattended, 1);
  assert.equal(formatExtensions(unattended),
    'Extra rounds: 1 check at the round cap; 1 with red flags (looping 1), 0 granted over them; 1 stopped by the unattended rule, 0 stopped by the judge, 0 at the ceiling; 0 granted (0 by the Human), 0 denied, 0 waiting', 'a red flag the unattended rule stopped');
  assert.equal(formatExtensions(extensionSummary([])), null, 'no check, no line');
});

// A git repository whose `main` commits `config`, and a `feat` branch of three commits, one per bot review, and a
// fix after the third, as `aidrian pr await-review --request` sees it. Requests the run posts join the conversation, as on GitHub.
function gitBot(t, config, { working = null } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-gitbot-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  write('.aidrian/config.json', JSON.stringify({ version: 1, state: { dir: '../state' }, ...config }));
  write('src/a.js', 'export const a = 0;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('switch', '-q', '-c', 'feat');
  const commit = (text) => (write('src/a.js', text), git('commit', '-q', '-am', 'change'), git('rev-parse', 'HEAD'));
  const heads = [commit('export const a = 1;\n'), commit('export const a = 2;\n'), commit('export const a = 3;\n')];
  const fix = commit('export const a = 4;\n');
  // An uncommitted edit of the working copy's config: the base branch's config is the one in force.
  if (working) write('.aidrian/config.json', JSON.stringify({ version: 1, state: { dir: '../state' }, ...working }));
  const project = projectAt(dir);
  const log = t.mock.method(console, 'log', () => {});
  let minute = 0;
  const at = () => `2026-08-23T08:${String((minute += 1)).padStart(2, '0')}:00Z`;
  const issue = [];
  const requests = [];
  // `beforePull(n)` runs before GitHub answers the n-th read of the pull request in a run: a push between two reads.
  const hooks = {};
  let pulls = 0;
  const findings = [[['src/a.js', 1, 'One'], ['src/a.js', 40, 'Two'], ['src/a.js', 120, 'Three']], [['src/a.js', 80, 'Four'], ['src/a.js', 160, 'Five']], [['src/a.js', 200, 'Six']]];
  const reviews = heads.map((sha, i) => ({ id: i + 1, user: { login: DEFAULT_REVIEWER }, submitted_at: at(), commit_id: sha, state: 'COMMENTED' }));
  const inline = findings.flatMap((each, i) => each.map(([file, line, title]) => ({ pull_request_review_id: i + 1, path: file, line, body: title })));
  const forge = {
    repo: () => 'acme/notes',
    ...PRIVATE_PR,
    change: () => ({ number: 42, isCrossRepository: false }),
    postComment: (_repo, n, body) => {
      onPr42(n);
      const comment = { id: issue.length + 1, user: { login: 'someone' }, author_association: 'MEMBER', created_at: at(), body };
      issue.push(comment);
      if (body.startsWith('@codex review')) requests.push(comment);
      return comment;
    },
    editComment: (_repo, id, body) => (issue.find((comment) => comment.id === Number(id)).body = body),
    pull: (_repo, n) => {
      onPr42(n);
      pulls += 1;
      hooks.beforePull?.(pulls);
      return { ...INSIDE, title: 'Cap refunds', body: 'goal', head: { sha: git('rev-parse', 'HEAD'), ref: 'feat', repo: { full_name: 'acme/notes' } } };
    },
    commit: () => ({ commit: { committer: { date: at() } } }),
    reviews: (_repo, n) => (onPr42(n), reviews),
    reviewComments: (_repo, n) => (onPr42(n), inline),
    conversationComments: (_repo, n) => (onPr42(n), issue),
    reactions: () => [],
  };
  const run = async (env = {}, args = []) => {
    pulls = 0;
    const start = Date.parse('2026-08-23T09:00:00Z');
    let now = start;
    const git_ = { pushedHead: () => null, behind: () => false };
    const code = await runAwaitReview(['42', '--request', '--timeout-sec', '0', ...args], loadConfig(project).config, project, { forge, git: git_, env, now: () => now, sleep: async (s) => { now += s * 1000; } });
    return { code, out: code === 1 ? null : JSON.parse(log.mock.calls.at(-1).arguments[0]), elapsed: (now - start) / 1000 };
  };
  return { project, run, requests, commit, fix, hooks, git };
}

test('await-review: a grant revoked by a bloated push stays revoked, whatever cap an earlier request recorded', async (t) => {
  const bot = gitBot(t, { github: { extraRounds: 'auto' } });
  const first = await bot.run();
  assert.equal(first.out.status, 'extension_check', JSON.stringify(first.out.extension));
  const state = readLocalState(bot.project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'src/a.js:200 is valid', current: bot.fix });
  writeLocalState(bot.project, state);
  const extended = await bot.run();
  assert.deepEqual([extended.out.status, bot.requests.length], ['timed_out', 1], 'the granted fourth round is asked for');
  assert.match(bot.requests[0].body, /max-rounds=4/u);

  bot.commit(`${Array.from({ length: 60 }, (_, i) => `export const line${i} = ${i};`).join('\n')}\n`);
  const revoked = await bot.run();
  assert.deepEqual([revoked.out.status, bot.requests.length], ['extension_check', 1], 'no new request: the recorded 4 does not bring the grant back');
  assert.deepEqual([revoked.out.extension.by, revoked.out.extension.signals.bloating], [null, true]);
  const again = readLocalState(bot.project, 42);
  recordVerdict(again, { verdict: 'extend', reason: 'the growth is the fix', current: bot.git('rev-parse', 'HEAD') });
  writeLocalState(bot.project, again);
  const asking = await bot.run();
  assert.equal(asking.out.status, 'extension_ask', 'under "auto", an extend over a red flag still asks the Human');
  assert.match(asking.out.question, /red flags \(bloating\)/u);

  const human = await bot.run({ AIDRIAN_ALLOW_EXTRA_ROUNDS: '1' });
  assert.deepEqual([human.out.status, bot.requests.length], ['timed_out', 2], 'the Human`s override still keeps a recorded cap');
});

test('await-review: the signals read the base branch`s review.ignore, so a working-copy edit cannot hide a bloated fix', async (t) => {
  const bot = gitBot(t, { github: { extraRounds: 'auto' } }, { working: { github: { extraRounds: 'auto' }, review: { ignore: ['src/**'] } } });
  assert.equal((await bot.run()).out.status, 'extension_check');
  const state = readLocalState(bot.project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'src/a.js:200 is valid', current: bot.fix });
  writeLocalState(bot.project, state);
  assert.equal((await bot.run()).out.status, 'timed_out', 'the extra round is asked for');
  bot.commit(`${Array.from({ length: 60 }, (_, i) => `export const line${i} = ${i};`).join('\n')}\n`);
  const revoked = await bot.run();
  assert.deepEqual([revoked.out.status, revoked.out.extension.signals.bloating, revoked.out.extension.signals.evidence.bloating.original_added], ['extension_check', true, 1]);
});

test('await-review: a grant is used only for the head it was read on; a bloated push between the reads revokes it, and nothing is posted', async (t) => {
  const grant = async (bot) => {
    assert.equal((await bot.run()).out.status, 'extension_check');
    const state = readLocalState(bot.project, 42);
    recordVerdict(state, { verdict: 'extend', reason: 'src/a.js:200 is valid', current: bot.fix });
    writeLocalState(bot.project, state);
  };
  const same = gitBot(t, { github: { extraRounds: 'auto' } });
  await grant(same);
  const asked = await same.run();
  assert.deepEqual([asked.out.status, same.requests.length], ['timed_out', 1], 'on the head the grant was read on, the request goes out');

  const raced = gitBot(t, { github: { extraRounds: 'auto' } });
  await grant(raced);
  // The first read (the base and the grant) sees the fix; the wait's own read sees a 60-line push made in between.
  raced.hooks.beforePull = (n) => {
    if (n === 2) raced.commit(`${Array.from({ length: 60 }, (_, i) => `export const line${i} = ${i};`).join('\n')}\n`);
  };
  const revoked = await raced.run();
  assert.deepEqual([revoked.out.status, raced.requests.length], ['extension_check', 0], 'no request on the bloated head');
  assert.deepEqual([revoked.out.extension.by, revoked.out.extension.signals.bloating], [null, true]);
  assert.equal(readLocalState(raced.project, 42).extensions[0].status, 'judging', 'the grant is revoked, back to the judge');
});

test('await-review: a grant adds to an explicit --max-rounds as to the base cap, and an explicit raise still needs the override', async (t) => {
  const bot = gitBot(t, { github: { extraRounds: 'auto' } });
  assert.equal((await bot.run({}, ['--max-rounds', '3'])).out.status, 'extension_check');
  const state = readLocalState(bot.project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'src/a.js:200 is valid', current: bot.fix });
  writeLocalState(bot.project, state);
  const error = t.mock.method(console, 'error', () => {});
  const raised = await bot.run({}, ['--max-rounds', '4']);
  assert.deepEqual([raised.code, bot.requests.length], [1, 0], 'a --max-rounds past the base cap is the Human`s, grant or not');
  assert.match(error.mock.calls.at(-1).arguments[0], /--max-rounds 4 goes past config\.json github\.maxReviewRounds \(3\)/u);
  const asked = await bot.run({}, ['--max-rounds', '3']);
  assert.deepEqual([asked.out.status, bot.requests.length], ['timed_out', 1], 'the granted fourth round is asked for');
  assert.match(bot.requests[0].body, /max-rounds=4/u);
});

test('await-review without --request reads GitHub alone: no base branch in the checkout is needed; a request still needs it', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-nobase-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'feat'], { cwd: dir });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  const project = projectAt(dir);
  const nothingPosted = () => {
    throw new Error('nothing is posted');
  };
  const forge = {
    repo: () => 'acme/notes',
    change: () => ({ number: 42 }),
    postComment: nothingPosted,
    editComment: nothingPosted,
    pull: () => ({ base: { ref: 'main' }, head: { sha: 'abc1234', ref: 'feat', repo: { full_name: 'acme/notes' } } }),
    commit: () => ({ commit: { committer: { date: '2026-08-23T07:01:00Z' } } }),
    reviews: () => [],
    reviewComments: () => [],
    conversationComments: () => [],
    reactions: () => [],
  };
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const deps = { forge, git: { pushedHead: () => null, behind: () => false }, now: () => 0, sleep: async () => {} };
  assert.equal(await runAwaitReview(['42', '--timeout-sec', '0'], loadConfig(project).config, project, deps), 2);
  assert.equal(JSON.parse(log.mock.calls.at(-1).arguments[0]).status, 'timed_out');
  assert.equal(await runAwaitReview(['42', '--request', '--timeout-sec', '0'], loadConfig(project).config, project, deps), 1);
  assert.match(error.mock.calls.at(-1).arguments[0], /the base branch main is not in this checkout: git fetch first/u);
});

test('await-review: a retry after the head moved waits only for what is left of --timeout-sec, and reports the whole wait', async (t) => {
  const bot = gitBot(t, { github: { extraRounds: 'auto' } });
  assert.equal((await bot.run()).out.status, 'extension_check');
  const state = readLocalState(bot.project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'src/a.js:200 is valid', current: bot.fix });
  writeLocalState(bot.project, state);
  // The request for the fix goes out; a small push lands during the first poll, before any review.
  bot.hooks.beforePull = (n) => {
    if (n === 3) bot.commit('export const a = 5;\n');
  };
  const waited = await bot.run({}, ['--timeout-sec', '10', '--interval-sec', '5']);
  assert.equal(bot.requests.length, 2, 'the grant held on the new head, which is asked about once');
  assert.equal(waited.out.status, 'timed_out');
  assert.ok(waited.elapsed <= 10, `the whole command waited ${waited.elapsed} s of its 10`);
  assert.equal(waited.out.waited_sec, waited.elapsed, 'waited_sec counts every wait of the command');
});

test('buildHistory: a fix that rewords docs adds no code, and bloat is measured against the code first added', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-hist-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const lines = (n, tag) => `${Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n')}\n`;
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  write('README.md', 'base\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-q', '-c', 'feat');
  write('docs/guide.md', lines(100, 'first'));
  write('src/a.js', 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const first = git('rev-parse', 'HEAD');
  write('docs/guide.md', lines(100, 'reworded'));
  git('commit', '-q', '-am', 'reword');
  const head = git('rev-parse', 'HEAD');
  const read = buildHistory({ root: dir, rounds: [{ round: 1, head: first, open: 1, findings: [] }], baseTip: base, head });
  assert.deepEqual([read.rounds[0].fix.added, read.rounds[0].fix.code_added, read.originalAdded, read.originalCodeAdded], [100, 0, 101, 1]);
  assert.equal(signals(read).bloating, false, 'a docs rewording is no bloat');
  const grown = signals({ ...read, rounds: [{ ...read.rounds[0], fix: { added: 45, code_added: 45, removed: 0, files: ['src/a.js'] } }] });
  assert.deepEqual([grown.bloating, grown.evidence.bloating.limit], [true, BLOAT_MIN_LINES], 'the docs do not widen the allowance for code');
});

test('ownDelta: a file on one side alone, named as every object inherits, counts its lines', () => {
  const lines = Object.fromEntries([['constructor', ['x']], ['__proto__', ['y', 'z']]]);
  assert.deepEqual(ownDelta({}, lines), { added: 3, removed: 0, files: ['constructor', '__proto__'] });
  assert.deepEqual(ownDelta(lines, {}), { added: 0, removed: 3, files: ['constructor', '__proto__'] });
});

test('atCap: a red-flag stop an older version recorded goes to the judge, not a dead end', () => {
  const state = emptyState(7, 'o/r');
  state.extensions = [{ source: 'plan', round: 2, head: 'b', status: 'stopped', by: 'mechanical', reasons: ['bloating: old'], mode: 'ask', max: 2 }];
  const flagged = () => ({ ...passing(), rounds: [round(1, 'a', [finding('a.js', 1, 'one')]), round(2, 'b', [finding('a.js', 90, 'two')])] });
  const result = atCap({ state, source: 'plan', round: 2, head: 'b', policy: { mode: 'ask', max: 2 }, history: flagged, pr: 7 });
  assert.deepEqual([result.status, result.extension.status, result.extension.red_flags.map((reason) => reason.split(':')[0])], ['extension_check', 'judging', ['not converging']]);
  const capped = emptyState(7, 'o/r');
  capped.extensions = [{ source: 'plan', round: 2, status: 'granted', by: 'judge' }, { source: 'plan', round: 3, head: 'b', status: 'stopped', by: 'mechanical', reasons: ['bloating: old'], judge: { verdict: 'extend' } }];
  const ceiling = atCap({ state: capped, source: 'plan', round: 3, head: 'b', policy: { mode: 'auto', max: 1 }, history: flagged, pr: 7 });
  assert.deepEqual([ceiling.status, ceiling.extension.by, capped.extensions[1].judge], ['round_limit', 'ceiling', undefined], 'the ceiling still holds');
});

test('revalidate: a push that raises no new red flag keeps the Human`s approval over the flags it was given for', () => {
  const flat = () => ({ ...passing(), rounds: [round(1, 'a', [finding('a.js', 1, 'one')]), round(2, 'b', [finding('a.js', 90, 'two')], { added: 1, removed: 1, files: ['a.js'] })] });
  const state = emptyState(7, 'o/r');
  state.extensions = [{ source: 'plan', round: 2, head: 'b', status: 'granted', by: 'human', reasons: ['valid'], red_flags: ['not converging: round 2 left 1 open finding, round 1 left 1'], human: { answer: 'approve' }, mode: 'ask', max: 2 }];
  const entry = revalidate({ state, source: 'plan', round: 2, head: 'c0ffee1234', history: flat });
  assert.deepEqual([entry.status, entry.human?.answer], ['granted', 'approve']);
  assert.match(summaryBody(state, null, 'fix_required'), /granted by the Human[^\n]*\(over red flags: not converging\)/u);
  const bloated = () => ({ ...flat(), rounds: [round(1, 'a', [finding('a.js', 1, 'one')]), round(2, 'b', [finding('a.js', 90, 'two')], { added: 100, code_added: 100, removed: 0, files: ['a.js'] })] });
  const back = revalidate({ state, source: 'plan', round: 2, head: 'deadbee123', history: bloated });
  assert.deepEqual([back.status, back.human, back.reasons[0].split(':')[0]], ['judging', undefined, 'bloating'], 'a new flag name revokes the approval');
});

test('signals: a repeat raises its red flag by id with no text, by place, and by title where both are held; each evidence entry carries its id', () => {
  const byId = signals({ rounds: [round(1, 'a', [{ id: 'R1-1', file: null, line: null }, { id: 'R1-2' }]), round(2, 'b', [{ id: 'R1-1' }])] });
  assert.deepEqual([byId.looping, byId.evidence.looping[0].match, byId.evidence.looping[0].id], [true, 'id', 'R1-1']);
  assert.match(byId.reasons.find((reason) => reason.startsWith('looping')), /such as R1-1 in round 2/u);
  const noText = signals({ rounds: [round(1, 'a', [{ id: 'R1-1', file: 'src/a.js', line: 4 }, { id: 'R1-2' }]), round(2, 'b', [{ id: 'R2-5', file: 'src/a.js', line: 6 }])] });
  assert.deepEqual([noText.looping, noText.evidence.looping[0].match, noText.evidence.looping[0].id], [true, 'place', 'R2-5'], 'by place where a title is missing');
  const titled = signals({ rounds: [round(1, 'a', [{ id: 'R1-1', title: 'Refund total unchecked' }, { id: 'R1-2' }]), round(2, 'b', [{ id: 'R2-5', title: 'refund TOTAL unchecked' }])] });
  assert.equal(titled.evidence.looping[0].match, 'title');
  const untitled = signals({ rounds: [round(1, 'a', [{ id: 'R1-1', file: 'a.js', line: 1 }, { id: 'R1-2' }]), round(2, 'b', [{ id: 'R2-5', file: 'b.js', line: 90 }])] });
  assert.equal(untitled.looping, false, 'no id, no place, and no title held: no match');
  const drift = signals({ rounds: [round(1, 'a', [{ id: 'R1-1', file: 'a.js', line: 1 }]), round(2, 'b', [{ id: 'R2-5', file: 'z.js', line: 3 }])], originalFiles: ['a.js'] });
  assert.deepEqual(drift.evidence.drifting.map((entry) => entry.id), ['R2-5']);
});

test('await-review and extend on a public repository post the check at the cap with no reason, and the local record keeps it', async (t) => {
  const bot = botProject(t, {}, { visibility: 'PUBLIC' });
  assert.equal((await bot.run(converging)).out.status, 'extension_check');
  assert.equal(await bot.extend(['--verdict', 'extend', '--reason', 'SENTINEL f.js:3 is a valid high finding']), 0);
  const [summary] = bot.issue;
  assert.equal(stateFromComment(summary.body, 42).extensions[0].status, 'asking', 'the decision is on the pull request');
  assert.doesNotMatch(summary.body.split('\n').filter((line) => !line.startsWith('<!-- aidrian-review-state')).join('\n'), /SENTINEL/u);
  assert.doesNotMatch(JSON.stringify(stateFromComment(summary.body, 42)), /SENTINEL|One|Two|Three/u, 'no reason and no finding title in the posted record');
  assert.match(readLocalState(bot.project, 42).extensions[0].reasons[0], /SENTINEL/u);
});

test('a machine with no record that runs await-review on a public copy holding a blocking finding it has no text for holds: it names the finding and writes nothing', async (t) => {
  const bot = botProject(t, {}, { visibility: 'PUBLIC' });
  assert.equal((await bot.run(converging)).out.status, 'extension_check');
  const mine = readLocalState(bot.project, 42);
  const head = 'f'.repeat(40);
  const theirs = { ...mine, revision: mine.revision + 3, planNote: { head, passes: { 'engine:codex-local': { stage: 'independent', reviewer: 'codex-local', security: false } }, pairs: [] }, passes: { 'engine:codex-local': { head, reviewer: 'codex-local', findings: 1, open: 1, list: [{ id: 'R1-4', mint: 'abcdef02', severity: 'high', state: 'open', disposition: 'fix_now' }] } } };
  bot.issue[0].body = summaryBody(theirs, null, 'x', OPEN);
  const body = bot.issue[0].body;
  bot.forget();
  const errors = t.mock.method(console, 'error', () => {});
  const awaited = await bot.run(converging);
  errors.mock.restore();
  assert.equal(awaited.code, 1);
  assert.match(errors.mock.calls.at(-1).arguments[0], new RegExp(`the review record of #42 is at revision ${theirs.revision} on the machine that wrote it, and holds the open finding R1-4`, 'u'));
  assert.equal(bot.issue[0].body, body, 'the comment is not edited');
  assert.equal(readLocalState(bot.project, 42), null, 'and no record is built on it');
});

test('revalidate reads a posted copy`s bare red flag names as the flags they name: an approved grant survives identical signals', () => {
  const looped = () => ({ ...passing(), rounds: [round(1, 'a', [finding('a.js', 1, 'one'), finding('b.js', 9, 'x')]), round(2, 'b', [finding('a.js', 2, 'two')], { added: 1, removed: 1, files: ['a.js'] })] });
  const state = emptyState(7, 'o/r');
  // The entry as an adopted posted copy holds it: each red flag by its name alone.
  state.extensions = [{ source: 'plan', round: 2, head: 'b', status: 'granted', by: 'human', reasons: [], red_flags: ['looping'], human: { answer: 'approve' }, mode: 'ask', max: 2 }];
  const entry = revalidate({ state, source: 'plan', round: 2, head: 'c0ffee1234', history: looped });
  assert.deepEqual([entry.status, entry.human?.answer], ['granted', 'approve']);
  assert.match(askQuestion(7, 3, null, ['looping', 'bloating: added 90 lines']), /red flags \(looping, bloating\)/u);
});

test('signals: a finding reported again after its id closed, reworded in the same place or moved to another file under the same title, still loops', () => {
  // The ids come from the one writer of finding ids: round 1 records the finding, round 2 leaves it out, so it closes
  // as not reported again, and round 3's reports of it, by its id and by its title, are new findings with new ids.
  const [h1, h2, h3] = ['1', '2', '3'].map((digit) => digit.repeat(40));
  const plan = [{ id: 'engine:codex-local', reviewer: 'codex-local', stage: 'independent', files: null }];
  const paths = { tracked: () => true, lines: () => 100 };
  const state = { ...emptyState(7, 'o/r'), floored: true, rounds: [] };
  const step = (head, list) => {
    state.rounds.push({ head });
    recordFindings(state, 'engine:codex-local', { head, reviewer: 'codex-local', list }, { mint: true, paths, plan, stage: 'independent', listed: listedTo(state, plan, 'engine:codex-local'), range: (seen, to) => ({ from: seen ?? to, to }) });
    recordFindings(state, null, null, { plan, head, complete: new Set(['independent']), range: (seen, to) => ({ from: seen ?? to, to }) });
    return state.passes['engine:codex-local'].list;
  };
  const [first] = step(h1, [{ ...finding('src/a.js', 10, 'Refund total is never checked'), severity: 'medium' }]);
  step(h2, []);
  assert.equal(state.index[first.id].state, 'not_reported');
  const [reworded, moved] = step(h3, [
    { ...finding('src/a.js', 11, 'Unvalidated sum on refund'), severity: 'medium', returned_id: first.id },
    { ...finding('src/b.js', 99, 'Refund total is never checked'), severity: 'medium' },
  ]);
  assert.ok(![reworded.id, moved.id].includes(first.id), 'a closed id is final: each repeat is a new finding');
  const rounds = [round(1, h1, [first]), round(2, h2, []), round(3, h3, [reworded, moved])];
  const loops = signals({ rounds });
  assert.equal(loops.looping, true);
  assert.deepEqual(loops.evidence.looping.map((each) => [each.id, each.match, each.earlier_round]), [[reworded.id, 'place', 1], [moved.id, 'title', 1]]);
  for (const reason of loops.reasons) assert.doesNotMatch(reason, /Refund|refund/u, 'the reason names the id, never the title');
});

test('await-review at the cap, with remotes of several repositories: the rerun the ask names ends in --repo', async (t) => {
  // #251: the review-rounds rule counts the Human's answer there only on a raise that names its repository.
  const { project, run } = botProject(t);
  for (const [name, url] of [['origin', 'https://github.com/acme/notes.git'], ['other', 'https://github.com/qg/voila.git']]) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: project.root });
  }
  await run(converging);
  const state = readLocalState(project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'f.js:3 is a valid high finding' });
  writeLocalState(project, state);
  const ask = await run(converging);
  assert.deepEqual([ask.out.status, ask.out.then], ['extension_ask', 'aidrian pr await-review 42 --request --repo acme/notes']);
});

test('await-review at the cap, with one repository`s remotes: the rerun names no --repo', async (t) => {
  const { project, run } = botProject(t);
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/notes.git'], { cwd: project.root });
  await run(converging);
  const state = readLocalState(project, 42);
  recordVerdict(state, { verdict: 'extend', reason: 'f.js:3 is a valid high finding' });
  writeLocalState(project, state);
  assert.equal((await run(converging)).out.then, 'aidrian pr await-review 42 --request');
});

// #302: the approval binds to one repository, the one the Human's answer names, and its record is that repository's.
test('the review-extend rule binds the answer to the repository the call acts on', (t) => {
  const g = guarded(t);
  for (const [name, url] of [['origin', 'https://github.com/me/notes.git'], ['upstream', 'https://github.com/up/notes.git']]) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: g.dir });
  }
  const state = emptyState(12, 'up/notes');
  state.extensions = [{ source: 'plan', round: 2, head: 'abc', status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeLocalState(g.project, state);
  const question = (repo) => `Pull request ${repo}#12 reached its review-round cap. Grant one extra review round, round 3?`;
  g.write(g.answer(question('up/notes'), 'Approve round 3'));
  assert.equal(g.run('aidrian pr extend 12 --human approve --repo up/notes'), null, 'the repository the answer names');
  assert.match(g.run('aidrian pr extend 12 --human approve') ?? '', /must name the one it acts on/u, 'no --repo with several repositories');
  assert.match(g.run('aidrian pr extend 12 --human approve --repo x/y') ?? '', /must name, written out as `<owner>\/<name>`, one of the repositories/u);
  g.write(g.answer(question('me/notes'), 'Approve round 3'));
  assert.match(g.run('aidrian pr extend 12 --human approve --repo up/notes') ?? '', /no question answered since the judge's verdict names up\/notes#12/u, 'an answer about the fork`s pull request of that number');
  g.write(g.answer('Pull request #12 reached its review-round cap. Grant one extra review round, round 3?', 'Approve round 3'));
  assert.ok(g.run('aidrian pr extend 12 --human approve --repo up/notes'), 'a question with no repository approves nothing once the checkout has one');
});

test('aidrian pr extend in a fork checkout records and posts only on the repository the forge names, not origin`s', async (t) => {
  // origin is the fork, me/notes; the forge's default, which the review step acted on, is the parent, up/notes.
  const g = guarded(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: g.dir });
  git('switch', '-q', '-c', 'main');
  git('add', '.aidrian');
  git('commit', '-qm', 'base');
  for (const [name, url] of [['origin', 'https://github.com/me/notes.git'], ['upstream', 'https://github.com/up/notes.git']]) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: g.dir });
  }
  // The parent's base branch, fetched: its policy is the one the approval is held to (#303).
  git('update-ref', 'refs/remotes/upstream/main', 'main');
  const fork = emptyState(12, 'me/notes');
  writeLocalState(g.project, fork);
  const parent = emptyState(12, 'up/notes');
  parent.extensions = [{ source: 'plan', round: 2, head: 'a'.repeat(40), status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeLocalState(g.project, parent);
  const posted = [];
  const reads = [];
  const forge = {
    change: (ref, fields, options = {}) => (reads.push(options.repo ?? null), { number: 12, url: 'https://github.com/up/notes/pull/12', headRefOid: 'a'.repeat(40), baseRefName: 'main', isCrossRepository: false }),
    conversationComments: () => [],
    postComment: (repo, n, body) => (posted.push(repo), { id: 1, body }),
    editComment: (repo) => (posted.push(repo), {}),
    viewer: () => 'someone',
    visibility: () => 'PRIVATE',
    pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
  };
  const log = t.mock.method(console, 'log', () => {});
  const code = await runExtend(['12', '--human', 'approve'], g.project, loadConfig(g.project).config, { forge, env: {} });
  log.mock.restore();
  assert.equal(code, 0);
  assert.equal(readLocalState(g.project, 12, 'up/notes').extensions[0].status, 'granted', 'the parent`s record holds the grant');
  assert.equal(readLocalState(g.project, 12, 'me/notes').extensions, undefined, 'the fork`s record of #12 is untouched');
  assert.ok(posted.every((repo) => repo === 'up/notes'), `posted only on the parent: ${posted.join(', ')}`);
  assert.ok(reads.slice(1).every((repo) => repo === 'up/notes'), 'the head is read from the parent');
});

// The security re-review of #251: a repository with no record of its own was given origin's, under the old file name.
test('the review-extend rule never takes another repository`s ask as the call`s', (t) => {
  const g = guarded(t, { asking: false });
  for (const [name, url] of [['origin', 'https://github.com/me/notes.git'], ['upstream', 'https://github.com/up/notes.git']]) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: g.dir });
  }
  const fork = { ...emptyState(12, 'me/notes'), revision: 2 };
  fork.extensions = [{ source: 'plan', round: 2, head: 'abc', status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeFileSync(recordFile(g.project, 12), JSON.stringify(fork));
  g.write(g.answer('Pull request up/notes#12 reached its review-round cap. Grant one extra review round, round 3?', 'Approve round 3'));
  assert.match(g.run('aidrian pr extend 12 --human approve --repo up/notes') ?? '', /holds no extension check for pull request #12/u, 'the fork`s ask is not the upstream`s');
});

test('aidrian pr extend on one repository never records on another`s record of that number', async (t) => {
  const g = guarded(t, { asking: false });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: g.dir });
  git('switch', '-q', '-c', 'main');
  git('add', '.aidrian');
  git('commit', '-qm', 'base');
  for (const [name, url] of [['origin', 'https://github.com/me/notes.git'], ['upstream', 'https://github.com/up/notes.git']]) git('remote', 'add', name, url);
  git('update-ref', 'refs/remotes/upstream/main', 'main');
  const fork = { ...emptyState(12, 'me/notes'), revision: 2 };
  fork.extensions = [{ source: 'plan', round: 2, head: 'a'.repeat(40), status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeFileSync(recordFile(g.project, 12), JSON.stringify(fork));
  const before = readFileSync(recordFile(g.project, 12), 'utf8');
  const forge = {
    change: () => ({ number: 12, url: 'https://github.com/up/notes/pull/12', headRefOid: 'a'.repeat(40), baseRefName: 'main', isCrossRepository: false }),
    conversationComments: () => [], postComment: () => ({}), editComment: () => ({}), viewer: () => 'someone', visibility: () => 'PRIVATE',
    pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
  };
  t.mock.method(console, 'log', () => {});
  await assert.rejects(runExtend(['12', '--human', 'approve', '--repo', 'up/notes'], g.project, loadConfig(g.project).config, { forge, env: {} }), /no extension waits for the Human/u);
  assert.equal(readFileSync(recordFile(g.project, 12), 'utf8'), before, 'the fork`s record is untouched');
  assert.equal(readLocalState(g.project, 12, 'up/notes'), null, 'and the upstream got no copy of it');
});

test('await-review at the cap never decides on another repository`s record of that number', async (t) => {
  // botProject's forge acts on acme/notes; another repository's #42, under the old file name, holds an ask at round 3.
  const { project, run } = botProject(t);
  const other = { ...emptyState(42, 'other/x'), revision: 2 };
  other.extensions = [{ source: 'bot', round: 3, head: 'zzz', status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-08-23T07:00:00.000Z' } }];
  mkdirSync(path.dirname(recordFile(project, 42)), { recursive: true });
  writeFileSync(recordFile(project, 42), JSON.stringify(other));
  const capped = await run(converging);
  assert.equal(capped.out.status, 'extension_check', 'acme/notes#42 gets its own check, not other/x`s ask');
  assert.equal(JSON.parse(readFileSync(recordFile(project, 42), 'utf8')).repo, 'other/x', 'other/x`s record is left as it was');
});

for (const mode of ['human', 'verdict']) test(`ordinary extension ${mode} keeps opening local obligations under a newer posted copy and refuses concurrent changes`, async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-extend-posted-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: null }, review: { record: 'comment' } }));
  // process-proof: the actual extension command holds publication to a committed base policy.
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  // process-proof: the fixture needs a real base commit for the command's held-policy read.
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.aidrian'], ['commit', '-qm', 'base']]) git(...args);
  // process-proof: use the actual committed head in both local and posted extension records.
  const head = git('rev-parse', 'HEAD');
  const project = projectAt(dir);
  const config = loadConfig(project).config;
  t.mock.method(console, 'log', () => {});
  for (const concurrent of [false, true]) {
    const pr = concurrent ? 44 : 43;
    const pending = [{ id: 'opening-local', kind: 'review', repo: 'o/r', head }];
    const seed = { ...emptyState(pr, 'o/r'), rounds: [{ head, at: 'same' }], pending,
      extensions: [{ source: 'plan', round: 2, head, status: mode === 'human' ? 'asking' : 'judging',
        judge: { verdict: 'extend', reason: 'r', at: '2026-01-01T00:00:00Z' } }] };
    writeLocalState(project, seed);
    const remote = { ...structuredClone(seed), revision: 50, pending: [] };
    const comments = [{ id: 1, user: { login: 'someone' }, author_association: 'MEMBER', body: summaryBody(remote, null, 'extension_ask', OPEN) }];
    const published = [];
    const forge = {
      ...PRIVATE_PR, pull: () => INSIDE,
      change: () => ({ headRefOid: head, baseRefName: 'main', isCrossRepository: false }),
      conversationComments: () => comments, viewer: () => 'someone',
      postComment: (_repo, _pr, body) => (published.push(body), { id: 2 }),
      editComment: (_repo, _id, body) => (published.push(body), {}),
    };
    const file = recordFile(project, pr, 'o/r');
    let before;
    let injected = false;
    const deps = { repo: 'o/r', forge, get env() {
      if (concurrent && !injected) {
        injected = true;
        const latest = readLocalState(project, pr, 'o/r');
        latest.pending.push({ ...pending[0], id: 'concurrent' });
        writeLocalState(project, latest);
        before = readFileSync(file, 'utf8');
      }
      return {};
    } };
    const args = [String(pr), ...(mode === 'human' ? ['--human', 'deny'] : ['--verdict', 'stop', '--reason', 'cap stands'])];
    if (concurrent) {
      await assert.rejects(runExtend(args, project, config, deps), /changed while/u);
      assert.equal(injected, true);
      assert.equal(readFileSync(file, 'utf8'), before, 'concurrent source remains unchanged by the refused command');
      assert.deepEqual(published, []);
    } else {
      assert.equal(await runExtend(args, project, config, deps), 0);
      const saved = readLocalState(project, pr, 'o/r');
      assert.ok(saved.revision > 50, 'the newer posted copy was selected');
      assert.equal(saved.extensions[0].status, mode === 'human' ? 'denied' : 'stopped');
      assert.deepEqual(saved.pending, pending);
      assert.equal(published.length, 1, 'the actual command publishes its successful decision');
    }
  }
});

test('a Human`s deny that lands after a review step retired the check is refused, and neither the record nor the log holds it', async (t) => {
  const { logPath } = await import('../plugins/aidrian/lib/dispatch-log.mjs');
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-extend-conflict-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const config = loadConfig(project).config;
  const head = 'c'.repeat(40);
  const next = 'e'.repeat(40);
  writeLocalState(project, { ...emptyState(7, 'o/r'), rounds: [{ head, at: '2026-11-25T10:00:00.000Z' }], extensions: [{ source: 'plan', round: 2, head, at: '2026-11-25T10:00:00.000Z', mode: 'ask', status: 'asking', by: 'judge', reasons: ['r'] }] }, { repo: 'o/r' });
  // `aidrian pr extend` has read the record; a review step on a head that only caught up with the base retires the
  // check and saves before the extend writes.
  let retired = false;
  const env = new Proxy({}, { get: (_target, key) => {
    if (!retired) {
      retired = true;
      const step = readLocalState(project, 7, 'o/r');
      retireChecks(step, { source: 'plan', head: next });
      writeLocalState(project, step, { repo: 'o/r' });
    }
    return undefined;
  } });
  const printed = [];
  t.mock.method(console, 'log', (line) => printed.push(line));
  await assert.rejects(runExtend(['7', '--human', 'deny'], project, config, { repo: 'o/r', env, forge: { change: () => ({ headRefOid: next }) } }), /changed while this command ran: another write changed its extension checks, so nothing was recorded\. Run the command again on the current record/u);
  t.mock.restoreAll();
  assert.equal(retired, true, 'the step saved between the extend`s read and its write');
  assert.deepEqual(printed, [], 'never `recorded`');
  const [check] = readLocalState(project, 7, 'o/r').extensions;
  assert.deepEqual([check.status, check.by, check.human], ['stopped', 'catch_up', undefined], 'the step`s retirement stands, with no denial');
  const log = logPath(project, config);
  let rows = '';
  try {
    rows = readFileSync(log, 'utf8');
  } catch {}
  assert.doesNotMatch(rows, /deny|denied/u, 'no denial in the dispatch log');
});

test('await-review at the cap whose save meets another command`s extension checks exits non-zero, and logs no extension change', async (t) => {
  const { logPath } = await import('../plugins/aidrian/lib/dispatch-log.mjs');
  const bot = botProject(t);
  const quiet = t.mock.method(console, 'error', () => {});
  const theirs = { source: 'plan', round: 2, head: 'zzz', at: '2026-08-23T07:10:00Z', mode: 'ask', status: 'judging', by: null, reasons: [] };
  let bytes;
  const during = () => {
    writeLocalState(bot.project, { ...emptyState(42, 'acme/notes'), extensions: [theirs] }, { repo: 'acme/notes' });
    bytes = readFileSync(recordFile(bot.project, 42, 'acme/notes'), 'utf8');
  };
  const capped = await bot.run(converging, { during });
  assert.equal(capped.code, 1);
  assert.match(quiet.mock.calls.map((call) => call.arguments.join(' ')).join('\n'), /changed while this command ran: another write changed its extension checks/u);
  assert.deepEqual(readLocalState(bot.project, 42, 'acme/notes').extensions, [theirs], 'the other command`s checks, and no check of this run');
  assert.equal(readFileSync(recordFile(bot.project, 42, 'acme/notes'), 'utf8'), bytes);
  let rows = '';
  try {
    rows = readFileSync(logPath(bot.project, loadConfig(bot.project).config), 'utf8');
  } catch {}
  assert.doesNotMatch(rows, /review_extension/u, 'no extension change reaches the dispatch log');
  // With no other write, the same run logs its check once the record holds it.
  const clean = botProject(t);
  const append = fs.appendFileSync;
  let observed = false;
  t.mock.method(fs, 'appendFileSync', (file, text, ...args) => {
    if (String(text).includes('"event":"review_extension"')) {
      observed = true;
      assert.ok(readLocalState(clean.project, 42, 'acme/notes').extensions.length, 'the record exists before the success event');
    }
    return append(file, text, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const independent = () => writeLocalState(clean.project, {
    ...emptyState(42, 'acme/notes'), signoffs: { other: { head: HEAD_C, by: 'tester', at: '2026-01-01' } },
  });
  assert.equal((await clean.run(converging, { during: independent })).code, 10);
  assert.equal(readLocalState(clean.project, 42, 'acme/notes').signoffs.other.by, 'tester');
  assert.equal(observed, true, 'the event-order assertion ran');
  assert.match(readFileSync(logPath(clean.project, loadConfig(clean.project).config), 'utf8'), /"event":"review_extension"/u);
});

// A project with its state folder inside a temporary folder, and pull request 7 of o/r with a check at the cap waiting
// for the Human on HEAD_C.
const HEAD_C = 'c'.repeat(40);
const ASKING = { source: 'plan', round: 2, head: HEAD_C, at: '2026-11-25T10:00:00.000Z', mode: 'ask', status: 'asking', by: 'judge', reasons: ['r'] };
function extendProject(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-extend-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const round = { head: HEAD_C, at: '2026-11-25T10:00:00.000Z' };
  // The repository's own file, and a newer record under the old name that a session on an older plugin wrote, which
  // holds the check: the reader merges the two.
  writeLocalState(project, { ...emptyState(7, 'o/r'), rounds: [round] }, { repo: 'o/r' });
  const own = readLocalState(project, 7, 'o/r');
  writeFileSync(recordFile(project, 7, null), `${JSON.stringify({ ...own, revision: own.revision + 4, updatedAt: '2026-11-25T11:00:00.000Z', extensions: [ASKING] }, null, 2)}\n`);
  const extend = (args, env = {}) => runExtend(['7', ...args], project, loadConfig(project).config, { repo: 'o/r', env, forge: { change: () => ({ headRefOid: HEAD_C }) } });
  return { project, extend };
}

test('an extension decision with the repository`s file and an old-name record both present records, and a change meanwhile is refused', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { project, extend } = extendProject(t);
  assert.equal(readLocalState(project, 7, 'o/r').extensions[0].status, 'asking', 'the reader merges the old-name record');
  assert.equal(await extend(['--human', 'deny']), 0, 'both files as read: it records');
  assert.deepEqual(readLocalState(project, 7, 'o/r').extensions.map((each) => [each.status, each.human?.answer]), [['denied', 'deny']]);
  assert.throws(() => readFileSync(recordFile(project, 7, null)), /ENOENT/u, 'and the old-name record moved into the repository`s file');
  // The same two files, and another command's change to the checks between the read and the write: refused.
  const raced = extendProject(t);
  let wrote = false;
  const env = new Proxy({}, { get: () => {
    if (!wrote) {
      wrote = true;
      const other = readLocalState(raced.project, 7, 'o/r');
      retireChecks(other, { source: 'plan', head: 'e'.repeat(40) });
      writeLocalState(raced.project, other, { repo: 'o/r' });
    }
    return undefined;
  } });
  await assert.rejects(raced.extend(['--human', 'deny'], env), /changed while this command ran/u);
  assert.deepEqual(readLocalState(raced.project, 7, 'o/r').extensions.map((each) => [each.status, each.human]), [['stopped', undefined]]);
});

test('an extension decision preserves an independent signoff while retaining its current check', async (t) => {
  const { project, extend } = extendProject(t);
  t.mock.method(console, 'log', () => {});
  let changed = false;
  const env = new Proxy({}, { get: () => {
    if (!changed) {
      changed = true;
      const state = readLocalState(project, 7, 'o/r');
      state.signoffs.other = { head: HEAD_C, by: 'tester', at: '2026-01-01' };
      writeLocalState(project, state);
    }
    return undefined;
  } });
  assert.equal(await extend(['--human', 'deny'], env), 0);
  const saved = readLocalState(project, 7, 'o/r');
  assert.equal(changed, true);
  assert.equal(saved.signoffs.other.by, 'tester');
  assert.equal(saved.extensions[0].human.answer, 'deny');
});
