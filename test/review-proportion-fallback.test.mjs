// Where the proportion stop (plugins/aidrian/lib/review/proportion.mjs, docs/review.md#the-proportion-stop) cannot
// prove a filing would take the overflow, it keeps the fix route, every finding in `proportion.stop.fix` and the reason
// as `unfiled`, never a stop: a consent read that failed, one the review trail's policies refuse, and a review bot that
// is not set. And a bot review the Human asked for, answered on the stop's head, is credited before the stop asks the
// round cap floor.
// review-proportion-moved.test.mjs tests moved code and the bot's verdict, review-proportion-scope.test.mjs the rest.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { stopConsent } from '../plugins/aidrian/lib/review/extension.mjs';
import { recordPending } from '../plugins/aidrian/lib/review/pending.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { grown, outside, stopRepo, twoRounds } from './review-proportion-fixture.mjs';
import { finding, found, scripted } from './review-run-fixture.mjs';

const AUTO_MERGE = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off', autoMerge: { allow: true } } };
const NO_BOT = { ...AUTO_MERGE, github: { ...AUTO_MERGE.github, reviewer: 'none' } };
const URL = 'https://github.com/o/r/pull/7';

test('with no review bot set, the stop keeps the fix route and says why, since no filing stands without the bot', async (t) => {
  const r = stopRepo(t, { local: 'off', config: NO_BOT });
  const { second } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion_stop ?? null));
  assert.deepEqual([second.proportion.stop.overflow, second.proportion.stop.fix.length], [[], 1]);
  assert.match(second.proportion.stop.unfiled, /no review bot is set/u);
});

test('a consent read that failed keeps the fix route and names the failed read; a team that declined gets no split', async (t) => {
  const r = stopRepo(t, { local: 'off', config: AUTO_MERGE });
  const served = r.forge.contents;
  r.forge.contents = () => {
    throw Object.assign(new Error('gh: request timed out'), { stderr: 'gh: request timed out' });
  };
  const failed = stopConsent({ project: r.project, forge: r.forge, repo: 'o/r', url: URL, base: 'main' })();
  assert.equal(failed.on, false);
  assert.match(failed.unfiled, /could not be read \(.*timed out/u);
  const { second } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'fix_required');
  assert.deepEqual(second.proportion.stop.overflow, []);
  assert.match(second.proportion.stop.unfiled, /consent could not be read/u);
  // A committed config.json that does not parse reads as the defaults: a failed read, never the team's refusal.
  r.forge.contents = (...args) => (args[1] === '.aidrian/config.json' ? { type: 'file', encoding: 'base64', content: Buffer.from('{ not json').toString('base64') } : served(...args));
  assert.match(stopConsent({ project: r.project, forge: r.forge, repo: 'o/r', url: URL, base: 'main' })().unfiled, /consent could not be read/u);
  r.forge.contents = served;
  assert.equal(stopConsent({ project: r.project, forge: r.forge, repo: 'o/r', url: URL, base: 'main' })().on, true);
  assert.match(stopConsent({ project: r.project, forge: r.forge, repo: null, url: URL, base: 'main' })().unfiled, /repository or host is not known/u);
  const declined = stopRepo(t, { local: 'off', config: { ...AUTO_MERGE, github: { ...AUTO_MERGE.github, autoMerge: { allow: false } } } });
  assert.equal(stopConsent({ project: declined.project, forge: declined.forge, repo: 'o/r', url: URL, base: 'main' })().unfiled, undefined);
});

test('the stop judges its consent again from the review trail the filing reads, so a consent turned off since keeps the fix route', async (t) => {
  // The team turned full autonomy and auto-merge off since the first overflow stage: the trail's branch files say so,
  // and the filing's consent refuses under them, though the consent's first read, of the forge's contents, allowed it.
  const off = JSON.stringify({ version: 1, github: { maxReviewRounds: 6, extraRounds: 'off', autoMerge: { allow: false } } });
  const r = stopRepo(t);
  r.trail = { branches: { default: { name: 'main', pointer: null, config: off, knowledge: null }, base: { name: 'main', pointer: null, config: off } } };
  const { second } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion ?? null));
  assert.deepEqual([second.proportion.stop.overflow, second.proportion.stop.fix.length], [[], 1]);
  assert.match(second.proportion.stop.unfiled, /consent, read again from the review trail, refuses the filing/u);
});

test('a bot review the Human asked for, answered clean on the stop\'s head, is credited before the stop asks to file', async (t) => {
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside()));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  const head = r.commit();
  recordPending(r.project, { pr: 7, repo: 'o/r', kind: 'request', head, by: 'Human' });
  const awaitBot = async ({ head: at }) => ({ status: 'received', head_sha: at, signal: { kind: 'thumbs_up', review_id: null, line_comments: 0 } });
  const second = await r.step({ exec: seen.exec, awaitBot }, { withBot: true });
  assert.equal(second.status, 'round_limit', JSON.stringify(second.proportion ?? null));
  assert.equal(second.proportion_stop.overflow.length, 1);
  assert.deepEqual(readLocalState(r.project, 7, 'o/r').pending.filter((each) => each.kind === 'request').map((each) => Boolean(each.answered)), [true]);
});
