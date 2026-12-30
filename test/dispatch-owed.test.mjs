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
import { judgeBriefObligation, logWindow, OWED_WINDOW_MS, owedObligation, owedRow,
  TAIL_BYTES } from '../plugins/aidrian/lib/dispatch-owed.mjs';
import { judgeMark, RESIDUALS, SECURITY } from '../plugins/aidrian/lib/review/judge-mark.mjs';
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
    // The second reader of the same window, asked about the same session, with the repository given the same way.
    judge: (options = {}) => judgeBriefObligation(project, config, SESSION, { now: NOW, repo: () => REPO, ...options }),
    window: (options = {}) => logWindow(project, config, options),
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

// A 64-hex head, which a judge mark admits and an owed row does not (lib/handoff-markers.mjs isObligation).
const LONG = 'd'.repeat(64);
// A `judge_brief` row as `aidrian pr file-residuals --brief` mints one, with its mark built by the one builder the
// command's own writer uses, so a change to the grammar reaches these cases rather than a copy of it.
const brief = ({ kind = RESIDUALS, repo = REPO, pr = 42, head = HEAD, ts = new Date(NOW - 60_000).toISOString(),
  ...rest } = {}) => ({ event: 'judge_brief', ts, session_id: SESSION, main_thread: true,
  brief_mark: judgeMark(kind, repo, pr, head), prompt_sha256: 'e'.repeat(64), ...rest });
// A `dispatch` row of the judge itself: the brief's own mark, as the Agent-tool hook writes it (lib/dispatch-rows.mjs).
const judged = (fields = {}) => dispatched({ agent_type: 'aidrian:product-manager',
  brief_mark: judgeMark(RESIDUALS, REPO, 42, HEAD), ...fields });
const OWES_JUDGE = { obligation: { kind: 'judge', pr: 42, head: HEAD }, unread: null };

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
  // Both readers and the window read they share leave it the same way, on the one FIFO this file pays a process for.
  assert.deepEqual(s.judge(), { obligation: null, unread: 'not-a-file' });
  assert.deepEqual(s.window(), { rows: null, unread: 'not-a-file' });
  rmSync(s.log, { force: true });
  // A folder at the log's path is no regular file either.
  mkdirSync(s.log);
  assert.deepEqual(s.read(), { obligation: null, unread: 'not-a-file' });
  assert.deepEqual(s.judge(), { obligation: null, unread: 'not-a-file' });
  assert.deepEqual(s.window(), { rows: null, unread: 'not-a-file' });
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

// The second reader: the `judge_brief` row of a session that reserved a head's one judge and never dispatched it
// (docs/dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued). Nothing of the repository, the pull
// request or the head is a field of that row: all three come out of `brief_mark`.
test('an open judge_brief row names a judge obligation, read out of its mark alone', (t) => {
  const s = owedState(t);
  s.write(brief());
  assert.deepEqual(s.judge(), OWES_JUDGE);
  // The answer is exactly the three fields the continuation store validates: no repository, no mark, no prompt hash.
  assert.deepEqual(Object.keys(s.judge().obligation), ['kind', 'pr', 'head']);
  assert.ok(!JSON.stringify(s.judge()).includes('residual-judge'), 'the mark itself never reaches the answer');
  // The brief's kind is read from the mark and left out of the obligation, so the security judge's row answers the
  // same three fields as the residual judge's.
  s.write(brief({ kind: SECURITY }));
  assert.deepEqual(s.judge(), OWES_JUDGE);
  // A 64-hex head, which only the judge kind's head grammar admits.
  s.write(brief({ head: LONG }));
  assert.deepEqual(s.judge(), { obligation: { kind: 'judge', pr: 42, head: LONG }, unread: null });
  // Rows of other kinds are inert, and the two readers never answer about each other's row.
  s.write(owed(), { event: 'stop', ts: new Date(NOW - 10_000).toISOString(), session_id: SESSION, agent_id: 'a' },
    brief({ pr: 9, head: OTHER }));
  assert.deepEqual(s.judge(), { obligation: { kind: 'judge', pr: 9, head: OTHER }, unread: null });
  assert.deepEqual(s.read(), OWES, 'the owed row is still the owed reader\'s, and the judge row is no dispatch step');
  s.write(brief());
  assert.deepEqual(s.read(), NOTHING, 'a judge row names no dispatch obligation');
});

// The row's own main-thread rule, which the row carries rather than the reader inferring it: a subagent's shell shares
// the root session's id, and the command's writer is guarded by a Bash deny a nonblocking host does not run.
//
// The stamp is read strictly, so a row older than the field names nothing here. Such a row was written by a command
// with no agent test at all, so a subagent's row of that vintage is indistinguishable from the root's, and inside the
// one-day window after an upgrade it would otherwise reach the root session's stop as the root's own. The floor's own
// join reads this field not at all, so the same legacy row still proves a judge there
// (test/residual-filed-evidence.test.mjs).
test('a judge_brief row of a subagent yields nothing, and one written before the field names nothing either', (t) => {
  const s = owedState(t);
  s.write(brief({ main_thread: false }));
  assert.deepEqual(s.judge(), NOTHING);
  const { main_thread: absent, ...older } = brief();
  assert.equal(absent, true);
  assert.equal('main_thread' in older, false, 'the row under test really carries no such field');
  s.write(older);
  assert.deepEqual(s.judge(), NOTHING, 'a missing field is no stamp, so the reminder stays silent');
  s.write(brief());
  assert.deepEqual(s.judge(), OWES_JUDGE, 'and the same row stamped by a current writer still names its obligation');
  // A subagent's row does not hide an older main-thread row of another pull request: the walk keeps looking.
  s.write(brief({ pr: 7, head: OTHER, ts: new Date(NOW - 120_000).toISOString() }), brief({ main_thread: false }));
  assert.deepEqual(s.judge(), { obligation: { kind: 'judge', pr: 7, head: OTHER }, unread: null });
});

// Closure is the judge's own dispatch, matched by the brief's mark, and never any other dispatch of the session —
// the opposite of how the owed row above closes.
test('a dispatch carrying the brief\'s own mark closes it, and no other dispatch does', (t) => {
  const s = owedState(t);
  s.write(brief(), judged());
  assert.deepEqual(s.judge(), NOTHING);
  // Another head's mark, another pull request's, another kind's, none at all, and a null one: each leaves it owed.
  for (const fields of [{ brief_mark: judgeMark(RESIDUALS, REPO, 42, OTHER) }, { brief_mark: judgeMark(RESIDUALS, REPO, 43, HEAD) },
    { brief_mark: judgeMark(SECURITY, REPO, 42, HEAD) }, { brief_mark: null }, { brief_mark: undefined }]) {
    s.write(brief(), judged(fields));
    assert.deepEqual(s.judge(), OWES_JUDGE, JSON.stringify(fields));
  }
  // A dispatch row written before `brief_mark` existed carries none and closes nothing: one send-back asking for a
  // recheck is the conservative direction, and docs/dispatch-log.md states it as a residual.
  const { brief_mark: mark, ...before } = judged();
  assert.equal('brief_mark' in before, false);
  s.write(brief(), before);
  assert.deepEqual(s.judge(), OWES_JUDGE);
  // Another session's dispatch of that mark, and the mark dispatched before the row was written.
  s.write(brief(), judged({ session_id: 'ses_other' }));
  assert.deepEqual(s.judge(), OWES_JUDGE);
  s.write(judged({ ts: new Date(NOW - 90_000).toISOString() }), brief());
  assert.deepEqual(s.judge(), OWES_JUDGE);
  // Looser than the residual floor's own join, on purpose: a dispatch carrying that mark spends the head's one judge
  // whichever thread made it, so a subagent's or a resumed agent's dispatch closes this obligation, where the floor
  // still demands main_thread true and resumed false of the same row.
  for (const fields of [{ main_thread: false }, { resumed: true }]) {
    s.write(brief(), judged(fields));
    assert.deepEqual(s.judge(), NOTHING, JSON.stringify(fields));
  }
  assert.equal(mark, judgeMark(RESIDUALS, REPO, 42, HEAD));
});

test('the judge reader answers no obligation for every read it cannot stand behind, and says which read failed', (t) => {
  // Telemetry off: the writer is off with it, so no row and no closing dispatch row could have been written either.
  const off = owedState(t, { telemetry: { enabled: false } });
  off.write(brief());
  assert.deepEqual(off.judge(), { obligation: null, unread: 'telemetry' });
  const s = owedState(t);
  // A line of the window that does not parse.
  s.raw(`${JSON.stringify(brief())}\nnot json\n`);
  assert.deepEqual(s.judge(), { obligation: null, unread: 'unparsable' });
  // Older than the day the judge note keeps its suppression entry for.
  s.write(brief({ ts: new Date(NOW - 25 * 60 * 60 * 1000).toISOString() }));
  assert.deepEqual(s.judge(), NOTHING);
  s.write(brief({ ts: 'not a time' }));
  assert.deepEqual(s.judge(), NOTHING);
  // Another session's row: the state folder is machine-local and every session of this machine writes the same log.
  s.write(brief({ session_id: 'ses_other' }));
  assert.deepEqual(s.judge(), NOTHING);
  // Another repository's pull request, named inside the mark rather than by a field of the row.
  s.write(brief({ repo: 'other/repo' }));
  assert.deepEqual(s.judge(), NOTHING);
  // Git cannot say which repository this is: the row is dropped rather than matched against nothing.
  s.write(brief());
  assert.deepEqual(s.judge({ repo: () => null }), NOTHING);
  // A mark readJudgeMark refuses: no mark, a mark of no kind it knows, an upper-case head, a short head, a padded
  // pull request number, and text that is no mark at all. None of them names a pull request, so none fires.
  for (const brief_mark of [undefined, null, 42, `residual-judge ${REPO}#42 ${HEAD.toUpperCase()}`,
    `residual-judge ${REPO}#42 ${'a'.repeat(39)}`, `residual-judge ${REPO}#042 ${HEAD}`,
    `reviewer-judge ${REPO}#42 ${HEAD}`, 'dispatch a judge for #42']) {
    s.write(brief({ brief_mark }));
    assert.deepEqual(s.judge(), NOTHING, JSON.stringify(brief_mark));
  }
  // A throw from the repository thunk, which only a row that is otherwise owed asks: the stop is never broken by it.
  s.write(brief());
  assert.deepEqual(s.judge({ repo: () => { throw new Error('git is gone'); } }), { obligation: null, unread: 'threw' });
  // A row pushed beyond the tail window, which is a missed reminder and never a false one.
  const filler = { event: 'stop', ts: new Date(NOW - 50_000).toISOString(), session_id: SESSION, agent_id: 'a',
    description: 'x'.repeat(4096) };
  s.write(brief(), ...Array.from({ length: Math.ceil(TAIL_BYTES / 4096) + 2 }, () => filler));
  assert.ok(readFileSync(s.log, 'utf8').includes('judge_brief'));
  assert.deepEqual(s.judge(), NOTHING);
  assert.deepEqual(s.judge({ tail: 64 * 1024 * 1024 }), OWES_JUDGE, 'the bound is what dropped it');
  // A window that holds no whole line at all.
  assert.deepEqual(s.judge({ tail: 16 }), { obligation: null, unread: 'unparsable' });
  // A missing log is no failed read.
  rmSync(s.log);
  assert.deepEqual(s.judge(), NOTHING);
  // And a session the host named none of: neither reader reads the log for it.
  s.write(brief());
  assert.deepEqual(judgeBriefObligation(s.project, s.config, '', { now: NOW, repo: () => REPO }), NOTHING);
});

// One obligation an answer, by the same rules the owed reader answers by: the newest row still owed that the session
// has not heard of, with an earlier reservation of one pull request superseded by a later one.
test('the judge reader names one obligation a stop, newest first, and steps aside for what it has told', (t) => {
  const s = owedState(t);
  const told = [];
  const seen = (obligation) => told.some((each) => each.pr === obligation.pr && each.head === obligation.head);
  const next = () => s.judge({ seen });
  s.write(brief({ pr: 42, ts: new Date(NOW - 600_000).toISOString() }), brief({ pr: 43 }), brief({ pr: 44 }));
  for (const pr of [44, 43, 42]) {
    const answer = next();
    assert.deepEqual(answer, { obligation: { kind: 'judge', pr, head: HEAD }, unread: null });
    told.push(answer.obligation);
  }
  assert.deepEqual(next(), NOTHING, 'every open row has been answered once');
  // Inside one pull request the newest reservation wins outright: an earlier head of it is the head the newer one
  // superseded, so being told of the newer leaves the older unnamed rather than naming it next.
  told.length = 0;
  s.write(brief({ pr: 42, head: HEAD, ts: new Date(NOW - 600_000).toISOString() }), brief({ pr: 42, head: OTHER }));
  const newest = next();
  assert.deepEqual(newest.obligation, { kind: 'judge', pr: 42, head: OTHER });
  told.push(newest.obligation);
  assert.deepEqual(next(), NOTHING, 'the earlier head of #42 is superseded, not deferred');
  // A closed newest row does not hide an older open one of another pull request.
  s.write(brief({ pr: 7, head: OTHER, ts: new Date(NOW - 600_000).toISOString() }), brief(), judged());
  assert.deepEqual(s.judge(), { obligation: { kind: 'judge', pr: 7, head: OTHER }, unread: null });
  // Nor one of another kind at the same pull request and head. A head can hold a residual-judge and a security-judge
  // reservation at once, each its own mark, row and dispatch (review/residual-filed.mjs briefTaken keys a reservation
  // by kind), so superseding by the pull request alone would answer nothing here and leave a reservation that already
  // spent that kind's one judge with no reminder — the stall this reader exists to end.
  const security = judgeMark(SECURITY, REPO, 42, HEAD);
  s.write(brief({ kind: RESIDUALS, ts: new Date(NOW - 600_000).toISOString() }), brief({ kind: SECURITY }),
    judged({ brief_mark: security, agent_type: 'aidrian:security-engineer', ts: new Date(NOW - 20_000).toISOString() }));
  assert.deepEqual(s.judge(), OWES_JUDGE, 'the residual judge\'s open row survives the security judge\'s closed one');
  // The same the other way round, so the case is about the kind and not about which kind came first.
  s.write(brief({ kind: SECURITY, ts: new Date(NOW - 600_000).toISOString() }), brief({ kind: RESIDUALS }),
    judged({ ts: new Date(NOW - 20_000).toISOString() }));
  assert.deepEqual(s.judge(), OWES_JUDGE, 'and the security judge\'s open row survives the residual judge\'s closed one');
  // Both of them still yield the same three fields: the brief's kind stays inside the walk and never reaches the answer.
  s.write(brief({ kind: SECURITY }));
  assert.deepEqual(s.judge(), OWES_JUDGE);
  // And inside one kind the newer head still supersedes the older, closed or not, which is why the kind is added to the
  // set above the closure test rather than below it: here #42's newer head is closed by its own dispatch, and that
  // kind's stale earlier head must stay unnamed rather than firing behind it.
  s.write(brief({ kind: SECURITY, head: OTHER, ts: new Date(NOW - 600_000).toISOString() }),
    brief({ kind: SECURITY }), judged({ brief_mark: security, ts: new Date(NOW - 20_000).toISOString() }));
  assert.deepEqual(s.judge(), NOTHING);
});

// One bounded read a stop: both readers fall on nearly every settled main-session stop, so a caller that needs both
// reads the window once and hands it to each, and each then makes no read of its own.
test('logWindow is the one read both readers share, and answers which read failed exactly as they do', (t) => {
  const s = owedState(t);
  s.write(owed(), brief({ pr: 9, head: OTHER }));
  const window = s.window();
  assert.equal(window.unread, null);
  assert.deepEqual(window.rows.map((row) => row.event), ['dispatch_owed', 'judge_brief']);
  // Handed the window, each reader answers what it answers reading the log itself — and goes on answering with the log
  // gone, which only a reader that made no read of its own can do.
  const answers = [s.read({ window }), s.judge({ window })];
  assert.deepEqual(answers, [OWES, { obligation: { kind: 'judge', pr: 9, head: OTHER }, unread: null }]);
  rmSync(s.log);
  assert.deepEqual([s.read({ window }), s.judge({ window })], answers);
  assert.deepEqual([s.read(), s.judge()], [NOTHING, NOTHING], 'and the log really is gone');
  // Each failed read of the window reaches both readers as the value they answer when they read it themselves.
  s.raw('not json\n');
  assert.deepEqual(s.window(), { rows: null, unread: 'unparsable' });
  assert.deepEqual(s.read({ window: s.window() }), { obligation: null, unread: 'unparsable' });
  assert.deepEqual(s.judge({ window: s.window() }), { obligation: null, unread: 'unparsable' });
  const offState = owedState(t, { telemetry: { enabled: false } });
  assert.deepEqual(offState.window(), { rows: null, unread: 'telemetry' });
  rmSync(s.log);
  assert.deepEqual(s.window(), { rows: null, unread: null }, 'a missing log is no failed read for the window either');
});

// The reason the mark's grammar is a leaf module of its own (lib/review/judge-mark.mjs): this reader runs inside the
// Stop hook, so the stand-in's graph must stay off its import path. Asserted over the whole reachable set, since a
// `export ... from`, a bare side-effect import or an import wrapped across lines would each pull the graph back in
// while a check of this module's own first lines still passed.
test('dispatch-owed.mjs reaches none of the review stand-in\'s heavy graph', () => {
  const lib = path.resolve(import.meta.dirname, '../plugins/aidrian/lib');
  const specifiers = (file) => {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[\s\S]*?from\s*'([^']+)'/gu),
      ...source.matchAll(/(?:^|\n)\s*import\s*'([^']+)'/gu),
      ...source.matchAll(/import\(\s*'([^']+)'\s*\)/gu)].map(([, spec]) => spec).filter((spec) => spec.startsWith('.'));
  };
  const reaches = (entry) => {
    const seen = new Set();
    const stack = [path.resolve(entry)];
    while (stack.length) {
      const file = stack.pop();
      if (seen.has(file) || !existsSync(file)) continue;
      seen.add(file);
      for (const spec of specifiers(file)) stack.push(path.resolve(path.dirname(file), spec));
    }
    seen.delete(path.resolve(entry));
    return seen;
  };
  const reader = reaches(path.join(lib, 'dispatch-owed.mjs'));
  const standIn = reaches(path.join(lib, 'review/residual-filed.mjs'));
  // Each of these is reachable from the stand-in, and from none of them does this reader learn what a mark names, so
  // each is asserted on both sides: a case that only said "unreachable" would pass if the stand-in stopped reaching it.
  for (const heavy of ['review/state.mjs', 'forges/index.mjs', 'project-run-guard.mjs']) {
    const named = path.join(lib, heavy);
    assert.equal(standIn.has(named), true, `${heavy} is reachable from the stand-in, so leaving it out is worth something`);
    assert.equal(reader.has(named), false, `${heavy} must stay unreachable from the Stop hook's reader`);
  }
  assert.equal(reader.has(path.join(lib, 'review/residual-filed.mjs')), false, 'above all, the stand-in itself');
  // And the parser really is reached, so the case above is about a module this reader uses rather than one it ignores.
  assert.equal(reader.has(path.join(lib, 'review/judge-mark.mjs')), true);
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
