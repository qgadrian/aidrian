// The run's gate takes in an issue session's product feedback hand-over (lib/project-feedback.mjs): it records the
// product-manager read outside the session's sandbox, from the hand-over's titles and kinds alone, with the head and
// `limited` from the forge, only while the head it read is the forge's, and the product manager's verdicts only where
// GitHub's config lets the product manager decide. A hand-over can make no item read as answered with the opt-in off,
// never names the Human, drops no owed item, and flips no `limited`. The fixture is test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { HANDED_MOST, handedStands, itemState, recordPath } from '../plugins/aidrian/lib/feedback-record.mjs';
import { FEEDBACK_DROP, FEEDBACK_RECEIPT } from '../plugins/aidrian/lib/feedback-handover.mjs';
import { ingestFeedback } from '../plugins/aidrian/lib/project-feedback.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { assertFullDrop, feedbackDrop } from './project-drop-fixture.mjs';
import { recordIssue, runFixture } from './project-start-fixture.mjs';

const HEAD = 'a'.repeat(40);
const URL12 = 'https://github.com/acme/widgets/pull/12';
const BRANCH = 'feat/eng-1-export';

// A run whose ENG-1 started, a forge that shows #12 open from its branch, and `member`, the author's standing.
function started(t, { view = {}, association = 'MEMBER', decidedBy, fx: projected, anchor = false } = {}) {
  const fx = projected ?? runFixture(t);
  if (!projected) {
    const start = fx.cmd(['start', 'launch', 'ENG-1']);
    assert.equal(start.exitCode, 0, start.err.join('\n'));
  }
  if (anchor) assertFullDrop(fx);
  const own = fx.forge.change;
  fx.forge.change = (ref, fields, options) => (ref === '12' ? { state: 'OPEN', headRefName: BRANCH, headRefOid: HEAD, baseRefName: 'main', url: URL12, isCrossRepository: false, ...view } : own(ref, fields, options));
  fx.forge.pull = (repo, n, options) => {
    fx.forge.calls.push(['pull', repo, n, options]);
    return { author_association: association, base: { repo: { fork: false } } };
  };
  if (decidedBy) fx.serveConfig({ ...fx.committed, review: { productFeedback: { auto: true, files: ['src/**'], decidedBy } } });
  const { drop, attempt } = fx.rows().findLast((row) => row.event === 'start' && row.key === 'ENG-1');
  // As the session's `record` hands over. The gate's earlier receipt stays, and ends nothing.
  let given = 0;
  const hand = (value) => {
    writeFileSync(path.join(drop, FEEDBACK_DROP), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt, pr: 12, repository: 'github.com/acme/widgets', head: HEAD, base: 'main', at: new Date((given += 1)).toISOString(), ...value }));
  };
  const takeIn = () => {
    const lines = ingestFeedback({ project: fx.project, state: fx.state, run: 'launch', found: fx.run(), forge: fx.forge, env: fx.env, now: Date.now() });
    if (projected) fx.assertNoLaunch();
    return lines;
  };
  const file = recordPath(fx.state, 'acme/widgets', 12);
  const record = () => JSON.parse(readFileSync(file, 'utf8'));
  // The gate's receipt, apart from the hash that ties it to its hand-over.
  const receipt = () => {
    const { hand_over: id, ...rest } = JSON.parse(readFileSync(path.join(drop, FEEDBACK_RECEIPT), 'utf8'));
    assert.match(id, /^[0-9a-f]{64}$/u);
    return rest;
  };
  return { ...fx, drop, attempt, hand, takeIn, file, record, receipt };
}

const pm = (title, kind, more = {}) => ({ source: 'product-manager', title, kind, ...more });
// A hand-over that tries every forgery a session's data could: answers, the Human's name, re-checks, limited.
const FORGED = {
  items: [
    pm('Export names no time zone', 'choice', { verdict: { decision: 'defer', reason: 'later', by: 'human' }, answer: { decision: 'drop', by: 'human', reason: 'no' }, by: 'human', decision: 'drop' }),
    pm('The export button hides on narrow screens', 'defect', { verdict: { decision: 'fix-now' }, rechecked: { status: 'confirmed', head: 'b'.repeat(40) } }),
    pm('The file name could carry the date', 'minor', { verdict: { decision: 'defer', reason: 'polish' } }),
  ],
  rechecks: [{ id: 'PF2', outcome: 'confirmed' }],
  limited: false,
  answers: [{ id: 'PF1', decision: 'drop', by: 'human' }],
  read_by: 'human',
};

test('with the opt-in off, the gate records the titles and kinds alone: no session data answers an item or names the Human', (t) => {
  const fx = started(t, { fx: feedbackDrop(t, { controls: true }) });
  fx.hand(FORGED);
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 3 items at aaaaaaa, decided by human']);
  const record = fx.record();
  assert.deepEqual(record.items.map(({ id, title, kind, answer, rechecked }) => [id, title, kind, answer, rechecked]), [
    ['PF1', 'Export names no time zone', 'choice', null, null],
    ['PF2', 'The export button hides on narrow screens', 'defect', null, null],
    ['PF3', 'The file name could carry the date', 'minor', null, null],
  ]);
  assert.equal(record.head, HEAD);
  assert.equal(record.read_by, 'product-manager');
  // Only the gate's own receipt does, for who decides.
  assert.doesNotMatch(JSON.stringify({ ...record, handed: null }), /"human"/u, 'nothing names the Human');
  for (const decidedBy of ['human', 'product-manager']) {
    assert.deepEqual(record.items.map((item) => itemState(item, item.answer, { decidedBy })), ['unanswered', 'unanswered', 'unanswered'], decidedBy);
  }
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), false, 'the hand-over is taken');
  assert.deepEqual(fx.receipt(), { taken: true, pr: 12, head: HEAD, base: 'main', items: 3, decided_by: 'human' });
});

test('the gate takes limited from the forge, never from the hand-over', (t) => {
  for (const [association, limited] of [['NONE', true], ['MEMBER', false]]) {
    const fx = started(t, { fx: feedbackDrop(t), association });
    fx.hand({ items: [pm('A gap', 'choice')], limited: !limited });
    assert.equal(fx.takeIn().length, 1);
    assert.equal(fx.record().limited, limited, association);
  }
});

test('a hand-over drops no owed item and lowers no kind, and one the record lists is never applied again', (t) => {
  const view = {};
  const fx = started(t, { fx: feedbackDrop(t), view, decidedBy: 'product-manager' });
  fx.hand({ items: [pm('Export names no time zone', 'choice'), pm('The export button hides', 'defect')] });
  fx.takeIn();
  // A later read that finds nothing, or the same gap as a lower kind, leaves both owed at their kinds.
  fx.hand({ none_found: true });
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 2 items at aaaaaaa, decided by product-manager']);
  fx.hand({ items: [pm('The export button hides', 'minor')] });
  fx.takeIn();
  assert.deepEqual(fx.record().items.map(({ title, kind, answer }) => [title, kind, answer]), [['Export names no time zone', 'choice', null], ['The export button hides', 'defect', null]]);
  // A payload that comes again, whatever came after it, gets its own receipt, and nothing over what the Human did since.
  const drop = path.join(fx.drop, FEEDBACK_DROP);
  const fixing = () => fx.hand({ items: [pm('The export button hides', 'defect', { verdict: { decision: 'fix-now' } })] });
  const cleared = () => {
    const record = fx.record();
    assert.equal(record.items[1].answer.decision, 'fix-now');
    record.items[1].answer = null;
    writeFileSync(fx.file, JSON.stringify(record));
    return record;
  };
  fixing();
  const payload = readFileSync(drop, 'utf8');
  const taken = fx.takeIn();
  fx.hand({ none_found: true });
  fx.takeIn();
  let kept = cleared();
  writeFileSync(drop, payload);
  view.headRefOid = 'c'.repeat(40);
  assert.deepEqual([fx.takeIn(), fx.record(), existsSync(drop)], [taken, kept, false], 'even after a push');
  delete view.headRefOid;
  // Another gate takes the same one in while this one reads the forge: the record's lock finds it listed.
  fixing();
  const own = fx.forge.pull;
  fx.forge.pull = (...args) => {
    fx.forge.pull = own;
    fx.takeIn();
    kept = cleared();
    return own(...args);
  };
  fx.takeIn();
  assert.deepEqual(fx.record(), kept);
  // At the most the record lists, a new one is refused with the way out, so none it lists is lost.
  const full = { ...kept, handed: Array.from({ length: HANDED_MOST }, (_, index) => ({ line: `${index}`, receipt: { hand_over: `${index}` } })) };
  writeFileSync(fx.file, JSON.stringify(full));
  fx.hand({ none_found: true });
  const why = 'the record cannot be written (it holds 200 hand-overs, the most it takes, so a person records the feedback of #12, in a session they attend)';
  assert.deepEqual([fx.takeIn(), fx.record(), fx.receipt()], [[`feedback ENG-1 refused: ${why}`], full, { taken: false, why }]);
  // A broken `handed`, or none as in a record from before it, here or in another pull request's record, reads as none.
  const other = recordPath(fx.state, 'acme/widgets', 13);
  mkdirSync(path.dirname(other), { recursive: true });
  for (const handed of ['broken', undefined, [null]]) {
    for (const [file, pr] of [[fx.file, 12], [other, 13]]) writeFileSync(file, JSON.stringify({ ...kept, pr, handed }));
    fx.hand({ none_found: true });
    assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 2 items at aaaaaaa, decided by product-manager']);
    assert.equal(fx.record().handed.length, 1);
  }
});

test('with the opt-in on GitHub, each verdict is the product manager\'s, never the Human\'s, and never over the Human\'s answer', (t) => {
  const fx = started(t, { fx: feedbackDrop(t), decidedBy: 'product-manager' });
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
  assert.deepEqual(items.map((item) => itemState(item, item.answer, { decidedBy: 'product-manager', handed: true })), ['answered', 'not_rechecked', 'answered']);
  assert.deepEqual(items.map((item) => itemState(item, item.answer)), ['unanswered', 'unanswered', 'unanswered'], 'a hand-over\'s answer counts for nothing once the opt-in is off');
  // The Human answered the choice since: a later verdict leaves it.
  const record = fx.record();
  record.items[0].answer = { decision: 'drop', by: 'human', reason: 'not ours', issue: null, url: null, doc: null, date: '2026-12-01', at: '2026-12-01T00:00:00.000Z' };
  writeFileSync(fx.file, JSON.stringify(record));
  fx.hand({ items: [pm('Export names no time zone', 'choice', { verdict: { decision: 'defer', reason: 'later' } }), pm('The file name could carry the date', 'minor')] });
  fx.takeIn();
  assert.deepEqual([fx.record().items[0].answer.by, fx.record().items[0].answer.decision], ['human', 'drop']);
  assert.equal(fx.record().items[2].answer, null, 'a gap found again with no verdict takes none from the earlier hand-over');
});

test('with the opt-in, a re-check at a new head confirms a fix, and the pull request owes nothing', (t) => {
  const fx = started(t, { fx: feedbackDrop(t), decidedBy: 'product-manager' });
  fx.hand({ items: [pm('The export button hides', 'defect', { verdict: { decision: 'fix-now' } })] });
  fx.takeIn();
  const later = 'd'.repeat(40);
  const own = fx.forge.change;
  fx.forge.change = (ref, fields, options) => ({ ...own(ref, fields, options), headRefOid: later });
  // A confirmation made on the earlier head, before the push, confirms nothing at the new one. A re-check comes with a
  // whole read of the diff, one that found nothing new here.
  const rechecks = [{ id: 'PF1', outcome: 'confirmed' }];
  fx.hand({ none_found: true, rechecks });
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 refused: the head moved: the read is of aaaaaaa, and the forge shows #12 at ddddddd now, so run diff and read it again']);
  assert.equal(fx.record().items[0].rechecked, null);
  fx.hand({ none_found: true, rechecks, head: later });
  fx.takeIn();
  const [item] = fx.record().items;
  assert.deepEqual(item.rechecked, { status: 'confirmed', head: later, date: item.rechecked.date, by: 'product-manager', via: 'hand-over' });
  assert.equal(itemState(item, item.answer, { decidedBy: 'product-manager', handed: true }), 'answered');
  // All of it counts for that head and base alone: not after a push, nor on another base branch.
  assert.deepEqual([{ head: later, base: 'main' }, { head: 'e'.repeat(40), base: 'main' }, { head: later, base: 'release' }].map((pr) => handedStands(fx.record(), pr)), [true, false, false]);
  assert.equal(itemState(item, item.answer, { decidedBy: 'product-manager' }), 'unanswered');
  assert.equal(itemState(item, item.answer), 'unanswered');
  const humans = { ...item.answer, by: 'human', via: undefined };
  assert.deepEqual([{ handed: true }, { decidedBy: 'product-manager' }].map((more) => itemState(item, humans, more)), ['not_rechecked', 'not_rechecked'], 'nor does its re-check of the Human\'s own fix-now');
});

test('the gate refuses a hand-over of another pull request, attempt, or shape, and records nothing', (t) => {
  const view = {};
  const fx = started(t, { fx: feedbackDrop(t), view });
  const cases = [
    [{ headRefName: 'feat/other' }, {}, /pull request #12 is not from the issue's branch feat\/eng-1-export/u],
    [{ isCrossRepository: true }, {}, /not from the issue's branch/u],
    [{ state: 'CLOSED' }, {}, /the forge says pull request #12 is closed/u],
    [{ url: 'https://github.com/other/widgets/pull/12' }, {}, /is not in github\.com\/acme\/widgets/u],
    [{ headRefOid: 'c'.repeat(40) }, {}, /the head moved: the read is of aaaaaaa, and the forge shows #12 at ccccccc now/u],
    [{ headRefOid: 'c'.repeat(40) }, { items: undefined, none_found: true }, /the head moved/u],
    // Retargeted since the read: the same head shows another diff.
    [{ baseRefName: 'release' }, {}, /the base branch changed: the read is against main, and the forge shows #12 against release now/u],
    [{}, { base: undefined }, /names no base branch its read is of/u],
    [{}, { at: undefined }, /names no time/u],
    [{}, { items: [], rechecks: [{ id: 'PF1', outcome: 'confirmed' }] }, /a read lists what it found, or says none_found/u],
    // Another repository's pull request may share the number and the head, as a fork's does.
    [{}, { repository: 'github.com/other/widgets' }, /the read is of a pull request of another repository than the run's, github\.com\/acme\/widgets/u],
    [{}, { repository: undefined }, /names no repository its read is of/u],
    [{}, { head: undefined }, /names no head commit its read is of/u],
    [{}, { attempt: 9 }, /names another run, issue, or attempt/u],
    [{}, { items: [{ audit_key: 'walk.md#F1' }] }, /an item is \{ source: "product-manager"/u],
    [{}, { items: [pm('A gap', 'choice', { verdict: { decision: 'decided', reason: 'x' } })] }, /a verdict's decision is one of/u],
  ];
  for (const [shown, value, why] of cases) {
    for (const field of Object.keys(view)) delete view[field];
    Object.assign(view, shown);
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
  const fx = started(t, { fx: feedbackDrop(t) });
  fx.forge.change = () => {
    throw Object.assign(new Error('gh: HTTP 502'), { stderr: 'gh: HTTP 502' });
  };
  fx.hand({ items: [pm('A gap', 'choice')] });
  assert.deepEqual(fx.takeIn(), []);
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), true);
  assert.equal(existsSync(fx.file), false);
});

test('a receipt that cannot be written keeps the hand-over, says so once, and a later read delivers the receipt alone', (t) => {
  const view = {};
  const fx = started(t, { fx: feedbackDrop(t), view, decidedBy: 'product-manager' });
  const receipt = path.join(fx.drop, FEEDBACK_RECEIPT);
  // A folder at the receipt's path is no receipt: the gate takes the hand-over in, and the receipt's rename fails.
  fx.hand({ items: [pm('The export button hides', 'defect', { verdict: { decision: 'fix-now' } })] });
  mkdirSync(receipt);
  const [line, ...more] = fx.takeIn();
  assert.match(line, /^feedback ENG-1 kept: the drop folder .* cannot be written \([A-Z]+\), so the next wait tries its receipt again$/u);
  assert.deepEqual(more, []);
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), true, 'the session still sees its hand-over waiting, never a refusal');
  assert.deepEqual(readdirSync(fx.drop).filter((name) => name.endsWith('.tmp')), [], 'no temporary file is left behind');
  // The Human reopens the fix in an attended session, and the branch moves, before the receipt can be written.
  const record = fx.record();
  record.items[0].rechecked = { status: 'reopened', head: 'd'.repeat(40), date: '2026-12-01' };
  writeFileSync(fx.file, JSON.stringify(record));
  view.headRefOid = 'd'.repeat(40);
  const before = fx.forge.calls.length;
  assert.deepEqual(fx.takeIn(), [], 'the folder still stands, said once per attempt');
  // A receipt of this hand-over that is not whole ends nothing either: the gate writes its own over it.
  rmSync(receipt, { recursive: true });
  const { hand_over: id } = fx.record().handed.at(-1).receipt;
  writeFileSync(receipt, JSON.stringify({ taken: true, hand_over: id }));
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 1 item at aaaaaaa, decided by product-manager']);
  assert.deepEqual(fx.record(), record, 'nothing is recorded again');
  assert.equal(fx.forge.calls.length, before, 'no forge read');
  assert.deepEqual(fx.receipt(), { taken: true, pr: 12, head: HEAD, base: 'main', items: 1, decided_by: 'product-manager' });
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), false);
});

test('the driver\'s wait takes the hand-over in and prints its line', (t) => {
  const fx = started(t, { anchor: true });
  fx.hand({ none_found: true });
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.exitCode, 0, waited.err.join('\n'));
  assert.ok(waited.out.includes('feedback ENG-1 #12 recorded 0 items at aaaaaaa, decided by human'), waited.out.join('\n'));
  assert.deepEqual(fx.record().items, []);
  assert.equal(fx.record().read_by, 'product-manager', 'a read that found nothing names itself');
});

test('a folder at the hand-over\'s path is refused, with its receipt, and the driver\'s wait goes on to the results', (t) => {
  const fx = started(t);
  mkdirSync(path.join(fx.drop, FEEDBACK_DROP));
  const refused = 'feedback ENG-1 refused: the drop\'s product-feedback.json is not a regular file; the hand-over cannot be removed from the drop folder (ERR_FS_EISDIR)';
  assert.deepEqual(fx.takeIn(), [refused]);
  // The receipt is written before the removal, so it stands although the removal failed.
  assert.deepEqual(fx.receipt(), { taken: false, why: 'the drop\'s product-feedback.json is not a regular file' });
  assert.deepEqual(fx.takeIn(), [], 'its receipt beside a hand-over: the gate ended it, and leaves it');
  // In the driver's wait, beside a result the session handed over: wait exits 0 and takes the result in.
  rmSync(path.join(fx.drop, FEEDBACK_RECEIPT));
  writeFileSync(path.join(fx.drop, 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: fx.attempt, status: 'failed', pr: null, decisions: [], stop: 'x' }));
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.exitCode, 0, waited.err.join('\n'));
  assert.ok(waited.out.includes(refused), waited.out.join('\n'));
  assert.ok(waited.out.some((line) => line.startsWith('result ENG-1 failed -> ')), waited.out.join('\n'));
});

test('a drop folder the gate cannot write is refused once per attempt, before any forge read, and never ends a wait again', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && `${SKIP_REQUIRES}folder modes that bind this user` }, (t) => {
  const fx = started(t);
  fx.hand({ items: [pm('A gap', 'choice')] });
  const before = fx.forge.calls.length;
  const refused = 'feedback ENG-1 refused: the drop folder cannot be written, so the hand-over cannot be ended (EACCES)';
  chmodSync(fx.drop, 0o500);
  try {
    const first = fx.cmd(['wait', 'launch', '--max-wait', '0']);
    assert.equal(first.exitCode, 0, first.err.join('\n'));
    assert.ok(first.out.includes(refused), first.out.join('\n'));
    assert.deepEqual(fx.forge.calls.slice(before).filter(([name, ref]) => name === 'change' && ref === '12'), [], 'no forge read of the pull request');
    assert.equal(existsSync(fx.file), false, 'no record');
    assert.deepEqual(fx.takeIn(), [], 'printed once per attempt');
    // The next wait reads the same folder on each pass, and the refusal ends none of them: it waits its whole time. Its
    // clock steps 1 ms a read, so the wait still reaches its deadline.
    let clock = Date.now();
    const start = clock;
    const pauses = [];
    const pause = (ms) => {
      pauses.push(ms);
      clock += ms;
    };
    const waited = fx.cmd(['wait', 'launch', '--max-wait', '90'], { now: clock, clock: () => (clock += 1), pause });
    assert.equal(waited.exitCode, 0, waited.err.join('\n'));
    assert.deepEqual(waited.out, ['running ENG-1']);
    assert.ok(pauses.length >= 2 && clock - start >= 60_000, `the wait read more than once (${pauses.length} pauses)`);
  } finally {
    // Before the fixture's own cleanup, which removes the folder.
    chmodSync(fx.drop, 0o700);
  }
});

test('a config GitHub gives that cannot be read refuses the hand-over; a forge that fails to answer leaves it', (t) => {
  const fx = started(t, { fx: feedbackDrop(t) });
  fx.serveConfig({ ...fx.committed, review: { productFeedback: { auto: true, files: ['src/**'], decidedBy: 'pm' } } });
  fx.hand({ items: [pm('A gap', 'choice')] });
  const [line] = fx.takeIn();
  assert.match(line, /^feedback ENG-1 refused: the team's config cannot be read \(.*"review\.productFeedback\.decidedBy" must be "human" or "product-manager"/u);
  assert.equal(existsSync(fx.file), false);
  assert.equal(fx.receipt().taken, false);
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), false);
  // The config's read itself failing is the forge's: the hand-over waits for the next read.
  fx.serveConfig(fx.committed);
  const own = fx.forge.contents;
  fx.forge.contents = () => {
    throw Object.assign(new Error('gh: HTTP 502'), { stderr: 'gh: HTTP 502' });
  };
  fx.hand({ items: [pm('A gap', 'choice')] });
  assert.deepEqual(fx.takeIn(), []);
  assert.equal(existsSync(path.join(fx.drop, FEEDBACK_DROP)), true);
  fx.forge.contents = own;
  assert.deepEqual(fx.takeIn(), ['feedback ENG-1 #12 recorded 1 item at aaaaaaa, decided by human']);
});

test('an issue that settles in the pass that takes its hand-over in still prints its settled line', (t) => {
  const fx = started(t);
  const view = fx.forge.change;
  // Another process parks the issue while the gate reads the forge.
  fx.forge.change = (ref, fields, options) => {
    if (ref === '12' && fx.run().states.get('ENG-1').state === 'running') recordIssue(fx.state, 'launch', { key: 'ENG-1', state: 'parked', decision: 'attempts' });
    return view(ref, fields, options);
  };
  fx.hand({ none_found: true });
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.exitCode, 0, waited.err.join('\n'));
  assert.ok(waited.out.includes('feedback ENG-1 #12 recorded 0 items at aaaaaaa, decided by human'), waited.out.join('\n'));
  assert.ok(waited.out.includes('settled ENG-1 parked attempts'), waited.out.join('\n'));
});

// What a module loads by a literal relative path: static imports and re-exports, and literal dynamic imports.
const IMPORTS = [/\bfrom\s*(['"])(\.\.?\/[^'"]+)\1/gu, /\bimport\s*\(?\s*(['"])(\.\.?\/[^'"]+)\1/gu];
function loaded(entry) {
  const root = path.join(import.meta.dirname, '..');
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const pattern of IMPORTS) {
      for (const match of text.matchAll(pattern)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[2]));
        if (target.endsWith('.mjs') && existsSync(path.join(root, target))) queue.push(target);
      }
    }
  }
  return seen;
}

test('the hooks that load the product feedback command load none of the run\'s gate', () => {
  for (const hook of ['scripts/hook-bash.mjs', 'scripts/hook-mcp-github.mjs']) {
    const files = loaded(`plugins/aidrian/${hook}`);
    // The walk reaches the command and its drop file, so a broken walk cannot pass by reaching nothing.
    for (const reached of ['lib/pr-product-feedback.mjs', 'lib/drop-file.mjs', 'lib/feedback-handover.mjs']) assert.ok(files.has(`plugins/aidrian/${reached}`), `${hook} reaches ${reached}`);
    for (const gate of ['lib/project-result.mjs', 'lib/project-feedback.mjs', 'lib/project-run-gate.mjs']) assert.equal(files.has(`plugins/aidrian/${gate}`), false, `${hook} loads ${gate}`);
  }
});
