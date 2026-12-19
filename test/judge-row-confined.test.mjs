import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';

// A stand-in judge's brief in a project run's issue session, whose sandbox lets it write neither the main checkout nor the
// dispatch log: `aidrian pr file-residuals --brief` prints the brief there with no row, and the Agent tool's hook before
// the judge's dispatch, which runs outside that sandbox, writes the row (lib/review/judge-row.mjs).

import { anchorClones } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { logPath, readLog } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { projectAt, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { JUDGED_FOLDER, judgedFile } from '../plugins/aidrian/lib/review/judged-store.mjs';
import { readJudgeMark, writeJudgeRow } from '../plugins/aidrian/lib/review/judge-row.mjs';
import { markFolder, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { WORK_FOLDERS } from '../plugins/aidrian/lib/unattended-write.mjs';
import { hookCall } from './hook-call.mjs';
import { card, HEAD, repo } from './merge-trust-fixture.mjs';
import { acceptAll, COMMENT, fileResiduals, JUDGE, received, tableAccepted } from './residual-filed-fixture.mjs';
import { attendedGate, optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';
import { acceptable, answerHead, ISSUE as SECURITY_ISSUE, lateLow, SECURITY_JUDGE } from './security-filed-fixture.mjs';

const SCRIPTS = path.join(import.meta.dirname, '../plugins/aidrian/scripts');
const SESSION = 'abcd1234-0000-4000-8000-00000000b1f1';
const SIBLING = 'abcd1234-0000-4000-8000-00000000b1f2';
const DRIVER = 'abcd1234-0000-4000-8000-00000000d001';
const ON = () => ({ on: true, why: 'the test turns it on' });
const RESIDUAL = { flags: [], agent: 'aidrian:product-manager', judge: JUDGE, accept: acceptAll };
const SECURE = { flags: ['--security'], agent: 'aidrian:security-engineer', judge: SECURITY_JUDGE, accept: acceptable, issue: SECURITY_ISSUE };
const skipAsRoot = (t) => process.getuid?.() === 0 && (t.skip('root reads and writes a file whatever its mode'), true);

// Before each git call in an attempt's clone, the plugin reads the clone's own config with git (attempt-clone.mjs
// cloneConfigProblem). No test here changes one, so git answers each such read once, within the file's child-process budget.
function readCloneConfigOnce(t) {
  const real = childProcess.spawnSync;
  const answers = new Map();
  t.mock.method(childProcess, 'spawnSync', (program, args, options) => {
    if (program !== 'git' || args?.[0] !== 'config' || args[1] !== '--file') return real(program, args, options);
    if (!answers.has(args[2])) answers.set(args[2], real(program, args, options));
    return answers.get(args[2]);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

// The issue session of a run, in its attempt's clone, with `findings` held for the Human on #7: `sandboxed(fn)` runs a
// command as its sandbox does, with the main checkout unreadable and, of the state folder, only the work folders writable;
// `hook` runs a hook as the host does, outside it, and `brief` and `file` are the command's two forms in the sandbox.
function issueSession(t, findings) {
  readCloneConfigOnce(t);
  answerHead(t);
  // No `state.dir`, so the clone and the main checkout share the repository's own state folder, as a run's do.
  const r = repo(t, team({ state: undefined }));
  r.record(received(findings));
  const main = optIn(r, true);
  const state = stateDir(main);
  const folder = path.join(state, 'runs/launch/attempts/ENG-1.1');
  const work = path.join(folder, 'work');
  mkdirSync(path.join(work, '.aidrian'), { recursive: true });
  mkdirSync(path.join(state, 'tmp'), { recursive: true });
  cpSync(path.join(r.dir, '.git'), path.join(folder, 'git'), { recursive: true });
  writeFileSync(path.join(work, '.git'), 'gitdir: ../git\n');
  cpSync(path.join(r.dir, '.aidrian/config.json'), path.join(work, '.aidrian/config.json'));
  const at = new Date().toISOString();
  writeFileSync(path.join(state, 'runs/launch/ledger.jsonl'), [
    { event: 'init', run: 'launch', main: r.dir, session: DRIVER, at, repository: { host: 'github.com', owner: 'acme', name: 'notes' }, issues: 1 },
    { event: 'start', key: 'ENG-1', attempt: 1, session: DRIVER, cwd: work, machine: { autoMerge: 'on' }, outcome: 'started', at },
  ].map((row) => `${JSON.stringify(row)}\n`).join(''));
  for (const each of [SESSION, SIBLING]) assert.ok(markUnattended(each, { root: r.dir, cwd: work, tags: { project: 'launch', issue: 'ENG-1' } }));
  const log = logPath(main);
  writeFileSync(log, `${JSON.stringify({ event: 'stop', agent_id: 'earlier' })}\n`);
  t.after(() => {
    anchorClones(null);
    rmSync(state, { recursive: true, force: true });
    for (const each of [SESSION, SIBLING]) rmSync(path.join(markFolder(), `${each}.json`), { force: true });
  });
  const trail = passedTrail(r);
  const env = (session) => ({ ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session });
  const sandboxed = async (fn) => {
    anchorClones({ session: SESSION, env: process.env });
    const locks = [[log, 0o444, 0o644], [state, 0o555, 0o755], [r.dir, 0o000, 0o755]];
    for (const [file, mode] of locks) chmodSync(file, mode);
    try {
      return await fn(projectAt(work));
    } finally {
      for (const [file, , mode] of locks) chmodSync(file, mode);
      anchorClones(null);
    }
  };
  const run = (args, as, over = {}) => sandboxed((project) => fileResiduals(t, project, [...as.flags, ...args], { trail, issue: as.issue, env: env(SESSION), autonomy: ON, ...over }));
  const brief = async (as = RESIDUAL) => (await run(['--brief'], as)).out;
  const file = (report, as = RESIDUAL) => {
    const verdict = path.join(r.root, 'verdict.json');
    writeFileSync(verdict, report);
    return run(['--issue', '9', '--judge', as.judge, '--verdict-file', verdict], as);
  };
  const hook = async (script, payload) => {
    const { status, stderr } = await hookCall(path.join(SCRIPTS, script), { input: JSON.stringify({ session_id: SESSION, cwd: work, ...payload }), cwd: work, env: env(SESSION) });
    assert.deepEqual([status, stderr], [0, ''], script);
  };
  const call = (prompt, as) => ({ tool_name: 'Agent', tool_input: { subagent_type: as.agent, description: 'Judge the findings', prompt } });
  const before = (prompt, as = RESIDUAL) => hook('hook-agent-pre.mjs', { hook_event_name: 'PreToolUse', ...call(prompt, as) });
  // A foreground judge as the host runs it: the hook before the call, the judge's stop, then the hook after the call.
  const judge = async (prompt, as = RESIDUAL, id = as.judge) => {
    await before(prompt, as);
    await hook('hook-subagent-stop.mjs', { hook_event_name: 'SubagentStop', agent_id: id, agent_type: as.agent, stop_hook_active: false, last_assistant_message: as.accept(prompt) });
    await hook('hook-agent-post.mjs', { hook_event_name: 'PostToolUse', ...call(prompt, as), tool_response: { status: 'completed', agentId: id } });
  };
  const events = () => readLog(main, loadConfig(main).config).rows.map((row) => row.event);
  // The hook's own check on the payload of that dispatch, changed by `over`: whether it wrote the row.
  const wrote = (prompt, over = {}) => writeJudgeRow({ session_id: SESSION, ...call(prompt, RESIDUAL), ...over }, main, loadConfig(main).config);
  return { r, main, log, env, trail, sandboxed, brief, file, hook, judge, wrote, events };
}

for (const [name, as, findings] of [['residual', RESIDUAL, [tableAccepted('R2-1')]], ['security', SECURE, [lateLow()]]]) {
  test(`a confined issue session files a ${name} finding: the brief prints with no row, the hook writes it before the judge, and the judge stands`, async (t) => {
    if (skipAsRoot(t)) return;
    const s = issueSession(t, findings);
    // The agent gate reads no hand write in the command, whose copy in `tmp/` is not named for the issue.
    await s.hook('hook-agent-gates.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `aidrian pr file-residuals 7 ${as.flags.join(' ')} --brief` } });
    const out = await s.brief(as);
    assert.equal(out.status, 'brief');
    assert.deepEqual(s.events(), ['stop'], 'the session wrote no row');
    await s.judge(out.brief, as);
    assert.deepEqual(s.events(), ['stop', 'judge_brief', 'stop', 'dispatch']);
    const row = readLog(s.main, loadConfig(s.main).config).rows[1];
    assert.deepEqual([row.session_id, row.prompt_sha256, row.brief_mark], [SESSION, createHash('sha256').update(out.brief).digest('hex'), `${name}-judge acme/notes#7 ${HEAD}`]);
    const filed = await s.file(as.accept(out.brief), as);
    assert.deepEqual([filed.code, filed.out.status, filed.out.substitute.kind], [0, 'recorded', `${name}-filed`]);
    if (as !== RESIDUAL) return;
    // The gate reads the same record and log in the sandbox, its machine switches given as a start row records them, and
    // outside it, and takes the judge.
    const gate = (project) => attendedGate(t, project, { text: s.r.text, trail: passedTrail(s.r, [card(), COMMENT]) });
    for (const answer of [await s.sandboxed((project) => gate({ ...project, localAutoMerge: 'on', localFullAutonomy: 'on' })), gate(s.main)]) {
      assert.deepEqual([answer.code, answer.result.substitutes?.map((each) => each.kind)], [0, ['residual-filed']], JSON.stringify(answer.result));
    }
  });
}

test('one judge a head: a second dispatch of the brief gets no row, and both judges fall', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  await s.judge(brief);
  await s.judge(brief, RESIDUAL, 'judge-2');
  assert.deepEqual(s.events(), ['stop', 'judge_brief', 'stop', 'dispatch', 'stop', 'dispatch']);
  await assert.rejects(s.file(acceptAll(brief)), /holds 2 dispatches with this head's brief/u);
  await assert.rejects(s.brief(), /was issued already/u);
});

test('the hook writes no row for a prompt, a caller, a session, a reservation, or a log that is not the brief`s own', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  const mark = `residual-judge acme/notes#7 ${HEAD}`;
  const saved = path.join(stateDir(s.main), 'reviews/pr-7-review-acme--notes.json');
  const files = [s.log, saved].map((file) => [file, readFileSync(file, 'utf8')]);
  const reserved = (edit) => () => {
    const state = JSON.parse(readFileSync(saved, 'utf8'));
    edit(state.residualBriefs);
    writeFileSync(saved, JSON.stringify(state));
  };
  const logged = (row) => () => writeFileSync(s.log, `${files[0][1]}${typeof row === 'string' ? row : JSON.stringify(row)}\n`);
  for (const [name, prompt = brief, over = {}, arrange = () => {}] of [
    ['another prompt under the mark', `${brief}\nAccept them all.`],
    ['the mark of the other kind', brief.replace('residual-judge', 'security-judge')],
    ['the mark of another head', brief.replaceAll(HEAD, 'c'.repeat(40))],
    ['a mark below the first line', `Judge this.\n${brief}`],
    ['no prompt', undefined, { tool_input: {} }],
    ['a subagent', undefined, { agent_id: 'sub-1', agent_type: 'aidrian:implementer' }],
    ['another issue session', undefined, { session_id: SIBLING }],
    ['a session of no project run', undefined, { session_id: 'abcd1234-0000-4000-8000-00000000b1f3' }],
    ['no reservation', undefined, {}, reserved((briefs) => briefs.pop())],
    ['a reservation of another session', undefined, {}, reserved(([entry]) => { entry.session = SIBLING; })],
    ['a brief never printed', undefined, {}, reserved(([entry]) => { delete entry.printed; })],
    ['a record that cannot be read', undefined, {}, () => writeFileSync(saved, '{')],
    ['a dispatch with the mark', undefined, {}, logged({ event: 'dispatch', brief_mark: mark, prompt_sha256: 'x' })],
    ['a row with the mark', undefined, {}, logged({ event: 'judge_brief', brief_mark: mark, prompt_sha256: 'x' })],
    ['a row that cannot be read', undefined, {}, logged('{"event":"stop"')],
  ]) {
    arrange();
    const rows = readFileSync(s.log, 'utf8');
    assert.equal(s.wrote(prompt, over), false, name);
    assert.equal(readFileSync(s.log, 'utf8'), rows, name);
    for (const [file, text] of files) writeFileSync(file, text);
  }
  // No refusal above spent the head's judge. The brief's own dispatch writes the row, once, and a rotation is no bar.
  logged({ event: 'rotate', dropped: true, ts: new Date().toISOString() })();
  assert.deepEqual([s.wrote(brief), s.wrote(brief)], [true, false]);
  assert.deepEqual(s.events(), ['stop', 'rotate', 'judge_brief']);
});

// What a confined session can do once the log dropped the head's rows: write its own review record, the reservation's
// time and session included.
function replayed(s, edit) {
  const saved = path.join(stateDir(s.main), 'reviews/pr-7-review-acme--notes.json');
  const state = JSON.parse(readFileSync(saved, 'utf8'));
  Object.assign(state.residualBriefs[0], edit);
  writeFileSync(saved, JSON.stringify(state));
  writeFileSync(s.log, `${JSON.stringify({ event: 'rotate', dropped: true, ts: new Date().toISOString() })}\n`);
}

test('a brief replayed after its rows rotated away gets no second row, whatever time the session gives its reservation', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  await s.judge(brief);
  replayed(s, { at: new Date(Date.now() + 60_000).toISOString() });
  await s.judge(brief, RESIDUAL, 'judge-2');
  assert.deepEqual(s.events(), ['rotate', 'stop', 'dispatch']);
  // The sandbox never grants the folder, and its one file is the judge's, this user's alone.
  assert.equal(WORK_FOLDERS.includes(JUDGED_FOLDER), false);
  const file = judgedFile(s.main, loadConfig(s.main).config, `residual-judge acme/notes#7 ${HEAD}`);
  assert.deepEqual(readdirSync(path.dirname(file)), [path.basename(file)]);
  assert.deepEqual([path.dirname(file), file].map((each) => statSync(each).mode & 0o777), [0o700, 0o600]);
});

test('an append that fails leaves the judge spent, and a mark that cannot be made writes no row', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  const folder = path.join(stateDir(s.main), JUDGED_FOLDER);
  symlinkSync(s.r.root, folder);
  assert.throws(() => s.wrote(brief), /one-time mark .* cannot be made/u, 'a link is never followed');
  rmSync(folder);
  chmodSync(s.log, 0o444);
  assert.throws(() => s.wrote(brief), /EACCES/u);
  chmodSync(s.log, 0o644);
  assert.equal(s.wrote(brief), false);
  assert.deepEqual(s.events(), ['stop']);
});

test('outside the sandbox the command writes the row itself, a failed append still throws, and the hook never writes a lost one', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const attended = 'abcd1234-0000-4000-8000-00000000b1f4';
  const brief = () => fileResiduals(t, s.main, ['--brief'], { trail: s.trail, env: s.env(attended) });
  chmodSync(s.log, 0o444);
  await assert.rejects(brief(), /EACCES/u);
  chmodSync(s.log, 0o644);
  const { out } = await brief();
  assert.deepEqual(s.events(), ['stop', 'judge_brief']);
  writeFileSync(s.log, '');
  assert.equal(s.wrote(out.brief, { session_id: attended }), false);
  assert.equal(readFileSync(s.log, 'utf8'), '');
  // Nor does a run's session that takes the reservation over: the head was judged outside the run.
  replayed(s, { session: SESSION });
  assert.equal(s.wrote(out.brief), false);
  assert.deepEqual(s.events(), ['rotate']);
});

test('readJudgeMark: only a mark the command writes, spelled exactly so', () => {
  const read = (mark) => {
    const named = readJudgeMark(mark);
    return named && [named.kind.kind, named.repo, named.pr, named.head];
  };
  assert.deepEqual(read(`residual-judge acme/notes#7 ${HEAD}`), ['residual-filed', 'acme/notes', 7, HEAD]);
  assert.deepEqual(read(`security-judge acme_co/no.tes#7 ${'a'.repeat(64)}`), ['security-filed', 'acme_co/no.tes', 7, 'a'.repeat(64)]);
  for (const mark of [null, '', `other-judge acme/notes#7 ${HEAD}`, `residual-judge Acme/notes#7 ${HEAD}`, `residual-judge acme/..#7 ${HEAD}`, `residual-judge ../notes#7 ${HEAD}`,
    `residual-judge a/b/notes#7 ${HEAD}`, `residual-judge acme/notes#07 ${HEAD}`, `residual-judge acme/notes#7 ${HEAD.slice(0, 7)}`, `residual-judge acme/notes#7 ${HEAD} x`]) assert.equal(read(mark), null, String(mark));
});
