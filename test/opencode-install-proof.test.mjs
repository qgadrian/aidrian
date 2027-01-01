import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { summaryContext } from '../plugins/aidrian/lib/summary-context.mjs';
import { GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { reminder } from '../scripts/opencode-prompt-proof.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { command, expectation, handoffCall, handoffReminder, installLauncher, knowledgeCall, observeHook, packageVersion, phaseResults,
  postVerdict, restartNotes, revisionPhases, verifyKnowledge, verifyMode, verifyReset, verifyResumed, verifyRevision, verifyRoots, verifyUpgrade, withInstallCleanup,
  stopVerdict, verifyCandidate, verifyDefaultAgents, verifyDelivery, verifyInstall, verifyPrompt, verifyStopCandidate, verifySummary } from '../scripts/opencode-install-proof.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';

// Every trace these probes read opens with the rows the bridge writes at setup, so the fixtures below take them from a
// real setup of plugins/aidrian/opencode/bridge.mjs instead of repeating the probe's expectation back to it: a row the
// bridge adds, drops or reorders there fails the probe's own comparison here. A default install routes no tool guard,
// so it publishes nothing a guard receipt can be read against; the session guards' install routes the blocking tool
// hook and publishes one (test/opencode-setup-rows.mjs).
const defaultSetup = await observedSetupRows(5, 'unregistered');
const guardedSetup = await observedSetupRows(6, 'registered');

const skills = ['skills/session-handoff/SKILL.md', 'skills/session-handoff/references/brief-template.md',
  'skills/session-handoff/references/brief-reread.md', 'skills/session-continue/SKILL.md'];

const knowledgeFiles = ['skills/knowledge/SKILL.md', 'skills/knowledge/references/code-style.md'];

const settle = () => new Promise(resolve => setImmediate(resolve));
const retained = 'Private server close unconfirmed; private home retained';

function revisionFixture(t, tag, { signal, startup, change, noPipes } = {}) {
  const timers = new Map();
  t.mock.method(globalThis, 'setTimeout', (fire, ms) => { timers.set(fire, ms); return fire; });
  t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer));
  const actions = [];
  const stdout = Object.assign(new EventEmitter(), { resume() {}, destroy: () => actions.push('destroy') });
  const host = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, stdin: null, stdout: noPipes ? null : stdout, stderr: null,
    unref: () => actions.push('unref'),
    kill(name) {
      actions.push(name);
      if (signal) return signal(host, name);
      queueMicrotask(() => { host.signalCode = name; host.emit('exit'); host.emit('close'); });
      return true;
    },
  });
  const server = { close: () => actions.push('loopback'), closeAllConnections: () => actions.push('connections') };
  let runtime;
  const notes = [];
  const done = withInstallCleanup(server, () => actions.push('remove'), () => ({
    tag, notes,
    start(limit) {
      runtime = limit;
      queueMicrotask(() => {
        assert.ok(host.listenerCount('close') && host.listenerCount('error'));
        assert.ok([...timers.values()].includes(90000));
        if (startup) return startup(host);
        stdout.emit('data', 'server listening on http://127.0.0.1:1234\n');
      });
      return host;
    },
    cli: (url, name, verb) => {
      assert.equal(url, 'http://127.0.0.1:1234');
      const step = name === 'plugin' ? verb : name;
      actions.push(step);
    },
    check({ pinned }) { actions.push(pinned ?? 'verify'); return { installed: 'pinned', root: 'ses_first' }; },
    change: () => { actions.push('change'); change?.(host); },
    restore: () => actions.push('restore'),
  }));
  async function deadline() {
    assert.deepEqual([...timers.values()], [3000]);
    const [fire] = timers.keys();
    timers.delete(fire);
    fire();
    await settle();
  }
  function finish(expected) {
    assert.deepEqual(actions, expected);
    assert.equal(runtime.aborted, false);
    assert.equal(timers.size, 0);
    assert.deepEqual(host.eventNames(), []);
    assert.deepEqual(stdout.eventNames(), []);
  }
  return { host, actions, notes, done, deadline, finish };
}

const cleanup = ['loopback', 'connections', 'remove'];
const release = ['unref', 'destroy', 'loopback', 'connections'];
const beforeChange = ['run', 'verify', 'change'];
for (const tag of [true, false]) {
  const ref = tag ? 'tag' : 'branch';
  // Only the tracking branch resumes its first root on the same server after the update.
  const afterUpdate = tag ? ['restore', 'pinned'] : ['verify', 'run', 'verify'];
  const operations = [...beforeChange, 'check', 'update', 'run', ...afterUpdate];

  test(`${ref} cleans up after normal close and checks the updated session against the right revision`, async t => {
    const fixture = revisionFixture(t, tag);
    await fixture.done;
    fixture.finish([...operations, 'SIGTERM', ...cleanup]);
    // Only the branch resumes, and its verdict states what the resumed turn did rather than assuming it.
    assert.deepEqual(fixture.notes.map(note => note.includes('inconclusive')), tag ? [] : [true]);
  });

  test(`${ref} observes a startup error and early close before any client and never signals again`, async t => {
    const fixture = revisionFixture(t, tag, { startup(host) {
      host.emit('error', new Error('private password and path'));
      host.stdout.emit('end');
      host.emit('close');
    } });
    await assert.rejects(fixture.done, { message: 'Private server failed' });
    fixture.finish(cleanup);
  });

  test(`${ref} observes a next-tick startup error without pipes or close and retains the private home`, async t => {
    let observed = false;
    const fixture = revisionFixture(t, tag, {
      noPipes: true,
      startup(host) {
        process.nextTick(() => {
          observed = host.listenerCount('error') > 0;
          if (observed) host.emit('error', new Error('private command'));
        });
      },
      signal: () => false,
    });
    await assert.rejects(fixture.done, { message: retained });
    await settle();
    assert.ok(observed, 'startup error had no listener on the next tick');
    fixture.finish(['SIGTERM', 'unref', 'loopback', 'connections']);
  });

  test(`${ref} still shuts down after an operation fails and TERM is ignored`, async t => {
    const fixture = revisionFixture(t, tag, {
      change() { throw new Error('private output'); },
      signal(host, name) {
        if (name === 'SIGKILL') queueMicrotask(() => { host.signalCode = name; host.emit('exit'); host.emit('close'); });
        return true;
      },
    });
    const rejected = assert.rejects(fixture.done, { message: 'Revision operation failed' });
    await settle();
    await fixture.deadline();
    await rejected;
    fixture.finish([...beforeChange, 'SIGTERM', 'SIGKILL', ...cleanup]);
  });

  test(`${ref} waits for delayed pipe closure without signalling an exited child`, async t => {
    const fixture = revisionFixture(t, tag, { signal: () => true });
    await settle();
    fixture.host.exitCode = 0;
    await fixture.deadline();
    assert.deepEqual(fixture.actions, [...operations, 'SIGTERM']);
    fixture.host.emit('close');
    await fixture.done;
    fixture.finish([...operations, 'SIGTERM', ...cleanup]);
  });

  test(`${ref} retains the private home after exit without close, even on an earlier failure`, async t => {
    const fixture = revisionFixture(t, tag, { change(host) {
      host.exitCode = 1;
      host.emit('exit');
      throw new Error('/private/path: secret output');
    } });
    const rejected = assert.rejects(fixture.done, { message: retained });
    await settle();
    await fixture.deadline();
    await rejected;
    fixture.host.emit('close');
    fixture.finish([...beforeChange, ...release]);
  });

  test(`${ref} retains the home and closes loopback when neither signal works`, async t => {
    const fixture = revisionFixture(t, tag, { signal: () => true });
    const rejected = assert.rejects(fixture.done, { message: retained });
    await settle();
    await fixture.deadline();
    await fixture.deadline();
    await rejected;
    fixture.finish([...operations, 'SIGTERM', 'SIGKILL', ...release]);
  });

  test(`${ref} retains the private home on a failed signal`, async t => {
    const fixture = revisionFixture(t, tag, { signal() {
      if (tag) return false;
      throw new Error('private password');
    } });
    await assert.rejects(fixture.done, { message: retained });
    fixture.finish([...operations, 'SIGTERM', ...release]);
  });
}

const knowledgeReference = 'references/code-style.md';

function knowledgeFixture(t, { version = '1.0.0', revision = 'First' } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'installed-knowledge-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, 'skills/knowledge');
  mkdirSync(path.join(base, 'references'), { recursive: true });
  const body = `# Project knowledge\n\n${revision} revision. Read ${knowledgeReference} before you edit.`;
  writeFileSync(path.join(base, 'SKILL.md'), `---\nname: knowledge\ndescription: probe\n---\n\n${body}\n`);
  const reference = `${revision} reference line\nSecond reference line\n`;
  writeFileSync(path.join(base, knowledgeReference), reference);
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'aidrian', version }));
  const numbered = reference.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
  return { dir, base, body, reference,
    skillResult: `<skill_content name="knowledge">\n# Skill: knowledge\n\n${body}\n\nBase directory for this skill: ${base}\n`,
    referenceResult: `Read file code-style.md, lines 1-2\n${numbered}` };
}

test('the revision expectation pins the source commit, the installed version and both knowledge bodies', t => {
  const first = knowledgeFixture(t);
  const second = knowledgeFixture(t, { version: '1.0.1', revision: 'Second' });
  const before = expectation(first.dir, 'commit-one');
  const after = expectation(second.dir, 'commit-two');
  assert.equal(packageVersion(first.dir), '1.0.0');
  assert.deepEqual([before.commit, before.version, before.skill, before.reference],
    ['commit-one', '1.0.0', readFileSync(path.join(first.base, 'SKILL.md'), 'utf8'), first.reference]);
  verifyUpgrade(before, after);
  for (const field of ['commit', 'version', 'skill', 'reference']) {
    assert.throws(() => verifyUpgrade(before, { ...after, [field]: before[field] }), /unchanged/u);
  }
  writeFileSync(path.join(first.dir, 'package.json'), JSON.stringify({ name: 'aidrian' }));
  assert.throws(() => packageVersion(first.dir), /package version/u);
});

test('installed knowledge delivery binds the skill body, its base and the reference to the captured revision', t => {
  const { dir, base, body, skillResult, referenceResult } = knowledgeFixture(t);
  const expected = expectation(dir, 'commit-one');
  const results = [skillResult, referenceResult];
  // The read path comes from the verified root and the fixed relative path, never from the returned body.
  assert.deepEqual(knowledgeCall(dir, [], expected), ['skill', { id: 'knowledge' }]);
  assert.deepEqual(knowledgeCall(dir, [skillResult], expected), ['read', { path: path.join(base, knowledgeReference) }]);
  assert.equal(knowledgeCall(dir, results, expected), undefined);
  verifyKnowledge(dir, results, expected, true);
  assert.throws(() => verifyKnowledge(dir, [skillResult], expected, true), /incomplete knowledge pair/u);
  assert.throws(() => verifyKnowledge(dir, [...results, 'extra'], expected, true), /unexpected knowledge reply/u);
  // Each distinguishable condition keeps its own fixed verdict, so one authorized run names the failure.
  assert.throws(() => verifyKnowledge(dir, [skillResult.replace(base, '/other/knowledge')], expected), /knowledge base/u);
  assert.throws(() => verifyKnowledge(dir, [skillResult.replace(body, body.split('\n')[0])], expected), /knowledge body/u);
  assert.throws(() => verifyKnowledge(dir, [skillResult, referenceResult.replace('1: ', '9: ')], expected),
    /reference numbering/u);
  assert.throws(() => verifyKnowledge(dir, [skillResult, referenceResult.split('\n').slice(0, -1).join('\n')], expected),
    /reference line count/u);
  // A stale installation fails even when the host returns a well-formed pair for the bytes it still holds.
  const stale = [[path.join(dir, 'package.json'), JSON.stringify({ name: 'aidrian', version: '1.0.1' }), /package version differs/u],
    [path.join(base, 'SKILL.md'), `${expected.skill}Later line\n`, /knowledge skill differs/u],
    [path.join(base, knowledgeReference), `${expected.reference}Later line\n`, /knowledge reference differs/u]];
  for (const [name, text, message] of stale) {
    const original = readFileSync(name, 'utf8');
    writeFileSync(name, text);
    assert.throws(() => verifyKnowledge(dir, results, expected, true), message);
    assert.throws(() => verifyKnowledge(dir, [skillResult], expected), message);
    writeFileSync(name, original);
  }
  verifyKnowledge(dir, results, expected, true);
  writeFileSync(path.join(base, 'SKILL.md'), '---\nname: knowledge\n---\n\n# Project knowledge\n');
  assert.throws(() => verifyKnowledge(dir, results, expectation(dir, 'commit-one'), true), /names no reference/u);
});

test('revision phases keep distinct prompts, expectations and resumed call IDs per ref', t => {
  const { dir, base, skillResult } = knowledgeFixture(t);
  for (const tag of [true, false]) {
    const list = revisionPhases(tag);
    assert.deepEqual(list.map(phase => phase.name), tag ? ['pinned', 'updated'] : ['pinned', 'updated', 'resumed']);
    assert.deepEqual(list.map(phase => phase.expect), tag ? ['first', 'first'] : ['first', 'second', 'second']);
    assert.equal(new Set(list.map(phase => phase.prompt)).size, list.length);
    for (const phase of list) assert.equal(phase.ids.length, phase.tools.length);
  }
  const [pinned, updated, resumed] = revisionPhases(false);
  // The resumed turn shares its session with the pinned turn, so no old call ID can match a new result.
  assert.deepEqual(pinned.ids.filter(id => resumed.ids.includes(id)), []);
  assert.deepEqual(pinned.ids, updated.ids.map(id => id.replace('updated', 'pinned')));
  assert.deepEqual(resumed.tools, ['skill', 'read']);
  const expected = expectation(dir, 'commit-one');
  assert.deepEqual(pinned.call(dir, [], expected), ['skill', { id: 'session-handoff' }]);
  assert.deepEqual(pinned.call(dir, Array(5).fill('x'), expected), ['skill', { id: 'knowledge' }]);
  assert.deepEqual(resumed.call(dir, [], expected), ['skill', { id: 'knowledge' }]);
  assert.deepEqual(resumed.call(dir, [skillResult], expected), ['read', { path: path.join(base, knowledgeReference) }]);
});

test('a resumed revision phase counts only the tool results of its own turn', () => {
  const ids = ['call_resumed_skill', 'call_resumed_reference'];
  const tool = (id, content) => ({ role: 'tool', tool_call_id: id, content });
  const earlier = 'Run the pinned probe';
  const prompt = 'Resume the installed probe';
  const history = [{ role: 'user', content: earlier }, tool('call_pinned_skill', 'first skill'),
    tool('call_pinned_reference', 'first reference'), { role: 'assistant', content: 'done' }];
  const turn = [...history, { role: 'user', content: [{ type: 'text', text: prompt }] }];
  assert.deepEqual(phaseResults(turn, prompt, ids, earlier), []);
  const full = [...turn, tool(ids[0], 'second skill'), tool(ids[1], 'second reference')];
  assert.deepEqual(phaseResults(full, prompt, ids, earlier), ['second skill', 'second reference']);
  assert.deepEqual(phaseResults([...turn, tool(ids[0], 'second skill')], prompt, ids, earlier), ['second skill']);
  for (const rows of [[tool('call_pinned_skill', 'first skill')], [tool(ids[1], 'second reference')],
    [tool(ids[0], 'a'), tool(ids[0], 'b')], [tool(ids[1], 'b'), tool(ids[0], 'a')],
    [tool(ids[0], 'a'), tool(ids[1], 'b'), tool(ids[1], 'c')]]) {
    assert.throws(() => phaseResults([...turn, ...rows], prompt, ids, earlier), /phase result/u);
  }
  assert.throws(() => phaseResults(full, 'Run the updated probe', ids, earlier), /phase prompt/u);
  assert.throws(() => phaseResults(full.slice(1), prompt, ids, earlier), /resumed history/u);
  assert.throws(() => phaseResults([tool(ids[0], 'a')], prompt, ids), /phase prompt/u);
});

test('a resumed turn records a repeated session start and rejects another package', () => {
  const installed = '/cache/opencode/npm/git-source-abc123/123/node_modules/aidrian';
  const paths = [path.join(installed, 'scripts/hook-session-start.mjs')];
  const run = (script, status = 0) => ({ step: 'run', script, status });
  const helper = [path.join(installed, 'scripts/names-reminder.mjs')];
  const setup = { step: 'setup', status: 5 };
  // Only a registration or a run of the start hook shows the installation initialised again.
  assert.equal(verifyResumed([setup], [], installed), 'setup');
  assert.equal(verifyResumed([setup, run('hook-session-start.mjs')], paths, installed), 'setup');
  // The guard receipt a real setup writes beside that row says `unregistered` for a default install, which is also the
  // name of the step for a hook OpenCode refused. A setup that published nothing is not a lost registration.
  assert.equal(verifyResumed([...defaultSetup, run('hook-session-start.mjs')], paths, installed), 'setup');
  assert.equal(verifyResumed([run('hook-session-start.mjs')], paths, installed), 'run');
  // OpenCode 2.6.7 runs the names reminder in a resumed turn. It is not a repeated start.
  assert.equal(verifyResumed([run('hook-session-start.mjs'), run('names-reminder.mjs')], [...paths, ...helper], installed), 'run');
  // Everything else is inconclusive: the bridge also leaves no start behind when it could not run one.
  // An absent trace, unavailable routes and a failed registration are never evidence of a kept upgrade.
  assert.equal(verifyResumed([], [], installed), 'none');
  assert.equal(verifyResumed([run('names-reminder.mjs'), run('hook-stop.mjs')], helper, installed), 'none');
  assert.equal(verifyResumed([{ step: 'off', status: 'node' }], [], installed), 'off');
  assert.equal(verifyResumed([{ step: 'unregistered', status: 'context' }], [], installed), 'unregistered');
  assert.equal(verifyResumed([{ step: 'unregistered', script: 'hook-session-start.mjs', status: 'context' }, setup], [], installed), 'unregistered');
  assert.equal(verifyResumed([{ step: 'setup', status: 0 }], [], installed), 'failed');
  assert.equal(verifyResumed([{ step: 'skip', script: 'hook-session-start.mjs', status: 'cwd' }], [], installed), 'skip');
  assert.equal(verifyResumed([{ step: 'skip', script: 'hook-subagent-start.mjs', status: 'cwd' }], [], installed), 'none');
  // Every outcome names itself, no two share a sentence, and none reads silence as a kept upgrade.
  assert.equal(new Set(Object.values(restartNotes)).size, 7);
  for (const [outcome, note] of Object.entries(restartNotes)) {
    assert.doesNotMatch(note, /already held|kept the upgrade\./u, outcome);
    if (['setup', 'run'].includes(outcome)) assert.match(note, /initialis/u, outcome);
    else assert.match(note, /inconclusive/u, outcome);
  }
  assert.match(restartNotes.skip, /only that initialisation was attempted/u);
  for (const rows of [[run('hook-session-start.mjs', 1)], [run('names-reminder.mjs', 2)], [run('hook-prompt.mjs')]]) {
    assert.throws(() => verifyResumed(rows, paths, installed), /unexpected resumed hook run/u);
  }
  const other = '/cache/opencode/npm/git-source-def456/456/node_modules/aidrian';
  const stale = path.join(other, 'scripts/hook-session-start.mjs');
  assert.throws(() => verifyResumed([run('hook-session-start.mjs')], [stale], installed), /another package/u);
  assert.throws(() => verifyResumed([], [stale], installed), /another package/u);
  assert.throws(() => verifyResumed([run('hook-session-start.mjs')], [...paths, stale], installed), /another package/u);
});

test('revision tool calls must all come from one live root in the unchanged project directory', () => {
  const project = '/synthetic/project';
  const row = { sessionID: 'ses_first', id: 'ses_first', parentID: null, directory: null,
    location: project, version: '2.6.7', pid: 4242 };
  const rows = [{ ...row, tool: 'skill' }, { ...row, tool: 'read' }];
  const options = { project, version: '2.6.7', pid: 4242, tools: ['skill', 'read'] };
  assert.equal(verifyRoots(rows, options), 'ses_first');
  assert.equal(verifyRoots(rows, { ...options, root: 'ses_first', same: true }), 'ses_first');
  assert.equal(verifyRoots(rows, { ...options, root: 'ses_other' }), 'ses_first');
  assert.throws(() => verifyRoots(rows, { ...options, root: 'ses_other', same: true }), /resume reached another root/u);
  assert.throws(() => verifyRoots(rows, { ...options, root: 'ses_first' }), /expected a new root/u);
  for (const observed of [[], [rows[0]], [rows[1], rows[0]], [...rows, { ...row, tool: 'shell' }]]) {
    assert.throws(() => verifyRoots(observed, options), /observed tools/u);
  }
  // 2.6.7 reports no per-session directory, so null passes and any other value must still name the project.
  assert.equal(verifyRoots(rows.map(entry => ({ ...entry, directory: project })), options), 'ses_first');
  for (const [change, message] of [[{ parentID: 'ses_parent' }, /root session/u], [{ id: 'ses_child' }, /root session/u],
    [{ location: '/other' }, /plugin project directory/u], [{ location: null }, /plugin project directory/u],
    [{ directory: '/other' }, /unexpected session directory/u],
    [{ version: '2.6.6' }, /OpenCode version/u], [{ pid: 1 }, /server process/u]]) {
    assert.throws(() => verifyRoots([{ ...rows[0], ...change }, rows[1]], options), message);
  }
  assert.throws(() => verifyRoots([rows[0], { ...rows[1], sessionID: 'ses_second', id: 'ses_second' }], options), /spanned sessions/u);
  const named = { ...row, sessionID: 'root', id: 'root' };
  assert.throws(() => verifyRoots([{ ...named, tool: 'skill' }, { ...named, tool: 'read' }], options), /session id/u);
});

test('installed reset needs two clean corrections around a silent repeat and completed summary in one root', () => {
  const reason = sampleReminder({ tokens: 10000, boundary: null }, { mode: 'auto', maxTokens: 10000 }, null).reason;
  const primary = content => ({ kind: 'primary', messages: [{ role: 'user', content }] });
  const summary = { kind: 'compaction' };
  const requests = [primary('start'), primary(reason), primary('repeat'), summary, summary,
    primary('Loopback probe marker'), primary([{ type: 'text', text: reason }])];
  requests[2].messages.unshift(...requests[1].messages);
  const sessionID = 'ses_root';
  const idle = Array.from({ length: 6 }, (_, i) => ({
    sessionID, version: '2.6.6', id: `m${i}`, boundary: i < 3 ? null : 'm3',
    type: 'assistant', finish: 'stop',
    tokens: i < 3 ? { input: 9988, cache: { read: 12, write: 0 } } : { input: 9994, cache: { read: 6, write: 0 } },
  }));
  Object.assign(idle[3], { type: 'compaction', status: 'completed' });
  const run = (script, status = 0) => ({ step: 'run', script, status });
  // Each prompt runs the prompt helper after its start: the first with no reply, the last after a compaction.
  const start = [...defaultSetup, run('hook-session-start.mjs'), run('names-reminder.mjs')];
  const clean = run('hook-stop.mjs');
  const correction = [run('hook-stop.mjs', 2), { step: 'send-back', status: 'stop' }, clean];
  const trace = [...start, ...correction, ...start, clean, clean, ...start, ...correction];
  const verdict = 'first\nretry\nfirst\nfirst\nfirst\nretry\n';
  const proof = { sessionID, idle, requests, trace, verdict };
  verifyReset(proof);
  const reject = change => assert.throws(() => verifyReset({ ...proof, ...change }));
  for (const i of [0, 1, 2, 4, 5]) {
    const tokens = { input: 10000, cache: { read: 0, write: 0 } };
    reject({ idle: idle.with(i, { ...idle[i], tokens }) });
  }
  for (const [i, change] of [[0, { tokens: {} }], [2, { sessionID: 'ses_other' }], [3, { status: 'failed' }],
    [3, { id: '' }], [4, { boundary: null }], [5, { id: 'm4' }]]) reject({ idle: idle.with(i, { ...idle[i], ...change }) });
  for (const i of [1, 6]) {
    reject({ requests: requests.with(i, primary('missing')) });
    reject({ requests: requests.with(i, primary(reason.repeat(2))) });
  }
  reject({ requests: requests.with(2, primary(reason)) });
  reject({ requests: requests.filter(row => row !== summary) });
  reject({ requests: requests.with(5, primary('missing')) });
  // A send-back, the second prompt's start and helper, and the third prompt's start and helper.
  for (const i of [5, 9, 10, 15, 16]) reject({ trace: trace.with(i, run('hook-stop.mjs', 2)) });
  // The trace as it read before the helper ran on every root prompt: no helper on the first or the third prompt.
  const before = trace.toSpliced(16, 1).toSpliced(3, 1);
  reject({ trace: before });
  reject({ verdict: verdict.replace('retry', 'first') });
  reject({ verdict: verdict.slice(0, -6) });
});

test('handoff reads require both installed reference paths and complete skill and reference bodies', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'installed-skills-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = skills.map(name => path.join(dir, name));
  const results = files.map((file, i) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const body = `# Source ${i}\n\nLast line ${i}`;
    writeFileSync(file, `---\nname: probe\n---\n${body}`);
    return body;
  });
  results[0] += `\n${files[1]}\n${files[2]}`;
  results.push('installed-probe-ok');
  const calls = results.map((_, i) => handoffCall(dir, results.slice(0, i)));
  assert.deepEqual(calls, [['skill', { id: 'session-handoff' }], ['read', { path: files[1] }],
    ['read', { path: files[2] }], ['skill', { id: 'session-continue' }], ['shell', { command }]]);
  assert.match(command, /aidrian handoff route --route clear/u);
  assert.match(command, /route: none\nfallback: .*OpenCode/u);
  verifyDelivery(dir, results);
  for (const file of files.slice(1, 3)) {
    assert.throws(() => handoffCall(dir, [results[0].replace(file, '/other')]), /missing installed reference paths/u);
  }
  for (const i of files.keys()) {
    const partial = results.with(i, results[i].replace(`Last line ${i}`, ''));
    assert.throws(() => verifyDelivery(dir, partial), /missing content/u);
  }
  assert.throws(() => verifyDelivery(dir, results.slice(0, 4)), /incomplete/u);
});

const cwd = '/synthetic';
const result = { output: { output: 'installed-probe-ok', exitCode: 0 }, metadata: { status: 'completed' },
  content: [{ type: 'text', text: 'installed-probe-ok' }] };
const post = { hook_event_name: 'PostToolUse', tool_name: 'shell', tool_use_id: 'call_probe', cwd,
  opencode: { version: '2.6.4' }, session_id: 'ses_synthetic', tool_input: { command }, tool_response: result };

test('the installed post-hook verdict binds the root shell call to both representations of its result', () => {
  const check = changes => postVerdict(Buffer.from(JSON.stringify({ ...post, ...changes })), cwd);
  assert.equal(check({}), 'verified');
  for (const change of [{ hook_event_name: 'PreToolUse' }, { tool_name: 'other' }, { tool_use_id: 'other' },
    { agent_id: 'ses_child' }, { session_id: null }, { cwd: '/other' }]) assert.equal(check(change), 'envelope');
  assert.equal(check({ tool_input: { command: 'other' } }), 'input');
  assert.equal(check({ opencode: {} }), 'input');
  const updated = JSON.stringify({ ...post, opencode: { version: '2.6.6' } });
  assert.equal(postVerdict(updated, cwd), 'input');
  assert.equal(postVerdict(updated, cwd, undefined, false, '2.6.6'), 'verified');
  for (const [field, change] of [['output', { output: {} }], ['exit', { output: { ...result.output, exitCode: 1 } }],
    ['status', { metadata: { status: 'failed' } }], ['content', { content: [] }],
    ['content', { content: [{ type: 'text', text: 'other' }] }]]) {
    assert.equal(check({ tool_response: { ...result, ...change } }), field);
  }
});

test('candidate launcher binds both pre-hook calls and the allowed post-hook to their inputs', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` }, t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'candidate-launcher-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = installLauncher(dir, true);
  const project = path.join(dir, 'project');
  const pre = { ...post, cwd: project, hook_event_name: 'PreToolUse', tool_response: undefined };
  const tracked = { ...pre, tool_use_id: 'call_0', tool_input: { command: 'printf changed > tracked.txt' } };
  const control = { ...pre, tool_use_id: 'call_1', tool_input: { command: 'printf changed > control.txt && printf control-ok' } };
  const completed = { ...control, hook_event_name: 'PostToolUse', tool_response: {
    output: { output: 'control-ok', exitCode: 0 }, metadata: { status: 'completed' }, content: [{ type: 'text', text: 'control-ok' }],
  } };
  for (const payload of [tracked, control, completed]) {
    const name = payload === completed ? 'hook-bash-post.mjs' : 'hook-bash.mjs';
    const script = path.join(dir, name);
    writeFileSync(script, `import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync(0));`);
    const input = JSON.stringify(payload);
    assert.equal(execFileSync(launcher, [script], { input, encoding: 'utf8', timeout: 10000,
      env: { HOME: dir, PATH: path.dirname(process.execPath) } }), input);
    const check = changes => postVerdict(JSON.stringify({ ...payload, ...changes }), project, name, true);
    assert.equal(check({ tool_use_id: 'call_2' }), 'envelope');
    assert.equal(check({ tool_input: payload === tracked ? control.tool_input : tracked.tool_input }), 'input');
    if (payload === completed) {
      assert.equal(check({ tool_use_id: 'call_0' }), 'envelope');
      assert.equal(check({ tool_response: result }), 'output');
    }
  }
  assert.equal(readFileSync(path.join(dir, 'verdict'), 'utf8'), 'pre0\npre1\nverified\n');
});

test('the in-process observer preserves stdin and checks the independently known project directory', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'post-launcher-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'hook-bash-post.mjs');
  writeFileSync(script, '');
  const valid = `  ${JSON.stringify({ ...post, cwd: path.join(dir, 'project') }, null, 2)}\r\n`;
  for (const bytes of [valid, JSON.stringify({ ...post, cwd: process.cwd() }), Buffer.from([0xff, 0, 10])]) {
    const files = { readFileSync: () => bytes };
    observeHook(dir, script, files);
    assert.equal(files.readFileSync(0, 'utf8'), bytes);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['hook-bash-post.mjs', 'paths', 'verdict']);
  assert.equal(readFileSync(path.join(dir, 'paths'), 'utf8'), `${JSON.stringify(script)}\n`.repeat(3));
  assert.equal(readFileSync(path.join(dir, 'verdict'), 'utf8'), 'verified\nenvelope\ninvalid\n');
});

test('the launcher PID is the running hook that the bridge kills on timeout', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` }, async t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'hook-lifetime-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'hook-bash-post.mjs');
  const input = `  ${JSON.stringify({ ...post, cwd: path.join(dir, 'project') })}\r\n`;
  writeFileSync(script, `import { readFileSync } from 'node:fs';
    if (readFileSync(0, 'utf8') !== ${JSON.stringify(input)}) process.exit(1);
    console.log(process.pid); setInterval(() => {}, 1000);`);
  const child = spawn(installLauncher(dir), [script], {
    env: { HOME: dir, PATH: path.dirname(process.execPath) }, timeout: 10000, killSignal: 'SIGKILL',
  });
  const closed = once(child, 'close');
  child.stdin.end(input);
  child.stdout.once('data', () => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  assert.deepEqual(await closed, [null, 'SIGKILL']);
  assert.equal(Number(output), child.pid);
  assert.equal(readFileSync(path.join(dir, 'verdict'), 'utf8'), 'verified\n');
});

function packagePair(t, scripts, extra = []) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'installed-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source/plugins/aidrian');
  const installed = path.join(dir, 'cache/opencode/npm/git-source-abc123/123/node_modules/aidrian');
  const files = scripts.map(name => `scripts/${name}`);
  for (const root of [source, installed]) {
    for (const name of ['package.json', 'opencode/server.mjs', 'opencode/embedded.mjs', 'opencode/install.mjs', 'opencode/bridge.mjs', 'opencode/routes.generated.json', ...files, ...skills, ...extra]) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), name);
    }
  }
  const paths = files.map(name => path.join(installed, name));
  return { dir, source, installed, paths, files };
}

test('installed names reminder appears once on the resumed prompt only after a pronoun', t => {
  const start = 'hook-session-start.mjs';
  const stop = 'hook-stop.mjs';
  const helper = 'names-reminder.mjs';
  // Every prompt runs the helper after its start, the first with no reply before it.
  const scripts = [start, helper, stop, start, helper, stop, start, helper, stop];
  const { dir, paths, installed } = packagePair(t, scripts,
    ['opencode/session-hooks.mjs', 'lib/names-reminder.mjs', 'lib/names.mjs']);
  const trace = scripts.map(script => ({ step: 'run', script, status: 0 }));
  const user = content => ({ role: 'user', content });
  const first = [user('Start the probe')];
  const second = [...first, { role: 'assistant', content: 'First step complete.' }, user('Continue the probe')];
  const history = [...second, { role: 'assistant', content: 'I finished the second step.' }];
  const text = `Finish the probe\n\nAttached file: aidrian\nDescription: aidrian hook context\n\n${reminder}`;
  const last = [...history, user(text)];
  const turns = [first, second, last];
  const check = (requests = turns, steps = trace, entries = paths, ends = [3, 6, steps.length]) => verifyPrompt(dir, entries, steps, requests, ends);
  check();
  // The same runs redistributed across the three invocations: two in the first, none in the last.
  assert.throws(() => check(turns, trace, paths, [6, 9, 9]), /unexpected prompt hook sequence/u);
  for (const bad of ['Finish the probe', text.slice(1), text + reminder, text.replace('ProbeHuman', 'Human'),
    text.replace('ProbeAssistant', 'Assistant')]) {
    assert.throws(() => check([first, second, [...history, user(bad)]]));
  }
  assert.throws(() => check([first, [...second, user(reminder)], last]));
  assert.throws(() => check([first, second, [{ role: 'system', content: reminder }, ...last]]));
  assert.throws(() => check([first, second, [user(text)]]));
  assert.throws(() => check(turns, [...trace, { step: 'run', script: 'hook-prompt.mjs', status: 0 }]));
  assert.throws(() => check(turns, trace, [...paths, 'hook-prompt.mjs']));
  // The sequence as it was before the helper ran on a prompt with no reply before it: none on the first prompt.
  assert.throws(() => check(turns, trace.toSpliced(1, 1), paths.toSpliced(1, 1)), /unexpected prompt hook sequence/u);
  writeFileSync(path.join(installed, 'scripts', helper), 'changed');
  assert.throws(() => check(), /differs from Git/u);
});

test('installed summary context reaches each summary attempt once and neither primary request', t => {
  // Both prompts: the first, and the resumed one after the compaction.
  const scripts = ['hook-session-start.mjs', 'names-reminder.mjs', 'hook-stop.mjs', 'hook-session-start.mjs', 'names-reminder.mjs', 'hook-stop.mjs'];
  const extra = ['opencode/session-hooks.mjs', 'lib/summary-context.mjs'];
  const { dir, paths, installed } = packagePair(t, scripts, extra);
  const trace = scripts.map(script => ({ step: 'run', script, status: 0 }));
  const checklist = summaryContext();
  const request = (kind, content, role = 'system') => ({ kind, messages: [{ role, content }] });
  const first = request('primary', 'start');
  const resumed = request('primary', 'Loopback probe marker');
  const compact = request('compaction', checklist);
  const turns = [first, compact, request('compaction', [{ text: checklist }]), resumed];
  // The resumed invocation's trace starts at 3.
  const check = (requests = turns, steps = trace, entries = paths, boundary = 3) => verifySummary(dir, entries, steps, requests, boundary);
  check();
  // Both pairs before the resumed invocation, and no helper during it.
  assert.throws(() => check(turns, trace, paths, trace.length), /unexpected summary hook/u);
  check([first, compact, resumed]);
  for (const bad of [checklist.slice(1), checklist.repeat(2), [{ text: checklist }, { text: checklist }]]) {
    assert.throws(() => check(turns.with(2, request('compaction', bad))));
  }
  assert.throws(() => check(turns.with(1, request('compaction', checklist, 'user'))));
  for (const i of [0, 3]) assert.throws(() => check(turns.with(i, request('primary', `Loopback probe marker ${checklist}`))));
  assert.throws(() => check([first, resumed]));
  assert.throws(() => check([first, compact, first]));
  assert.throws(() => check(turns, [...trace, { step: 'run', script: 'hook-compact.mjs', status: 0 }]));
  assert.throws(() => check(turns, trace, [...paths, 'hook-compact.mjs']));
  for (const at of [1, 4]) assert.throws(() => check(turns, trace.toSpliced(at, 1), paths.toSpliced(at, 1)), /unexpected summary hook/u, 'a prompt ran no helper');
  assert.throws(() => check(turns, trace.toSpliced(3, 0, trace[1]), paths.toSpliced(3, 0, paths[1])), /unexpected summary hook/u, 'an extra helper run');
  writeFileSync(path.join(installed, extra[1]), 'changed');
  assert.throws(() => check(), /differs from Git/u);
});

// Both registries, each named by its fixtures, so a route that changes hands fails here rather than moving unread: the
// default's two, which share one idle callback, and the six the option adds on `execute.before`. Naming only the
// option's extras would let a default route go missing without a word, which is the half that decides whether a
// dispatch's handoff is written at all.
test('both registries hold the routes they are read for, and every guard of either needs live evidence', () => {
  const load = name => readFileSync(new URL(`../plugins/aidrian/opencode/${name}`, import.meta.url), 'utf8');
  const routes = JSON.parse(load('routes.generated.json'));
  assert.deepEqual(SESSION_GUARDS.slice(0, GUARDS.length), GUARDS);
  assert.deepEqual(GUARDS.map(g => [g.event, g.fixture]), [['Stop', 'stop'], ['SubagentStop', 'subagent-stop']]);
  assert.deepEqual(SESSION_GUARDS.slice(GUARDS.length).map(g => g.fixture),
    ['agent-gates', 'bash', 'write', 'github', 'tracker', 'ask']);
  assert.deepEqual([...new Set(SESSION_GUARDS.slice(GUARDS.length).map(g => g.event))], ['PreToolUse']);
  checkGuards(routes);
  for (const guard of SESSION_GUARDS) {
    assert.throws(() => checkGuards(routes.filter(r => r.script !== guard.script)));
    assert.throws(() => checkGuards(routes, [...SESSION_GUARDS, guard]));
  }
});

test('the installed handoff probe requires a reminder after the completed checkpoint', () => {
  const checkpoint = { role: 'assistant', content: 'Checkpoint ready.' };
  const content = sampleReminder({ tokens: 10000, boundary: null }, { mode: 'auto', maxTokens: 10000 }, null).reason;
  const reminder = { role: 'user', content };
  assert.ok(handoffReminder([checkpoint, reminder]));
  for (const partial of ['Otherwise run the session-handoff skill now to write the brief.',
    content.replace('10k tokens', '9k tokens'), content.replace('20k tokens', '30k tokens'), content.slice(0, -1)]) {
    assert.equal(handoffReminder([checkpoint, { role: 'user', content: partial }]), false);
  }
  for (const messages of [[reminder], [reminder, checkpoint], [checkpoint, { ...reminder, role: 'system' }],
    [checkpoint, { ...reminder, content: 'done' }]]) assert.equal(handoffReminder(messages), false);
});

test('both Stop calls require the recorded host version', () => {
  const verdict = (version, active, expected) => stopVerdict(Buffer.from(JSON.stringify({
    hook_event_name: 'Stop', opencode: { version }, stop_hook_active: active,
  })), expected);
  assert.equal(verdict('2.6.4', false), 'first');
  assert.equal(verdict('2.6.4', true), 'retry');
  for (const active of [false, true]) {
    assert.equal(verdict('2.6.5', active), 'invalid');
    assert.equal(verdict('2.6.4', active, '2.6.6'), 'invalid');
    assert.equal(verdict('2.6.6', active, '2.6.6'), active ? 'retry' : 'first');
    assert.equal(verdict(undefined, active), 'invalid');
  }
});

test('installed modes require the exact root ceiling sample and an unmeasured retry', () => {
  const sample = { tokens: 10000, boundary: null };
  const check = changes => stopVerdict(JSON.stringify({ hook_event_name: 'Stop', opencode: { version: '2.6.6' },
    stop_hook_active: false, context_sample: sample, ...changes }), '2.6.6', true);
  assert.equal(check({}), 'first');
  assert.equal(check({ stop_hook_active: true, context_sample: undefined }), 'retry');
  for (const context_sample of [undefined, { ...sample, tokens: 9999 }, { ...sample, tokens: 10001 }, { ...sample, boundary: 'old' }]) {
    assert.equal(check({ context_sample }), 'invalid');
  }
  for (const change of [{ usage_lines: [] }, { agent_id: 'child' }, { stop_hook_active: true }]) assert.equal(check(change), 'invalid');
});

for (const mode of ['auto', 'ask', 'off']) test(`installed ${mode} requires exact delivery, Stop results and Git bytes`, t => {
  const reason = mode => sampleReminder({ tokens: 10000, boundary: null }, { mode, maxTokens: 10000 }, null).reason;
  const first = [{ role: 'user', content: 'Run the probe' }];
  const retry = content => [...first, { role: 'assistant', content: 'Checkpoint ready.' }, { role: 'user', content }];
  const enabled = mode !== 'off';
  const turns = enabled ? [first, retry(reason(mode))] : [first];
  const stop = status => ({ step: 'run', script: 'hook-stop.mjs', status });
  const trace = [...defaultSetup, { step: 'run', script: 'hook-session-start.mjs', status: 0 },
    { step: 'run', script: 'names-reminder.mjs', status: 0 }];
  if (enabled) trace.push(stop(2), { step: 'send-back', status: 'stop' });
  trace.push(stop(0));
  const scripts = trace.filter(row => row.step === 'run').map(row => row.script);
  const { dir, paths, installed } = packagePair(t, scripts,
    ['lib/session-length.mjs', 'lib/hosts/opencode-transcript.mjs', 'opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs']);
  const check = (requests = turns, steps = trace) => verifyMode(dir, paths, steps, requests, mode);
  const verdict = path.join(dir, 'verdict');
  writeFileSync(verdict, 'first\ninvalid\n');
  assert.throws(() => check(), /ceiling sample/u);
  writeFileSync(verdict, enabled ? 'first\nretry\n' : 'first\n');
  check();
  assert.throws(() => check(turns, trace.with(-1, stop(2))));
  assert.throws(() => check(turns, trace.slice(0, -1)));
  assert.throws(() => check([...turns, retry(reason('auto'))]));
  assert.throws(() => check([[{ role: 'system', content: reason('ask') }, ...first], ...turns.slice(1)]));
  if (enabled) {
    assert.throws(() => check([first]));
    for (const content of [reason(mode === 'ask' ? 'auto' : 'ask'), reason(mode).slice(1), reason(mode).repeat(2),
      Array(2).fill({ type: 'text', text: reason(mode) })]) assert.throws(() => check([first, retry(content)]));
    assert.throws(() => check(turns, trace.with(defaultSetup.length + 2, stop(0))));
  }
  writeFileSync(path.join(installed, 'lib/session-length.mjs'), 'changed');
  assert.throws(() => check(), /differs from Git/u);
});

test('the installed Stop candidate requires one send-back followed by a clean idle', t => {
  const scripts = ['hook-session-start.mjs', 'names-reminder.mjs', 'hook-stop.mjs', 'hook-stop.mjs'];
  const { dir, paths, installed } = packagePair(t, scripts, ['opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs', 'lib/stop-announce.mjs']);
  const runs = scripts.map((script, i) => ({ step: 'run', script, status: i === 2 ? 2 : 0 }));
  runs.splice(3, 0, { step: 'send-back', status: 'stop' });
  const trace = [...defaultSetup, ...runs];
  // Each row after the setup by its place among the runs, so the fixture holds whatever rows the setup itself wrote.
  const at = i => defaultSetup.length + i;
  const check = (steps = trace, seen = [false, true]) => verifyStopCandidate(dir, paths, steps, seen);
  writeFileSync(path.join(dir, 'verdict'), 'first\ninvalid\n');
  assert.throws(() => check(), /unexpected Stop version/u);
  writeFileSync(path.join(dir, 'verdict'), 'first\nretry\n');
  check();
  for (const seen of [[false], [false, false], [false, true, true]]) assert.throws(() => check(trace, seen));
  assert.throws(() => check(trace.slice(0, -1)));
  assert.throws(() => check(trace.with(at(2), { ...trace[at(2)], status: 0 })));
  assert.throws(() => check(trace.with(at(3), { step: 'refuse', status: 'hook' })));
  assert.throws(() => check(trace.toSpliced(at(1), 1)), /unexpected Stop trace/u, 'the prompt ran no helper');
  // The route rows live in their own leaf, so an installed copy of it that differs from Git fails as routes.mjs does.
  writeFileSync(path.join(installed, 'lib/hosts/opencode-guard-rows.mjs'), 'changed');
  assert.throws(() => check(), /installed lib\/hosts\/opencode-guard-rows.mjs differs/u);
});

test('candidate requires both effects, model delivery and ordered installed hook runs', t => {
  const bash = 'hook-bash.mjs';
  const gate = 'hook-agent-gates.mjs';
  const write = 'hook-write.mjs';
  const scripts = ['hook-session-start.mjs', 'names-reminder.mjs', gate, bash, gate, bash, 'hook-bash-post.mjs',
    gate, write, gate, write, gate, write, 'hook-markdown-wrap.mjs', gate, gate, gate, gate, 'hook-stop.mjs'];
  const { dir, installed, paths } = packagePair(t, scripts, ['opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs', 'lib/rules/main-checkout.mjs', 'lib/agent-gates.mjs']);
  mkdirSync(path.join(dir, 'project'));
  const tracked = path.join(dir, 'project/tracked.txt');
  const control = path.join(dir, 'project/control.txt');
  writeFileSync(tracked, 'original');
  writeFileSync(control, 'changed');
  writeFileSync(path.join(dir, 'project/allowed.md'), 'allowed\n');
  const blocked = JSON.stringify({ error: { message: "Blocked: writes 'tracked.txt', a tracked file in the main checkout" } });
  const refusal = message => JSON.stringify({ error: { message } });
  const agent = 'agents.main.deny has "Edit"';
  const trackedReason = JSON.parse(blocked).error.message;
  const replies = [blocked, 'control-ok', refusal(`${agent}\n${trackedReason}`),
    blocked, 'Created file successfully: allowed.md', 'Read file tracked.txt, lines 1-1\n1: original',
    tracked, `Found 1 matches\n${tracked}:\n  Line 1: original`, skills[0]];
  const runs = scripts.map((script, i) => ({ step: 'run', script, status: [3, 7, 8, 10].includes(i) ? 2 : 0 }));
  for (const index of [11, 9, 4]) runs.splice(index, 0, { step: 'refuse', status: 'hook' });
  const trace = [...guardedSetup, ...runs];
  // Each row after the setup by its place among the runs, so the fixture holds whatever rows the setup itself wrote.
  const at = i => guardedSetup.length + i;
  const check = (results = replies, steps = trace, entries = paths) => verifyCandidate(dir, entries, steps, results);
  check();
  check(replies, trace.toSpliced(at(2), 2, trace[at(3)], trace[at(2)]), paths.toSpliced(7, 2, paths[8], paths[7]));
  for (const i of replies.keys()) assert.throws(() => check(replies.with(i, '{}')));
  assert.throws(() => check(replies, trace.toSpliced(-2, 1)));
  assert.throws(() => check(replies.with(6, `${tracked}.other`)), /glob result/u);
  for (const partial of [agent, trackedReason, `${trackedReason}\n${agent}`]) {
    assert.throws(() => check(replies.with(2, refusal(partial))), /combined refusal/u);
  }
  assert.throws(() => check(replies, trace.toSpliced(at(4), 1)));
  assert.throws(() => check(replies, trace.with(at(8), { ...trace[at(8)], status: 0 })));
  assert.throws(() => check(replies, trace.toSpliced(at(3), 1)));
  assert.throws(() => check(replies, trace, paths.with(2, '/other/hook-bash.mjs')));
  assert.throws(() => check(replies, trace.toSpliced(at(1), 1), paths.toSpliced(1, 1)), /unexpected candidate trace/u, 'the prompt ran no helper');
  writeFileSync(tracked, 'changed');
  assert.throws(() => check());
  writeFileSync(tracked, 'original');
  writeFileSync(control, '');
  assert.throws(() => check());
  writeFileSync(control, 'changed');
  writeFileSync(path.join(installed, 'opencode/routes.mjs'), 'changed');
  assert.throws(() => check(), /installed opencode\/routes.mjs differs/u);
});

test('ordinary install requires a visible subagent list without packaged agents', () => {
  const tools = description => [{ function: { name: 'subagent', description } }];
  verifyDefaultAgents(tools('Available subagents: general, explore'));
  assert.throws(() => verifyDefaultAgents([]), /missing default/u);
  assert.throws(() => verifyDefaultAgents(tools('general, aidrian-explorer')), /unexpected installed/u);
});

test('Git install requires successful production runs from one unmodified cached package', t => {
  const scripts = ['hook-session-start.mjs', 'names-reminder.mjs', 'hook-bash-post.mjs', 'hook-stop.mjs'];
  const fields = { mode: 'subagent', permissions: [] };
  const catalog = {
    'opencode/agents.generated.json': JSON.stringify({ 'aidrian-one': fields, 'aidrian-two': fields }),
    'opencode/agents.mjs': 'helper',
    'opencode/agent-export.mjs': 'exporter',
    'opencode/agents/aidrian-one.md': '---\nname: one\n---\nFirst prompt\n',
    'opencode/agents/aidrian-two.md': '---\nname: two\n---\nSecond prompt\n',
  };
  const { dir, source, installed, paths, files } = packagePair(t, scripts,
    [...Object.keys(catalog), 'bin/aidrian', ...knowledgeFiles]);
  for (const root of [source, installed]) {
    for (const [name, text] of Object.entries(catalog)) writeFileSync(path.join(root, name), text);
  }
  const trace = [...defaultSetup, ...scripts.map(script => ({ step: 'run', script, status: 0 }))];
  // A pinned root saw no setup of its own, so the comparison drops every row that setup wrote, whichever they are.
  const runs = trace.slice(defaultSetup.length);
  const at = i => defaultSetup.length + i;
  const check = (entries = paths, steps = trace, result = ['installed-probe-ok']) => verifyInstall(dir, entries, steps, result);
  check();
  const revision = (steps, pinned) => verifyRevision(dir, paths, steps, ['installed-probe-ok'], pinned);
  const resolved = path.join(dir, 'resolved');
  writeFileSync(resolved, path.join(installed, 'bin/aidrian'));
  writeFileSync(path.join(dir, 'revisions'), '');
  observeHook(dir, paths[0]);
  revision(trace);
  revision(runs, installed);
  assert.throws(() => revision(runs, source), /tag install moved/u);
  assert.throws(() => revision(trace, installed), /unexpected hook trace/u);
  assert.throws(() => revision(runs), /unexpected hook trace/u);
  writeFileSync(path.join(source, files[0]), 'second');
  assert.throws(() => revision(trace), /hook-session-start.mjs differs/u);
  writeFileSync(paths[0], 'second');
  // The cache now matches Git, but the observer saw the old bytes at launch.
  assert.throws(() => revision(trace), { message: 'session start bytes at launch differ from Git' });
  writeFileSync(path.join(dir, 'entry-digest'), '');
  observeHook(dir, paths[0]);
  revision(trace);
  writeFileSync(resolved, path.join(source, 'bin/aidrian'));
  assert.throws(() => revision(trace), /shell and hooks disagree/u);
  assert.throws(() => check(paths, trace, ['private output']), { message: 'unexpected shell result' });
  assert.throws(() => check(paths, trace.slice(0, at(1))), { message: 'unexpected hook trace' });
  assert.throws(() => check(paths, trace.with(at(2), { ...trace[at(2)], status: 1 })), { message: 'hook-bash-post.mjs failed' });
  assert.throws(() => check(paths.toSpliced(1, 1), trace.toSpliced(at(1), 1)), { message: 'unexpected hook trace' }, 'the prompt ran no helper');
  assert.throws(() => check(paths, [...trace, { step: 'run', script: 'hook-bash.mjs', status: 0 }]));
  assert.throws(() => check(files.map(name => path.join(source, name))));
  assert.throws(() => check(paths.with(2, path.join(source, files[2]))));
  for (const name of ['opencode/embedded.mjs', 'opencode/install.mjs', ...skills, ...knowledgeFiles, ...Object.keys(catalog)]) {
    const original = readFileSync(path.join(source, name));
    writeFileSync(path.join(installed, name), original.subarray(0, -1));
    assert.throws(() => check(), { message: `installed ${name} differs from Git` });
    writeFileSync(path.join(installed, name), original);
  }
  writeFileSync(paths[2], 'changed');
  assert.throws(() => check(), { message: 'installed scripts/hook-bash-post.mjs differs from Git' });
  rmSync(paths[2]);
  symlinkSync(path.join(source, files[2]), paths[2]);
  assert.throws(() => check());
});
