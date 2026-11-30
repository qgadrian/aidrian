// A fix_now finding its reviewer recorded as accepted stops blocking only while a residual line of the pull request
// body names it, and never when it is high, critical, a security finding, or unclassified (docs/review.md#findings-one-by-one).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { blocks, BODY_ACCEPTED, parseFindings } from '../plugins/aidrian/lib/review/findings.mjs';
import { findingsTable } from '../plugins/aidrian/lib/review/publish.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { acceptByBody } from '../plugins/aidrian/lib/review/settled.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, holdsAll, repo } from './review-run-fixture.mjs';

const FILE = 'src/booking/a.js';
// The two findings of the case that asked for this: a medium and a low, both rated fix_now, both recorded as accepted.
const TILE = { title: 'Free tiles are below the 24px minimum touch target', file: FILE, line: 1, severity: 'medium', likelihood: 'routine', affects: 'operators', cost: 'bounded', state: 'accepted' };
const COLOUR = { title: 'Round tiles with no urgent state show colour only', file: FILE, line: 2, severity: 'low', likelihood: 'plausible', affects: 'users', cost: 'bounded', state: 'accepted' };
const body = (lines) => `## Summary\n\nWhy.\n\n## Accepted residuals\n\n${lines.map((line) => `- ${line}`).join('\n')}\n\n## Tests\n\n- npm test\n`;
const NO_RESIDUALS = '## Summary\n\nWhy.\n';
const ruled = (finding) => `${finding.title}: accepted by the product-manager ruling, marked at the line`;

// The titles of the findings that block the pass's result on the record.
const blocking = (r, pass) => readLocalState(r.project, 7).passes[pass.pass].list.filter(blocks).map((each) => each.title);

const itemized = (list) => ({ passes: { 'agent:ux': { head: 'h', itemized: true, list: parseFindings(JSON.stringify(list)).list, open: list.length } } });

test('both findings of the case are fix_now and block while accepted, until a body line names them', () => {
  const state = itemized([TILE, COLOUR]);
  assert.deepEqual(state.passes['agent:ux'].list.map((each) => [each.disposition, blocks(each)]), [['fix_now', true], ['fix_now', true]]);
  assert.deepEqual(acceptByBody(state, NO_RESIDUALS), [], 'a body with no residuals accepts nothing');
  assert.deepEqual(acceptByBody(state, body([ruled(TILE), `${COLOUR.title} (${FILE}): ruled`])), ['agent:ux']);
  const result = state.passes['agent:ux'];
  assert.deepEqual([result.open, result.list.map((each) => each.accepted_by)], [0, [BODY_ACCEPTED, BODY_ACCEPTED]]);
  assert.deepEqual(acceptByBody(state, body([ruled(TILE)])), ['agent:ux'], 'a line the body drops ends its acceptance');
  assert.deepEqual([result.open, result.list.map((each) => each.accepted_by ?? null)], [1, [BODY_ACCEPTED, null]]);
  assert.deepEqual(acceptByBody(state, body([ruled(TILE)])), [], 'nothing moves on the same body');
});

test('a body line accepts no high, critical, security, unclassified, open, or near-copy finding', () => {
  const cases = [
    { ...TILE, title: 'High', severity: 'high' },
    { ...TILE, title: 'Critical', severity: 'critical' },
    { ...TILE, title: 'Flagged', security: true },
    { ...TILE, title: 'Flagged as text', security: 'yes' },
    { title: 'No axes', file: FILE, severity: 'medium', state: 'accepted' },
    { ...TILE, title: 'Still open', state: 'open' },
  ];
  const state = itemized(cases);
  assert.deepEqual(acceptByBody(state, body(cases.map(ruled))), []);
  assert.ok(state.passes['agent:ux'].list.every(blocks), 'every one still blocks');
  const near = itemized([TILE]);
  for (const line of [`\`${TILE.title}\`: why`, `R1-1: why`, TILE.title, `${TILE.title.toLowerCase()}: why`, `${TILE.title} (src/other.js): why`]) {
    assert.deepEqual(acceptByBody(near, body([line])), [], `a near copy names nothing: ${line}`);
  }
});

test('a mark a reviewer, a findings file, or a forged record carries accepts nothing by itself', () => {
  const [parsed] = parseFindings(JSON.stringify([{ ...TILE, accepted_by: BODY_ACCEPTED }])).list;
  assert.equal(parsed.accepted_by, undefined, 'a findings file never gives the mark');
  assert.equal(blocks({ ...parsed, severity: 'critical', accepted_by: BODY_ACCEPTED }), true, 'a critical one blocks whatever the mark says');
  assert.equal(blocks({ ...parsed, security: true, accepted_by: BODY_ACCEPTED }), true);
  assert.equal(blocks({ ...parsed, disposition: 'needs_axis', accepted_by: BODY_ACCEPTED }), true);
  const forged = itemized([TILE]);
  forged.passes['agent:ux'].list[0].accepted_by = BODY_ACCEPTED;
  assert.deepEqual(acceptByBody(forged, NO_RESIDUALS), ['agent:ux'], 'the step takes off a mark no body line backs');
  assert.equal(blocks(forged.passes['agent:ux'].list[0]), true);
});

test('a pull request from outside accepts nothing, and is asked only once a finding could be accepted', () => {
  let asked = 0;
  const outside = () => (asked += 1, false);
  assert.deepEqual(acceptByBody(itemized([{ ...TILE, state: 'open' }]), body([ruled(TILE)]), undefined, { inside: outside }), []);
  assert.equal(asked, 0, 'no finding could be accepted: no forge read');
  assert.deepEqual(acceptByBody(itemized([TILE, COLOUR]), body([ruled(TILE), ruled(COLOUR)]), undefined, { inside: outside }), []);
  assert.equal(asked, 1, 'asked once a step');
});

test('the residuals section config.json names is the one read, and a result recorded in counts is never touched', () => {
  const state = itemized([TILE]);
  assert.deepEqual(acceptByBody(state, body([ruled(TILE)]), 'Known gaps'), [], 'the default heading is not the named section');
  assert.deepEqual(acceptByBody(state, body([ruled(TILE)]).replace('Accepted residuals', 'Known gaps'), 'Known gaps'), ['agent:ux']);
  const counts = { passes: { p: { head: 'h', list: [{ ...TILE, disposition: 'fix_now' }], open: 1 } } };
  assert.deepEqual(acceptByBody(counts, body([ruled(TILE)])), []);
  assert.equal(counts.passes.p.open, 1);
});

test('auto-merge waits for the Human while a medium finding stands on a body line; a low one does not hold it', () => {
  const HEAD = 'a'.repeat(40);
  const record = (severity) => ({ passes: {}, index: { 'R1-2': { id: 'R1-2', title: TILE.title, file: FILE, severity, disposition: 'fix_now', state: 'accepted', accepted_by: BODY_ACCEPTED } }, outcome: { status: 'received', head: HEAD } });
  assert.match(reviewProblem(record('medium'), HEAD) ?? '', /a residual line of the body accepted finding R1-2, a fix_now finding of medium severity, so the merge waits for the Human/u);
  assert.equal(reviewProblem(record('low'), HEAD), null);
});

test('the summary table names a finding the body accepted as such', () => {
  const copy = { index: { 'R1-2': { id: 'R1-2', title: TILE.title, severity: 'medium', disposition: 'fix_now', state: 'accepted', accepted_by: BODY_ACCEPTED } } };
  assert.match(findingsTable(copy, { reading: { visibility: 'PRIVATE' } }).join('\n'), /\| R1-2 \|.*\| fix\\_now \| accepted by a residual line of the body \|/u);
});

test('the review step: an accepted fix_now passes while the body names it, and blocks again once the body drops it', async (t) => {
  const r = repo(t, { baseConfig: { version: 1, review: { flows: { booking: { files: ['src/booking/**'] } } } }, change: (write) => write(FILE, `${Array.from({ length: 12 }, (_, i) => i + 1).join('\n')}\n`) });
  let text = NO_RESIDUALS;
  const change = r.forge.change;
  r.forge.change = (...args) => ({ ...change(...args), body: text });
  const one = await r.step({ exec: clean });
  assert.equal(one.status, 'dispatch');
  const [pass] = one.dispatch;
  const critical = { ...TILE, title: 'Refund total unchecked', line: 12, severity: 'critical', likelihood: 'plausible', affects: 'users' };
  const attest = (list) => recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: one.head, reviewer: 'code-reviewer', findingsText: JSON.stringify(list), verdictsText: holdsAll(pass, `${FILE}:1`) });
  attest([TILE, COLOUR]);
  const before = await r.step({ exec: clean });
  assert.equal(before.status, 'fix_required', 'accepted alone, both still block');
  assert.deepEqual([before.open[0].open, blocking(r, pass)], [2, [TILE.title, COLOUR.title]]);

  text = body([ruled(TILE), ruled(COLOUR)]);
  const listed = await r.step({ exec: clean });
  assert.equal(listed.status, 'received', 'the body names both: nothing blocks');
  const index = Object.values(readLocalState(r.project, 7).index);
  assert.deepEqual(index.map((each) => [each.title, each.state, each.accepted_by]), [[TILE.title, 'accepted', BODY_ACCEPTED], [COLOUR.title, 'accepted', BODY_ACCEPTED]]);
  assert.match(reviewProblem(readLocalState(r.project, 7), one.head) ?? '', /a fix_now finding of medium severity, so the merge waits for the Human/u);

  text = body([ruled(COLOUR)]);
  const dropped = await r.step({ exec: clean });
  assert.equal(dropped.status, 'fix_required', 'the body dropped the medium line: it blocks again');
  assert.deepEqual([dropped.open[0].open, blocking(r, pass)], [1, [TILE.title]]);

  attest([TILE, critical]);
  text = body([ruled(TILE), ruled(critical)]);
  const severe = await r.step({ exec: clean });
  assert.equal(severe.status, 'fix_required', 'a critical finding never clears by acceptance');
  assert.deepEqual([severe.open[0].open, blocking(r, pass)], [1, [critical.title]]);
});
