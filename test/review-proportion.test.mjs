// § Proportion's signals (plugins/aidrian/lib/review/proportion.mjs): every `fix_required` round from round 2 on
// carries the round history's reading as `proportion`, and the status and its exit stay `fix_required`.
// Temporary repositories come from the review-run fixture.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { EXIT } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { proportionOf, returnedLoops } from '../plugins/aidrian/lib/review/proportion.mjs';
import { repo, finding, scripted, found, summaryOf } from './review-run-fixture.mjs';

const baseConfig = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off' } };

// The reviewed file, padded so a second finding sits far from the first (findings.mjs NEAR_LINES), and each round's
// fix changes one line of it.
const src = (n) => `export const app = ${n};\n${'// pad\n'.repeat(29)}`;
// Another blocking finding in the same file, so a round can leave the first one fixed and the review still go on
// without drifting outside the files the pull request first changed.
const other = { file: 'src/app.js', line: 20, title: 'the name reads as a number', body: 'x', severity: 'high' };
const change = (write) => write('src/app.js', src(2));

test('a finding back at a spot already fixed is raised as looping, and the round stays fix_required', async (t) => {
  // process-proof: looping is read from three pushed round heads, the middle one reporting the spot fixed.
  const r = repo(t, { baseConfig, change });
  const seen = scripted(found(finding), found(other), found(finding), found(finding));
  const out = [];
  for (const round of [1, 2, 3]) {
    if (round > 1) {
      r.write('src/app.js', src(100 + round));
      r.commit();
    }
    out.push(await r.step({ exec: seen.exec }));
  }
  const [first, second, third] = out;
  assert.deepEqual([first.status, first.round, first.proportion], ['fix_required', 1, undefined], 'one round is nothing to judge');
  assert.deepEqual([second.status, second.proportion.raised], ['fix_required', []], 'round 2 found the spot fixed');

  assert.equal(third.status, 'fix_required', 'the signal stops nothing');
  assert.equal(EXIT[third.status], 0);
  assert.deepEqual(third.proportion.raised, ['looping'], 'and round 3 found the finding back');
  assert.equal(third.proportion.signals.looping, true);
  assert.ok(third.proportion.reasons.some((reason) => reason.startsWith('looping: ')), third.proportion.reasons.join('; '));
  assert.deepEqual(third.proportion.evidence.returned.map((each) => [each.round, each.earlier_round, each.file]), [[3, 1, 'src/app.js']]);
  assert.ok(Array.isArray(third.open) && third.open.length, 'the findings to fix are named as before');
  assert.equal(readLocalState(r.project, 7).scope, undefined, 'the reading keeps nothing on the record');
  assert.match(summaryOf(r), /### 🛠️ Review: fix_required/u);

  const again = await r.step({ exec: seen.exec });
  assert.deepEqual([again.status, again.proportion.raised], ['fix_required', ['looping']], 'calling again reports it again');
});

test('a finding no round found fixed is reported as looping and not raised', async (t) => {
  // process-proof: two pushed heads where the same finding never leaves, so the signal fires and no spot reads as fixed.
  const r = repo(t, { baseConfig, change });
  const seen = scripted(found(finding), found(finding), found(finding));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', src(3));
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.signals.looping, second.proportion.raised], ['fix_required', true, []]);
  assert.equal(second.proportion.evidence.returned, undefined, 'it never left: no spot was fixed');
});

test('returnedLoops needs an itemized round in between that found the spot fixed', () => {
  const loop = { round: 3, earlier_round: 1, file: 'src/app.js', line: 1, title: 'off by one' };
  const at = (round, findings) => ({ round, findings });
  const twin = { file: 'src/app.js', line: 1, title: 'off by one' };
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [{ title: 'other', file: 'src/app.js', line: 9 }]), at(3, [twin])], [loop]), [loop]);
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [twin]), at(3, [twin])], [loop]), [], 'it never left');
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, null), at(3, [twin])], [loop]), [], 'a round with no list cannot say');
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [twin])], [{ ...loop, round: 2 }]), [], 'no round sits between them');
  const gap = [at(1, [twin]), at(2, [{ title: 'other', file: 'src/app.js', line: 9 }]), at(3, [twin])];
  assert.deepEqual(returnedLoops(gap, [{ ...loop, match: 'place' }]).length, 1, 'a pairing by place names the spot');
  assert.deepEqual(returnedLoops(gap, [{ ...loop, match: 'title' }]), [], 'a pairing by title alone names no spot');
});

test('returnedLoops counts a body pairing as a spot', () => {
  const at = (round, findings) => ({ round, findings });
  const body = 'The remote reader binds every request to the origin repository, whatever repository the caller named.';
  const first = { file: 'src/remote.mjs', line: 49, title: 'remote ignores the repository argument', excerpt: body };
  const back = { round: 3, earlier_round: 1, file: 'src/remote.mjs', line: 72, title: 'requests always reach origin', match: 'body' };
  const rounds = [at(1, [first]), at(2, [{ title: 'other', file: 'src/app.js', line: 9 }]), at(3, [{ ...back, excerpt: body }])];
  assert.deepEqual(returnedLoops(rounds, [back]), [back], 'the round between reported no twin, so the spot was fixed and came back');
  assert.deepEqual(returnedLoops([at(1, [first]), at(2, [{ ...first, line: 71 }]), at(3, [{ ...back, excerpt: body }])], [back]), [], 'a twin at the round between never left');
});

test('fixes that outgrow the change are raised as bloating, and the round stays fix_required', async (t) => {
  // process-proof: bloating compares the lines a fix commit added with the lines the change first added, from git.
  const r = repo(t, { baseConfig, change });
  const later = { file: 'src/app.js', line: 50, title: 'the loop never ends', body: 'x', severity: 'high' };
  const seen = scripted(found(finding), found(later));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', `export const app = 2;\n${[...Array(60).keys()].map((i) => `export const n${i} = ${i};`).join('\n')}\n`);
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.raised], ['fix_required', ['bloating']], JSON.stringify(second.proportion.reasons));
  assert.equal(second.proportion.signals.looping, false, 'no finding came back');
  assert.ok(second.proportion.evidence.bloating.fix_added > second.proportion.evidence.bloating.limit);
});

test('a finding outside the files the pull request first changed is reported as drifting, never raised', async (t) => {
  // process-proof: drifting reads which files the pull request first changed from its base commit.
  const r = repo(t, { baseConfig, change });
  const outside = { file: 'docs/flows/booking.md', line: 1, title: 'the doc says nothing', body: 'x', severity: 'high' };
  const seen = scripted(found(finding), found(outside));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', src(3));
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.raised], ['fix_required', []]);
  assert.equal(second.proportion.signals.drifting, true, 'drifting is carried for the session to see');
  assert.equal(second.proportion.signals.converging, false, 'and so is converging');
});

test('bloating is raised past half of the change, as § Proportion says, below the extra-round floor too', () => {
  const at = (round, fix) => ({ round, head: `h${round}`, open: 1, findings: [{ title: 'x', file: 'src/app.js', line: 1 }], fix });
  const read = (added) => proportionOf({
    state: { rounds: [{}, {}] },
    planHistory: () => ({ rounds: [at(1, { added, code_added: added, removed: 0, files: ['src/app.js'] }), at(2, null)], originalFiles: ['src/app.js'], originalCodeAdded: 40 }),
  });
  const past = read(21);
  assert.equal(past.signals.bloating, false, 'the judge\'s floor keeps its own signal down');
  assert.deepEqual(past.raised, ['bloating'], '21 of 40 lines is past half');
  assert.equal(past.evidence.bloating.scope_limit, 20, 'the evidence names the threshold raised reads');
  assert.ok(past.reasons.some((reason) => reason.startsWith('bloating: ')), 'and the reasons say why');
  assert.deepEqual(read(20).raised, [], 'half itself is not past it');
});
