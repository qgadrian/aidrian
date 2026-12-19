import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs): what it reads of the repository and of the record.
// The decision records of a commit, over real git trees, where a link is refused and never followed; every git read the
// merge guard makes within its one deadline; and the evidence a posted copy of the record never holds.

import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { decisionEntries, decisionsAt, gitDecisionReads, guardResidual } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { readLocalState, readRecord, restartFrom, summaryBody } from '../plugins/aidrian/lib/review/state.mjs';
import { WAIVER_DEADLINE_MS } from '../plugins/aidrian/lib/review/waiver.mjs';
import { card, HEAD, repo, trailOf } from './merge-trust-fixture.mjs';
import { BASE_OID, COMMENT, fileResiduals, FILES, gitReads, ISSUE, received, standIn } from './residual-filed-fixture.mjs';
import { optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

test('a link at, above, or under the ADR folder or an escalateDocs entry is refused in a real git tree, never followed', (t) => {
  const r = repo(t, team());
  const entries = decisionEntries({ policy: { decisions: { escalateDocs: ['docs/legal/terms.md', 'guides/pricing/'] } } });
  const reads = gitDecisionReads(r.project, '');
  const write = (file, body) => {
    mkdirSync(path.dirname(path.join(r.dir, file)), { recursive: true });
    writeFileSync(path.join(r.dir, file), body);
  };
  const commit = () => {
    r.git('add', '-A');
    r.git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'docs');
    return r.git('rev-parse', 'HEAD');
  };
  write('docs/adr/0001-money.md', '# Money\n');
  write('docs/legal/terms.md', 'Terms.\n');
  write('guides/pricing/plans.md', 'Plans.\n');
  write('notes/0002-refunds.md', '# Refunds\n');
  write('notes/fenced.md', `\`\`\`markdown\n${FILES['docs/product/refunds.md']}\`\`\`\n`);
  write('notes/marked.md', FILES['docs/product/refunds.md']);
  symlinkSync('notes', path.join(r.dir, 'elsewhere'));
  const plain = commit();
  // A link outside every entry is none of the records', and the fenced example is no marker.
  assert.deepEqual(decisionsAt(reads, plain, entries).docs?.map((doc) => doc.path), ['docs/adr/0001-money.md', 'docs/legal/terms.md', 'guides/pricing/plans.md', 'notes/marked.md']);
  for (const [link, target] of [
    ['docs/adr', '../notes'], ['docs', 'notes'], ['docs/adr/0002.md', '../../notes/0002-refunds.md'], ['docs/legal/terms.md', '../../notes/marked.md'],
    ['docs/legal', '../notes'], ['guides/pricing', '../notes'], ['guides', 'notes'],
  ]) {
    r.git('reset', '-q', '--hard', plain);
    rmSync(path.join(r.dir, link), { recursive: true, force: true });
    symlinkSync(target, path.join(r.dir, link));
    const linked = commit();
    const { problem = '' } = decisionsAt(reads, linked, entries);
    assert.ok(problem.startsWith(`"${link}" is a link or a submodule at commit ${linked.slice(0, 7)}, where the project keeps decision records or ADRs`), `${link}: ${problem}`);
  }
  // The same read for a project in a folder of the repository: its entries are under that folder.
  r.git('reset', '-q', '--hard', plain);
  write('app/docs/product/refunds.md', FILES['docs/product/refunds.md']);
  symlinkSync('../../notes', path.join(r.dir, 'app/docs/adr'));
  const below = commit();
  const inApp = gitDecisionReads({ root: path.join(r.dir, 'app') }, 'app/');
  assert.deepEqual(inApp.mentions(below), ['app/docs/product/refunds.md']);
  assert.match(decisionsAt(inApp, below, decisionEntries({}, 'app/')).problem, /^"app\/docs\/adr" is a link/u);
});

test('the writer refuses a link at the base or at the head before it issues a brief', async (t) => {
  const r = repo(t, team());
  const project = optIn(r, true);
  for (const at of [BASE_OID, HEAD]) {
    r.record(received());
    const plain = gitReads();
    const reads = { ...plain, tree: (rev) => [...plain.tree(rev), ...(rev === at ? [{ path: 'docs/adr', oid: 'e'.repeat(40), mode: '120000' }] : [])] };
    await assert.rejects(fileResiduals(t, project, ['--brief'], { trail: passedTrail(r), reads }), /"docs\/adr" is a link or a submodule at commit/u, at);
    assert.equal(readLocalState(r.project, 7).residualBriefs, undefined);
  }
});

test('the merge guard gives each git read what is left of its deadline, and a scan of a moved base that stalls refuses', async (t) => {
  const r = repo(t, team());
  r.record(received());
  await standIn(t, r, optIn(r, true), passedTrail(r, [card()]));
  const trail = trailOf(r.text, { baseOid: 'c'.repeat(40), comments: [card(), COMMENT] });
  const forge = () => ({
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    reviewTrail: () => trail,
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
  });
  // The guard with git as it is but for the calls `stalls` names, which answer nothing and take the whole time they were
  // given, on a clock of the test's own.
  const held = (stalls) => {
    const start = Date.now();
    let clock = start;
    const calls = [];
    const project = projectAt(r.dir);
    const state = readLocalState(project, 7);
    stubGitSpawn((program, args, options) => {
      calls.push({ command: args.join(' '), timeout: options.timeout, left: start + WAIVER_DEADLINE_MS - clock });
      if (!stalls(args)) return spawnSync(program, args, options);
      clock += options.timeout;
      return { status: null, signal: 'SIGKILL', stdout: '', stderr: '', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    });
    try {
      const { allow, why } = guardResidual({ project, state, pr: 7, head: HEAD, forge, startedAt: start, now: () => clock });
      return { allow, why, calls, took: clock - start };
    } finally {
      stubGitSpawn();
    }
  };
  const late = ({ calls }) => calls.filter(({ timeout, left }) => !(timeout > 0 && timeout <= Math.min(1000, left)));
  const stalled = held((args) => args.includes('ls-tree') || args.includes('grep'));
  assert.equal(stalled.allow, false);
  assert.match(stalled.why, /git cannot read commit ccccccc here, or not in time/u);
  assert.ok(stalled.calls.some(({ command }) => command.includes('ls-tree')), 'the scan ran');
  assert.deepEqual(late(stalled), [], 'each read fits the deadline');
  assert.ok(stalled.took <= WAIVER_DEADLINE_MS, `it took ${stalled.took} ms`);
  // With autonomy.full unset here, the local half of solo decides first, and its reads fit the deadline too.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' } }));
  const solo = held(() => true);
  assert.equal(solo.allow, false);
  assert.ok(solo.calls.length > 0, 'the local solo check ran');
  assert.deepEqual(late(solo), [], 'each read fits the deadline');
  assert.ok(solo.took <= WAIVER_DEADLINE_MS, `it took ${solo.took} ms`);
});

test('the merge guard holds a merge no Human attends to the residual stand-in recorded for a received head', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  await standIn(t, r, on, passedTrail(r, [card()]));
  const forge = (comments, issue = ISSUE) => () => ({
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    reviewTrail: () => passedTrail(r, comments),
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null),
  });
  const held = (make) => {
    const at = Date.now();
    return guardResidual({ project: on, state: readLocalState(r.project, 7), pr: 7, head: HEAD, forge: make, startedAt: at, now: () => at });
  };
  assert.deepEqual(held(forge([card(), COMMENT])), { allow: true });
  assert.match(held(forge([card(), COMMENT], { ...ISSUE, state: 'closed' })).why, /no residual stand-in stands for head abcdef1: issue acme\/notes#9 is closed/u);
});

const PRIVATE = { visibility: 'PRIVATE', inside: true };
const PUBLIC = { visibility: 'PUBLIC', inside: true };
const EVIDENCE = /"verdict"|verdict_sha256|judge-1|sess-1|no decision says otherwise|residualVerdicts/u;

test('a posted copy, private or public, holds none of the stand-in`s evidence, and adopting a newer one keeps this machine`s', async (t) => {
  const r = repo(t, team());
  r.record(received());
  await standIn(t, r, optIn(r, true), passedTrail(r, [card()]));
  const ours = readLocalState(r.project, 7);
  const briefs = ours.residualBriefs.map(({ head, at }) => ({ head, at }));
  for (const reading of [PRIVATE, PUBLIC]) {
    const { copy } = postedCopy(ours, { reading, names: [] });
    assert.doesNotMatch(JSON.stringify(copy), EVIDENCE, reading.visibility);
    assert.deepEqual(copy.residualBriefs, briefs, 'only that the head`s one brief was issued, and when');
  }
  // Another machine's newer write, built on that copy, read back here.
  const later = { ...ours, revision: ours.revision + 5, updatedAt: '2026-11-18T12:00:00.000Z' };
  const comments = [{ id: 1, body: summaryBody(later, null, 'x', { reading: PRIVATE, checker: { allows: () => true }, names: [] }), author_association: 'MEMBER' }];
  const { state } = readRecord(r.project, 7, comments, 'acme/notes', PRIVATE);
  assert.equal(state.revision, later.revision, 'the copy is the newer record');
  for (const key of ['substitutes', 'residualBriefs', 'residualVerdicts']) assert.deepEqual(state[key], ours[key], key);
  // A machine that restarts from a public copy still knows the head's brief was issued.
  assert.deepEqual(restartFrom({ rounds: [] }, { residualBriefs: briefs }).residualBriefs, briefs);
});
