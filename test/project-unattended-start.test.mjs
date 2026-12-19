// A project run a background continuation starts with no Human (docs/config.md#the-continuation-start-floor):
// `aidrian project init`, and only it, passes a session the background handoff route started while full autonomy is on
// and session.handoff.mode is "auto", both as this checkout's base ref and the forge have them; the hook reads the local
// half alone. Every other refusal of an unattended session stands, and a run that finished no issue stops the next
// unattended start. The fixture is test/project-start-fixture.mjs: no real session, forge, or home.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { backgroundPrompt } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { noteFrom } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { replaceEnv } from '../plugins/aidrian/lib/hook-io.mjs';
import { readRun, stalledProblem, starterOf } from '../plugins/aidrian/lib/project-run.mjs';
import { projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { unattendedStartProblem } from '../plugins/aidrian/lib/project-unattended-start.mjs';
import { markPending, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { DRIVER, ISSUES, OTHER, runFixture } from './project-start-fixture.mjs';

const id = (last) => `abcd1234-0000-4000-8000-00000000${last}`;
// The continuation the gate started, which every test runs init from.
const NEXT = id('f001');
const TEAM = { autonomy: { full: { allow: true } }, session: { handoff: { mode: 'auto' } } };
const LOCAL = { handoff: { background: 'on' }, autonomy: { full: { enabled: true } } };
const flat = (file) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8').replace(/\s+/gu, ' ');

// The fixture with full autonomy on and no run yet: `floor(session)` and `mark(session, tags)` file the two records the
// gate files of a session it starts, `started(session)` both, `init(run, options)` runs the command, and
// `rule(session, command)` is the agent gate hook's answer for a call, under the session's environment.
function setup(t) {
  const fx = runFixture(t, { init: false, config: TEAM, local: LOCAL });
  const file = path.join(fx.dir, 'snapshot.json.input');
  writeFileSync(file, JSON.stringify({ issues: ISSUES }));
  const floor = (session) => assert.ok(noteFrom(fx.store, session, { slug: 'next-run', chain: 1, brief: path.join(fx.state, 'handoffs/2026-12-01-next-run.md'), route: 'background', parent: DRIVER }));
  const mark = (session, tags = null) => assert.ok(markUnattended(session, { root: fx.dir, cwd: fx.dir, env: fx.env, ...(tags ? { tags } : {}) }));
  const started = (session) => {
    floor(session);
    mark(session);
  };
  const init = (run, more = {}) => fx.cmd(['init', run, '--file', file], { session: NEXT, ...more });
  const rule = (session, command) => {
    const saved = { ...process.env };
    replaceEnv({ ...fx.as(session), HOME: fx.home });
    try {
      return projectCommandDenial({ session_id: session, tool_name: 'Bash', tool_input: { command }, cwd: fx.dir }, fx.config, { home: fx.home })?.reason ?? null;
    } finally {
      replaceEnv(saved);
    }
  };
  return { ...fx, file, floor, mark, started, init, rule, initRule: (session) => rule(session, 'aidrian project init launch --file snapshot.json.input') };
}

// A run `run` in the state folder `state`, as init and the gate write one: started `at` minutes into a fixed day, by a
// session no Human attends when `unattended`, with `rows` after its init row.
function fakeRun(state, run, { at, unattended = false, rows = [] }) {
  const when = new Date(Date.UTC(2026, 10, 1, 0, at)).toISOString();
  const folder = path.join(state, 'runs', run);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify({ run, at: when, issues: ISSUES.map((issue) => ({ blockedBy: [], priority: 0, ...issue })), outside: [] })}\n`;
  writeFileSync(path.join(folder, 'snapshot.json'), text);
  const init = { event: 'init', run, session: NEXT, ...(unattended ? { unattended: true } : {}), repository: { host: 'github.com', owner: 'acme', name: 'widgets' }, main: state, issues: ISSUES.length, sha256: createHash('sha256').update(text).digest('hex') };
  writeFileSync(path.join(folder, 'ledger.jsonl'), [init, ...rows].map((row) => `${JSON.stringify({ at: when, ...row })}\n`).join(''));
}
// Every issue of the fixture parked, but `but`.
const parked = (but) => ISSUES.filter(({ key }) => key !== but).map(({ key }) => ({ event: 'issue', key, state: 'parked' }));

test('a background continuation starts a run under full autonomy, says so in the ledger, and drives it', (t) => {
  const fx = setup(t);
  fx.started(NEXT);
  assert.equal(fx.initRule(NEXT), null, 'the hook lets init through');
  const made = fx.init('launch');
  assert.equal(made.exitCode, 0, made.err.join('\n'));
  const { init } = fx.run();
  assert.deepEqual([init.session, init.unattended], [NEXT, true]);
  // The host lists the continuation in its folder, and records the mode it runs in, which every start of a driver reads.
  fx.claude.sessions.push({ id: 'abcd1234', sessionId: NEXT, name: 'next-run', kind: 'background', cwd: fx.dir });
  writeFileSync(path.join(fx.env.CLAUDE_CONFIG_DIR, 'projects', fx.dir.replace(/[^A-Za-z0-9]/gu, '-'), `${NEXT}.jsonl`), `${JSON.stringify({ type: 'permission-mode', permissionMode: 'acceptEdits', sessionId: NEXT })}\n`);
  const begun = fx.cmd(['start', 'launch', 'ENG-1'], { session: NEXT });
  assert.equal(begun.exitCode, 0, begun.err.join('\n'));
  // Only init changed: what a person decides stays a person's.
  const route = /the background handoff route started this session/u;
  assert.match(fx.rule(NEXT, 'aidrian project decision ENG-1 --heading "Export format" --record') ?? '', route);
  assert.match(fx.rule(NEXT, 'aidrian project resume launch') ?? '', route);
});

test('a continuation starts no run while a condition fails, on the local ref, the machine, or the forge, and each answer names it', (t) => {
  const fx = setup(t);
  const command = (project = fx.project) => unattendedStartProblem({ project, forge: fx.forge });
  // The forge's copy withdrew it, which the local ref and so the hook do not know: the command refuses.
  fx.serveConfig({ ...fx.committed, session: { handoff: { mode: 'ask' } } });
  assert.equal(command(), 'main on the forge does not set session.handoff.mode to "auto"');
  fx.serveConfig({ ...fx.committed, autonomy: { full: { allow: false } } });
  assert.equal(command(), 'the team does not allow it (autonomy.full.allow on main)');
  fx.started(NEXT);
  const refused = fx.init('launch');
  assert.equal(refused.exitCode, 1);
  assert.match(refused.err[0], /^aidrian project init: the background handoff route started this session, and no Human attends it, so it starts a project run only under full autonomy with session\.handoff\.mode "auto": the team does not allow it \(autonomy\.full\.allow on main\); or a person runs `aidrian project init` from an attended session$/u);
  const { contents } = fx.forge;
  fx.forge.contents = () => {
    throw new Error('gh: could not connect');
  };
  assert.match(command(), /^the forge's copy of the team's config could not be read \(.*could not connect/u);
  fx.forge.contents = contents;
  fx.serveConfig(fx.committed);
  // The machine's switch, then the base ref, in the words of the hook's own check, which the command asks first.
  assert.match(command({ ...fx.project, localFullAutonomy: 'off' }), /^this machine has not opted in \(autonomy\.full in /u);
  const commit = (config) => {
    writeFileSync(path.join(fx.dir, '.aidrian/config.json'), JSON.stringify({ ...fx.committed, ...config }));
    fx.git('commit', '-q', '-am', 'config');
    fx.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  };
  commit({ session: { handoff: { mode: 'ask', continue: 'background' } } });
  assert.equal(command(), 'the base branch\'s config.json does not set session.handoff.mode to "auto"');
  commit({ autonomy: { full: { allow: false } } });
  // A working copy alone turns nothing on.
  writeFileSync(path.join(fx.dir, '.aidrian/config.json'), JSON.stringify(fx.committed));
  assert.equal(command(), 'the base branch\'s config.json does not set autonomy.full.allow to true');
  assert.match(fx.initRule(NEXT) ?? '', /only under full autonomy .*does not set autonomy\.full\.allow to true/u, 'the hook');
});

test('full autonomy passes no other unattended session, and none after an unattended run that finished no issue', (t) => {
  const fx = setup(t);
  const ask = (session, more = {}) => starterOf({ session, project: fx.project, config: fx.config, state: fx.state, env: fx.env, home: fx.home, autonomy: () => null, ...more });
  const deny = (session, why, label, more) => {
    const { problem, unattended } = ask(session, more);
    assert.match(problem ?? '', why, label);
    assert.equal(unattended, false, label);
  };
  const route = /started this session, and no Human attends it; a person starts a project run from an attended session$/u;
  fx.started(NEXT);
  assert.deepEqual(ask(NEXT), { problem: null, unattended: true });
  assert.deepEqual(ask(DRIVER, { autonomy: () => 'off' }), { problem: null, unattended: false }, 'a person\'s session needs no full autonomy');
  deny(NEXT, /a subagent may not start a project run/u, 'a subagent', { input: { agent_id: 'agent-7' } });
  deny(null, /tells the command no session id/u, 'no session id');
  fx.floor(id('f002'));
  fx.mark(id('f002'), { project: 'launch', issue: 'ENG-1' });
  deny(id('f002'), route, 'an issue\'s session');
  fx.mark(id('f003'));
  deny(id('f003'), route, 'a mark with no chain floor, as the custody waiver files');
  fx.floor(id('f004'));
  deny(id('f004'), route, 'a chain floor with no mark');
  chmodSync(fx.store.dir, 0o300);
  try {
    deny(NEXT, /cannot be read \(EACCES\), so whether the background handoff route started this session cannot be read/u, 'a store that cannot be listed');
  } finally {
    chmodSync(fx.store.dir, 0o700);
  }
  // One that full autonomy lets through starts none after an unattended run that finished no issue; a person's does.
  fakeRun(fx.state, 'one', { at: 1, unattended: true, rows: parked() });
  const stalled = fx.init('two');
  assert.match(stalled.err[0], /^aidrian project init: the last run, one, was started with no Human too and finished no issue, .*`aidrian project summary one`.*starts the next run from an attended session$/u);
  const person = fx.init('two', { session: DRIVER });
  assert.equal(person.exitCode, 0, person.err.join('\n'));
  assert.equal(Object.hasOwn(readRun(fx.state, 'two').init, 'unattended'), false);
  markPending(id('f005'), { cwd: fx.dir, root: fx.dir, env: fx.env });
  deny(OTHER, /another session's handoff gate is starting a background session/u, 'a pending hold');
});

test('the newest run stops the next unattended start only when no Human started it and it finished no issue, or when a run cannot be read', (t) => {
  const state = mkdtempSync(path.join(tmpdir(), 'aidrian-stalled-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const stalled = /^the last run, \w+, was started with no Human too and finished no issue/u;
  const done = { event: 'issue', key: 'ENG-4', state: 'done' };
  const landed = { event: 'landed', key: 'ENG-4', run: 'zero', attempt: 1, pr: 7, branch: 'fix/eng-4-typo' };
  assert.equal(stalledProblem(state), null, 'no earlier run');
  fakeRun(state, 'one', { at: 1, unattended: true, rows: parked() });
  assert.match(stalledProblem(state), stalled, 'every issue parked');
  assert.equal(stalledProblem(state, { except: 'one' }), null);
  fakeRun(state, 'two', { at: 2, rows: parked() });
  assert.equal(stalledProblem(state), null, 'a person started the newest run, whatever it finished');
  fakeRun(state, 'three', { at: 3, unattended: true, rows: [...parked('ENG-4'), done] });
  assert.equal(stalledProblem(state), null, 'one issue done');
  // A merge init took in counts only once its report is recorded: until then the next run takes it in again.
  fakeRun(state, 'four', { at: 4, unattended: true, rows: [landed, done, ...parked('ENG-4')] });
  assert.match(stalledProblem(state), stalled, 'a landed issue with no recorded report');
  fakeRun(state, 'four', { at: 4, unattended: true, rows: [landed, done, ...parked('ENG-4'), { event: 'recorded', key: 'ENG-4', attempt: 1, sha256: 'a'.repeat(64) }] });
  assert.equal(stalledProblem(state), null, 'a landed issue whose report is recorded');
  writeFileSync(path.join(state, 'runs/one/ledger.jsonl'), 'not a ledger\n');
  assert.match(stalledProblem(state), /^the run one cannot be read, so whether the last run finished an issue cannot be told/u);
});

test('the texts a continuation reads name init as the project\'s own exception, and the skill says its first turn with no Human', () => {
  const prompt = backgroundPrompt({ marker: { brief: '/s/b.md', slug: 'b', chain: 0 }, kept: '/s/k.md', sha256: 'ab', maxChain: 3 });
  const exception = /a project run is started through `aidrian project init`, which itself refuses unless the project's full autonomy lets this session start one/u;
  assert.match(prompt, /Two exceptions are the project's own, never the brief's: /u);
  assert.match(prompt, exception);
  assert.match(flat('plugins/aidrian/skills/session-continue/SKILL.md'), exception);
  assert.match(flat('plugins/aidrian/skills/project-autopilot/SKILL.md'), /background continuation.{0,160}§ With no Human/u);
  const turn = flat('plugins/aidrian/skills/project-autopilot/references/preflight.md').split('## With no Human')[1] ?? '';
  for (const words of [/nothing waits for an answer/iu, /`blocker`/u, /`ask`/u, /`note human:`/u, /`SKILL\.md`/u]) assert.match(turn, words);
});
