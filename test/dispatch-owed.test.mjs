// The `dispatch_owed` row: the row `aidrian pr review` mints before it prints a dispatch step, and the bounded reader
// that answers the obligation an open row names (lib/dispatch-owed.mjs, docs/dispatch-log.md).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { OWED_WINDOW_MS, owedObligation, owedRow, TAIL_BYTES } from '../plugins/aidrian/lib/dispatch-owed.mjs';
import { OBLIGATION_CAP } from '../plugins/aidrian/lib/continuation.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, repo } from './review-run-fixture.mjs';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const THIRD = 'c'.repeat(40);
const REPO = 'acme/notes';
const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const SESSION = 'ses_root';

// A project whose state folder holds the log the reader reads. The repository is given to the reader rather than read
// from git: only the hook cases in test/continuation.test.mjs go through a checkout's own origin.
function owedState(t, { telemetry = {} } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-dispatch-owed-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'project');
  const state = path.join(base, 'state');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'),
    JSON.stringify({ version: 1, state: { dir: state }, telemetry }));
  const project = findProject(dir);
  const { config } = loadConfig(project);
  const log = path.join(state, 'dispatch-log.jsonl');
  const lines = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  return {
    base, log, project, config,
    write: (...rows) => writeFileSync(log, lines(rows)),
    raw: (text) => writeFileSync(log, text),
    read: (options = {}) => owedObligation(project, config, SESSION, { now: NOW, repo: () => REPO, ...options }),
  };
}

// An owed row as `aidrian pr review` mints one, through the builder the command uses.
const owed = (fields = {}) => owedRow({ ts: new Date(NOW - 60_000).toISOString(), session: SESSION, mainThread: true,
  repo: REPO, pr: 42, head: HEAD, ...fields });
// A `dispatch` row as the Agent hook writes one, with the fields the join reads.
const dispatched = (fields = {}) => ({ event: 'dispatch', ts: new Date(NOW - 30_000).toISOString(),
  session_id: SESSION, main_thread: true, resumed: false, agent_id: 'agent-1', agent_type: 'aidrian:code-reviewer', ...fields });
const OWES = { obligation: { kind: 'dispatch', pr: 42, head: HEAD }, unread: null };
const NOTHING = { obligation: null, unread: null };

test('an open owed row names its obligation, and nothing of the repository or the row reaches the answer', (t) => {
  const s = owedState(t);
  s.write(owed());
  assert.deepEqual(s.read(), OWES);
  // The answer is exactly the three fields the continuation store validates: no repository name, no text.
  assert.deepEqual(Object.keys(s.read().obligation), ['kind', 'pr', 'head']);
  // Rows of other kinds in the window are inert, and the owed row is still found among them.
  s.write({ event: 'stop', ts: new Date(NOW - 90_000).toISOString(), session_id: SESSION, agent_id: 'a' },
    owed(), { event: 'hook_deny', ts: new Date(NOW - 10_000).toISOString(), session_id: SESSION });
  assert.deepEqual(s.read(), OWES);
});

test('a later main-thread dispatch of the same session closes the obligation', (t) => {
  const s = owedState(t);
  s.write(owed(), dispatched());
  assert.deepEqual(s.read(), NOTHING);
  // A row written before `main_thread` and `resumed` existed carries neither, and still closes: reading a missing
  // field as "not the main thread" would send sessions back for dispatches they made.
  s.write(owed(), { event: 'dispatch', ts: new Date(NOW - 30_000).toISOString(), session_id: SESSION, agent_id: 'agent-1' });
  assert.deepEqual(s.read(), NOTHING);
});

test('a dispatch that is no main-thread dispatch of this session, or comes first, closes nothing', (t) => {
  const s = owedState(t);
  // A subagent's dispatch, a resumed agent, and another session's dispatch each leave the obligation owed.
  for (const fields of [{ main_thread: false }, { resumed: true }, { session_id: 'ses_other' }]) {
    s.write(owed(), dispatched(fields));
    assert.deepEqual(s.read(), OWES, JSON.stringify(fields));
  }
  // The join is by place in the log, never by a time: a dispatch before the owed row shows work done before the
  // command named this one.
  s.write(dispatched({ ts: new Date(NOW - 90_000).toISOString() }), owed());
  assert.deepEqual(s.read(), OWES);
  // The agent's own type decides nothing: a dispatch of any agent from the main thread closes the row, which is why
  // the doc says the row shows that the session kept dispatching and never that the named reviewers ran.
  s.write(owed(), dispatched({ agent_type: 'aidrian-explorer' }));
  assert.deepEqual(s.read(), NOTHING);
});

test('the reader answers no obligation for every read it cannot stand behind, and says which read failed', (t) => {
  // Telemetry off: the writers are off, so no closing row could be written either, and an open row is not read.
  const off = owedState(t, { telemetry: { enabled: false } });
  off.write(owed());
  assert.deepEqual(off.read(), { obligation: null, unread: 'telemetry' });
  const s = owedState(t);
  // A line of the window that does not parse: a partly unreadable window proves nothing about what is owed.
  s.raw(`${JSON.stringify(owed())}\nnot json\n`);
  assert.deepEqual(s.read(), { obligation: null, unread: 'unparsable' });
  s.raw(`${JSON.stringify(owed())}\n${JSON.stringify([1, 2])}\n`);
  assert.deepEqual(s.read(), { obligation: null, unread: 'unparsable' });
  // Older than the day the continuation record keeps its suppression entry for.
  s.write(owed({ ts: new Date(NOW - 25 * 60 * 60 * 1000).toISOString() }));
  assert.deepEqual(s.read(), NOTHING);
  // Another session's row, and a row this session's subagent minted: a subagent's shell shares the root session id,
  // so without `main_thread` its step would reach the root session's stop as the root's own obligation.
  for (const fields of [{ session: 'ses_other' }, { mainThread: false }]) {
    s.write(owed(fields));
    assert.deepEqual(s.read(), NOTHING, JSON.stringify(fields));
  }
  // Another repository's row: the state folder is machine-local and shared by every worktree, and `--repo` names
  // another repository, so a reminder must never name a pull request of one.
  s.write(owed({ repo: 'other/repo' }));
  assert.deepEqual(s.read(), NOTHING);
  // A row whose own fields are no obligation.
  for (const fields of [{ pr: 0 }, { pr: '42' }, { head: 'short' }, { head: HEAD.toUpperCase() }]) {
    s.write(owed(fields));
    assert.deepEqual(s.read(), NOTHING, JSON.stringify(fields));
  }
  // Git cannot say which repository this is: every row is dropped rather than matched against nothing.
  s.write(owed());
  assert.deepEqual(s.read({ repo: () => null }), NOTHING);
  // A missing log is no failed read.
  rmSync(s.log);
  assert.deepEqual(s.read(), NOTHING);
});

// The `dispatch_owed` row's head stays 40 hex, where a judge obligation's is 40 or 64 (lib/handoff-markers.mjs
// isObligation). It has to: the obligation refusal sits above the per-pull-request supersession in the walk below, so
// a row it refuses is invisible and the walk keeps looking at older rows. Widened for this kind, a 64-hex row would
// instead join `superseded`, be closed by nothing, be recorded by nothing — the review-loop check records only from
// the branch that names a step — and be returned, where that check's own 40-hex test refuses it again and the stop
// falls silent, one such row masking every other owed row of the session until it left the day's window.
test('a 64-hex owed row names no obligation and masks no older owed row of another pull request', (t) => {
  const s = owedState(t);
  const LONG = 'd'.repeat(64);
  s.write(owed({ pr: 7, head: OTHER, ts: new Date(NOW - 120_000).toISOString() }), owed({ pr: 42, head: LONG }));
  assert.deepEqual(s.read(), { obligation: { kind: 'dispatch', pr: 7, head: OTHER }, unread: null },
    'the older 40-hex row is still answered behind the 64-hex one');
  // Alone, it answers nothing rather than an obligation the review-loop check would refuse without a word.
  s.write(owed({ pr: 42, head: LONG }));
  assert.deepEqual(s.read(), NOTHING);
});

test('an owed row pushed beyond the tail window yields no obligation, and a partial first line is dropped', (t) => {
  const s = owedState(t);
  const filler = { event: 'stop', ts: new Date(NOW - 50_000).toISOString(), session_id: SESSION, agent_id: 'a',
    description: 'x'.repeat(4096) };
  const rows = Array.from({ length: Math.ceil(TAIL_BYTES / 4096) + 2 }, () => filler);
  s.write(owed(), ...rows);
  // The row is in the log and outside the window the reader reads, which is a missed reminder and never a false one.
  assert.ok(readFileSync(s.log, 'utf8').includes('dispatch_owed'));
  assert.deepEqual(s.read(), NOTHING);
  // The same log read with a window wide enough to hold it answers the obligation, so the bound is what dropped it.
  assert.deepEqual(s.read({ tail: 64 * 1024 * 1024 }), OWES);
  // A window that starts inside a row drops that line: the owed row is the last one, so it is still read.
  s.write(filler, owed());
  assert.deepEqual(s.read({ tail: 2048 }), OWES);
  // A window with no whole line at all cannot be parsed.
  assert.deepEqual(s.read({ tail: 16 }), { obligation: null, unread: 'unparsable' });
});

test('a log that is no regular file is left at once, so no stop waits on a named pipe there', (t) => {
  const s = owedState(t);
  rmSync(s.log, { force: true });
  // A fake would prove the test's own stub, and a blocking open would hang this case rather than fail it.
  // process-proof: only a real FIFO in the filesystem proves the open does not wait on one with no writer.
  const made = spawnSync('mkfifo', [s.log], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  assert.deepEqual(s.read(), { obligation: null, unread: 'not-a-file' });
  rmSync(s.log, { force: true });
  // A folder at the log's path is no regular file either.
  mkdirSync(s.log);
  assert.deepEqual(s.read(), { obligation: null, unread: 'not-a-file' });
});

test('one obligation a stop: the newest open row overall, whatever it names', (t) => {
  const s = owedState(t);
  const older = owed({ ts: new Date(NOW - 600_000).toISOString() });
  // Two rows for one pull request at different heads: the newer head is the one still owed.
  s.write(older, owed({ head: OTHER }));
  assert.deepEqual(s.read(), { obligation: { kind: 'dispatch', pr: 42, head: OTHER }, unread: null });
  // Two pull requests: the newer row is named first, and the older one waits for a later stop.
  s.write(older, owed({ pr: 43, head: OTHER }));
  assert.deepEqual(s.read(), { obligation: { kind: 'dispatch', pr: 43, head: OTHER }, unread: null });
  // More open rows than the record can hold: one an answer, newest first, and the reader keeps answering as each is
  // told of, which is why the caller stops asking once the record is full rather than letting it evict and cycle
  // (scripts/hook-stop.mjs, test/continuation.test.mjs at capacity).
  const many = OBLIGATION_CAP + 4;
  s.write(...Array.from({ length: many }, (each, at) => owed({ pr: at + 1 })));
  const heard = [];
  const asTold = { seen: (obligation) => heard.some((each) => each.pr === obligation.pr) };
  for (let at = 0; at < many; at += 1) {
    const answer = s.read(asTold);
    assert.deepEqual(answer.obligation, { kind: 'dispatch', pr: many - at, head: HEAD }, `answer ${at + 1}`);
    heard.push(answer.obligation);
  }
  assert.deepEqual(s.read(asTold), NOTHING, 'every open row has been answered once');
  // A closed newest row does not hide an older open one: the reader walks back to the newest row still open.
  s.write(owed({ pr: 7 }), owed({ pr: 8 }), dispatched({ ts: new Date(NOW - 20_000).toISOString() }));
  assert.deepEqual(s.read(), NOTHING);
  s.write(owed({ pr: 7 }), dispatched({ ts: new Date(NOW - 40_000).toISOString() }), owed({ pr: 8 }));
  assert.deepEqual(s.read(), { obligation: { kind: 'dispatch', pr: 8, head: HEAD }, unread: null });
});

// What the deferral docs/dispatch-log.md promises rests on: the answer is the newest obligation the session has not
// heard, never the newest row outright. An answer that stopped at the newest row would name the obligation the record
// already holds at every later stop, and the older one would stay hidden for as long as that row sat in the window.
test('an obligation the session was already told of steps aside for the next one still owed', (t) => {
  const s = owedState(t);
  const told = [];
  const seen = (obligation) => told.some((each) => each.pr === obligation.pr && each.head === obligation.head);
  const next = () => s.read({ seen });
  s.write(owed({ pr: 42, ts: new Date(NOW - 600_000).toISOString() }), owed({ pr: 43 }), owed({ pr: 44 }));
  // Each stop names the newest obligation still unheard, so three stops name all three, newest first, and the fourth
  // has nothing left to name. Without the step-aside the first answer would repeat for as long as #44's row lived.
  for (const pr of [44, 43, 42]) {
    const answer = next();
    assert.deepEqual(answer, { obligation: { kind: 'dispatch', pr, head: HEAD }, unread: null });
    told.push(answer.obligation);
  }
  assert.deepEqual(next(), NOTHING);
  // Supersession still wins inside one pull request: an earlier head of #42 is that row's own earlier head, so being
  // told of the newer one leaves the older unnamed rather than naming it next.
  told.length = 0;
  s.write(owed({ pr: 42, head: HEAD, ts: new Date(NOW - 600_000).toISOString() }), owed({ pr: 42, head: OTHER }));
  const newest = next();
  assert.deepEqual(newest.obligation, { kind: 'dispatch', pr: 42, head: OTHER });
  told.push(newest.obligation);
  assert.deepEqual(next(), NOTHING, 'the earlier head of #42 is superseded, not deferred');
  // A told pull request does not hide a newer row of itself: a fresh head is its own obligation.
  s.write(owed({ pr: 42, head: OTHER, ts: new Date(NOW - 600_000).toISOString() }), owed({ pr: 42, head: THIRD }));
  assert.deepEqual(next().obligation, { kind: 'dispatch', pr: 42, head: THIRD });
  // A closed row is closed whether or not it was told of, and closing the newest leaves no older one to fall back on.
  told.length = 0;
  s.write(owed({ pr: 7 }), owed({ pr: 8 }), dispatched({ ts: new Date(NOW - 20_000).toISOString() }));
  assert.deepEqual(next(), NOTHING);
});

// The reader's window and the continuation record's age are two constants in two files, and `AGES` is not exported, so
// the agreement is held by reading both modules' own text: a later move of `AGES.review` fails here instead of leaving
// a row that can fire again after its suppression entry was swept.
test('the owed window and the continuation record name the same day', () => {
  const read = (file) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');
  const markers = read('plugins/aidrian/lib/handoff-markers.mjs');
  assert.match(markers, /^const DAY = 24 \* 60 \* 60 \* 1000;$/mu);
  assert.match(markers, /AGES = \{[^}]*\breview: DAY\b/u);
  // The judge note keeps its suppression entry for the same day, and the judge-brief check reads the same window.
  assert.match(markers, /AGES = \{[^}]*\bjudge: DAY\b/u);
  assert.match(read('plugins/aidrian/lib/dispatch-owed.mjs'), /^export const OWED_WINDOW_MS = 24 \* 60 \* 60 \* 1000;$/mu);
  assert.equal(OWED_WINDOW_MS, 24 * 60 * 60 * 1000);
});

// `aidrian pr review` through its own CLI body, on the review fixture: the row is the command's, written before the
// step is printed, because a completion artifact cannot record work never started.
function minting(t, { telemetry, review = { flows: { booking: { files: ['src/booking/**'] } } },
  change = (write) => write('src/booking/a.js', '1\n') } = {}) {
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-owed-mint-')));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  // process-proof: the row must carry the repository, pull request and head the command's own CLI body resolved, which only a real checkout with real commits gives it.
  const r = repo(t, { baseConfig: { version: 1, state: { dir: state }, review, ...(telemetry ? { telemetry } : {}) }, change });
  const log = path.join(state, 'dispatch-log.jsonl');
  const rows = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { r, log, rows, env: { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION } };
}

test('a printed dispatch step leaves one owed row carrying the result\'s own repository, pull request and head', async (t) => {
  const { r, rows, env } = minting(t);
  const first = await r.cli({ exec: clean, env });
  assert.equal(first.out.status, 'dispatch');
  const [row, ...rest] = rows();
  assert.deepEqual(rest, [], 'one row, and only the command wrote it');
  assert.deepEqual(row, { event: 'dispatch_owed', ts: row.ts, session_id: SESSION, main_thread: true,
    repo: first.out.repo, pr: first.out.pr, head: first.out.head });
  assert.ok(Number.isFinite(Date.parse(row.ts)), 'the row is stamped as every row of the log is');
  // Nothing of the row reaches the printed step: the result is what it would be with no row at all.
  const off = await minting(t, { telemetry: { enabled: false } }).r.cli({ exec: clean, env });
  assert.deepEqual([first.code, Object.keys(first.out).sort()], [off.code, Object.keys(off.out).sort()]);
  assert.ok(!JSON.stringify(first.out).includes('dispatch_owed'));
  // A result that names no reviewer to dispatch leaves no row: the next call's fix_required adds none to the one above.
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: first.out.dispatch[0].pass, head: first.out.head,
    reviewer: 'code-reviewer', findings: 2, fixed: 0 });
  const next = await r.cli({ exec: clean, env });
  assert.equal(next.out.status, 'fix_required');
  assert.deepEqual(rows().map((each) => each.event), ['dispatch_owed']);
});

test('a running split review mints no row, since calling the command again emits none that could close one', async (t) => {
  const { r, rows, env } = minting(t, { review: { rules: [{ when: { lines: { over: 1 } }, depth: 'split' }] },
    change: (write) => (write('src/a/x.js', '1\n'), write('src/b/x.js', '2\n')) });
  writeLocalState(r.project, { ...emptyState(7, 'o/r'),
    passes: { 'slice:codex-local:0123456789': { head: 'old', reviewer: 'codex-local', files: ['src/gone.js'], findings: 4, open: 4, list: [] } } });
  const running = await r.cli({ exec: clean, env });
  assert.equal(running.out.status, 'running');
  assert.deepEqual(rows(), []);
});

test('with telemetry off the command prints its step and writes no log at all', async (t) => {
  const { r, log, env } = minting(t, { telemetry: { enabled: false } });
  const out = await r.cli({ exec: clean, env });
  assert.equal(out.out.status, 'dispatch');
  assert.equal(existsSync(log), false);
});

test('a command the host names no session for mints no row, since nothing could join a dispatch to it', async (t) => {
  const { r, rows } = minting(t);
  // No host variable at all: sessionIdentity answers no session, and a row no closing row could ever join would
  // remind the session for ever.
  const out = await r.cli({ exec: clean, env: { ...process.env } });
  assert.equal(out.out.status, 'dispatch');
  assert.deepEqual(rows(), []);
});

test('a subagent that runs the command mints a row its root session\'s stop never reads', async (t) => {
  const { r, rows, env } = minting(t);
  const out = await r.cli({ exec: clean, env: { ...env, CLAUDE_CODE_AGENT: 'aidrian:code-reviewer' } });
  assert.equal(out.out.status, 'dispatch');
  // The agent's name is never in the row: presence alone decides, so no shared code branches on a host's naming.
  assert.deepEqual(rows(), [{ event: 'dispatch_owed', ts: rows()[0].ts, session_id: SESSION, main_thread: false,
    repo: out.out.repo, pr: out.out.pr, head: out.out.head }]);
  assert.ok(!JSON.stringify(rows()).includes('code-reviewer'));
});
