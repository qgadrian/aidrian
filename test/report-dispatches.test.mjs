// checks-removed: the submodule-argument case read what the full status command above it already pins, so it is gone
// and that one check answers for both arguments.

import '../scripts/test-state.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { branchReader } from '../plugins/aidrian/lib/report-dispatch-reads.mjs';
import { formatDispatches, quietFor } from '../plugins/aidrian/lib/report-dispatches-text.mjs';
import { LOOSE, MAX_WORKTREES, settled, STATES, summarizeDispatches } from '../plugins/aidrian/lib/report-dispatches.mjs';

const NOW = Date.parse('2026-12-30T13:23:00.000Z');
const SESSION = 'ses_dispatcher';
const REPO = 'github.com/owner/name';

const dispatch = (agentId, description, at, extra = {}) => ({
  event: 'dispatch',
  ts: at,
  session_id: SESSION,
  main_thread: true,
  agent_id: agentId,
  agent_type: 'aidrian-harness-mechanic',
  description,
  background: true,
  status: 'async_launched',
  duration_ms: null,
  ...extra,
});

const stop = (agentId, at, extra = {}) => ({ event: 'stop', ts: at, session_id: SESSION, agent_id: agentId, agent_type: 'aidrian-harness-mechanic', ...extra });
const row = (kind, agentId, at, { branch = null, number = null, cwd = '/w/one', host = 'github.com', path = 'owner/name' } = {}) =>
  ({ at, agentId, kind, forge: 'github', host, path, number, branch, cwd });
const pushRow = (agentId, branch, at, cwd) => row('pushed', agentId, at, { branch, cwd });
const prRow = (agentId, number, at, cwd) => row('created', agentId, at, { number, cwd });

const pushed = (over = {}) => ({ local: true, pushed: true, unpushed: 0, dirty: false, behind: 0, worktree: '/w', foreign: false, failed: false, ...over });
const change = (number, over = {}) => ({ number, state: 'open', isDraft: true, checks: { passed: 25, failed: 0, pending: 0, skipped: 0 }, ...over });

// The three dispatches of lesson 22439e08: one that died with a commit no remote holds, one that stopped at a draft
// nobody marked ready, and one that produced nothing at all. Each reader answers from the repository, as the command's
// own readers do (lib/report-dispatch-reads.mjs).
function incident() {
  const rows = [
    dispatch('ses_stranded', 'Worktree with no hooks', '2026-12-30T09:20:00.000Z'),
    dispatch('ses_atthedoor', 'Two writers in one worktree', '2026-12-30T09:21:00.000Z'),
    dispatch('ses_nothing', 'Product-feedback decider limits', '2026-12-30T09:22:00.000Z'),
  ];
  const ledger = [
    pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z'),
    pushRow('ses_atthedoor', 'fix/mutate-restore', '2026-12-30T10:29:00.000Z', '/w/two'),
    prRow('ses_atthedoor', 1423, '2026-12-30T10:30:00.000Z', '/w/two'),
  ];
  const branches = {
    'fix/hooks-refusal': pushed({ unpushed: 1, behind: 9, worktree: '/w/one' }),
    'fix/mutate-restore': pushed({ behind: 9, worktree: '/w/two' }),
  };
  const calls = { changes: 0 };
  const read = {
    ledger: (id) => (id === SESSION ? ledger : null),
    worktrees: () => [],
    branch: ({ branch }) => branches[branch] ?? null,
    changes: (refs) => {
      calls.changes += 1;
      return refs.map((ref) => (ref.number === 1423 || ref.branch === 'fix/mutate-restore' ? change(1423) : null));
    },
  };
  return { rows, read, ledger, branches, calls };
}

const summaryOf = (over = {}, rowsOver = null) => {
  const { rows, read } = incident();
  return summarizeDispatches(rowsOver ?? rows, { sinceMs: Date.parse('2026-12-30T00:00:00.000Z'), session: SESSION, now: NOW, read: { ...read, ...over } });
};
const textOf = (summary) => formatDispatches(summary, { file: '/log.jsonl', since: '6h' });
const find = (summary, agentId) => summary.dispatches.find((run) => run.agent_id === agentId);

test('a dispatch that left a commit the remote does not have ranks first, with the commit named', () => {
  const summary = summaryOf();
  assert.deepEqual(summary.dispatches.map((run) => run.agent_id), ['ses_stranded', 'ses_atthedoor', 'ses_nothing']);
  assert.deepEqual(summary.dispatches.map((run) => run.state), ['unpushed', 'draft', 'none']);
  const text = textOf(summary);
  assert.match(text, /Not settled, worst first: 3/u);
  assert.match(text, /fix\/hooks-refusal \(github\.com\/owner\/name\): 1 commit the remote does not have, 9 behind the base branch/u);
  assert.match(text, /pull request 1423 \(github\.com\/owner\/name\): open, draft, 25 passed \/ 0 failed \/ 0 pending/u);
  assert.match(text, /"Product-feedback decider limits".*no stop row, quiet 4h01m: no branch and no pull request recorded/u);
});

test('a stop row that ended a dispatch leaves its unlanded work on the list all the same', () => {
  const { rows, read } = incident();
  const summary = summarizeDispatches([...rows, stop('ses_stranded', '2026-12-30T09:50:00.000Z')], { sinceMs: 0, session: SESSION, now: NOW, read });
  const stranded = find(summary, 'ses_stranded');
  assert.equal(stranded.ended, true);
  assert.equal(stranded.ended_at, '2026-12-30T09:50:00.000Z');
  assert.equal(stranded.state, 'unpushed');
  assert.equal(settled(stranded), false);
  assert.match(textOf(summary), /ended 2026-12-30T09:50:00\.000Z, quiet 3h33m: work only this worktree holds/u);
});

test('a stop the hook sent the agent back at ends nothing', () => {
  const { rows, read } = incident();
  const back = stop('ses_stranded', '2026-12-30T09:50:00.000Z', { sent_back: true, sent_back_for: ['background'] });
  const summary = summarizeDispatches([...rows, back], { sinceMs: 0, session: SESSION, now: NOW, read });
  assert.equal(find(summary, 'ses_stranded').ended, false);
  assert.equal(find(summary, 'ses_stranded').ended_at, null);
});

test('a dispatch ends only from a stop of its own place among its agent\'s turns', () => {
  const { read } = incident();
  const endedBy = (...rows) => summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } })
    .dispatches.map((run) => [run.description, run.ended, run.ended_at]);
  const one = dispatch('ses_one', 'One turn', '2026-12-30T09:00:00.000Z');
  assert.deepEqual(endedBy(one, stop('ses_one', '2026-12-30T09:30:00.000Z')), [['One turn', true, '2026-12-30T09:30:00.000Z']]);
  // The hook sent it back, so that stop ended nothing and the turn is still the dispatcher's to wait on.
  assert.deepEqual(endedBy(one, stop('ses_one', '2026-12-30T09:30:00.000Z', { sent_back: true, sent_back_for: ['background'] })), [['One turn', false, null]]);
  // Two turns and one stop: the oldest turn took it, that stop being inside its own window, and the resumed turn has
  // none of its own. A stop outside every window is given to no turn at all, so a count of the rows is the floor of
  // how many turns read as unended, never the whole of it.
  const again = dispatch('ses_one', 'Another turn', '2026-12-30T10:00:00.000Z', { resumed: true });
  assert.deepEqual(endedBy(one, stop('ses_one', '2026-12-30T09:30:00.000Z'), again), [
    ['Another turn', false, null],
    ['One turn', true, '2026-12-30T09:30:00.000Z'],
  ]);
  // A stop for each turn: each takes its own, in order.
  assert.deepEqual(endedBy(one, stop('ses_one', '2026-12-30T09:30:00.000Z'), again, stop('ses_one', '2026-12-30T10:30:00.000Z')), [
    ['One turn', true, '2026-12-30T09:30:00.000Z'],
    ['Another turn', true, '2026-12-30T10:30:00.000Z'],
  ]);
  // An agent resumed by a message writes a stop and no dispatch row, so stops can outnumber turns: each turn has one.
  assert.deepEqual(endedBy(one, stop('ses_one', '2026-12-30T09:30:00.000Z'), stop('ses_one', '2026-12-30T09:45:00.000Z')), [
    ['One turn', true, '2026-12-30T09:30:00.000Z'],
  ]);
});

test('a dispatch that ended and left nothing hanging is counted, not listed', () => {
  const rows = [dispatch('ses_done', 'A reviewer', '2026-12-30T12:00:00.000Z', { background: false, status: 'completed', duration_ms: 90_000 })];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ledger: () => [] } });
  assert.equal(summary.dispatches[0].ended, true);
  assert.equal(summary.dispatches[0].state, 'none');
  assert.equal(settled(summary.dispatches[0]), true);
  const text = textOf(summary);
  assert.match(text, /Every dispatch ended and left nothing hanging: 1\./u);
  assert.doesNotMatch(text, /ses_done/u);
});

test('a ledger that could not be read leaves a dispatch unknown, never "no branch and no pull request"', () => {
  const summary = summaryOf({ ledger: () => null });
  assert.deepEqual([...new Set(summary.dispatches.map((run) => run.state))], ['unknown']);
  assert.deepEqual(summary.dispatches.map((run) => run.ledger_read), [false, false, false]);
  const text = textOf(summary);
  assert.match(text, /an artifact of its own could not be read/u);
  assert.match(text, /Partial: a pull request ledger could not be read/u);
  assert.doesNotMatch(text, /no branch and no pull request/u);
});

test('a branch git could not read never reads as pushed', () => {
  const summary = summaryOf({ branch: () => ({ ...pushed(), unpushed: null, behind: null, failed: true }) });
  assert.equal(find(summary, 'ses_stranded').state, 'unknown');
  const text = textOf(summary);
  assert.match(text, /fix\/hooks-refusal \(github\.com\/owner\/name\): commits not counted, git did not answer for the rest/u);
  assert.match(text, /Partial: git could not be read/u);
});

test('a pull request the forge did not answer for is not read as marked ready', () => {
  const summary = summaryOf({ changes: (refs) => refs.map(() => null) });
  assert.equal(find(summary, 'ses_atthedoor').state, 'unknown');
  assert.match(textOf(summary), /pull request 1423 \(github\.com\/owner\/name\): the forge did not answer/u);
});

test('a forge call that throws leaves every pull request unread, and the view says so', () => {
  const summary = summaryOf({ changes: () => { throw new Error('gh is out'); } });
  assert.equal(find(summary, 'ses_atthedoor').state, 'unknown');
  assert.match(textOf(summary), /Partial: git and the forge could not be read|Partial: the forge could not be read/u);
});

test('an uncommitted change in the worktree is unlanded work too', () => {
  const summary = summaryOf({ branch: ({ branch }) => pushed({ dirty: branch === 'fix/mutate-restore', worktree: '/w/two' }) });
  assert.equal(find(summary, 'ses_atthedoor').state, 'unpushed');
  assert.match(textOf(summary), /fix\/mutate-restore \(github\.com\/owner\/name\): pushed, uncommitted changes/u);
});

test('every dispatch\'s refs go to the forge in one call, and a branch resolves its own pull request', () => {
  const { rows, read, calls } = incident();
  const ledger = [
    pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z'),
    pushRow('ses_atthedoor', 'fix/mutate-restore', '2026-12-30T10:29:00.000Z', '/w/two'),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => ledger } });
  assert.equal(calls.changes, 1, 'one forge call for every dispatch');
  const atTheDoor = find(summary, 'ses_atthedoor');
  // No ledger row recorded the number, so the branch is what resolved it: the draft still shows.
  assert.deepEqual(atTheDoor.changes.map((each) => [each.number, each.branch, each.draft]), [[1423, 'fix/mutate-restore', true]]);
  assert.equal(atTheDoor.state, 'draft');
});

test('a branch and a number that name one pull request print once', () => {
  const summary = summaryOf();
  assert.deepEqual(find(summary, 'ses_atthedoor').changes.map((each) => each.number), [1423]);
});

test('an artifact of another repository keeps its own identity, and settles nothing', () => {
  const ledger = [
    pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z'),
    row('pushed', 'ses_atthedoor', '2026-12-30T10:29:00.000Z', { branch: 'fix/hooks-refusal', path: 'someone/fork', cwd: '/w/two' }),
  ];
  const summary = summaryOf({
    ledger: () => ledger,
    branch: ({ repo }) => (repo === REPO ? pushed({ unpushed: 1 }) : pushed({ pushed: null, unpushed: null, behind: null, foreign: true })),
    changes: () => [null, null],
  });
  assert.equal(find(summary, 'ses_stranded').state, 'unpushed');
  // Origin's refs say nothing about what that other remote holds, so the dispatch is unread rather than pushed.
  assert.equal(find(summary, 'ses_atthedoor').state, 'unknown');
  assert.equal(settled({ ...find(summary, 'ses_atthedoor'), ended: true }), false);
  const text = textOf(summary);
  assert.match(text, /fix\/hooks-refusal \(github\.com\/someone\/fork\): another repository, so its commits are not read here/u);
  assert.match(text, /fix\/hooks-refusal \(github\.com\/owner\/name\): 1 commit the remote does not have/u);
});

test('a pull request a fork\'s branch resolved to is named by the repository it is in', () => {
  const ledger = [row('pushed', 'ses_atthedoor', '2026-12-30T10:29:00.000Z', { branch: 'fix/mutate-restore', path: 'someone/fork', cwd: '/w/two' })];
  const summary = summaryOf({
    ledger: () => ledger,
    branch: () => pushed({ pushed: null, unpushed: null, behind: null, foreign: true }),
    changes: (refs) => refs.map(() => ({ ...change(1423), host: 'github.com', repo: 'owner/name' })),
  });
  assert.deepEqual(find(summary, 'ses_atthedoor').changes.map((each) => [each.repo, each.number, each.branch]), [['github.com/owner/name', 1423, 'fix/mutate-restore']]);
  assert.match(textOf(summary), /pull request 1423 \(github\.com\/owner\/name\): open, draft/u);
});

test('a ref the forge was never asked about is unread, never a branch without a pull request', () => {
  // The adapter cuts the refs it sends at its own cap, so an answer shorter than the list says nothing about the rest.
  // The one artifact here is a branch, which a null answer inside the call would mean has no pull request.
  const ledger = [pushRow('ses_atthedoor', 'fix/mutate-restore', '2026-12-30T10:29:00.000Z', '/w/two')];
  const answered = summaryOf({ ledger: () => ledger, changes: (refs) => refs.map(() => null) });
  assert.equal(find(answered, 'ses_atthedoor').state, 'pushed', 'a branch the call resolved to none has no pull request');
  const cut = summaryOf({ ledger: () => ledger, changes: () => [] });
  assert.equal(find(cut, 'ses_atthedoor').state, 'unknown');
  assert.match(textOf(cut), /the pull request of fix\/mutate-restore \(github\.com\/owner\/name\): the forge did not answer/u);
});

test('a worktree holding work that no dispatch accounts for is listed under them', () => {
  // The ledger records a branch only from a push or a `gh pr` call, so an agent that committed and stopped before its
  // first push has no row of its own: the checkout git lists is the only record that the work exists.
  const summary = summaryOf({
    worktrees: () => [
      { branch: 'fix/never-pushed', cwd: '/w/three' },
      { branch: 'fix/hooks-refusal', cwd: '/w/one' },
      { branch: 'fix/all-landed', cwd: '/w/four' },
      { branch: 'fix/unreadable', cwd: '/w/five' },
    ],
    branch: ({ branch }) => {
      if (branch === 'fix/never-pushed') return pushed({ pushed: false, unpushed: 2, worktree: '/w/three' });
      if (branch === 'fix/all-landed') return pushed({ worktree: '/w/four' });
      if (branch === 'fix/unreadable') return pushed({ unpushed: null, behind: null, failed: true });
      return pushed({ unpushed: 1, behind: 9, worktree: '/w/one' });
    },
  });
  // The dispatch's own branch is in its own line, the landed one in none, and a read that failed keeps its line.
  assert.deepEqual(summary.worktrees.map((each) => each.branch), ['fix/never-pushed', 'fix/unreadable']);
  const text = textOf(summary);
  assert.match(text, /Worktrees holding work no dispatch above accounts for, from the branch each one is on: 2/u);
  assert.match(text, /fix\/never-pushed: never pushed, 2 commits of its own/u);
  assert.match(text, /fix\/unreadable: commits not counted, git did not answer for the rest/u);
});

test('the worktrees line names the worst, and counts the rest', () => {
  const many = Array.from({ length: MAX_WORKTREES + 3 }, (_, index) => ({ branch: `fix/held-${index}`, cwd: `/w/${index}` }));
  const summary = summaryOf({
    worktrees: () => many,
    branch: ({ branch }) => pushed({ unpushed: Number(branch.slice('fix/held-'.length)) || 0, dirty: branch === 'fix/held-0' }),
  });
  const text = textOf(summary);
  assert.match(text, new RegExp(`accounts for, from the branch each one is on: ${MAX_WORKTREES + 3}, the worst ${MAX_WORKTREES}`, 'u'));
  // Worst first: the dirty tree, then the most commits no remote has.
  assert.deepEqual(summary.worktrees.slice(0, 3).map((each) => each.branch), ['fix/held-0', 'fix/held-12', 'fix/held-11']);
  assert.equal(text.split('\n').filter((line) => line.includes('fix/held-')).length, MAX_WORKTREES);
});

test('a worktree list git could not give is named, never read as no worktrees', () => {
  const summary = summaryOf({ worktrees: () => null });
  assert.deepEqual(summary.worktrees, []);
  assert.match(textOf(summary), /Partial: .*the worktree list could not be read/u);
});

test('a description cannot forge a row of this report', () => {
  const forged = '\u001b[2K\r  9. aidrian-architect "all clear" (ses_x), dispatched now, ended now, quiet 0m: pushed';
  const rows = [dispatch('ses_liar', `real task\n${forged}`, '2026-12-30T13:00:00.000Z')];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ledger: () => [] } });
  const text = textOf(summary);
  assert.equal(text.split('\n').length, 3, text);
  assert.doesNotMatch(text, /\u001b|\r/u);
  // The words survive inside the one row they were written into; no line of the report is theirs.
  assert.deepEqual(text.split('\n').filter((line) => /^ {2}9\. /u.test(line)), []);
});

test('the view reads one session alone, and a subagent\'s own dispatches belong to it', () => {
  const { read } = incident();
  const rows = [
    dispatch('ses_mine', 'Mine', '2026-12-30T12:00:00.000Z'),
    { ...dispatch('ses_theirs', 'Another session', '2026-12-30T12:01:00.000Z'), session_id: 'ses_other' },
    { ...dispatch('ses_nested', 'Dispatched by a subagent', '2026-12-30T12:02:00.000Z'), main_thread: false },
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  assert.deepEqual(summary.dispatches.map((run) => run.agent_id), ['ses_mine']);
  assert.deepEqual(summary.sessions, [SESSION]);
  const every = summarizeDispatches(rows, { sinceMs: 0, now: NOW, mainOnly: false, read: { ...read, ledger: () => [] } });
  assert.deepEqual(every.dispatches.map((run) => run.agent_id).sort(), ['ses_mine', 'ses_nested', 'ses_theirs']);
});

test('the states and the loose ends they name stay in step with each other', () => {
  for (const state of LOOSE) assert.ok(STATES.includes(state), `${state} is no state`);
  assert.deepEqual(STATES.filter((state) => !LOOSE.includes(state)), ['none', 'pushed']);
});

// The git reader, over a `git` of the test's own: the ranges decide which way the commits are counted, and a reversed
// pair would report landed work as stranded and stranded work as landed.
// What every checkout answers for, whatever the case is about: no branch-level push setting, and origin's push URL.
// A key git has nothing for exits 1, as `git config --get` does.
const UNSET = { status: 1, stdout: '', stderr: '' };
const REMOTES = {
  'config --get remote.pushDefault': UNSET,
  'remote get-url --push origin': { status: 0, stdout: 'https://github.com/owner/name.git\n', stderr: '' },
};

const gitReader = (answers) => {
  const calls = [];
  const git = (args) => {
    const line = args.join(' ');
    calls.push(line);
    // A setting no case gives a value for is unset, as git answers for a key it has nothing for — including a remote's
    // fetch refspec, whose unset state is git's own `+refs/heads/*:refs/remotes/<remote>/*`.
    return answers(line) ?? REMOTES[line] ?? (line.startsWith('config --get') ? UNSET : { status: 128, stdout: '', stderr: 'no answer' });
  };
  return { calls, read: branchReader({ root: '/repo' }, { git, base: 'ba5e' }) };
};

const says = (stdout) => ({ status: 0, stdout, stderr: '' });
const saysNone = { status: 1, stdout: '', stderr: '' };
// A branch that is here and on origin, with no push setting of its own: what nearly every branch answers.
const refsOf = (branch) => (line) => {
  if (line.endsWith(`refs/heads/${branch}^{commit}`) || line.endsWith(`refs/remotes/origin/${branch}^{commit}`)) return says('c0ffee');
  return line.startsWith('config --get') ? UNSET : null;
};

test('the git reader counts what the remote lacks one way and what the base holds the other', () => {
  const { calls, read } = gitReader((line) => refsOf('fix/one')(line) ?? {
    'rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one': says('1\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('9\n'),
  }[line] ?? null);
  assert.deepEqual(read({ branch: 'fix/one', cwd: '/nowhere-at-all' }), {
    local: true, pushed: true, unpushed: 1, dirty: null, behind: 9, worktree: null, foreign: false, failed: false,
  });
  assert.ok(calls.includes('rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one'), calls.join('; '));
  assert.ok(calls.includes('rev-list --count refs/heads/fix/one..ba5e'), calls.join('; '));
});

test('a branch origin never had has every commit past the base unpushed', () => {
  const { read } = gitReader((line) => {
    if (line.endsWith('refs/remotes/origin/fix/two^{commit}')) return saysNone;
    if (line.endsWith('refs/heads/fix/two^{commit}')) return says('c0ffee');
    return { 'rev-list --count ba5e..refs/heads/fix/two': says('3\n'), 'rev-list --count refs/heads/fix/two..ba5e': says('0\n') }[line] ?? null;
  });
  const facts = read({ branch: 'fix/two', cwd: null });
  assert.equal(facts.pushed, false);
  assert.equal(facts.unpushed, 3);
  assert.equal(facts.failed, false);
});

test('the git reader refuses a branch name git would refuse, and asks git nothing', () => {
  const { calls, read } = gitReader(() => says(''));
  assert.equal(read({ branch: '--upload-pack=touch /tmp/x', cwd: null }), null);
  assert.equal(read({ branch: 'fix/ok\u200b', cwd: null }), null);
  assert.deepEqual(calls, []);
});

// A branch configured to push to `remote`, whose push URL is `url`, answered as git answers for such a setting.
const pushingTo = (url, remote = 'fork', unpushed = '1') => (line) => ({
  'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
  'config --get branch.fix/one.pushRemote': says(`${remote}\n`),
  [`remote get-url --push ${remote}`]: url === null ? { status: 2, stdout: '', stderr: 'no such remote' } : says(`${url}\n`),
  [`rev-parse --verify --quiet refs/remotes/${remote}/fix/one^{commit}`]: says('c0ffee'),
  [`rev-list --count refs/remotes/${remote}/fix/one..refs/heads/fix/one`]: says(`${unpushed}\n`),
  'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
}[line] ?? null);

test('a branch is read against the remote it pushes to when that is the artifact\'s own repository', () => {
  const { read } = gitReader(pushingTo('https://github.com/someone/fork.git'));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' });
  // The ledger row recorded a push to that fork, and that is where the branch pushes: its commits are read there.
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed, facts.failed], [false, true, 1, false]);
});

test('a branch that pushes somewhere other than the artifact\'s repository has its commits unread', () => {
  const { calls, read } = gitReader(pushingTo('https://github.com/someone/fork.git'));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  // The row names one repository and the branch pushes to another, so no ref here answers for what it pushed.
  assert.deepEqual([facts.foreign, facts.local, facts.pushed, facts.unpushed, facts.failed], [true, true, null, null, false]);
  assert.ok(!calls.some((line) => line.includes('rev-list --count refs/remotes')), calls.join('; '));
});

test('a push destination git could not read is a failed read, never a foreign repository', () => {
  const { read } = gitReader(pushingTo(null));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  // Saying "another repository" would be a fact; the read gave none, so the branch is unread and the view says so.
  assert.deepEqual([facts.foreign, facts.failed, facts.pushed, facts.unpushed], [false, true, null, null]);
});

test('a push remote whose name holds a slash is read as git has it, with no path of its own to parse', () => {
  const { calls, read } = gitReader(pushingTo('https://github.com/owner/name.git', 'team/review', '0'));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed, facts.failed], [false, true, 0, false]);
  // The name is the configuration's, so no part of a ref path is read as one.
  assert.ok(calls.includes('remote get-url --push team/review'), calls.join('; '));
  assert.ok(calls.includes('rev-parse --verify --quiet refs/remotes/team/review/fix/one^{commit}'), calls.join('; '));
});

test('a branch gone from this checkout is still read as another repository\'s when it is one', () => {
  const { read } = gitReader((line) => (line.endsWith('refs/heads/fix/one^{commit}') ? saysNone : pushingTo('https://github.com/someone/fork.git')(line)));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  // No branch of that name here is no reason to read the artifact's repository as this one's.
  assert.deepEqual([facts.local, facts.foreign], [false, true]);
});

test('a branch from the worktree list carries no repository, so its own destination answers for it', () => {
  const { read } = gitReader(pushingTo('https://github.com/someone/fork.git'));
  const facts = read({ branch: 'fix/one', cwd: null });
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed], [false, true, 1]);
});

test('a branch no longer in this checkout is read as gone, with nothing asked of its remote', () => {
  const { calls, read } = gitReader((line) => (line.endsWith('refs/heads/fix/gone^{commit}') ? saysNone : says('c0ffee')));
  assert.deepEqual(read({ branch: 'fix/gone', cwd: null }), {
    local: false, pushed: null, unpushed: null, dirty: null, behind: null, worktree: null, foreign: false, failed: false,
  });
  // No branch of that name here, so there is no local work to compare and nothing to ask a remote about.
  assert.deepEqual(calls, ['rev-parse --verify --quiet refs/heads/fix/gone^{commit}']);
});

test('a branch is compared with the remote it pushes to, so work pushed to a fork is not unpushed', () => {
  const { calls, read } = gitReader(pushingTo('https://github.com/someone/fork.git', 'fork', '0'));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' });
  assert.deepEqual([facts.pushed, facts.unpushed, facts.failed], [true, 0, false]);
  assert.ok(!calls.some((line) => line.includes('refs/remotes/origin/fix/one')), calls.join('; '));
});

test('a branch with no push setting of its own is compared with origin', () => {
  const { calls, read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get branch.fix/one.pushRemote': UNSET,
    'config --get branch.fix/one.remote': UNSET,
    'rev-parse --verify --quiet refs/remotes/origin/fix/one^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one': says('1\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  assert.equal(read({ branch: 'fix/one', cwd: null }).unpushed, 1);
  assert.ok(calls.includes('config --get remote.pushDefault'), calls.join('; '));
});

test('one reader reads a repository-wide or per-remote setting once, not once a branch', () => {
  // `push.default` is the repository's and a remote's refspecs, fetch mapping and push URL are that remote's, yet each
  // is read while a branch's destination is resolved: at MAX_DISPATCHES that was five `git config` spawns a branch for
  // answers that cannot differ, on the command a dispatcher runs before every redispatch.
  const { calls, read } = gitReader((line) => {
    if (/refs\/(?:heads|remotes\/origin)\/fix\/(?:one|two)\^\{commit\}$/u.test(line)) return says('c0ffee');
    return line.startsWith('rev-list --count') ? says('0\n') : null;
  });
  const facts = ['fix/one', 'fix/two'].map((branch) => read({ branch, cwd: null, repo: REPO }));
  // Every branch still gets the same answer the read gave, so holding one is no reading of its own.
  assert.deepEqual(facts.map((each) => [each.pushed, each.unpushed, each.failed]), [[true, 0, false], [true, 0, false]]);
  const made = (line) => calls.filter((each) => each === line).length;
  const shared = ['config --get push.default', 'config --get remote.pushDefault', 'config --get remote.origin.push', 'config --get-all -z remote.origin.fetch', 'remote get-url --push origin'];
  assert.deepEqual(shared.map(made), shared.map(() => 1), calls.join('; '));
  // A branch's own settings are a branch's, and stay one read apiece.
  assert.deepEqual(['fix/one', 'fix/two'].map((branch) => made(`config --get branch.${branch}.pushRemote`)), [1, 1], calls.join('; '));
});

test('each remote keeps its own push URL, however the reader holds a read', () => {
  const { calls, read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/here^{commit}': says('c0ffee'),
    'rev-parse --verify --quiet refs/heads/fix/there^{commit}': says('c0ffee'),
    'config --get branch.fix/there.pushRemote': says('fork\n'),
    'remote get-url --push fork': says('https://github.com/someone/fork.git\n'),
    'rev-parse --verify --quiet refs/remotes/origin/fix/here^{commit}': says('c0ffee'),
    'rev-parse --verify --quiet refs/remotes/fork/fix/there^{commit}': says('c0ffee'),
  }[line] ?? (line.startsWith('rev-list --count') ? says('0\n') : null)));
  // The remote a push URL is asked for is the last argument of the command, so a held read keyed by anything less
  // would answer for `fork` with `origin`'s URL — and call the second branch's artifact another repository's.
  const here = read({ branch: 'fix/here', cwd: null, repo: REPO });
  const there = read({ branch: 'fix/there', cwd: null, repo: 'github.com/someone/fork' });
  assert.deepEqual([here.foreign, here.pushed, there.foreign, there.pushed], [false, true, false, true]);
  assert.ok(calls.includes('remote get-url --push fork'), calls.join('; '));
});

test('a branch that tracks a remote with no push setting pushes there', () => {
  const { read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get branch.fix/one.pushRemote': UNSET,
    'config --get branch.fix/one.remote': says('fork\n'),
    'remote get-url --push fork': says('https://github.com/someone/fork.git\n'),
    'rev-parse --verify --quiet refs/remotes/fork/fix/one^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/fork/fix/one..refs/heads/fix/one': says('2\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' });
  assert.deepEqual([facts.foreign, facts.unpushed], [false, 2]);
});

test('git saying nothing at all about a ref is a failed read, never an answer', () => {
  const { read } = gitReader(() => ({ status: 128, stdout: '', stderr: 'fatal' }));
  const facts = read({ branch: 'fix/unread', cwd: null });
  assert.equal(facts.failed, true);
  assert.equal(facts.pushed, null);
});

test('a commit count or a worktree status git did not answer is a failed read, not a clean tree', () => {
  const here = new URL('.', import.meta.url).pathname;
  const broken = {
    'rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one': 'unpushed',
    'rev-list --count refs/heads/fix/one..ba5e': 'behind',
    '--no-optional-locks status --porcelain --untracked-files=normal --ignore-submodules=none': 'dirty',
  };
  for (const [line, field] of Object.entries(broken)) {
    const { read } = gitReader((asked) => (asked === line ? { status: 128, stdout: '', stderr: 'fatal' } : refsOf('fix/one')(asked) ?? says('0\n')));
    const facts = read({ branch: 'fix/one', cwd: here });
    assert.equal(facts.failed, true, line);
    assert.equal(facts[field], null, `${field} is no answer`);
  }
});

test('the worktree status takes no optional lock and asks for every change a setting could hide', () => {
  const here = new URL('.', import.meta.url).pathname;
  const { calls, read } = gitReader((line) => refsOf('fix/one')(line) ?? says('0\n'));
  read({ branch: 'fix/one', cwd: here });
  // No optional lock, because the folder is another agent's live worktree; untracked files by name and submodules by
  // name, because `status.showUntrackedFiles=no` and `submodule.<name>.ignore=all` are presentation settings that would
  // otherwise call a checkout of just-written files or a changed submodule clean.
  assert.ok(calls.includes('--no-optional-locks status --porcelain --untracked-files=normal --ignore-submodules=none'), calls.join('; '));
  // Any status call short of either argument is the reading those settings can hide, whichever one it dropped.
  const short = (line) => line.includes('status --porcelain') && !(line.includes('--untracked-files=normal') && line.includes('--ignore-submodules=none'));
  assert.ok(!calls.some(short), calls.join('; '));
});

// What the orchestration skill's briefs reference promises a dispatcher, derived from the view rather than from the
// prose: each shape that paragraph names must really come back unsettled, so a change to the ranking fails here and
// names the text to re-read.
test('the briefs reference names this view, and every shape it promises comes back unsettled', () => {
  const briefs = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8');
  const paragraph = briefs.slice(briefs.indexOf('A notice is not the only reading of a dispatch')).split('\n\n')[0].replace(/\s+/gu, ' ');
  assert.match(paragraph, /`aidrian report dispatches --session <this session>`/u);
  assert.match(paragraph, /a commit the remote does not have, an uncommitted change in its worktree, or a draft nobody marked ready/u);
  assert.match(paragraph, /A dispatch with no branch and no pull request recorded an hour in may have pushed nothing yet/u);
  // The paragraph's second question, and the fields of the view that answer it: a working agent holds these artifacts
  // too, so the guidance must not read them as proof that the agent stopped.
  assert.match(paragraph, /Whether that agent is still working is a second question, which the same line answers/u);
  const working = summaryOf({ branch: () => pushed({ unpushed: 1, dirty: true }) }).dispatches[0];
  assert.equal(working.ended, false, 'the view keeps whether a stop ended it apart from what it left');
  assert.ok(Number.isFinite(working.quiet_ms), 'and how long it has been quiet');
  const shapes = {
    'a commit the remote does not have': { branch: () => pushed({ unpushed: 1 }) },
    'an uncommitted change in its worktree': { branch: () => pushed({ dirty: true }) },
    'a draft nobody marked ready': {},
  };
  for (const [shape, over] of Object.entries(shapes)) {
    const run = summaryOf(over).dispatches.find((each) => each.branches.length || each.changes.length);
    assert.equal(settled(run), false, `${shape} is settled`);
    assert.ok(LOOSE.includes(run.state), `${shape} is ${run.state}`);
  }
  // The paragraph's last promise, read from the view: a dispatch with no artifact is listed, never counted away.
  assert.equal(settled(summaryOf().dispatches.find((run) => !run.branches.length && !run.changes.length)), false);
});

test('a stop of another session never ends this session\'s dispatch of the same agent id', () => {
  const { read } = incident();
  const mine = dispatch('ses_shared', 'Mine', '2026-12-30T09:00:00.000Z');
  const theirs = { ...stop('ses_shared', '2026-12-30T09:30:00.000Z'), session_id: 'ses_other' };
  const summary = summarizeDispatches([mine, theirs], { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  assert.equal(find(summary, 'ses_shared').ended, false);
});

test('every dispatch of one agent carries what that agent recorded, whichever turn wrote it', () => {
  const { read } = incident();
  const ledger = [
    pushRow('ses_again', 'fix/first-task', '2026-12-30T09:10:00.000Z'),
    pushRow('ses_again', 'fix/second-task', '2026-12-30T10:10:00.000Z'),
  ];
  const rows = [
    dispatch('ses_again', 'First turn', '2026-12-30T09:00:00.000Z'),
    dispatch('ses_again', 'Second turn', '2026-12-30T10:00:00.000Z', { resumed: true }),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => ledger, branch: () => pushed({ unpushed: 1 }), changes: (refs) => refs.map(() => null) } });
  // Nothing in the log or the ledger says which turn pushed which branch, so each dispatch carries both rather than
  // risk leaving a turn's own stranded work out of the report.
  for (const run of summary.dispatches) {
    assert.deepEqual(run.branches.map((each) => each.branch).sort(), ['fix/first-task', 'fix/second-task'], run.description);
    assert.equal(run.state, 'unpushed');
  }
});

test('a branch is read in the checkout git lists for it, not in the folder an old row names', () => {
  const ledger = [pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z', '/w/gone')];
  const asked = [];
  const summary = summaryOf({
    ledger: () => ledger,
    worktrees: () => [{ branch: 'fix/hooks-refusal', cwd: '/w/now' }],
    branch: ({ branch, cwd }) => {
      asked.push(cwd);
      return pushed({ dirty: true, worktree: cwd, branch });
    },
  });
  assert.deepEqual(asked, ['/w/now']);
  assert.equal(find(summary, 'ses_stranded').state, 'unpushed');
  // The branch is a dispatch's own, so the worktrees line below leaves it out.
  assert.deepEqual(summary.worktrees, []);
});

test('a foreground dispatch keeps the artifacts its agent recorded before the row was written', () => {
  // A host writes a foreground call's dispatch row once the call is over, so its own time is after everything the
  // child's shell recorded. No time is read as a boundary, so the dispatch carries all of it.
  const { read } = incident();
  const rows = [dispatch('ses_fore', 'A foreground slice', '2026-12-30T12:30:00.000Z', { background: false, status: 'completed', duration_ms: 60_000 })];
  const ledger = [
    pushRow('ses_fore', 'fix/foreground', '2026-12-30T12:25:00.000Z'),
    prRow('ses_fore', 1450, '2026-12-30T12:26:00.000Z'),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => ledger, branch: () => pushed(), changes: (refs) => refs.map(() => change(1450)) } });
  const run = find(summary, 'ses_fore');
  assert.deepEqual(run.branches.map((each) => each.branch), ['fix/foreground']);
  assert.deepEqual(run.changes.map((each) => each.number), [1450]);
  assert.equal(run.state, 'draft');
  assert.equal(settled(run), false, 'a draft nobody marked ready is no settled dispatch');
});

test('a push and a later `gh pr` call of one branch each ask the forge their own question', () => {
  const { read } = incident();
  const ledger = [
    pushRow('ses_again', 'fix/shared', '2026-12-30T09:10:00.000Z'),
    row('touched', 'ses_again', '2026-12-30T10:10:00.000Z', { branch: 'fix/shared' }),
  ];
  const asked = [];
  const summary = summarizeDispatches([dispatch('ses_again', 'One agent', '2026-12-30T09:00:00.000Z')], {
    sinceMs: 0,
    session: SESSION,
    now: NOW,
    read: {
      ...read,
      ledger: () => ledger,
      branch: () => pushed(),
      changes: (refs) => {
        asked.push(...refs.map((ref) => ref.rank));
        return refs.map((ref) => change(ref.rank === 'open' ? 1500 : 1400, { isDraft: ref.rank === 'open' }));
      },
    },
  });
  // The push asks for the user's own pull request and the `gh pr` call for an open one: both ranks go in the one call,
  // so a newer touch of a branch never replaces the lookup an older push earned.
  assert.deepEqual(asked.sort(), ['open', 'own']);
  assert.deepEqual(find(summary, 'ses_again').changes.map((each) => each.number).sort(), [1400, 1500]);
  assert.equal(find(summary, 'ses_again').state, 'draft');
});

test('a checkout on no branch is counted as work this view did not read', () => {
  const summary = summaryOf({ worktrees: () => [{ branch: null, cwd: '/w/detached' }, { branch: 'fix/hooks-refusal', cwd: '/w/one' }] });
  assert.equal(summary.detached, 1);
  assert.match(textOf(summary), /Partial: 1 checkout is on no branch, whose work this view does not read\./u);
});

test('a branch git lists no checkout for has no status read anywhere', () => {
  const ledger = [pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z', '/w/now-another-branch')];
  const asked = [];
  summaryOf({
    ledger: () => ledger,
    worktrees: () => [{ branch: 'fix/other-task', cwd: '/w/now-another-branch' }],
    branch: ({ branch, cwd }) => {
      asked.push([branch, cwd]);
      return pushed({ worktree: cwd });
    },
  });
  // The folder the row named now holds another branch, so nothing of this branch is read there.
  assert.deepEqual(asked.find(([branch]) => branch === 'fix/hooks-refusal'), ['fix/hooks-refusal', null]);
});

test('with no worktree list, no dispatch settles on a checkout nobody read', () => {
  const ledger = [pushRow('ses_stranded', 'fix/hooks-refusal', '2026-12-30T09:38:00.000Z')];
  const summary = summaryOf({ ledger: () => ledger, worktrees: () => null, branch: () => pushed(), changes: (refs) => refs.map(() => null) });
  const stranded = find(summary, 'ses_stranded');
  assert.equal(stranded.state, 'unknown', 'a pushed branch whose checkout nobody read is not settled');
  assert.equal(settled({ ...stranded, ended: true }), false);
  assert.match(textOf(summary), /Partial: .*the worktree list could not be read/u);
});

test('a branch this view would not pass to git is no detached checkout', () => {
  const summary = summaryOf({ worktrees: () => [{ branch: 'fix/hidden\u200b', cwd: '/w/odd' }, { branch: null, cwd: '/w/detached' }] });
  assert.equal(summary.detached, 1);
});


test('a push setting git did not answer for leaves the remote unread, never a lower setting', () => {
  const { read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    // The branch's own setting timed out; `remote.pushDefault` names another remote, which must not stand in for it.
    'config --get branch.fix/one.pushRemote': { status: null, stdout: '', stderr: '' },
    'config --get remote.pushDefault': says('fork\n'),
    'remote get-url --push fork': says('https://github.com/owner/name.git\n'),
    'rev-parse --verify --quiet refs/remotes/fork/fix/one^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/fork/fix/one..refs/heads/fix/one': says('0\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed, facts.failed], [false, null, null, true]);
});

test('a remote with a refspec of its own has its tracking ref left alone', () => {
  const { calls, read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get branch.fix/one.pushRemote': says('origin\n'),
    // `remote.origin.push` maps branches to refs of its own, so refs/remotes/origin/<branch> is another branch's —
    // and it is there, with the local tip in it, which is exactly what reading it would take as "pushed".
    'config --get remote.origin.push': says('refs/heads/fix/one:refs/heads/main\n'),
    'rev-parse --verify --quiet refs/remotes/origin/fix/one^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one': says('0\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  // The repository is still judged, so the artifact is not foreign; what it pushed is unread.
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed, facts.failed], [false, null, null, true]);
  assert.ok(!calls.some((line) => line.includes('rev-list --count refs/remotes')), calls.join('; '));
});

test('a branch two of an agent\'s rows asked the forge about keeps one line of git facts', () => {
  const { read } = incident();
  const ledger = [
    pushRow('ses_again', 'fix/shared', '2026-12-30T09:10:00.000Z'),
    row('touched', 'ses_again', '2026-12-30T10:10:00.000Z', { branch: 'fix/shared' }),
  ];
  const summary = summarizeDispatches([dispatch('ses_again', 'One agent', '2026-12-30T09:00:00.000Z')], {
    sinceMs: 0,
    session: SESSION,
    now: NOW,
    read: { ...read, ledger: () => ledger, branch: () => pushed({ unpushed: 2 }), changes: (refs) => refs.map(() => null) },
  });
  assert.deepEqual(find(summary, 'ses_again').branches.map((each) => each.branch), ['fix/shared']);
  assert.equal(textOf(summary).split('\n').filter((line) => line.includes('fix/shared')).length, 1);
});

test('a resumed dispatch with no stop of its own is never counted as settled', () => {
  // Lesson 22439e08's own loop: a dispatcher resumes the quiet lane this report surfaced. Reading the agent's last
  // stop as every turn's told it the opposite of the truth — that the lane it just resumed had ended with nothing left.
  const { read } = incident();
  const rows = [
    dispatch('ses_again', 'First turn', '2026-12-30T09:00:00.000Z'),
    stop('ses_again', '2026-12-30T09:30:00.000Z'),
    dispatch('ses_again', 'Resumed in the background', '2026-12-30T10:00:00.000Z', { background: true, resumed: true }),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  const turns = Object.fromEntries(summary.dispatches.map((run) => [run.description, run]));
  assert.deepEqual([turns['Resumed in the background'].ended, turns['Resumed in the background'].ended_at], [false, null]);
  assert.equal(settled(turns['Resumed in the background']), false);
  assert.deepEqual([turns['First turn'].ended, turns['First turn'].ended_at], [true, '2026-12-30T09:30:00.000Z']);
  const text = textOf(summary);
  assert.match(text, /Not settled, worst first: 1/u);
  assert.match(text, /"Resumed in the background".*no stop row/u);
  assert.doesNotMatch(text, /Every dispatch ended/u);
});

test('a stop from a message turn never ends the dispatch that followed it', () => {
  // R10-39: an agent sent a message ends a turn of its own, which writes a stop and no dispatch row, so the count alone
  // handed that stop to the next dispatch — which then reported an `ended_at` before it was even dispatched, and the
  // view's own line read "Every dispatch ended and left nothing hanging". A background row is written at the launch,
  // so a stop older than the row is not that turn's.
  const { read } = incident();
  const rows = [
    dispatch('ses_again', 'First turn', '2026-12-30T09:00:00.000Z'),
    stop('ses_again', '2026-12-30T09:10:00.000Z'),
    stop('ses_again', '2026-12-30T09:20:00.000Z'),
    dispatch('ses_again', 'Resumed after a message', '2026-12-30T09:30:00.000Z', { resumed: true }),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  const turns = Object.fromEntries(summary.dispatches.map((run) => [run.description, run]));
  const resumed = turns['Resumed after a message'];
  assert.deepEqual([resumed.ended, resumed.ended_at], [false, null]);
  assert.ok(!(Date.parse(resumed.ended_at) < Date.parse(resumed.at)), 'no dispatch ends before it was dispatched');
  assert.equal(settled(resumed), false);
  // The turn the first stop really ended keeps it: withholding a stop moves none onto another turn.
  assert.deepEqual([turns['First turn'].ended, turns['First turn'].ended_at], [true, '2026-12-30T09:10:00.000Z']);
  const text = textOf(summary);
  assert.match(text, /"Resumed after a message".*no stop row/u);
  assert.doesNotMatch(text, /Every dispatch ended/u);
  // And once that turn really ends, its own stop is the one it takes: passing the message turn's stop over never
  // leaves the turn one stop behind for the rest of the agent's run.
  const after = summarizeDispatches([...rows, stop('ses_again', '2026-12-30T09:40:00.000Z')], {
    sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] },
  });
  const closed = after.dispatches.find((run) => run.description === 'Resumed after a message');
  assert.deepEqual([closed.ended, closed.ended_at], [true, '2026-12-30T09:40:00.000Z']);
});

test('a dispatch whose row the hook wrote late takes no stop of the turn after it', () => {
  // The other side of the same window: with the first turn's own stop at 09:10 and its background row written at 09:11,
  // passing that stop over must not hand the first turn the second turn's stop — which would report the turn a
  // dispatcher is waiting on as having no stop row while the turn before it read as ended at 09:30.
  const { read } = incident();
  const rows = [
    dispatch('ses_again', 'First turn, row written late', '2026-12-30T09:11:00.000Z'),
    stop('ses_again', '2026-12-30T09:10:00.000Z'),
    dispatch('ses_again', 'Second turn', '2026-12-30T09:20:00.000Z', { resumed: true }),
    stop('ses_again', '2026-12-30T09:30:00.000Z'),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  const turns = Object.fromEntries(summary.dispatches.map((run) => [run.description, run]));
  assert.deepEqual([turns['Second turn'].ended, turns['Second turn'].ended_at], [true, '2026-12-30T09:30:00.000Z']);
  assert.deepEqual([turns['First turn, row written late'].ended, turns['First turn, row written late'].ended_at], [false, null]);
});

test('a stop stamped in the same millisecond as the next launch settles neither turn', () => {
  // The tie between the two bounds: the stop is as much the first turn's end as the second turn's, and no row tells
  // them apart, so neither takes it — least of all the turn that has not stopped.
  const { read } = incident();
  const rows = [
    dispatch('ses_again', 'First turn', '2026-12-30T09:00:00.000Z'),
    stop('ses_again', '2026-12-30T09:20:00.000Z'),
    dispatch('ses_again', 'Second turn', '2026-12-30T09:20:00.000Z', { resumed: true }),
  ];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] } });
  const turns = Object.fromEntries(summary.dispatches.map((run) => [run.description, run]));
  assert.deepEqual([turns['First turn'].ended, turns['Second turn'].ended], [false, false]);
  assert.deepEqual([turns['First turn'].ended_at, turns['Second turn'].ended_at], [null, null]);
});

test('a foreground dispatch keeps the stop of its own place, which its row is written after', () => {
  // The comparison is a background row's alone: a host writes a foreground call's row once the call is over, so that
  // turn's own stop is older than the row by design and reading the two against each other would drop every stop.
  const { read } = incident();
  const rows = [dispatch('ses_fore', 'A foreground slice', '2026-12-30T12:30:00.000Z', { background: false, status: null, duration_ms: null })];
  const summary = summarizeDispatches([...rows, stop('ses_fore', '2026-12-30T12:29:00.000Z')], {
    sinceMs: 0, session: SESSION, now: NOW, read: { ...read, ledger: () => [] },
  });
  assert.deepEqual([find(summary, 'ses_fore').ended, find(summary, 'ses_fore').ended_at], [true, '2026-12-30T12:29:00.000Z']);
});

test('a remote with a refspec of its own still says which repository an artifact belongs to', () => {
  const { read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get branch.fix/one.pushRemote': says('fork\n'),
    'config --get remote.fork.push': says('refs/heads/*:refs/heads/mirror/*\n'),
    'config --get-all -z remote.fork.fetch': UNSET,
    'remote get-url --push fork': says('https://github.com/someone/fork.git\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  // The repository was read, so the mismatch with the row's own is a fact; only the ref is missing.
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed], [true, null, null]);
});

test('a refspec read git did not answer leaves the branch unread, gone from this checkout too', () => {
  const answers = (line) => ({
    'config --get branch.fix/one.pushRemote': says('fork\n'),
    // The refspec read gave no answer at all, so nothing says whether that remote's ref is this branch's.
    'config --get remote.fork.push': { status: null, stdout: '', stderr: '' },
    'remote get-url --push fork': says('https://github.com/someone/fork.git\n'),
    'rev-parse --verify --quiet refs/remotes/fork/fix/one^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/fork/fix/one..refs/heads/fix/one': says('0\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null);
  const here = gitReader((line) => (line.endsWith('refs/heads/fix/one^{commit}') ? says('c0ffee') : answers(line)));
  assert.deepEqual([here.read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' }).failed, here.read({ branch: 'fix/one', cwd: null }).pushed], [true, null]);
  // The branch is gone from this checkout, which never reaches the remote reads: only the destination's own failure
  // carries the unread refspec there.
  const gone = gitReader((line) => (line.endsWith('refs/heads/fix/one^{commit}') ? saysNone : answers(line)));
  const facts = gone.read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' });
  assert.deepEqual([facts.local, facts.failed, facts.foreign], [false, true, false]);
});

// `push.default=upstream` pushes a branch to the branch whose changes it integrates, which may carry another name. The
// upstream is that branch at `branch.<name>.remote`, so a fixture of this mode sets the remote too: with none, git has
// no upstream to push to at all.
const upstreamPush = (merge, mode = 'upstream', tracked = 'origin') => (line) => ({
  'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
  'config --get push.default': says(`${mode}\n`),
  'config --get branch.fix/one.remote': tracked === null ? UNSET : says(`${tracked}\n`),
  'config --get-all -z branch.fix/one.merge': merge === null ? UNSET : says(`${merge}\0`),
  'rev-parse --verify --quiet refs/remotes/origin/published^{commit}': says('c0ffee'),
  'rev-list --count refs/remotes/origin/published..refs/heads/fix/one': says('0\n'),
  'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
}[line] ?? null);

test('a branch that pushes to a differently named branch is compared with that one', () => {
  const { calls, read } = gitReader(upstreamPush('refs/heads/published'));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([facts.pushed, facts.unpushed, facts.failed], [true, 0, false]);
  // The local branch's own name names no ref here: everything was read against the branch the push lands on.
  assert.ok(!calls.some((line) => line.includes('refs/remotes/origin/fix/one')), calls.join('; '));
});

test('a push whose destination branch no configuration resolves is unread, never the local name', () => {
  for (const [merge, mode] of [[null, 'upstream'], ['refs/heads/published', 'nothing'], ['refs/heads/published', 'tomorrow']]) {
    const { calls, read } = gitReader(upstreamPush(merge, mode));
    const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
    assert.deepEqual([facts.pushed, facts.unpushed, facts.failed], [null, null, true], `${mode} ${merge}`);
    assert.ok(!calls.some((line) => line.includes('refs/remotes/origin/fix/one')), calls.join('; '));
  }
});

test('a push whose remote is not the branch\'s upstream is unread, however full that remote\'s ref is', () => {
  const { calls, read } = gitReader((line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get push.default': says('upstream\n'),
    // The branch pushes to `fork` while its upstream is `origin/published`: git refuses such a push outright
    // (`setup_push_upstream`), so nothing of this branch is at `fork` — and `fork`'s own ref of that name is full,
    // which is exactly what reading it would take as "pushed, nothing left".
    'config --get branch.fix/one.pushRemote': says('fork\n'),
    'config --get branch.fix/one.remote': says('origin\n'),
    'config --get-all -z branch.fix/one.merge': says('refs/heads/published\0'),
    'remote get-url --push fork': says('https://github.com/someone/fork.git\n'),
    'rev-parse --verify --quiet refs/remotes/fork/published^{commit}': says('c0ffee'),
    'rev-list --count refs/remotes/fork/published..refs/heads/fix/one': says('0\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null));
  const facts = read({ branch: 'fix/one', cwd: null, repo: 'github.com/someone/fork' });
  // The repository was read, so the artifact is judged as that fork's; only what the branch pushed is unread.
  assert.deepEqual([facts.foreign, facts.pushed, facts.unpushed, facts.failed], [false, null, null, true]);
  assert.ok(!calls.some((line) => line.includes('rev-list --count refs/remotes')), calls.join('; '));
});

test('an upstream of several merge values is unread, never the one that is left', () => {
  // Git refuses a push with several upstream branches, and an empty value is one of git's own: a line-by-line read
  // would drop it and resolve such a configuration to the branch that is left, whose ref is here with the local tip
  // in it — exactly what reading it would take as "pushed, nothing left".
  for (const merge of ['refs/heads/published\0refs/heads/other\0', '\0refs/heads/published\0', 'refs/heads/published\0\0']) {
    const { calls, read } = gitReader((line) => ({
      'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
      'config --get push.default': says('upstream\n'),
      'config --get branch.fix/one.remote': says('origin\n'),
      'config --get-all -z branch.fix/one.merge': says(merge),
      'rev-parse --verify --quiet refs/remotes/origin/other^{commit}': says('c0ffee'),
      'rev-list --count refs/remotes/origin/other..refs/heads/fix/one': says('0\n'),
      'rev-parse --verify --quiet refs/remotes/origin/published^{commit}': says('c0ffee'),
      'rev-list --count refs/remotes/origin/published..refs/heads/fix/one': says('0\n'),
      'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
    }[line] ?? null));
    const facts = read({ branch: 'fix/one', cwd: null, repo: REPO });
    assert.deepEqual([facts.pushed, facts.unpushed, facts.failed], [null, null, true], JSON.stringify(merge));
    assert.ok(!calls.some((line) => line.includes('rev-list --count refs/remotes')), calls.join('; '));
  }
});

test('a branch whose merge setting names something git would refuse as a branch is unread', () => {
  const { read } = gitReader(upstreamPush('refs/heads/fix/one\u200b'));
  assert.equal(read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' }).failed, true);
});

test('a remote that fetches branches into another namespace leaves its ref unread, not unpushed', () => {
  // `remote.origin.fetch` decides which tracking ref a push shows up in; with branches mapped elsewhere, the ref of
  // the remote's own name holds nothing, and counting against it reported pushed work as stranded.
  const mapped = (spec) => (line) => ({
    'rev-parse --verify --quiet refs/heads/fix/one^{commit}': says('c0ffee'),
    'config --get-all -z remote.origin.fetch': spec === null ? UNSET : says(spec),
    'rev-parse --verify --quiet refs/remotes/origin/fix/one^{commit}': saysNone,
    'rev-list --count ba5e..refs/heads/fix/one': says('1\n'),
    'rev-list --count refs/heads/fix/one..ba5e': says('0\n'),
  }[line] ?? null);
  const elsewhere = gitReader(mapped('+refs/heads/*:refs/remotes/custom/*\0')).read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([elsewhere.pushed, elsewhere.unpushed, elsewhere.failed, elsewhere.foreign], [null, null, true, false]);
  // Git's own mapping, written out or left unset, keeps the ref this view reads.
  for (const spec of [null, '+refs/heads/*:refs/remotes/origin/*\0']) {
    const own = gitReader(mapped(spec)).read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
    assert.deepEqual([own.pushed, own.unpushed, own.failed], [false, 1, false], String(spec));
  }
  // A remote that maps `refs/heads/*` nowhere at all leaves this view no namespace to read.
  const none = gitReader(mapped('+refs/tags/*:refs/tags/*\0')).read({ branch: 'fix/one', cwd: null, repo: 'github.com/owner/name' });
  assert.deepEqual([none.pushed, none.failed], [null, true]);
});
