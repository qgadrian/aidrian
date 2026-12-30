import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
import * as judgeMarkLeaf from '../plugins/aidrian/lib/review/judge-mark.mjs';
import * as judgeRowModule from '../plugins/aidrian/lib/review/judge-row.mjs';
import { FORGE_DEADLINE_MS, readJudgeMark, writeJudgeRow } from '../plugins/aidrian/lib/review/judge-row.mjs';
import * as standInModule from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { validateSnapshot } from '../plugins/aidrian/lib/project-run.mjs';
import { markFolder, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { WORK_FOLDERS } from '../plugins/aidrian/lib/unattended-write.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { hookCall } from './hook-call.mjs';
import { card, HEAD, repo } from './merge-trust-fixture.mjs';
import { acceptAll, COMMENT, fileResiduals, JUDGE, received, tableAccepted } from './residual-filed-fixture.mjs';
import { attendedGate, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';
import { acceptable, answerHead, ISSUE as SECURITY_ISSUE, lateLow, SECURITY_JUDGE } from './security-filed-fixture.mjs';

const SCRIPTS = path.join(import.meta.dirname, '../plugins/aidrian/scripts');
const SESSION = 'abcd1234-0000-4000-8000-00000000b1f1';
const SIBLING = 'abcd1234-0000-4000-8000-00000000b1f2';
const BRANCH = 'feat/eng-1-export';
const DRIVER = 'abcd1234-0000-4000-8000-00000000d001';
const ON = () => ({ on: true, why: 'the test turns it on' });
const RESIDUAL = { flags: [], agent: 'aidrian:product-manager', judge: JUDGE, accept: acceptAll };
const SECURE = { flags: ['--security'], agent: 'aidrian:security-engineer', judge: SECURITY_JUDGE, accept: acceptable, issue: SECURITY_ISSUE };
const skipAsRoot = (t) => process.getuid?.() === 0 && (t.skip(`${SKIP_REQUIRES}a non-root user, since root reads and writes a file whatever its mode`), true);

// Every relative specifier `file` names, in each of the four shapes one is written in: `import ... from`, `export ... from`,
// a bare side-effect `import '...'`, and a dynamic `import('...')`. The first two match across lines, since a long member
// list is wrapped. A specifier that is no relative path is another package's and reaches nothing of this plugin.
function directImports(file) {
  const source = readFileSync(file, 'utf8');
  const specs = [
    ...source.matchAll(/(?:^|\n)\s*import\s[\s\S]*?from\s*'([^']+)'/gu),
    ...source.matchAll(/(?:^|\n)\s*export\s[\s\S]*?from\s*'([^']+)'/gu),
    ...source.matchAll(/(?:^|\n)\s*import\s*'([^']+)'/gu),
    ...source.matchAll(/import\(\s*'([^']+)'\s*\)/gu),
  ].map(([, spec]) => spec);
  return new Set(specs.filter((spec) => spec.startsWith('.')));
}

// Every module reachable from `entry`, by those same four shapes, the entry itself left out. A file it cannot read is
// skipped rather than failing the walk: what the cases below assert is which modules are in the set, never its exact size.
function reaches(entry) {
  const seen = new Set();
  const stack = [path.resolve(entry)];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) continue;
    for (const spec of directImports(file)) stack.push(path.resolve(path.dirname(file), spec));
  }
  seen.delete(path.resolve(entry));
  return seen;
}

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

// The forge's answer about #7, as gh gives it in this process, with no gh started: `forge.view` the issue's own open pull
// request, or an error gh fails with, and `forge.calls` what each read was bounded at.
function answerGh(t) {
  const forge = { view: { state: 'OPEN', headRefName: BRANCH, headRefOid: HEAD, url: URL, isCrossRepository: false }, calls: [] };
  const real = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (program, args, options) => {
    if (program !== 'gh') return real(program, args, options);
    forge.calls.push({ args: args.slice(0, 3), repo: args.at(-1), timeout: options.timeout, killSignal: options.killSignal });
    if (forge.view instanceof Error) throw forge.view;
    return JSON.stringify(forge.view);
  });
  syncBuiltinESMExports();
  return forge;
}

// The issue session of a run, in its attempt's clone, with `findings` held for the Human on #7: `sandboxed(fn)` runs a
// command as its sandbox does, with the main checkout unreadable and, of the state folder, only the work folders writable;
// `hook` runs a hook as the host does, outside it, and `brief` and `file` are the command's two forms in the sandbox.
function issueSession(t, findings) {
  readCloneConfigOnce(t);
  const forge = answerGh(t);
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
  const { snapshot } = validateSnapshot({ issues: [{ key: 'ENG-1', branch: BRANCH, status: 'unstarted', priority: 1 }], outside: [] });
  writeFileSync(path.join(state, 'runs/launch/snapshot.json'), JSON.stringify(snapshot));
  const ledger = path.join(state, 'runs/launch/ledger.jsonl');
  writeFileSync(ledger, [
    { event: 'init', run: 'launch', main: r.dir, session: DRIVER, at, repository: { host: 'github.com', owner: 'Acme', name: 'Notes' }, issues: 1, sha256: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') },
    { event: 'start', key: 'ENG-1', attempt: 1, session: DRIVER, name: 'launch', cwd: work, branch: BRANCH, machine: { autoMerge: 'on' }, outcome: 'started', id: 'pid-1-0000000000000000', child: SESSION, at },
    { event: 'issue', key: 'ENG-1', state: 'running', at },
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
  const ran = (script, payload) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify({ session_id: SESSION, cwd: work, ...payload }), cwd: work, env: env(SESSION) });
  const hook = async (script, payload) => {
    const { status, stderr } = await ran(script, payload);
    assert.deepEqual([status, stderr], [0, ''], script);
  };
  const call = (prompt, as) => ({ tool_name: 'Agent', tool_input: { subagent_type: as.agent, description: 'Judge the findings', prompt } });
  const before = (prompt, as = RESIDUAL) => hook('hook-agent-pre.mjs', { hook_event_name: 'PreToolUse', ...call(prompt, as) });
  const asked = (prompt) => ran('hook-agent-pre.mjs', { hook_event_name: 'PreToolUse', ...call(prompt, RESIDUAL) });
  // A foreground judge as the host runs it: the hook before the call, the judge's stop, then the hook after the call.
  const judge = async (prompt, as = RESIDUAL, id = as.judge) => {
    await before(prompt, as);
    await hook('hook-subagent-stop.mjs', { hook_event_name: 'SubagentStop', agent_id: id, agent_type: as.agent, stop_hook_active: false, last_assistant_message: as.accept(prompt) });
    await hook('hook-agent-post.mjs', { hook_event_name: 'PostToolUse', ...call(prompt, as), tool_response: { status: 'completed', agentId: id } });
  };
  const events = () => readLog(main, loadConfig(main).config).rows.map((row) => row.event);
  // The hook's own check on the payload of that dispatch, changed by `over`: what it answers, and whether it wrote the row.
  const row = (prompt, over = {}, options = {}) => writeJudgeRow({ session_id: SESSION, ...call(prompt, RESIDUAL), ...over }, main, loadConfig(main).config, options);
  const wrote = (prompt, over) => row(prompt, over) === 'wrote';
  const taken = () => existsSync(path.join(state, JUDGED_FOLDER));
  return { r, main, log, ledger, env, forge, trail, sandboxed, brief, file, hook, asked, judge, row, wrote, taken, events };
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
    assert.deepEqual([row.session_id, row.main_thread, row.prompt_sha256, row.brief_mark], [SESSION, true, createHash('sha256').update(out.brief).digest('hex'), `${name}-judge acme/notes#7 ${HEAD}`],
      'the hook\'s row is the main thread\'s: it refused every call that named an agent id');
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
    // An agent id a truthiness test would let through. The row's `main_thread: true` rests on this refusal, and
    // `owedRow` calls an agent absent only for null or undefined, so a row written here would be stamped `true` where
    // the same answer makes `owedRow`'s `false` — one rule read as two (lib/dispatch-owed.mjs owedRow).
    ['an empty agent id', undefined, { agent_id: '', agent_type: 'aidrian:implementer' }],
    ['an agent id of 0', undefined, { agent_id: 0, agent_type: 'aidrian:implementer' }],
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
  assert.deepEqual([s.forge.calls, s.taken()], [[], false], 'each is told on this machine, before the one read of the forge');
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

test('the judge is the issue`s own pull request`s: any other the forge shows takes no mark, and its own does', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  const own = s.forge.view;
  for (const [name, view] of [
    ['another issue`s pull request', { ...own, headRefName: 'feat/eng-2-import' }],
    ['another head', { ...own, headRefOid: 'c'.repeat(40) }],
    ['a fork', { ...own, isCrossRepository: true }],
    ['a closed pull request', { ...own, state: 'CLOSED' }],
    ['a merged pull request', { ...own, state: 'MERGED' }],
    ['another repository', { ...own, url: 'https://github.com/acme/other/pull/7' }],
    ['a number the forge has none of', new Error('GraphQL: Could not resolve to a PullRequest with the number of 7.')],
  ]) {
    s.forge.view = view;
    assert.deepEqual([s.row(brief), s.taken()], ['none', false], name);
  }
  s.forge.view = own;
  // A brief of another repository's #7, reserved in a record the session wrote, is never asked about.
  const reviews = path.join(stateDir(s.main), 'reviews');
  const other = brief.replace('acme/notes#7', 'acme/other#7');
  const record = JSON.parse(readFileSync(path.join(reviews, 'pr-7-review-acme--notes.json'), 'utf8').replaceAll('acme/notes', 'acme/other'));
  record.residualBriefs[0].brief = createHash('sha256').update(other).digest('hex');
  writeFileSync(path.join(reviews, 'pr-7-review-acme--other.json'), JSON.stringify(record));
  const reads = s.forge.calls.length;
  assert.deepEqual([s.row(other), s.forge.calls.length, s.taken()], ['none', reads, false]);
  // Nor is one of an issue whose run no longer works it.
  const ledger = readFileSync(s.ledger, 'utf8');
  writeFileSync(s.ledger, `${ledger}${JSON.stringify({ event: 'issue', key: 'ENG-1', state: 'parked', at: new Date().toISOString() })}\n`);
  assert.deepEqual([s.row(brief), s.forge.calls.length, s.taken()], ['none', reads, false]);
  writeFileSync(s.ledger, ledger);
  assert.deepEqual([s.row(brief), s.taken(), s.events()], ['wrote', true, ['stop', 'judge_brief']]);
});

test('a forge read that fails or comes late spends nothing: the hook refuses that dispatch, and the same one runs again', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const { brief } = await s.brief();
  const own = s.forge.view;
  assert.deepEqual([s.row(brief, {}, { deadline: performance.now() - 1 }), s.forge.calls], ['unread', []], 'no read begins past the deadline');
  s.forge.view = Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const refused = await s.asked(brief);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /^Blocked: the forge did not answer .*Nothing is spent: run the same dispatch again/u);
  assert.deepEqual([s.taken(), s.events()], [false, ['stop']]);
  // One read, of the run's own repository, stopped inside the time the host gives the hook.
  assert.equal(s.forge.calls.length, 1);
  const [read] = s.forge.calls;
  assert.deepEqual([read.args, read.repo, read.killSignal], [['pr', 'view', '7'], 'github.com/Acme/Notes', 'SIGKILL']);
  assert.ok(Number.isInteger(read.timeout) && read.timeout > 0 && read.timeout <= FORGE_DEADLINE_MS, String(read.timeout));
  const { hooks } = JSON.parse(readFileSync(path.join(SCRIPTS, '../hooks/hooks.json'), 'utf8'));
  const { timeout } = Object.values(hooks).flat().flatMap((entry) => entry.hooks).find((each) => each.command.includes('hook-agent-pre.mjs'));
  assert.ok(timeout * 1000 - FORGE_DEADLINE_MS >= 4000, `${timeout} s`);
  // A dispatch that is no judge's brief asks the forge nothing, and runs.
  assert.equal((await s.asked('Map the code.')).status, 0);
  assert.equal(s.forge.calls.length, 1);
  s.forge.view = own;
  await s.judge(brief);
  assert.deepEqual(s.events(), ['stop', 'judge_brief', 'stop', 'dispatch']);
});

test('--brief refuses a head whose judge was spent and whose reservation the record lost, confined or not', async (t) => {
  if (skipAsRoot(t)) return;
  const s = issueSession(t, [tableAccepted('R2-1')]);
  const saved = path.join(stateDir(s.main), 'reviews/pr-7-review-acme--notes.json');
  const lost = readFileSync(saved, 'utf8');
  const outside = () => fileResiduals(t, s.main, ['--brief'], { trail: s.trail, env: s.env('abcd1234-0000-4000-8000-00000000b1f4') });
  assert.equal(s.wrote((await s.brief()).brief), true);
  const reserved = JSON.parse(readFileSync(saved, 'utf8'));
  writeFileSync(saved, lost);
  for (const run of [s.brief, outside]) {
    await assert.rejects(run(), /the one judge of head abcdef1 was spent already/u);
    assert.equal(readFileSync(saved, 'utf8'), lost, 'nothing is reserved');
  }
  // In a confined session an unprinted reservation of its own does not help: its hook would write no row past the mark.
  delete reserved.residualBriefs[0].printed;
  writeFileSync(saved, JSON.stringify(reserved));
  await assert.rejects(s.brief(), /was spent already/u);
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

// A second definition of any of these would pass a parser-only check and still change which agent the merge gate takes as
// a judge: the gate reads a kind by object identity and by its stored `type` pattern (residual-filed.mjs judgeEvidence).
test('one parser of the mark and one kind table: judge-mark.mjs holds them, and every other module reaches those same objects', () => {
  for (const name of ['readJudgeMark', 'judgeMark', 'STAND_INS', 'RESIDUALS', 'SECURITY', 'RESIDUAL_FILED']) {
    assert.equal(standInModule[name], judgeMarkLeaf[name], `${name} through the stand-in is the leaf's own object, not a copy`);
  }
  assert.equal(judgeRowModule.readJudgeMark, judgeMarkLeaf.readJudgeMark, 'the hook\'s module defines no second parser');
  assert.equal(standInModule.STAND_INS.length, 2, 'the kind table is still the two kinds');
  for (const kind of judgeMarkLeaf.STAND_INS) assert.equal(standInModule.STAND_INS.includes(kind), true, kind.kind);
  // RESIDUAL_FILED is a string, so this is value equality and no more: a second module spelling the same literal would
  // pass it. What a copy of it could not do is make a kind, which the identity of RESIDUALS and SECURITY above covers.
  assert.equal(standInModule.RESIDUAL_FILED, judgeMarkLeaf.RESIDUAL_FILED, 'RESIDUAL_FILED through the stand-in is the leaf\'s own value');
});

// The point of the leaf, as its own header claims it: a hook parses a mark without the stand-in's graph. Asserted over
// the whole reachable set, not over the leaf's own import lines, because a regex over those lines sees nothing of
// `export ... from`, of a bare `import './heavy.mjs';`, or of an import wrapped across lines, which is how a long member
// list is written — and any of the three would pull the graph back in while a line check still passed.
test('judge-mark.mjs reaches none of the stand-in`s heavy graph, whatever shape an import there is written in', () => {
  const lib = path.join(import.meta.dirname, '../plugins/aidrian/lib');
  const leaf = reaches(path.join(lib, 'review/judge-mark.mjs'));
  const standIn = reaches(path.join(lib, 'review/residual-filed.mjs'));
  const named = (each) => path.join(lib, each);
  // Each of these is reachable from the stand-in and from none of them does a hook learn what a mark names, so each is
  // asserted on both sides: a case that only says "unreachable" would pass if the stand-in stopped reaching it too.
  for (const heavy of ['forges/index.mjs', 'pr-auto-merge.mjs', 'review/state.mjs', 'project-run-guard.mjs']) {
    assert.equal(standIn.has(named(heavy)), true, `${heavy} is reachable from the stand-in, so leaving it out is worth something`);
    assert.equal(leaf.has(named(heavy)), false, `${heavy} must stay unreachable from the mark's own module`);
  }
  assert.equal(leaf.has(named('review/residual-filed.mjs')), false, 'above all, the stand-in itself');
  assert.ok(leaf.size < standIn.size / 2, `the leaf reaches ${leaf.size} modules, the stand-in ${standIn.size}`);
  // And the leaf's own direct imports are the one the header names, so the set above is not held by luck.
  assert.deepEqual([...directImports(path.join(lib, 'review/judge-mark.mjs'))], ['../remotes.mjs']);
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
