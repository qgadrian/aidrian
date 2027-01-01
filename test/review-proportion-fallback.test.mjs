// Where the proportion stop (plugins/aidrian/lib/review/proportion.mjs, docs/review.md#the-proportion-stop) cannot
// prove a filing would take the overflow, it keeps the fix route, every finding in `proportion.stop.fix` and the reason
// as `unfiled`, never a stop: a consent read that failed, a review bot that is not set, and code moved out of a first
// file that keeps a stub at its old path. And a bot review the Human asked for, answered on the stop's head, is credited
// before the stop asks the round cap floor. review-proportion-scope.test.mjs tests the rest of where it holds back.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { stopConsent } from '../plugins/aidrian/lib/review/extension.mjs';
import { recordPending } from '../plugins/aidrian/lib/review/pending.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { grown, src, outside, stopRepo, twoRounds } from './review-proportion-fixture.mjs';
import { finding, found, scripted } from './review-run-fixture.mjs';

const AUTO_MERGE = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off', autoMerge: { allow: true } } };
const NO_BOT = { ...AUTO_MERGE, github: { ...AUTO_MERGE.github, reviewer: 'none' } };
const URL = 'https://github.com/o/r/pull/7';

test('a first file whose code a fix moved out, leaving a stub at its old path, stays a first file: its finding is fixed', async (t) => {
  // process-proof: git's copy detection between the first reviewed head and the pushed one.
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside({ file: 'src/main.js' })));
  await r.step({ exec: seen.exec });
  // The code moves to src/main.js and grows past half of the change; src/app.js keeps a re-export. `git diff -M` reads
  // that as a modified file and an added one, so only copy detection pairs them.
  r.write('src/main.js', `${src(2)}${'//\n'.repeat(45)}`);
  r.write('src/app.js', "export * from './main.js';\n");
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion_stop ?? null));
  assert.deepEqual(second.proportion.stop.overflow, []);
});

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
