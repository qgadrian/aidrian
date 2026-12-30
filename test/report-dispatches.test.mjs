import '../scripts/test-state.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { branchReader } from '../plugins/aidrian/lib/report-dispatch-reads.mjs';
import { formatDispatches, LOOSE, settled, STATES, summarizeDispatches } from '../plugins/aidrian/lib/report-dispatches.mjs';

const NOW = Date.parse('2026-12-30T13:23:00.000Z');
const SESSION = 'ses_dispatcher';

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

const pushRow = (agentId, branch, at, cwd = '/w/one') => ({ at, agentId, kind: 'pushed', forge: 'github', host: 'github.com', path: 'owner/name', number: null, branch, cwd });
const prRow = (agentId, number, at, cwd = '/w/one') => ({ at, agentId, kind: 'created', forge: 'github', host: 'github.com', path: 'owner/name', number, branch: null, cwd });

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
    'fix/hooks-refusal': { local: true, pushed: true, unpushed: 1, dirty: false, behind: 9, worktree: '/w/one', failed: false },
    'fix/mutate-restore': { local: true, pushed: true, unpushed: 0, dirty: false, behind: 9, worktree: '/w/two', failed: false },
  };
  const read = {
    ledger: (id) => (id === SESSION ? ledger : null),
    branch: ({ branch }) => branches[branch] ?? null,
    changes: (refs) => refs.map((ref) => ({ number: ref.number, state: 'open', isDraft: true, checks: { passed: 25, failed: 0, pending: 0, skipped: 0 } })),
  };
  return { rows, read, ledger, branches };
}

const summaryOf = (over = {}) => {
  const { rows, read } = incident();
  return summarizeDispatches(rows, { sinceMs: Date.parse('2026-12-30T00:00:00.000Z'), session: SESSION, now: NOW, read: { ...read, ...over } });
};

test('a dispatch that left a commit the remote does not have ranks first, with the commit named', () => {
  const summary = summaryOf();
  assert.deepEqual(summary.dispatches.map((run) => run.agent_id), ['ses_stranded', 'ses_atthedoor', 'ses_nothing']);
  assert.deepEqual(summary.dispatches.map((run) => run.state), ['unpushed', 'draft', 'none']);
  const text = formatDispatches(summary, { file: '/log.jsonl', since: '6h' });
  assert.match(text, /Not settled, worst first: 3/u);
  assert.match(text, /fix\/hooks-refusal: 1 commit the remote does not have, 9 behind the base branch/u);
  assert.match(text, /pull request 1423: open, draft, 25 passed \/ 0 failed \/ 0 pending/u);
  assert.match(text, /"Product-feedback decider limits".*no stop row, quiet 4h01m: no branch and no pull request/u);
});

test('a stop row that ended a dispatch leaves its unlanded work on the list all the same', () => {
  const { rows, read } = incident();
  const stopped = [...rows, { event: 'stop', ts: '2026-12-30T09:50:00.000Z', session_id: SESSION, agent_id: 'ses_stranded', agent_type: 'aidrian-harness-mechanic' }];
  const summary = summarizeDispatches(stopped, { sinceMs: 0, session: SESSION, now: NOW, read });
  const stranded = summary.dispatches.find((run) => run.agent_id === 'ses_stranded');
  assert.equal(stranded.ended, true);
  assert.equal(stranded.ended_at, '2026-12-30T09:50:00.000Z');
  assert.equal(stranded.state, 'unpushed');
  assert.equal(settled(stranded), false);
  assert.match(formatDispatches(summary, { file: '/log.jsonl', since: '6h' }), /ended 2026-12-30T09:50:00\.000Z, quiet 3h33m: work only this worktree holds/u);
});

test('a dispatch that ended and left nothing hanging is counted, not listed', () => {
  const rows = [dispatch('ses_done', 'A reviewer', '2026-12-30T12:00:00.000Z', { background: false, status: 'completed', duration_ms: 90_000 })];
  const summary = summarizeDispatches(rows, { sinceMs: 0, session: SESSION, now: NOW, read: { ledger: () => [] } });
  assert.equal(summary.dispatches[0].ended, true);
  assert.equal(summary.dispatches[0].state, 'none');
  assert.equal(settled(summary.dispatches[0]), true);
  const text = formatDispatches(summary, { file: '/log.jsonl', since: '6h' });
  assert.match(text, /Every dispatch ended and left nothing hanging: 1\./u);
  assert.doesNotMatch(text, /ses_done/u);
});

test('a ledger that could not be read leaves a dispatch unknown, never "no branch and no pull request"', () => {
  const summary = summaryOf({ ledger: () => null });
  assert.deepEqual([...new Set(summary.dispatches.map((run) => run.state))], ['unknown']);
  assert.deepEqual(summary.dispatches.map((run) => run.ledger_read), [false, false, false]);
  const text = formatDispatches(summary, { file: '/log.jsonl', since: '6h' });
  assert.match(text, /an artifact of its own could not be read/u);
  assert.match(text, /Partial: a pull request ledger could not be read/u);
  assert.doesNotMatch(text, /no branch and no pull request/u);
});

test('a branch git could not read never reads as pushed', () => {
  const summary = summaryOf({ branch: () => ({ local: null, pushed: null, unpushed: null, dirty: null, behind: null, worktree: null, failed: true }) });
  const stranded = summary.dispatches.find((run) => run.agent_id === 'ses_stranded');
  assert.equal(stranded.state, 'unknown');
  const text = formatDispatches(summary, { file: '/log.jsonl', since: '6h' });
  assert.match(text, /fix\/hooks-refusal: git could not read it/u);
  assert.match(text, /Partial: git could not be read/u);
});

test('a pull request the forge did not answer for is not read as marked ready', () => {
  const summary = summaryOf({ changes: (refs) => refs.map(() => null) });
  const atTheDoor = summary.dispatches.find((run) => run.agent_id === 'ses_atthedoor');
  assert.equal(atTheDoor.state, 'unknown');
  assert.match(formatDispatches(summary, { file: '/log.jsonl', since: '6h' }), /pull request 1423: the forge did not answer/u);
});

test('an uncommitted change in the worktree is unlanded work too', () => {
  const summary = summaryOf({
    branch: ({ branch }) => ({ local: true, pushed: true, unpushed: 0, dirty: branch === 'fix/mutate-restore', behind: 0, worktree: '/w/two', failed: false }),
  });
  const atTheDoor = summary.dispatches.find((run) => run.agent_id === 'ses_atthedoor');
  assert.equal(atTheDoor.state, 'unpushed');
  assert.match(formatDispatches(summary, { file: '/log.jsonl', since: '6h' }), /fix\/mutate-restore: pushed, uncommitted changes/u);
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

// The git reader, over a `git` of the test's own: the ranges decide which way the commits are counted, and a reversed
// pair would report landed work as stranded and stranded work as landed.
const gitReader = (answers) => {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    return answers(args.join(' ')) ?? { status: 128, stdout: '', stderr: 'no answer' };
  };
  return { calls, read: branchReader({ root: '/repo' }, { git, base: 'ba5e' }) };
};

const says = (stdout) => ({ status: 0, stdout, stderr: '' });
const saysNone = { status: 1, stdout: '', stderr: '' };

test('the git reader counts what the remote lacks one way and what the base holds the other', () => {
  const { calls, read } = gitReader((line) => {
    if (line.endsWith('refs/heads/fix/one^{commit}') || line.endsWith('refs/remotes/origin/fix/one^{commit}')) return says('c0ffee');
    if (line === 'rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one') return says('1\n');
    if (line === 'rev-list --count refs/heads/fix/one..ba5e') return says('9\n');
    if (line === 'status --porcelain') return says('');
    return null;
  });
  assert.deepEqual(read({ branch: 'fix/one', cwd: '/nowhere-at-all' }), {
    local: true, pushed: true, unpushed: 1, dirty: null, behind: 9, worktree: null, failed: false,
  });
  assert.ok(calls.includes('rev-list --count refs/remotes/origin/fix/one..refs/heads/fix/one'), calls.join('; '));
  assert.ok(calls.includes('rev-list --count refs/heads/fix/one..ba5e'), calls.join('; '));
});

test('a branch origin never had has every commit past the base unpushed', () => {
  const { read } = gitReader((line) => {
    if (line.endsWith('refs/remotes/origin/fix/two^{commit}')) return saysNone;
    if (line.endsWith('refs/heads/fix/two^{commit}')) return says('c0ffee');
    if (line === 'rev-list --count ba5e..refs/heads/fix/two') return says('3\n');
    if (line === 'rev-list --count refs/heads/fix/two..ba5e') return says('0\n');
    return null;
  });
  const facts = read({ branch: 'fix/two', cwd: null });
  assert.equal(facts.pushed, false);
  assert.equal(facts.unpushed, 3);
});

test('the git reader refuses a branch name git would refuse, and asks git nothing', () => {
  const { calls, read } = gitReader(() => says(''));
  assert.equal(read({ branch: '--upload-pack=touch /tmp/x', cwd: null }), null);
  assert.equal(read({ branch: 'fix/ok\u200b', cwd: null }), null);
  assert.deepEqual(calls, []);
});

test('a branch no longer in this checkout is read as gone, not as pushed', () => {
  const { read } = gitReader((line) => {
    if (line.endsWith('refs/remotes/origin/fix/gone^{commit}')) return says('c0ffee');
    if (line.endsWith('refs/heads/fix/gone^{commit}')) return saysNone;
    return null;
  });
  assert.deepEqual(read({ branch: 'fix/gone', cwd: null }), {
    local: false, pushed: true, unpushed: null, dirty: null, behind: null, worktree: null, failed: false,
  });
});

test('git saying nothing at all about a ref is a failed read, never an answer', () => {
  const { read } = gitReader(() => ({ status: 128, stdout: '', stderr: 'fatal' }));
  const facts = read({ branch: 'fix/unread', cwd: null });
  assert.equal(facts.failed, true);
  assert.equal(facts.pushed, null);
});

test('the states and the loose ends they name stay in step with each other', () => {
  for (const state of LOOSE) assert.ok(STATES.includes(state), `${state} is no state`);
  assert.deepEqual(STATES.filter((state) => !LOOSE.includes(state)), ['none', 'pushed']);
});

// What the orchestration skill's briefs reference promises a dispatcher, derived from the view rather than from the
// prose: each shape that paragraph names must really come back unsettled, so a change to the ranking fails here and
// names the text to re-read.
test('the briefs reference names this view, and every shape it promises comes back unsettled', () => {
  const briefs = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8');
  const paragraph = briefs.slice(briefs.indexOf('A notice is not the only reading of a dispatch')).split('\n\n')[0].replace(/\s+/gu, ' ');
  assert.match(paragraph, /`aidrian report dispatches --session <this session>`/u);
  assert.match(paragraph, /a commit the remote does not have, an uncommitted change in its worktree, or a draft nobody marked ready/u);
  assert.match(paragraph, /A dispatch with no branch and no pull request an hour in has produced nothing/u);
  const shapes = {
    'a commit the remote does not have': { branch: () => ({ local: true, pushed: true, unpushed: 1, dirty: false, behind: 0, worktree: '/w', failed: false }) },
    'an uncommitted change in its worktree': { branch: () => ({ local: true, pushed: true, unpushed: 0, dirty: true, behind: 0, worktree: '/w', failed: false }) },
    'a draft nobody marked ready': {},
  };
  for (const [shape, over] of Object.entries(shapes)) {
    const run = summaryOf(over).dispatches.find((each) => each.branches.length || each.changes.length);
    assert.equal(settled(run), false, `${shape} is settled`);
    assert.ok(LOOSE.includes(run.state), `${shape} is ${run.state}`);
  }
  // The paragraph's last promise, read from the view: a dispatch with no artifact is listed, never counted away.
  const empty = summaryOf().dispatches.find((run) => !run.branches.length && !run.changes.length);
  assert.equal(settled(empty), false);
});
