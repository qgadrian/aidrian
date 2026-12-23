// A renamed file in the merge gates (issue #784): `aidrian pr auto-merge` and the merge guard judge it as a deletion of
// its old path and an addition of its new one, by every path rule, and give the same answer. One forge stands in for
// both: the view and the review trail list the rename with its new path alone, and the comparison of its two commits names the old one.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { neverMerged, pathsProblem, runAutoMerge, wholeFiles, wholeTrail } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { flowsFloor } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { check } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { CHECKS, cliForge, configOf, forged, HEAD, OLD, PAYMENTS, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';

const MERGE = `gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}`;
const LIFTED = { ...TEAM, includeGuardedPaths: true };
const FAILED = () => {
  throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Bad Gateway (HTTP 502)\n' });
};

// A test whose repository never changes after its first judge, so each git fact of it is read once for all of them.
const judging = (name, body) => test(name, (t) => withGitFacts(() => body(t)));

// The base commit the view and the trail give, which GitHub compares the head with.
const BASE = 'b'.repeat(40);
// What the read after the list gives while nothing moved, and once the pull request was retargeted at the same head.
const LIVE = { head: { sha: HEAD }, base: { ref: 'main', sha: BASE } };
const RETARGETED = { ...LIVE, base: { ref: 'release', sha: 'c'.repeat(40) } };
const MOVED = 'its base moved from main at bbbbbbb to release at ccccccc while gh listed its files';

// What GitHub's REST comparison gives for `from` renamed to `to`.
const renamed = (from, to) => ({ filename: to, status: 'renamed', previous_filename: from });

// The answers of the gate and of the merge guard, for a session no Human attends, on a pull request that renames each
// [old path, new path] of `renames`, under the team's `config` on GitHub: { gate, guard, calls, ranges }, `gate` the --json
// object, `guard` the deny reason or null, and `ranges` what each comparison was asked of. `rest` stands in for the comparison's
// file list, `live` for the pull request read after it, and `always` names the docs the start hook loads. `clock` is the guard's, which each forge call moves on by `tick`.
function judge(t, r, renames, { text = r.text, rest = renames.map(([from, to]) => renamed(from, to)), live = LIVE, always = [], clock = null, tick = 0 } = {}) {
  const files = renames.map(([, to]) => ({ path: to, changeType: 'RENAMED' }));
  const index = JSON.stringify({ dir: 'docs', always: always.map((doc) => doc.replace('docs/', '')), docs: {} });
  const knowledge = always.length ? [{ name: 'rules.json', type: 'blob', text: index }] : null;
  const trail = trailOf(text, { files, filesTotal: files.length });
  trail.branches.default.knowledge = knowledge;
  const { forge } = cliForge(text, { trail });
  const calls = [];
  const ranges = [];
  const seam = (name, read) => (...args) => {
    calls.push(name);
    if (clock) clock.now += tick;
    return read(...args);
  };
  const { change, contents } = forge;
  const listing = (repoName, file, ref) => {
    if (knowledge && file === '.aidrian/knowledge') return [{ type: 'file', name: 'rules.json' }];
    if (knowledge && file === '.aidrian/knowledge/rules.json') return { type: 'file', encoding: 'base64', content: Buffer.from(index).toString('base64') };
    return contents(repoName, file, ref);
  };
  Object.assign(forge, {
    change: seam('change', () => ({ ...change(), files, changedFiles: files.length })),
    contents: seam('contents', listing),
    compareFiles: seam('compareFiles', (...args) => (ranges.push(args), typeof rest === 'function' ? rest() : rest)),
    pull: seam('pull', () => live),
    reviewTrail: seam('reviewTrail', () => trail),
  });
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  runAutoMerge(['7', '--json'], r.project, { forge, unattended: () => true, held: () => ({ root: r.dir }), runHost: { id: 'claude-code', name: 'claude-code', capabilities: { mergeGuard: true } } });
  t.mock.restoreAll();
  const gateCalls = calls.splice(0);
  const at = Date.now();
  if (clock) clock.now = 0;
  const options = [];
  const guard = check(MERGE, {
    cwd: r.dir, env: {}, input: { session_id: 'unattended-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD }), unattendedMark: () => ({ root: r.dir }),
    trustForge: (given) => (options.push(given), forge), startedAt: clock ? 0 : at, now: clock ? () => clock.now : () => at,
  });
  return { gate: JSON.parse(out.join('\n')), guard, calls: { gate: gateCalls, guard: calls }, ranges, options };
}

// Both refuse, the gate by `reason`, with the same sentence, `why`.
const bothRefuse = ({ gate, guard }, why, name, reason = 'paths') => {
  assert.deepEqual([gate.effective, gate.reason, gate.why], [false, reason, why], `the gate: ${name}`);
  assert.ok((guard ?? '').includes(`but ${why}. `), `the guard: ${name}: ${guard}`);
};
const bothAllow = ({ gate, guard }, name) => assert.deepEqual([gate.why, guard], [null, null], name);

const GUARDED = (file) => `it changes ${JSON.stringify(file)}, which instructs AI sessions, or decides CI's verdict or auto-merge`;
const POLICY = (file) => `it changes ${JSON.stringify(file)}, a policy file of aidrian, which includeGuardedPaths never lets through`;

judging('a file renamed out of, or into, a guarded, policy, or start-document path is judged by that path`s rule, by the gate and the guard alike', (t) => {
  const r = repo(t);
  r.record(forged());
  bothAllow(judge(t, r, [['src/a.js', 'src/b.js']]), 'a rename between two plain paths');
  bothRefuse(judge(t, r, [['AGENTS.md', 'docs/plain.md']]), GUARDED('AGENTS.md'), 'out of a guarded path');
  bothRefuse(judge(t, r, [['docs/plain.md', '.github/workflows/ci.yml']]), GUARDED('.github/workflows/ci.yml'), 'into one');
  bothRefuse(judge(t, r, [['src/a.js', 'src/b.js'], ['CLAUDE.md', 'docs/c.md']]), GUARDED('CLAUDE.md'), 'the second rename of two');
  const always = ['docs/rules.md'];
  const loaded = 'it changes "docs/rules.md", a knowledge doc the start hook loads into every session';
  bothRefuse(judge(t, r, [['docs/rules.md', 'docs/old.md']], { always }), loaded, 'out of a doc the start hook loads');
  bothRefuse(judge(t, r, [['docs/new.md', 'docs/rules.md']], { always }), loaded, 'into one');
  bothAllow(judge(t, r, [['docs/new.md', 'docs/old.md']], { always }), 'between two docs it does not load');

  // With the lift on, a guarded path passes on both sides, and a policy file on neither.
  const lifted = { text: JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: LIFTED } })) };
  bothAllow(judge(t, r, [['AGENTS.md', 'docs/a.md'], ['docs/b.md', 'SKILL.md']], lifted), 'guarded paths under includeGuardedPaths');
  // A rename into or out of a workflow path is refused under the lift too: the carve-out no key lifts. Both halves of
  // the rename are judged, so the deletion of the old workflow path refuses as the addition of a new one does.
  const CIRCULAR = (file) => `it changes ${JSON.stringify(file)}, a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through`;
  bothRefuse(judge(t, r, [['docs/ci.yml', '.github/workflows/ci.yml']], lifted), CIRCULAR('.github/workflows/ci.yml'), 'into a workflow, lifted');
  bothRefuse(judge(t, r, [['.github/workflows/ci.yml', 'docs/ci.yml']], lifted), CIRCULAR('.github/workflows/ci.yml'), 'out of a workflow, lifted');
  const config = '.aidrian/config.json';
  bothRefuse(judge(t, r, [[config, 'docs/plain.json']], lifted), POLICY(config), 'out of a policy file, lifted');
  bothRefuse(judge(t, r, [['docs/plain.json', config]], lifted), POLICY(config), 'into one, lifted');
  // Under both lifts the pointer file still never moves.
  const open = { text: JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...LIFTED, includePolicyFiles: true } } })) };
  const pointer = 'it changes ".aidrian.json", the pointer file that locates the config, which includePolicyFiles never lets a pull request change by itself';
  bothRefuse(judge(t, r, [['.aidrian.json', 'docs/old.json']], open), pointer, 'the pointer file renamed away');
  bothRefuse(judge(t, r, [['docs/new.json', '.aidrian.json']], open), pointer, 'a file renamed to the pointer file');
});

judging('a rename whose old path cannot be told, whose two lists disagree, or whose head or base moved meanwhile, keeps the merge off in the gate and the guard alike', (t) => {
  const r = repo(t);
  r.record(forged());
  // Each case by the one read both make; three of them through the gate and the guard.
  const view = { repo: 'acme/notes', host: 'github.com', number: 7, head: HEAD, base: 'main', baseOid: BASE, files: [{ path: 'src/b.js', changeType: 'RENAMED' }], changedFiles: 1 };
  const read = (rest, pull = () => LIVE) => wholeFiles({ compareFiles: typeof rest === 'function' ? rest : () => rest, pull }, view);
  const none = 'gh lists "src/b.js" as renamed, and gives no path it was renamed from';
  for (const previous of [undefined, null, '', 5, 'src/b.js']) assert.equal(read([renamed(previous, 'src/b.js')]), none, `previous_filename ${JSON.stringify(previous)}`);
  assert.equal(read([{ filename: 'src/b.js', status: 'added' }]), 'the full file list and the view disagree on whether "src/b.js" is renamed', 'added in one list');
  assert.equal(read([renamed('src/a.js', 'src/c.js')]), 'the full file list leaves out "src/b.js", which the view lists', 'another new path');
  assert.equal(read([renamed('src/a.js', 'src/b.js'), { filename: 'AGENTS.md', status: 'modified' }]), 'gh listed 2 of its 1 changed files, and GitHub lists at most 300', 'a file more');
  assert.equal(read([]), 'gh listed 0 of its 1 changed files, and GitHub lists at most 300', 'a file less');
  assert.equal(read(FAILED), 'could not read the 1 changed files of #7 with gh (gh: Bad Gateway (HTTP 502))', 'a failed list');
  // Two full commits, the view's own, name one comparison: without either there is none to read.
  const unread = { compareFiles: () => assert.fail('no comparison read') };
  const commits = 'gh gives no full base and head commit of #7 to compare, so its changed files cannot be listed';
  for (const part of [{ baseOid: null }, { baseOid: 'b'.repeat(7) }, { baseOid: undefined }, { head: 'abcdef1' }]) assert.equal(wholeFiles(unread, { ...view, ...part }), commits, JSON.stringify(part));
  // Those commits fix the list, not the pull request: it is judged only while it is still of both, on the same branch.
  const now = (live) => read([renamed('src/a.js', 'src/b.js')], () => live);
  const moved = (to) => `its base moved from main at bbbbbbb to ${to} while gh listed its files`;
  assert.equal(typeof now(LIVE), 'object');
  assert.equal(now(RETARGETED), MOVED);
  assert.equal(now({ ...LIVE, base: { ...LIVE.base, sha: 'c'.repeat(40) } }), moved('main at ccccccc'), 'another base commit');
  assert.equal(now({ ...LIVE, base: { ...LIVE.base, ref: 'release' } }), moved('release at bbbbbbb'), 'another base branch at the same commit');
  assert.equal(now({ head: LIVE.head }), moved('none at none'), 'no base');
  assert.equal(now({ ...LIVE, head: { sha: OLD } }), 'the head moved from abcdef1 to 1234567 while gh listed its files');
  assert.equal(now({}), 'the head moved from abcdef1 to none while gh listed its files');
  assert.equal(read([renamed('src/a.js', 'src/b.js')], FAILED), 'could not read the head and base of #7 again with gh (gh: Bad Gateway (HTTP 502))');
  // Past 300 files only the pull request's own list is left, which names no commit: refused, a rename in it or not, with nothing read.
  const many = (n, first) => Array.from({ length: n }, (_, i) => ({ filename: `src/f-${i}.js`, status: 'modified', ...(i === 0 ? first : {}) }));
  const viewed = (entries, first = {}) => ({ ...view, files: entries.slice(0, 100).map(({ filename }, i) => ({ path: filename, changeType: 'MODIFIED', ...(i === 0 ? first : {}) })), changedFiles: entries.length });
  const unbound = 'it changes 301 files, more than the 300 GitHub lists between two commits, so no read can tie the whole list to the commits judged, and the Human merges it';
  for (const first of [{}, { changeType: 'RENAMED' }]) assert.equal(wholeFiles({}, viewed(many(301), first)), unbound);
  assert.equal(wholeFiles({}, { ...viewed(many(301)), files: many(301).map(({ filename }) => ({ path: filename, changeType: 'MODIFIED' })) }), unbound, 'a view that lists them all');
  const most = many(300, { status: 'renamed', previous_filename: 'AGENTS.md' });
  assert.equal(wholeFiles({ compareFiles: () => most, pull: () => LIVE }, viewed(most, { changeType: 'RENAMED' })).files[0].path, 'AGENTS.md', 'at the limit');
  const pair = [['src/a.js', 'src/b.js']];
  // Under every lift too: what is hidden may be a path no lift covers.
  const open = { text: JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...LIFTED, includePolicyFiles: true } } })) };
  bothRefuse(judge(t, r, pair, { ...open, rest: [renamed(undefined, 'src/b.js')] }), none, 'no old path, under both lifts');
  bothRefuse(judge(t, r, pair, { rest: [{ filename: 'src/b.js', status: 'added' }] }), 'the full file list and the view disagree on whether "src/b.js" is renamed', 'two lists that disagree');
  bothRefuse(judge(t, r, pair, { live: RETARGETED }), MOVED, 'a retarget that lasts, its files read at the commits before it');
  // A view that gives a file as no rename, where the full list, read since the view is short, gives one.
  const short = { ...view, files: [{ path: 'src/b.js', changeType: 'ADDED' }], changedFiles: 2 };
  const longer = { compareFiles: () => [renamed('AGENTS.md', 'src/b.js'), { filename: 'src/c.js', status: 'modified' }], pull: () => LIVE };
  assert.equal(wholeFiles(longer, short), 'the full file list and the view disagree on whether "src/b.js" is renamed');
});

judging('the old path is read only when a rename is listed, from the two commits of the first read, and the guard reads it within its own deadline', (t) => {
  const r = repo(t);
  r.record(forged());
  const { calls, ranges, options } = judge(t, r, [['src/a.js', 'src/b.js']]);
  const listReads = (names) => names.filter((name) => ['compareFiles', 'pull'].includes(name));
  assert.deepEqual(listReads(calls.gate), ['compareFiles', 'pull'], 'the gate: the list, then the head and base again');
  for (const range of ranges) assert.deepEqual(range, ['acme/notes', BASE, HEAD, { host: 'github.com' }], 'never a pull request or branch, which another push or base would move');
  assert.equal(ranges.length, 2);
  assert.deepEqual(calls.guard, ['reviewTrail', 'compareFiles', 'pull'], 'the guard: each once, for every check of the merge');
  assert.deepEqual(options.map(({ timeoutMs, killSignal }) => [timeoutMs, killSignal]), [[3000, 'SIGKILL'], [3000, 'SIGKILL'], [1000, 'SIGKILL']]);
  const plain = judge(t, r, []);
  assert.deepEqual([listReads(plain.calls.gate), plain.calls.guard], [[], ['reviewTrail']], 'no rename, no read');
  // The team's refusal comes first in both, with no list read.
  const off = judge(t, r, [['AGENTS.md', 'docs/a.md']], { text: JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false } } })) });
  assert.equal(off.gate.reason, 'team');
  assert.match(off.guard ?? '', /the team does not allow auto-merge/u);
  assert.deepEqual([listReads(off.calls.gate), listReads(off.calls.guard)], [[], []]);
  // Each call takes 2.1 s: the list begins at 2.1 s with the 1.9 s left, and at 4.2 s no read of the head begins.
  const late = judge(t, r, [['src/a.js', 'src/b.js']], { clock: { now: 0 }, tick: 2100 });
  assert.deepEqual(late.calls.guard, ['reviewTrail', 'compareFiles']);
  assert.deepEqual(late.options.map(({ timeoutMs }) => timeoutMs), [3000, 1900]);
  assert.match(late.guard ?? '', /but could not read the head and base of #7 again with gh \(no time left in the hook to read pull\)/u);
});

judging('a rename asks the sign-off of the flow either path belongs to, and of a flow whose test it moves away, and product feedback for either path, and no other', (t) => {
  const search = { files: ['src/search/**'], tests: ['test/search/**'], invariants: [{ id: 's1', text: 'a search never writes' }] };
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS, search }, productFeedback: { auto: true, files: ['web/**'] } } }));
  r.record(forged());
  const signoff = (flow, why) => `flow ${flow} needs the Human's sign-off on head abcdef1 (${why}), and this machine's sign-off store holds none for that head: only \`aidrian pr signoff\` in a session the Human attends records one`;
  bothAllow(judge(t, r, [['src/a.js', 'src/b.js']]), 'a rename outside every flow and the product surface');
  bothRefuse(judge(t, r, [['src/pay/charge.js', 'src/b.js']]), signoff('payments', 'it changes a file of the flow'), 'out of the flow', 'trust');
  bothRefuse(judge(t, r, [['src/a.js', 'src/pay/charge.js']]), signoff('payments', 'it changes a file of the flow'), 'into the flow', 'trust');
  bothRefuse(judge(t, r, [['test/search/a.test.js', 'notes/a.js']]), signoff('search', 'it deletes a test of the flow'), 'a test of the flow moved away', 'trust');
  const owed = 'product feedback is owed on #7 (';
  for (const [from, to] of [['web/a.js', 'src/b.js'], ['src/a.js', 'web/b.js']]) {
    const { gate, guard } = judge(t, r, [[from, to]]);
    assert.deepEqual([gate.reason, gate.why?.startsWith(owed), guard?.includes(`but ${owed}`)], ['feedback', true, true], `${from} to ${to}`);
  }
  // Unread, a rename still stands for every flow.
  const floor = (trail) => [...flowsFloor({ files: trail.files, complete: true, configs: [configOf({ review: { flows: { payments: PAYMENTS, search } } })] }).flows].sort();
  const trail = trailOf(r.text, { files: [{ path: 'src/b.js', changeType: 'RENAMED' }] });
  const at = { repo: 'acme/notes', host: 'github.com', number: 7 };
  const unread = wholeTrail({ compareFiles: () => [renamed('', 'src/b.js')] }, trail, at);
  assert.deepEqual(floor(unread), ['harness-config', 'payments', 'search']);
  assert.match(unread.filesProblem, /gives no path it was renamed from/u);
  assert.equal(wholeTrail({}, trailOf(r.text, { files: trail.files, filesTotal: 101, filesComplete: false }), at).filesProblem, 'gh listed 1 of its 101 changed files', 'a list cut short is refused by its count, and not read again');
  assert.equal(wholeTrail({}, trailOf(r.text, { files: [], filesTotal: 1 }), at).filesProblem, 'gh listed 0 of its 1 changed files', 'an entry the trail dropped');
});

test('the project-folder rule, and a project run`s init, judge both paths of a rename', () => {
  const pr = { repo: 'acme/notes', host: 'github.com', number: 7, head: HEAD, base: 'main', baseOid: BASE, changedFiles: 1 };
  const read = (from, to) => wholeFiles({ compareFiles: () => [renamed(from, to)], pull: () => LIVE }, { ...pr, files: [{ path: to, changeType: 'RENAMED' }] });
  assert.deepEqual(read('apps/web/a.js', 'apps/web/b.js').files, [{ path: 'apps/web/a.js', changeType: 'DELETED' }, { path: 'apps/web/b.js', changeType: 'ADDED' }]);
  const outside = (file) => `it changes ${JSON.stringify(file)}, outside this project's folder, which its review does not cover`;
  assert.equal(pathsProblem(read('apps/web/a.js', 'apps/web/b.js'), 'apps/web/'), null);
  assert.equal(pathsProblem(read('apps/api/a.js', 'apps/web/b.js'), 'apps/web/'), outside('apps/api/a.js'));
  assert.equal(pathsProblem(read('apps/web/a.js', 'apps/api/b.js'), 'apps/web/'), outside('apps/api/b.js'));
  const config = configOf({ github: { ...CHECKS, autoMerge: TEAM } });
  const policies = { main: 'main', policy: config, basePolicy: config, policyFiles: [] };
  assert.deepEqual(neverMerged(read('AGENTS.md', 'docs/a.md').files, '', policies, { startDocs: { docs: [], folder: null } }), { path: 'AGENTS.md', why: GUARDED('AGENTS.md') });
  // A rename no read split, and a change type GitHub may add, still refuse.
  for (const changeType of ['RENAMED', 'MOVED']) assert.equal(pathsProblem({ files: [{ path: 'a.js', changeType }], changedFiles: 1 }), `gh lists "a.js" as ${changeType}, which may hide the path it replaced`);
});
