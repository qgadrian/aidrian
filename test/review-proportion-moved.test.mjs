// Where the proportion stop (plugins/aidrian/lib/review/proportion.mjs overflowBase, docs/review.md#the-proportion-stop)
// turns its split off since code may have moved: a fix that removed a line from a file the pull request first changed,
// whether it moved the code into a new file or into one that exists already; where a copy no longer widens the first
// files; how it reads git, machine output under the C locale; and the review bot's verdict it reads before it stops,
// since a verdict that refuses the filing keeps the fix route. review-proportion-scope.test.mjs tests the rest.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { fixChanges } from '../plugins/aidrian/lib/review/diff.mjs';
import { card } from './merge-trust-fixture.mjs';
import { baseConfig, grown, outside, src, stopRepo } from './review-proportion-fixture.mjs';
import { finding, found, scripted } from './review-run-fixture.mjs';

// Round 1 on the change, then `fix(r)` as the push, reviewed as round 2 with `second`: the second result and the head.
async function pushed(r, second, fix) {
  const seen = scripted(found(finding), found(...second));
  await r.step({ exec: seen.exec });
  fix(r);
  const head = r.commit();
  return { head, second: await r.step({ exec: seen.exec }) };
}

test('a fix that moves code out of a first file, leaving a stub, turns the split off: its finding is fixed', async (t) => {
  // process-proof: git's numstat of the first reviewed head against the pushed one.
  const r = stopRepo(t);
  const { second } = await pushed(r, [outside({ file: 'src/main.js' })], () => {
    r.write('src/main.js', `${src(2)}${'//\n'.repeat(45)}`);
    r.write('src/app.js', "export * from './main.js';\n");
  });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion_stop ?? null));
  assert.deepEqual([second.proportion.stop.overflow, second.proportion.stop.fix], [[], [second.proportion.stop.fix[0]]]);
});

test('a fix that moves code from a first file into a file that exists already turns the split off too', async (t) => {
  // process-proof: src/main.js is on the base branch, so the move into it is two modified files to git.
  const r = stopRepo(t, { baseFiles: { 'src/main.js': 'export const main = 1;\n' } });
  const { second } = await pushed(r, [outside({ file: 'src/main.js' })], () => {
    r.write('src/main.js', `export const main = 1;\n${src(2)}${[...Array(60).keys()].map((i) => `export const m${i} = ${i};`).join('\n')}\n`);
    r.write('src/app.js', "export { app } from './main.js';\n");
  });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion_stop ?? null));
  assert.deepEqual(second.proportion.stop.overflow, []);
  assert.equal(second.proportion.stop.fix.length, 1);
});

test('a copy of a first file is no first file: its finding is overflow, even where git is set to find copies', async (t) => {
  // process-proof: a fixture repository and its two rounds, since the stop reads the copy from git commits.
  const r = stopRepo(t);
  // process-proof: a repository whose own git config turns copy detection on, which the stop's read must not follow.
  r.git('config', 'diff.renames', 'copies');
  const { second, head } = await pushed(r, [outside({ file: 'src/copy.js' })], () => {
    // The copy holds the first file's text as round 1 read it, so copy detection would pair the two.
    r.write('src/copy.js', src(2));
    r.write('src/app.js', grown());
  });
  assert.equal(second.status, 'round_limit', JSON.stringify(second.proportion ?? null));
  assert.equal(second.proportion_stop.overflow.length, 1);
  // process-proof: round 1 reviewed the commit before the push, which only git names.
  const first = r.git('rev-parse', 'HEAD~1');
  assert.deepEqual(fixChanges(r.dir, first, head).find((change) => change.to === 'src/copy.js'), { from: 'src/copy.js', to: 'src/copy.js', removed: 0, deleted: false });
});

test('fixChanges reads a skipped rename detection under any locale, and throws, so the stop files nothing', (t) => {
  // process-proof: git itself skips rename detection past diff.renameLimit, and prints its warning in the locale.
  const r = stopRepo(t, { change: (write) => ['a', 'b', 'c'].forEach((name) => write(`src/${name}.js`, `${[...Array(50).keys()].map((i) => `${name}${i}`).join('\n')}\n`)) });
  // process-proof: the commit the renames start from, which only git names.
  const first = r.git('rev-parse', 'HEAD');
  // Each renamed file gains a line: git pairs an exact rename past any limit, and only an inexact one counts.
  for (const name of ['a', 'b', 'c']) {
    // process-proof: git itself records each rename, so its rename detection has three inexact renames to pair.
    r.git('mv', `src/${name}.js`, `src/${name}2.js`);
    r.write(`src/${name}2.js`, `${[...Array(50).keys()].map((i) => `${name}${i}`).join('\n')}\nmore\n`);
  }
  const head = r.commit();
  assert.deepEqual(fixChanges(r.dir, first, head).map((change) => [change.from, change.to]).sort(), [['src/a.js', 'src/a2.js'], ['src/b.js', 'src/b2.js'], ['src/c.js', 'src/c2.js']]);
  // process-proof: git's own rename limit, set below the three renames, is what makes it skip the detection.
  r.git('config', 'diff.renameLimit', '1');
  const kept = { LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
  t.after(() => Object.entries(kept).forEach(([name, value]) => (value === undefined ? delete process.env[name] : (process.env[name] = value))));
  Object.assign(process.env, { LC_ALL: 'es_ES.UTF-8', LANGUAGE: 'es' });
  assert.throws(() => fixChanges(r.dir, first, head), /could not read every file/u);
});

// Round 1 on the change, then the fixture's push, with the forge's review trail `trail(head)`, reviewed as round 2.
async function withTrail(t, trail) {
  // process-proof: two pushed heads, the forge's review trail given once the second is committed.
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside()));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  trail(r, r.commit());
  return r.step({ exec: seen.exec });
}

test('a bot verdict on the head that refuses the filing keeps the fix route, and so does a verdict that cannot be read', async (t) => {
  // The bot's status card of the head says nothing is unresolved, but still records an earlier finding.
  const refused = await withTrail(t, (r, head) => (r.trail = { comments: [card(head, { any: true })] }));
  assert.equal(refused.status, 'fix_required', JSON.stringify(refused.proportion ?? null));
  assert.deepEqual([refused.proportion.stop.overflow, refused.proportion.stop.fix.length], [[], 1]);
  assert.match(refused.proportion.stop.unfiled, /review bot's verdict refuses the filing: .*records an earlier finding/u);
  const unread = await withTrail(t, (r) => (r.forge.reviewTrail = () => {
    throw new Error('gh: request timed out');
  }));
  assert.equal(unread.status, 'fix_required');
  assert.match(unread.proportion.stop.unfiled, /verdict could not be read \(gh: request timed out\)/u);
  // A card of an earlier commit leaves the verdict on the head pending: the stop stands, and the merge gate waits.
  // process-proof: the card names round 1's head, the commit before the push, which only git names.
  const pending = await withTrail(t, (r) => (r.trail = { comments: [card(r.git('rev-parse', 'HEAD~1'), { any: true })] }));
  assert.equal(pending.status, 'round_limit', JSON.stringify(pending.proportion ?? null));
});

test('the stop judges the bot by the policies its review trail gives, as the filing does, and a retargeted trail keeps the fix route', async (t) => {
  // The team moved github.reviewer to another bot, which the trail's branch files give, and that bot rejected the head.
  // The consent's own read still names the default bot, which has not reviewed it: by that reading the verdict is pending.
  const moved = JSON.stringify({ ...baseConfig, github: { ...baseConfig.github, reviewer: 'other-bot[bot]' } });
  const branches = { default: { name: 'main', pointer: null, config: moved, knowledge: null }, base: { name: 'main', pointer: null, config: moved } };
  const rejected = await withTrail(t, (r, head) => (r.trail = { branches, reviews: [{ bot: true, login: 'other-bot[bot]', commit: head, state: 'CHANGES_REQUESTED' }] }));
  assert.equal(rejected.status, 'fix_required', JSON.stringify(rejected.proportion ?? null));
  assert.match(rejected.proportion.stop.unfiled, /review bot's verdict refuses the filing: other-bot\[bot\] reviewed head .* as changes_requested/u);
  // The team turned full autonomy and auto-merge off since the first overflow stage: the trail's branch files say so,
  // and the filing's consent refuses under them, so the stop rechecks consent from that same read and files nothing.
  const off = JSON.stringify({ version: 1, github: { maxReviewRounds: 6, extraRounds: 'off', autoMerge: { allow: false } } });
  const declined = { default: { name: 'main', pointer: null, config: off, knowledge: null }, base: { name: 'main', pointer: null, config: off } };
  const withdrawn = await withTrail(t, (r) => (r.trail = { branches: declined }));
  assert.equal(withdrawn.status, 'fix_required', JSON.stringify(withdrawn.proportion ?? null));
  assert.match(withdrawn.proportion.stop.unfiled, /consent, read again from the review trail, refuses the filing/u);
  // A trail that reads another base than the step's: the filing would refuse it, so the stop files nothing.
  const retargeted = await withTrail(t, (r) => (r.trail = { base: 'release' }));
  assert.equal(retargeted.status, 'fix_required', JSON.stringify(retargeted.proportion ?? null));
  assert.match(retargeted.proportion.stop.unfiled, /verdict could not be read \(the review trail reads its base as release, not main/u);
});

test('fixChanges throws on paths that are not UTF-8, so a deletion never takes an addition\'s status by a lossy name', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-lossy-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (args, input) => {
    // process-proof: git writes the raw non-UTF-8 tree names from stdin, which the fixture's own helper cannot pass.
    const out = spawnSync('git', args, { cwd: dir, input, encoding: 'utf8' });
    if (out.status !== 0) throw new Error(out.stderr);
    return out.stdout.trim();
  };
  // process-proof: a repository to hold the two trees, whose names no file system here may hold.
  git(['init', '-q']);
  // process-proof: the empty blob both trees name, deleted under one non-UTF-8 name and added under another.
  const blob = git(['hash-object', '-w', '--stdin'], '');
  const tree = (byte) => Buffer.concat([Buffer.from('100644 blob '), Buffer.from(blob), Buffer.from('\t'), Buffer.from([byte]), Buffer.from('\0')]);
  // process-proof: the tree whose empty file named 0xff the fix deletes, built from raw bytes by git itself.
  const from = git(['mktree', '-z'], tree(0xff));
  // process-proof: the tree that adds an empty file named 0xfe, which decodes to the same U+FFFD as 0xff.
  const to = git(['mktree', '-z'], tree(0xfe));
  assert.throws(() => fixChanges(dir, from, to), /cannot be told apart without loss/u);
});

test('an empty first file a fix deleted turns the split off: git\'s deletion status, not its line count, says so', async (t) => {
  // process-proof: git's numstat counts no line lost for an empty file; only its raw status says it was deleted.
  const r = stopRepo(t, { change: (write) => {
    write('src/app.js', src(2));
    write('src/__init__.py', '');
  } });
  const { head, second } = await pushed(r, [outside()], () => {
    // process-proof: git itself records the deletion of the empty file, whose status the stop reads.
    r.git('rm', '-q', 'src/__init__.py');
    r.write('src/app.js', grown());
    r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  });
  // process-proof: the first reviewed head, which only git names.
  assert.deepEqual(fixChanges(r.dir, r.git('rev-parse', 'HEAD~1'), head).find((change) => change.to === 'src/__init__.py'), { from: 'src/__init__.py', to: 'src/__init__.py', removed: 0, deleted: true });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion ?? null));
  assert.deepEqual([second.proportion.stop.overflow, second.proportion.stop.fix.length], [[], 1]);
});
