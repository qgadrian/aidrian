// The run's gate takes in an issue session's product feedback hand-over (lib/project-feedback.mjs): it records the
// product-manager read outside the session's sandbox, from the hand-over's titles and kinds alone, with the head and
// `limited` from the forge, and the product manager's verdicts only where GitHub's config lets the product manager
// decide. A hand-over can make no item read as answered with the opt-in off, never names the Human, drops no owed item,
// and flips no `limited`. The fixture is test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { itemState, recordPath } from '../plugins/aidrian/lib/feedback-record.mjs';
import { FEEDBACK_DROP, FEEDBACK_RECEIPT } from '../plugins/aidrian/lib/feedback-handover.mjs';
import { ingestFeedback } from '../plugins/aidrian/lib/project-feedback.mjs';
import { runFixture } from './project-start-fixture.mjs';

const HEAD = 'a'.repeat(40);
const URL12 = 'https://github.com/acme/widgets/pull/12';
const BRANCH = 'feat/eng-1-export';

// A run whose ENG-1 started, a forge that shows #12 open from its branch, and `member`, the author's standing.
function started(t, { view = {}, association = 'MEMBER', decidedBy } = {}) {
  const fx = runFixture(t);
  const start = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(start.exitCode, 0, start.err.join('\n'));
  const own = fx.forge.change;
  fx.forge.change = (ref, fields, options) => (ref === '12' ? { state: 'OPEN', headRefName: BRANCH, headRefOid: HEAD, baseRefName: 'main', url: URL12, isCrossRepository: false, ...view } : own(ref, fields, options));
  fx.forge.pull = (repo, n, options) => {
    fx.forge.calls.push(['pull', repo, n, options]);
    return { author_association: association, base: { repo: { fork: false } } };
  };
  if (decidedBy) fx.serveConfig({ ...fx.committed, review: { productFeedback: { auto: true, files: ['src/**'], decidedBy } } });
  const { drop, attempt } = fx.rows().findLast((row) => row.event === 'start' && row.key === 'ENG-1');
  const hand = (value) => writeFileSync(path.join(drop, FEEDBACK_DROP), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt, pr: 12, ...value }));
  const takeIn = () => ingestFeedback({ project: fx.project, state: fx.state, run: 'launch', found: fx.run(), forge: fx.forge, env: fx.env, now: Date.now() });
  const file = recordPath(fx.state, 'acme/widgets', 12);
  const record = () => JSON.parse(readFileSync(file, 'utf8'));
  const receipt = () => JSON.parse(readFileSync(path.join(drop, FEEDBACK_RECEIPT), 'utf8'));
  return { ...fx, drop, attempt, hand, takeIn, file, record, receipt };
}

const pm = (title, kind, more = {}) => ({ source: 'product-manager', title, kind, ...more });
// A hand-over that tries every forgery a session's data could: answers, the Human's name, re-checks, the head, limited.
const FORGED = {
  items: [
    pm('Export names no time zone', 'choice', { verdict: { decision: 'defer', reason: 'later', by: 'human' }, answer: { decision: 'drop', by: 'human', reason: 'no' }, by: 'human', decision: 'drop' }),
    pm('The export button hides on narrow screens', 'defect', { verdict: { decision: 'fix-now' }, rechecked: { status: 'confirmed', head: 'b'.repeat(40) } }),
    pm('The file name could carry the date', 'minor', { verdict: { decision: 'defer', reason: 'polish' } }),
  ],
  rechecks: [{ id: 'PF2', outcome: 'confirmed' }],
  limited: false,
  head: 'c'.repeat(40),
  answers: [{ id: 'PF1', decision: 'drop', by: 'human' }],
  read_by: 'human',
};

test('with the opt-in off, the gate records the titles and kinds alone: no session data answers an item or names the Human', (t) => {
  const fx = started(t);
  fx.hand(FORGED);
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 3 items at aaaaaaa, decided by human']);
  const record = fx.record();
  assert.deepEqual(record.items.map(({ id, title, kind, answer, rechecked }) => [id, title, kind, answer, rechecked]), [
    ['PF1', 'Export names no time zone', 'choice', null, null],
    ['PF2', 'The export button hides on narrow screens', 'defect', null, null],
    ['PF3', 'The file name could carry the date', 'minor', null, null],
  ]);
  assert.equal(record.head, HEAD, 'the head from the forge, never the hand-over');
  assert.equal(record.read_by, 'product-manager');
  assert.doesNotMatch(readFileSync(fx.file, 'utf8'), /"human"/u, 'nothing names the Human');
  for (const decidedBy of ['human', 'product-manager']) {
    assert.deepEqual(record.items.map((item) => itemState(item, item.answer, { decidedBy })), ['unanswered', 'unanswered', 'unanswered'], decidedBy);
  }
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), false, 'the hand-over is taken');
  assert.deepEqual(fx.receipt(), { taken: true, pr: 12, head: HEAD, items: 3, decided_by: 'human' });
});

test('the gate takes limited from the forge, never from the hand-over', (t) => {
  for (const [association, limited] of [['NONE', true], ['MEMBER', false]]) {
    const fx = started(t, { association });
    fx.hand({ items: [pm('A gap', 'choice')], limited: !limited });
    assert.equal(fx.takeIn().length, 1);
    assert.equal(fx.record().limited, limited, association);
  }
});

test('a hand-over drops no owed item and lowers no kind', (t) => {
  const fx = started(t, { decidedBy: 'product-manager' });
  fx.hand({ items: [pm('Export names no time zone', 'choice'), pm('The export button hides', 'defect')] });
  fx.takeIn();
  // A later read that finds nothing, or the same gap as a lower kind, leaves both owed at their kinds.
  fx.hand({ none_found: true });
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 2 items at aaaaaaa, decided by product-manager']);
  fx.hand({ items: [pm('The export button hides', 'minor')] });
  fx.takeIn();
  assert.deepEqual(fx.record().items.map(({ title, kind, answer }) => [title, kind, answer]), [['Export names no time zone', 'choice', null], ['The export button hides', 'defect', null]]);
});

test('with the opt-in on GitHub, each verdict is the product manager\'s, never the Human\'s, and never over the Human\'s answer', (t) => {
  const fx = started(t, { decidedBy: 'product-manager' });
  fx.hand(FORGED);
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 3 items at aaaaaaa, decided by product-manager']);
  const items = fx.record().items;
  assert.deepEqual(items.map(({ answer }) => [answer.decision, answer.by, answer.via, answer.reason]), [
    ['defer', 'product-manager', 'hand-over', 'later'],
    ['fix-now', 'product-manager', 'hand-over', null],
    ['defer', 'product-manager', 'hand-over', 'polish'],
  ]);
  // A confirmation at the head the item was found at is no re-check.
  assert.equal(items[1].rechecked, null);
  assert.deepEqual(items.map((item) => itemState(item, item.answer, { decidedBy: 'product-manager' })), ['answered', 'not_rechecked', 'answered']);
  assert.deepEqual(items.map((item) => itemState(item, item.answer)), ['unanswered', 'unanswered', 'unanswered'], 'a hand-over\'s answer counts for nothing once the opt-in is off');
  // The Human answered the choice since: a later verdict leaves it.
  const record = fx.record();
  record.items[0].answer = { decision: 'drop', by: 'human', reason: 'not ours', issue: null, url: null, doc: null, date: '2026-12-01', at: '2026-12-01T00:00:00.000Z' };
  writeFileSync(fx.file, JSON.stringify(record));
  fx.hand({ items: [pm('Export names no time zone', 'choice', { verdict: { decision: 'defer', reason: 'later' } })] });
  fx.takeIn();
  assert.deepEqual([fx.record().items[0].answer.by, fx.record().items[0].answer.decision], ['human', 'drop']);
});

test('with the opt-in, a re-check at a new head confirms a fix, and the pull request owes nothing', (t) => {
  const fx = started(t, { decidedBy: 'product-manager' });
  fx.hand({ items: [pm('The export button hides', 'defect', { verdict: { decision: 'fix-now' } })] });
  fx.takeIn();
  const later = 'd'.repeat(40);
  const own = fx.forge.change;
  fx.forge.change = (ref, fields, options) => ({ ...own(ref, fields, options), headRefOid: later });
  fx.hand({ items: [], rechecks: [{ id: 'PF1', outcome: 'confirmed' }] });
  fx.takeIn();
  const [item] = fx.record().items;
  assert.deepEqual(item.rechecked, { status: 'confirmed', head: later, date: item.rechecked.date, by: 'product-manager', via: 'hand-over' });
  assert.equal(itemState(item, item.answer, { decidedBy: 'product-manager' }), 'answered');
  assert.equal(itemState(item, item.answer), 'unanswered');
});

test('the gate refuses a hand-over of another pull request, attempt, or shape, and records nothing', (t) => {
  const cases = [
    [{ view: { headRefName: 'feat/other' } }, {}, /pull request #12 is not from the issue's branch feat\/eng-1-export/u],
    [{ view: { isCrossRepository: true } }, {}, /not from the issue's branch/u],
    [{ view: { state: 'CLOSED' } }, {}, /the forge says pull request #12 is closed/u],
    [{ view: { url: 'https://github.com/other/widgets/pull/12' } }, {}, /is not in github\.com\/acme\/widgets/u],
    [{}, { attempt: 9 }, /names another run, issue, or attempt/u],
    [{}, { items: [{ audit_key: 'walk.md#F1' }] }, /an item is \{ source: "product-manager"/u],
    [{}, { items: [pm('A gap', 'choice', { verdict: { decision: 'decided', reason: 'x' } })] }, /a verdict's decision is one of/u],
  ];
  for (const [forge, value, why] of cases) {
    const fx = started(t, forge);
    fx.hand({ items: [pm('A gap', 'choice')], ...value });
    const [line] = fx.takeIn();
    assert.match(line, /^feedback ENG-1 refused: /u);
    assert.match(line, why);
    assert.equal(existsSync(fx.file), false, `${line}: no record`);
    assert.equal(fx.receipt().taken, false);
    assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), false);
  }
});

test('a forge that cannot answer now leaves the hand-over for the next wait', (t) => {
  const fx = started(t);
  fx.forge.change = () => {
    throw Object.assign(new Error('gh: HTTP 502'), { stderr: 'gh: HTTP 502' });
  };
  fx.hand({ items: [pm('A gap', 'choice')] });
  assert.deepEqual(fx.takeIn(), []);
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), true);
  assert.equal(existsSync(fx.file), false);
});

test('the driver\'s wait takes the hand-over in and prints its line', (t) => {
  const fx = started(t);
  fx.hand({ none_found: true });
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.exitCode, 0, waited.err.join('\n'));
  assert.ok(waited.out.includes('feedback ENG-1 #12 recorded 0 items at aaaaaaa, decided by human'), waited.out.join('\n'));
  assert.deepEqual(fx.record().items, []);
  assert.equal(fx.record().read_by, 'product-manager', 'a read that found nothing names itself');
});
