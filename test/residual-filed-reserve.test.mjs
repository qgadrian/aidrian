import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs, { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs): a head takes one judge's brief on any machine, since
// the brief is reserved in the pull request's posted record before anyone sees it, and the dispatch log that proves the
// judge is read whole, whatever rotates under the read (lib/dispatch-log.mjs readLog).

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath, readLog } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { judgeEvidence } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { HELD_LINE, isSummary, readLocalState, stateFromComment, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, HEAD, repo } from './merge-trust-fixture.mjs';
import { acceptAll, answerGitOnce, BRIEFED, ENV, fileResiduals, ISSUE, judged, JUDGE, received, refuseAll, SESSION } from './residual-filed-fixture.mjs';
import { attendedGate, optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

answerGitOnce();

// The pull request's conversation, which every machine of a test shares: its comments, and the forge methods over them.
function conversation(visibility = 'PRIVATE') {
  const comments = [];
  const over = {
    visibility: () => visibility,
    conversationComments: () => structuredClone(comments),
    postComment: (name, n, body) => {
      comments.push({ id: comments.length + 1, body, author_association: 'MEMBER', user: { login: 'adrian' } });
      return { id: comments.length };
    },
    editComment: (name, id, body) => {
      comments.find((each) => each.id === id).body = body;
    },
  };
  const briefs = () => stateFromComment(comments.filter((each) => isSummary(each.body)).at(-1)?.body, 7)?.residualBriefs;
  return { comments, over, briefs };
}

// A machine whose review of #7 received its result. `run` gives the command; `judge` has the brief judged with `report`
// and gives the recording run.
function machine(t) {
  const r = repo(t, team({ review: { record: 'comment' } }));
  r.record(received());
  const project = optIn(r, true);
  const run = (args, over, env = ENV, at = {}) => fileResiduals(t, project, args, { trail: passedTrail(r, [card()]), over, env, ...at });
  const judge = (brief, report) => {
    judged(project, { brief, report });
    const file = path.join(r.root, 'verdict.json');
    writeFileSync(file, report);
    return (over) => run(['--issue', '9', '--judge', JUDGE, '--verdict-file', file], over);
  };
  return { r, project, run, judge, brief: (over, env, at) => run(['--brief'], over, env, at), state: () => readLocalState(r.project, 7) };
}

const OTHER = { ...ENV, CLAUDE_CODE_SESSION_ID: 'sess-2' };
const ISSUED = /the judge's brief of head abcdef1 was issued already/u;

test('a brief is reserved on the pull request before it is printed, and no other machine issues a second, on a private repository or a public one', async (t) => {
  for (const visibility of ['PRIVATE', 'PUBLIC']) {
    const pr = conversation(visibility);
    const first = machine(t);
    const { out } = await first.brief(pr.over);
    const [{ at, printed }] = first.state().residualBriefs;
    assert.deepEqual(pr.briefs(), [{ head: HEAD, at }], visibility);
    assert.ok(printed, 'marked printed');
    // A refused --brief writes nothing, so one other machine asks each time.
    const other = machine(t);
    const asked = JSON.stringify(other.state());
    await assert.rejects(other.brief(pr.over, OTHER), ISSUED, `${visibility}: issued`);
    // The judge refuses, and the first machine files nothing: the head's reservation still holds every other one.
    await assert.rejects(first.judge(out.brief, refuseAll(out.brief))(pr.over), /its refusal is final/u);
    await assert.rejects(other.brief(pr.over, OTHER), ISSUED, `${visibility}: refused`);
    assert.equal(JSON.stringify(other.state()), asked, `${visibility}: its own record names no brief`);
    // So it does one whose own record is the newer one, as after posts of its own that failed.
    for (let i = 0; i < 5; i += 1) writeLocalState(other.project, other.state());
    await assert.rejects(other.brief(pr.over, OTHER), ISSUED, `${visibility}: a newer record of its own`);
  }
});

test('a brief the pull request does not show reserved is never printed, and the same session runs --brief again', async (t) => {
  const fail = () => {
    throw new Error('gh: Service Unavailable (HTTP 503)');
  };
  for (const [name, broken, pattern] of [
    ['the post fails', () => fail, /could not be reserved in the pull request's review record \(gh: Service Unavailable \(HTTP 503\)\), so no brief was printed/u],
    ['the post lands and its answer is lost', (pr) => (...args) => pr.over.postComment(...args) && fail(), /could not be reserved/u],
    ['the post is by no member', (pr) => (...args) => {
      const posted = pr.over.postComment(...args);
      pr.comments.at(-1).author_association = 'NONE';
      return posted;
    }, /does not hold it as the head's only one/u],
    ['the post holds no record', (pr) => (where, n, body) => pr.over.postComment(where, n, body.replace(/<!-- aidrian-review-state-br.*$/u, `${HELD_LINE}\n<!-- aidrian-review-state-held:1 -->`)), /does not hold it as the head's only one/u],
  ]) {
    const pr = conversation();
    const { project, run, judge, brief, state } = machine(t);
    await assert.rejects(brief({ ...pr.over, postComment: broken(pr) }), pattern, name);
    assert.deepEqual(readLog(project, loadConfig(project).config).rows, [], `${name}: no row says a brief was issued`);
    assert.deepEqual(state().residualBriefs.map((each) => each.printed), [undefined], name);
    // No judge's answer rests on it, and another session of the machine gets no brief.
    await assert.rejects(run(['--issue', '9', '--judge', JUDGE, '--verdict-file', 'none'], pr.over), /no judge's brief was issued for head abcdef1/u, name);
    await assert.rejects(brief(pr.over, OTHER), /was reserved by another session/u, name);
    for (const each of pr.comments) each.author_association = 'MEMBER';
    const { out } = await brief(pr.over);
    assert.deepEqual([out.status, state().residualBriefs.length, pr.briefs().length], ['brief', 1, 1], name);
    await assert.rejects(brief(pr.over), ISSUED, `${name}: printed once`);
    assert.equal((await judge(out.brief, acceptAll(out.brief))(pr.over)).code, 0, `${name}: the judge of the one brief stands`);
  }
});

test('a brief is refused while the pull request`s comments cannot be read, or once another machine wrote its record meanwhile', async (t) => {
  const pr = conversation();
  const { brief, state } = machine(t);
  const unread = () => {
    throw new Error('gh: Bad Gateway (HTTP 502)');
  };
  await assert.rejects(brief({ ...pr.over, conversationComments: unread }), /comments cannot be read \(gh: Bad Gateway \(HTTP 502\)\), so whether another machine issued/u);
  assert.equal(state().residualBriefs, undefined, 'nothing reserved');
  // Another machine issues its brief after this one read the comments and before it posts.
  await machine(t).brief(pr.over, OTHER, { now: BRIEFED + 1000 });
  const theirs = pr.briefs();
  let reads = 0;
  const stale = () => {
    reads += 1;
    return reads === 1 ? [] : pr.over.conversationComments();
  };
  await assert.rejects(brief({ ...pr.over, conversationComments: stale }), /the pull request's review record changed meanwhile/u);
  assert.deepEqual(pr.briefs(), theirs, 'the other machine`s reservation stays');
  await assert.rejects(brief(pr.over), ISSUED);
});

test('the gate names the residual route again to the session whose reservation printed no brief, and to no other', (t) => {
  const { r, project } = machine(t);
  const kept = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(ENV)) {
      if (kept[key] === undefined) delete process.env[key];
      else process.env[key] = kept[key];
    }
  });
  Object.assign(process.env, ENV);
  for (const [entry, route] of [[{ session: SESSION }, 'file-residuals'], [{ session: 'sess-2' }, undefined], [{ session: SESSION, printed: '2026-11-18T09:10:01.000Z' }, undefined]]) {
    r.record((state) => {
      received()(state);
      state.residualBriefs = [{ head: HEAD, brief: 'a'.repeat(64), at: '2026-11-18T09:10:00.000Z', ...entry }];
    });
    assert.equal(attendedGate(t, project, { text: r.text, trail: passedTrail(r, [card()]), over: { issue: () => ISSUE } }).result.route?.kind, route, JSON.stringify(entry));
  }
});

const rotatedOf = (file) => file.replace(/\.jsonl$/u, '.1.jsonl');

// What `fn` returns while the log `file` rotates right after each read of its rotated part, `times` times at most, each
// time to a new log that holds `next`.
function rotating(t, { file, times, next }, fn) {
  const [open, close] = [fs.openSync, fs.closeSync];
  const reading = new Set();
  let left = times;
  t.mock.method(fs, 'openSync', (...args) => {
    const fd = open(...args);
    if (args[0] === rotatedOf(file)) reading.add(fd);
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    close(fd);
    if (!reading.delete(fd) || left === 0) return;
    left -= 1;
    renameSync(file, rotatedOf(file));
    writeFileSync(file, next);
  });
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('a rotation between the two reads of the dispatch log hides no judge: the log is read again, and one that keeps rotating proves nothing', async (t) => {
  const { project, judge, brief } = machine(t);
  const pr = conversation();
  const { config } = loadConfig(project);
  const { out } = await brief(pr.over);
  const file = logPath(project);
  // The rotated part holds the brief's row; the log, a judge that refused; the log it rotates to, a second that accepts.
  renameSync(file, rotatedOf(file));
  judged(project, { brief: out.brief, report: refuseAll(out.brief) });
  const refused = readFileSync(file, 'utf8');
  writeFileSync(file, '');
  const issue = judge(out.brief, acceptAll(out.brief));
  const next = readFileSync(file, 'utf8');
  writeFileSync(file, refused);
  const parts = [[rotatedOf(file), readFileSync(rotatedOf(file))], [file, readFileSync(file)]];
  const reset = () => parts.forEach(([part, text]) => writeFileSync(part, text));
  const mark = JSON.parse(next.trim().split('\n').at(-1)).brief_mark;
  const proof = (log) => judgeEvidence({ log, mark, brief: out.brief, judge: JUDGE, session: SESSION });
  const once = rotating(t, { file, times: 1, next }, () => readLog(project, config));
  assert.match(proof(once).problem ?? 'it proves the second judge', /does not hold the row the judge's brief was issued with/u);
  assert.deepEqual([once.torn, once.rows.length], [false, 4], 'both judges, the brief`s row rotated out');
  // One that rotates on every try is read for a report as it is, and proves nothing.
  reset();
  const torn = rotating(t, { file, times: Infinity, next }, () => readLog(project, config));
  assert.equal(torn.torn, true);
  assert.ok(torn.rows.length > 0);
  assert.match(proof(torn).problem, /the dispatch log rotated while it was read/u);
  reset();
  assert.equal(readLog(project, config).torn, false);
  await assert.rejects(issue(pr.over), /the verdict given is not the final report/u);
});
