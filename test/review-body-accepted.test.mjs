// A fix_now finding its reviewer recorded as accepted stops blocking only while a residual line of the pull request
// body names it, and never when it is high, critical, a security finding, or unclassified (docs/review.md#findings-one-by-one).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { bodyProblem, reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { blocks, BODY_ACCEPTED, bodyAccepted, bodyAcceptedHeld, droppedLow, heldForHuman, listing, parseFindings, recordFindings } from '../plugins/aidrian/lib/review/findings.mjs';
import { findingsTable, postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { runExec } from '../plugins/aidrian/lib/review/reviewers.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { acceptByBody, bodyAccepts } from '../plugins/aidrian/lib/review/settled.mjs';
import { capProblem } from '../plugins/aidrian/lib/review/waiver.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, found, holdsAll, repo } from './review-run-fixture.mjs';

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

const HEAD = 'a'.repeat(40);
// A record whose pass lists the finding R1-2 as the step marks one a body line accepts, with its index entry.
const marked = (severity, status = 'received') => {
  const finding = { id: 'R1-2', title: TILE.title, file: FILE, severity, likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: BODY_ACCEPTED };
  return { passes: { 'agent:ux': { head: HEAD, itemized: true, list: [{ ...finding }], open: 0 } }, index: { 'R1-2': { ...finding } }, outcome: { status, head: HEAD } };
};

test('auto-merge waits for the Human while a medium finding stands on a body line; a low one does not hold it', () => {
  const names = { accepts: bodyAccepts(body([ruled(TILE)])) };
  assert.match(reviewProblem(marked('medium'), HEAD, {}, names) ?? '', /a residual line of the body accepted finding R1-2, a fix_now finding of medium severity, so the merge waits for the Human/u);
  assert.equal(reviewProblem(marked('low'), HEAD, {}, names), null);
});

test('auto-merge reads the body again for a low finding a body line accepted, and refuses once the line is gone', () => {
  let reads = 0;
  const at = (text) => ({ accepts: (entry, raised) => (reads += 1, bodyAccepts(text)(entry, raised)) });
  assert.equal(reviewProblem(marked('low'), HEAD, {}, at(body([ruled(TILE)]))), null);
  assert.equal(reads, 1, 'the gate asked the body at the head');
  assert.match(reviewProblem(marked('low'), HEAD, {}, at(NO_RESIDUALS)) ?? '', /the body at head aaaaaaa no longer names finding R1-2, which a residual line of it accepted: run `aidrian pr review` again/u);
  assert.match(reviewProblem(marked('low'), HEAD) ?? '', /finding R1-2 stands on a residual line of the body, which this check did not read/u);
  assert.equal(reviewProblem({ passes: {}, outcome: { status: 'received', head: HEAD } }, HEAD, {}, at(NO_RESIDUALS)), null);
  assert.equal(reads, 2, 'no body read without such a finding');
});

test('a judge\'s waiver at the round cap never stands over a medium finding a body line accepted', () => {
  assert.match(capProblem(marked('medium', 'round_limit'), HEAD) ?? '', /a residual line of the body accepted a fix_now finding above low severity or marked security, and only the Human lets that merge/u);
  assert.doesNotMatch(capProblem(marked('low', 'round_limit'), HEAD) ?? '', /a residual line of the body accepted/u);
});

test('a finding a later result leaves out loses its mark, in the index too, and holds no merge', () => {
  const state = marked('medium');
  state.passes['agent:ux'].list = [];
  state.index['R1-2'].pass = 'agent:ux';
  assert.match(state.index['R1-2'].accepted_by, /residual/u);
  assert.equal(reviewProblem(state, HEAD), null, 'the index alone holds nothing');
  assert.deepEqual(acceptByBody(state, body([ruled(TILE)])), []);
  assert.equal(state.index['R1-2'].accepted_by, undefined, 'the stale mark is gone from the index');
  assert.equal(state.index['R1-2'].state, 'open', 'and the finding is open again, so the omission check can close it');
  assert.equal(listing(state, [{ id: 'agent:ux', reviewer: 'codex', stage: 'independent', files: null }]).get('R1-2'), 'agent:ux');
  const kept = marked('medium');
  acceptByBody(kept, body([ruled(TILE)]));
  assert.equal(kept.index['R1-2'].accepted_by, BODY_ACCEPTED, 'a mark a pass list holds stays');
});

test('a finding above low a body line accepted holds the merge through an attest that leaves it out and a later silent step', () => {
  const state = marked('medium');
  for (const copy of [state.passes['agent:ux'].list[0], state.index['R1-2']]) copy.mint = '00000002';
  const silent = { head: HEAD, open: 0, list: [] };
  recordFindings(state, 'agent:ux', silent, { released: new Set() });
  // The step's result, with a copy of it the reviewer was only offered, as the waiver of a body line.
  recordFindings(state, 'agent:ux', { ...silent, carried: [{ title: TILE.title, file: FILE, severity: 'medium', already_ruled: TILE.title, from: 'residual', residual: ruled(TILE) }] }, { paths: { tracked: () => true, lines: () => 2 } });
  acceptByBody(state, NO_RESIDUALS);
  assert.match(reviewProblem(state, HEAD) ?? '', /a residual line of the body accepted finding R1-2, a fix_now finding of medium severity, so the merge waits for the Human, or, .* over agent:ux/u);
});

// A cause of the round cap on HEAD that lets a judge's waiver stand by itself.
const CAUSE = { head: HEAD, reviewed: HEAD, items: [], counted: 0, itemized: true, unrun: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [] };

test('a security mark a twin brings blocks a body-accepted finding on any write, and both gates keep holding it until the next step', () => {
  for (const [severity, status] of [['medium', 'received'], ['low', 'received'], ['medium', 'round_limit'], ['low', 'round_limit']]) {
    const label = `${severity}, ${status}`;
    const state = marked(severity, status);
    if (status === 'round_limit') state.outcome.cap = { ...CAUSE };
    const names = { accepts: bodyAccepts(body([ruled(TILE)])) };
    // Before the twin, a low one lets either gate through: the cause stands by itself.
    if (severity === 'low') assert.equal(status === 'received' ? reviewProblem(state, HEAD, {}, names) : capProblem(state, HEAD), null, label);
    // A pass that carries the twin, as attest, a concurrent write taken in, or a carried head's settle writes it.
    state.passes['agent:security'] = { head: HEAD, itemized: true, open: 0, list: [{ id: 'R1-3', title: TILE.title, file: FILE, severity: 'medium', disposition: 'fix_now', state: 'fixed', security: true }] };
    recordFindings(state);
    const [finding] = state.passes['agent:ux'].list;
    assert.deepEqual([finding.security, finding.accepted_by, state.passes['agent:ux'].open], [true, BODY_ACCEPTED, 1], `${label}: the mark stays, and the finding blocks`);
    assert.deepEqual([state.index['R1-2'].state, state.index['R1-2'].accepted_by], ['open', BODY_ACCEPTED], `${label}: its index entry is open`);
    const held = new RegExp(`a residual line of the body accepted finding R1-2, a fix_now finding of ${severity} severity marked security, so the merge waits for the Human`, 'u');
    if (status === 'received') assert.match(reviewProblem(state, HEAD, {}, names) ?? '', held, label);
    assert.match(bodyProblem(state, HEAD, names.accepts) ?? '', held, label);
    assert.match(capProblem(state, HEAD) ?? '', /a residual line of the body accepted a fix_now finding above low severity or marked security, and only the Human lets that merge/u, label);
    assert.deepEqual(acceptByBody(state, body([ruled(TILE)])), ['agent:ux'], `${label}: the next step takes the mark off`);
    assert.deepEqual([finding.accepted_by, state.passes['agent:ux'].open, state.index['R1-2'].accepted_by, state.index['R1-2'].state], [undefined, 1, undefined, 'open'], label);
  }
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

  // Reported again, so the pass lists it and its attest keeps the hold beside the listing.
  attest([TILE, COLOUR]);
  assert.equal((await r.step({ exec: clean })).status, 'received');
  text = body([ruled(COLOUR)]);
  const dropped = await r.step({ exec: clean });
  assert.equal(dropped.status, 'fix_required', 'the body dropped the medium line: it blocks again');
  assert.deepEqual([dropped.open[0].open, blocking(r, pass)], [1, [TILE.title]]);
  const again = readLocalState(r.project, 7);
  const [{ id }] = again.passes[pass.pass].carried;
  assert.deepEqual([again.index[id].title, again.index[id].state], [TILE.title, 'open'], 'the kept hold never takes the index entry of the listing that blocks');

  attest([TILE, critical]);
  text = body([ruled(TILE), ruled(critical)]);
  const severe = await r.step({ exec: clean });
  assert.equal(severe.status, 'fix_required', 'a critical finding never clears by acceptance');
  assert.deepEqual([severe.open[0].open, blocking(r, pass)], [1, [critical.title]]);
});

// An uncited low the table gives drop_unless_cited on its reviewer's own axes: a body line clears it too, exec or
// findings file, open or accepted, before round N (issue 481).
const DROPPED = { title: 'A retry label reads "again" twice', file: FILE, line: 3, severity: 'low', likelihood: 'contrived', affects: 'internal', cost: 'bounded' };
const lineFor = (finding) => `${finding.title} (${finding.file}): ruled a residual, it changes no outcome`;
// A result the step recorded from an exec reviewer: the reviewer's finding with no state, disposition, or acceptance.
const execResult = (list, tag = { exec: true }) => ({ passes: { 'engine:codex-local': { head: 'h', ...tag, list: list.map((each) => ({ ...each })), open: list.length } } });

test('a body line clears an open uncited low the table drops, and it blocks again once the line goes', () => {
  const state = itemized([{ ...DROPPED, state: 'open' }]);
  const result = state.passes['agent:ux'];
  assert.deepEqual(result.list.map((each) => [each.disposition, blocks(each)]), [['drop_unless_cited', true]]);
  assert.deepEqual(acceptByBody(state, body([lineFor(DROPPED)])), ['agent:ux']);
  assert.deepEqual([result.open, result.list[0].accepted_by, blocks(result.list[0])], [0, BODY_ACCEPTED, false]);
  assert.deepEqual(acceptByBody(state, NO_RESIDUALS), ['agent:ux'], 'the body drops the line');
  assert.deepEqual([result.open, result.list[0].accepted_by, blocks(result.list[0])], [1, undefined, true]);
});

test('a body line clears an exec reviewer\'s dropped low, and never a result with neither tag', () => {
  const state = execResult([DROPPED]);
  assert.equal(blocks(state.passes['engine:codex-local'].list[0]), true, 'no state, no stored disposition: it blocks');
  assert.deepEqual(acceptByBody(state, body([lineFor(DROPPED)])), ['engine:codex-local']);
  const [finding] = state.passes['engine:codex-local'].list;
  assert.deepEqual([state.passes['engine:codex-local'].open, finding.accepted_by, blocks(finding)], [0, BODY_ACCEPTED, false]);
  const counts = execResult([DROPPED], {});
  assert.deepEqual(acceptByBody(counts, body([lineFor(DROPPED)])), [], 'a counts-form result is never touched');
  assert.deepEqual([counts.passes['engine:codex-local'].open, counts.passes['engine:codex-local'].list[0].accepted_by], [1, undefined]);
});

test('a body line clears no security, cited, axis-less, fix_now low or medium, or near-copy finding', () => {
  const filed = itemized([{ ...DROPPED, title: 'Cited', cites: 'docs/rules.md#errors', state: 'open' }]);
  assert.equal(filed.passes['agent:ux'].list[0].disposition, 'fix_now', 'cites turns it into fix_now');
  assert.deepEqual(acceptByBody(filed, body([lineFor({ ...DROPPED, title: 'Cited' })])), []);
  const cases = [
    { ...DROPPED, title: 'Marked security', security: true },
    { ...DROPPED, title: 'Cited exec', cites: 'docs/rules.md#errors' },
    { title: 'No axes', file: FILE, line: 4, severity: 'low' },
    { ...DROPPED, title: 'Trivial to fix', cost: 'trivial' },
    { ...DROPPED, title: 'Routine medium', severity: 'medium', likelihood: 'routine', affects: 'users' },
  ];
  const state = execResult(cases);
  assert.deepEqual(acceptByBody(state, body(cases.map(lineFor))), []);
  assert.ok(state.passes['engine:codex-local'].list.every(blocks), 'every one still blocks');
  for (const line of [`${DROPPED.title.toLowerCase()} (${FILE}): why`, `${DROPPED.title} (src/other.js): why`, DROPPED.title]) {
    assert.deepEqual(acceptByBody(execResult([DROPPED]), body([line])), [], `a near copy names nothing: ${line}`);
  }
});

// A record whose exec pass lists the dropped low R1-4 as the step marks one a body line accepts, with its index entry.
const execMarked = () => {
  const finding = { id: 'R1-4', ...DROPPED, accepted_by: BODY_ACCEPTED };
  return { passes: { 'engine:codex-local': { head: HEAD, exec: true, list: [{ ...finding }], open: 0 } }, index: { 'R1-4': { ...finding, state: 'accepted' } }, outcome: { status: 'received', head: HEAD } };
};

test('the auto-merge gate reads the body again for an exec dropped low a line accepted, and never holds it for the Human', () => {
  const state = execMarked();
  assert.deepEqual(bodyAccepted(state).map((each) => each.id), ['R1-4']);
  assert.equal(heldForHuman(bodyAccepted(state)[0]), false);
  const names = { accepts: bodyAccepts(body([lineFor(DROPPED)])) };
  assert.equal(reviewProblem(state, HEAD, {}, names), null);
  assert.equal(bodyProblem(state, HEAD, names.accepts), null);
  const gone = /the body at head aaaaaaa no longer names finding R1-4, which a residual line of it accepted/u;
  assert.match(reviewProblem(state, HEAD, {}, { accepts: bodyAccepts(NO_RESIDUALS) }) ?? '', gone);
  assert.match(bodyProblem(state, HEAD, bodyAccepts(NO_RESIDUALS)) ?? '', gone);
});

test('a security mark a twin brings blocks a body-accepted exec dropped low on the next write, and opens its entry', () => {
  const state = execMarked();
  state.passes['agent:security'] = { head: HEAD, itemized: true, open: 0, list: [{ id: 'R1-5', title: DROPPED.title, file: FILE, severity: 'low', disposition: 'fix_now', state: 'fixed', security: true }] };
  recordFindings(state);
  const [finding] = state.passes['engine:codex-local'].list;
  assert.deepEqual([finding.security, finding.accepted_by, blocks(finding), state.passes['engine:codex-local'].open], [true, BODY_ACCEPTED, true, 1]);
  assert.equal(state.index['R1-4'].state, 'open');
  assert.equal(bodyAcceptedHeld(state)?.id, 'R1-4', 'the gates hold it for the Human');
  // An attest that replaces the result and leaves the finding out keeps the hold in `carried`, exec or itemized open.
  recordFindings(state, 'engine:codex-local', { head: HEAD, list: [], open: 0 }, { released: new Map() });
  assert.deepEqual(state.passes['engine:codex-local'].carried?.map((each) => [each.id, each.accepted_by]), [['R1-4', BODY_ACCEPTED]], 'the replacement carries the hold');
  assert.equal(bodyAcceptedHeld(state)?.id, 'R1-4', 'the hold stands after the replacement');
  const open = itemized([{ ...DROPPED, state: 'open' }]);
  acceptByBody(open, body([lineFor(DROPPED)]));
  open.passes['agent:security'] = { head: HEAD, itemized: true, open: 0, list: [{ title: DROPPED.title, file: FILE, severity: 'low', disposition: 'fix_now', state: 'fixed', security: true }] };
  recordFindings(open);
  assert.equal(open.passes['agent:ux'].list[0].state, 'open');
  recordFindings(open, 'agent:ux', { head: HEAD, itemized: true, list: [], open: 0 }, { released: new Map() });
  assert.equal(bodyAcceptedHeld(open)?.title, DROPPED.title, 'an itemized open one keeps its hold too');
});

test('the review step: an exec reviewer\'s dropped low reaches received on the same head once a body line names it', async (t) => {
  // process-proof: the real step must reuse the exec result on the same commit, so the second step's head equals the first's.
  const r = repo(t, { change: (write) => write(FILE, `${Array.from({ length: 12 }, (_, i) => i + 1).join('\n')}\n`) });
  let text = NO_RESIDUALS;
  const change = r.forge.change;
  r.forge.change = (...args) => ({ ...change(...args), body: text });
  const exec = async () => found({ ...DROPPED, body: 'b' });
  const one = await r.step({ exec });
  assert.equal(one.status, 'fix_required', 'the step that first records it has no line for it yet');
  text = body([lineFor(DROPPED)]);
  const two = await r.step({ exec });
  assert.deepEqual([two.status, two.head], ['received', one.head], 'no new head');
  const index = Object.values(readLocalState(r.project, 7).index);
  assert.deepEqual(index.map((each) => [each.title, each.state, each.accepted_by]), [[DROPPED.title, 'accepted', BODY_ACCEPTED]]);
  text = NO_RESIDUALS;
  assert.equal((await r.step({ exec })).status, 'fix_required', 'the body dropped the line: it blocks again');
});

test('the review step: an exec reviewer\'s cited dropped low stays fix_required with its line in the body; an uncited one clears', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-cites-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [cites, status] of [['docs/rules.md#errors', 'fix_required'], ['', 'received']]) {
    // process-proof: the real step must read the cited and the uncited exec low from its own record on a real head.
    const r = repo(t, { change: (write) => write(FILE, `${Array.from({ length: 12 }, (_, i) => i + 1).join('\n')}\n`) });
    r.forge.change = ((change) => (...args) => ({ ...change(...args), body: body([lineFor(DROPPED)]) }))(r.forge.change);
    const printed = { ...DROPPED, id: '', body: 'b', already_ruled: '', security: false, cites };
    const file = path.join(dir, `reviewer-${status}.mjs`);
    writeFileSync(file, `process.stdin.resume().on('end', () => console.log(${JSON.stringify(JSON.stringify({ findings: [printed], verdicts: [] }))}));`);
    const reviewer = { name: 'mine', kind: 'exec', command: [process.execPath, file], timeoutSec: 10 };
    // process-proof: the finding must come through the real exec parsing (runExec, cleanOutput) that keeps or drops `cites`.
    const exec = (_reviewer, input) => runExec(reviewer, input, { root: dir, env: process.env });
    assert.equal((await r.step({ exec })).status, 'fix_required', 'the step that first records it has no mark yet');
    assert.equal((await r.step({ exec })).status, status, cites ? 'a cited low is never cleared by a body line' : 'an uncited low clears');
  }
});

test('a shared copy keeps a cited exec low cited, with or without the citation\'s text, so a body line on it clears nothing', () => {
  const cites = 'docs/rules.md#errors';
  const state = { ...emptyState(7, 'o/r'), ...execResult([{ ...DROPPED, id: 'R1-1', cites }]), index: { 'R1-1': { ...DROPPED, id: 'R1-1', cites } } };
  const withholding = { allows: (value) => !String(value).includes('rules.md') };
  const copies = [
    ['a private copy that may post the citation', postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } }).copy],
    ['a private copy whose text check withholds the citation', postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: withholding }).copy],
    ['a public copy', postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: { allows: () => true }, names: [] }).copy],
  ];
  for (const [how, copy] of copies) {
    assert.equal(droppedLow(copy.index['R1-1']), false, `${how}: the index entry stays cited`);
    if (how.startsWith('a public')) continue;
    if (how.includes('withholds')) assert.ok(!JSON.stringify(copy).includes('rules.md'), `${how}: no withheld text posts`);
    assert.deepEqual(acceptByBody(copy, body([lineFor(DROPPED)])), [], `${how}: a body line clears no cited low`);
    assert.equal(blocks(copy.passes['engine:codex-local'].list[0]), true, `${how}: it still blocks`);
  }
});

test('only a finding\'s own cites passes the text checks as a fixed key: a flow named cites under signoffs is checked as a name', () => {
  const cites = 'docs/rules.md#errors';
  const signoff = { head: 'a'.repeat(40), at: '2026-01-01T00:00:00.000Z' };
  const state = {
    ...emptyState(7, 'o/r'), ...execResult([{ ...DROPPED, id: 'R1-1', cites }]), index: { 'R1-1': { ...DROPPED, id: 'R1-1', cites } },
    signoffs: { cites: signoff }, invariants: { items: [{ flow: 'cites', invariant: 'paid' }] },
  };
  const withholding = { allows: (value) => !/cites|rules\.md/u.test(String(value)) };
  const copies = [
    ['a private copy', postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: withholding }).copy],
    ['a public copy', postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: withholding, names: [] }).copy],
  ];
  for (const [how, copy] of copies) {
    assert.equal(copy.signoffs?.cites, undefined, `${how}: the flow the text rule withholds is left out`);
    assert.equal(copy.index['R1-1'].cites, 'withheld', `${how}: the finding still says it cites a rule`);
    assert.equal(droppedLow(copy.index['R1-1']), false, `${how}: so it stays cited`);
  }
  const allowing = postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } }).copy;
  assert.deepEqual(allowing.signoffs.cites, signoff, 'a text check that allows the name keeps the sign-off');
});

test('only a pass result\'s own exec tag passes the text checks as a fixed key: a flow named exec under signoffs is checked as a name', () => {
  const signoff = { head: 'a'.repeat(40), at: '2026-01-01T00:00:00.000Z' };
  const state = {
    ...emptyState(7, 'o/r'), ...execResult([{ ...DROPPED, id: 'R1-1' }]), index: { 'R1-1': { ...DROPPED, id: 'R1-1' } },
    signoffs: { exec: signoff }, invariants: { items: [{ flow: 'exec', invariant: 'paid' }] },
  };
  const withholding = { allows: (value) => String(value) !== 'exec' };
  const copies = [
    ['a private copy', postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: withholding }).copy],
    ['a public copy', postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: withholding, names: [] }).copy],
  ];
  for (const [how, copy] of copies) {
    assert.equal(copy.signoffs?.exec, undefined, `${how}: the flow the text rule withholds is left out`);
  }
  assert.equal(copies[0][1].passes['engine:codex-local'].exec, true, 'the private copy keeps the pass\'s exec tag');
  const allowing = postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } }).copy;
  assert.deepEqual(allowing.signoffs.exec, signoff, 'a text check that allows the name keeps the sign-off');
});

test('a text rule matching an engine word keeps the body-acceptance mark on every copy, while free text holding the word is still withheld', () => {
  const state = { ...emptyState(7, 'o/r'), ...execMarked() };
  state.passes['engine:codex-local'].list[0].title = 'A residual label';
  state.index['R1-4'].title = 'A residual label';
  const withholding = { allows: (value) => !/residual/u.test(String(value)) };
  const copies = [
    ['a private copy', postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: withholding }).copy],
    ['a public copy', postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: withholding, names: [] }).copy],
  ];
  for (const [how, copy] of copies) {
    assert.deepEqual([copy.index['R1-4'].accepted_by, copy.index['R1-4'].state], [BODY_ACCEPTED, 'accepted'], `${how}: the index keeps the engine's mark`);
    if (how.startsWith('a public')) continue;
    const [finding] = copy.passes['engine:codex-local'].list;
    assert.equal(finding.accepted_by, BODY_ACCEPTED, `${how}: the pass keeps the engine's mark`);
    assert.equal(finding.title, undefined, `${how}: a title holding the word is withheld`);
    assert.deepEqual(acceptByBody(copy, NO_RESIDUALS), ['engine:codex-local'], `${how}: with the body line gone the count moves again`);
    assert.equal(copy.passes['engine:codex-local'].open, 1, `${how}: so no other machine reuses a zero count`);
  }
});

test('a shared copy whose text check withholds an axis of a body-accepted low still holds the merge for the Human', () => {
  const state = { ...emptyState(7, 'o/r'), ...execMarked() };
  const withholding = { allows: (value) => String(value) !== 'internal' };
  const { copy } = postedCopy(state, { reading: { visibility: 'PRIVATE', inside: true }, checker: withholding });
  const [finding] = copy.passes['engine:codex-local'].list;
  assert.deepEqual([finding.accepted_by, finding.affects], [BODY_ACCEPTED, undefined], 'the mark posts, the withheld axis does not');
  assert.equal(bodyAcceptedHeld(copy)?.id, 'R1-4', 'no longer a dropped low: the gates hold it for the Human');
  assert.match(reviewProblem(copy, HEAD, {}, { accepts: bodyAccepts(NO_RESIDUALS) }) ?? '', /so the merge waits for the Human/u);
  recordFindings(copy, 'engine:codex-local', { head: HEAD, list: [], open: 0 }, { released: new Map() });
  assert.deepEqual(copy.passes['engine:codex-local'].carried?.map((each) => each.id), ['R1-4'], 'a replacing attest carries the hold');
});

test('the review step: an exec dropped low marked security stays fix_required with its line in the body', async (t) => {
  // process-proof: the step's own recordFindings must keep the security mark through a reused result on a real head.
  const r = repo(t, { change: (write) => write(FILE, `${Array.from({ length: 12 }, (_, i) => i + 1).join('\n')}\n`) });
  r.forge.change = ((change) => (...args) => ({ ...change(...args), body: body([lineFor(DROPPED)]) }))(r.forge.change);
  const exec = async () => found({ ...DROPPED, body: 'b', security: true });
  assert.equal((await r.step({ exec })).status, 'fix_required');
  assert.equal((await r.step({ exec })).status, 'fix_required', 'a security finding is fixed, whatever the body says');
});
