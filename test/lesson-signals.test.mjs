import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { binCommand } from '../plugins/aidrian/lib/bin-command.mjs';
import { DEFAULTS } from '../plugins/aidrian/lib/config.mjs';
import { inboxPath, lessons, pluginInboxPath } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { CHILD_SEND_BACKS } from '../plugins/aidrian/lib/child-send-backs.mjs';
import { BUDGET_CAUSES } from '../plugins/aidrian/lib/deadline.mjs';
import { SEND_BACK_CAUSES } from '../plugins/aidrian/lib/dispatch-log.mjs';
import {
  agentOwner, definedAgents, deliverySignal, denialSignal, forgetDenials, formerInbox, heldKey, heldLesson, idleChildrenSignal, keyCauses, noteDenial, recordSignal, REPEATED_DENIALS, roundLimitSignal, sendBackLesson,
} from '../plugins/aidrian/lib/lesson-signals.mjs';
import { projectAt, projectId, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { shellWord } from '../plugins/aidrian/lib/shell-lex.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { cliCall } from './cli-call.mjs';
import { hookCall } from './hook-call.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPTS = path.join(ROOT, 'plugins/aidrian/scripts');
const WAITS = path.join(ROOT, 'test/fixtures/waits.mjs');

// A copy of the example consumer in a git repository, with its own state and temporary folders. The variables are set
// for this process too, so library calls and hook processes share the state folder.
function project(t, config = { version: 1 }) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-signals-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'repo');
  spawnSync('git', ['init', '-q', '-b', 'main', dir]);
  for (const entry of ['docs', '.gitignore']) cpSync(path.join(ROOT, 'examples/consumer', entry), path.join(dir, entry), { recursive: true });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  const temp = path.join(base, 'tmp');
  mkdirSync(temp);
  const env = { ...process.env, XDG_STATE_HOME: path.join(base, 'state'), TMPDIR: temp };
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = env.XDG_STATE_HOME;
  t.after(() => (saved === undefined ? delete process.env.XDG_STATE_HOME : (process.env.XDG_STATE_HOME = saved)));
  const proj = projectAt(dir);
  // The project's own inbox, and the plugin's, where a signal for the plugin lands.
  const all = () => lessons(inboxPath(proj));
  const plugin = () => lessons(pluginInboxPath());
  const hook = (script, input, extra = {}) => spawnSync(process.execPath, [path.join(SCRIPTS, script)], { input: JSON.stringify({ cwd: dir, ...input }), encoding: 'utf8', env: { ...env, ...extra } });
  // The hooks' counts folder in that state root (lesson-signals.mjs hookCountsFolder), never the temporary folder.
  const counts = path.join(env.XDG_STATE_HOME, 'aidrian', 'hook-counts');
  // The same call in this process, as a hook a test needs no process for.
  const call = (script, input, extra = {}) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify({ cwd: dir, ...input }), cwd: dir, env: { ...env, ...extra } });
  return { base, dir, temp, counts, proj, all, plugin, hook, call };
}

// What `act()` gave each of `count` times, one call after the other.
async function inTurn(count, act) {
  const given = [];
  for (let i = 0; i < count; i += 1) given.push(await act());
  return given;
}

test('each signal names its key, tier, and target; a plugin agent is the plugin\'s to fix', () => {
  const plugin = deliverySignal({ agentType: 'aidrian:planning-agent', agentId: 'a1', session: 's1', missing: ['plans/x.md'] });
  assert.deepEqual(
    { ...plugin, title: undefined },
    {
      key: 'sent-back:missing_file:aidrian:planning-agent', old: 'delivery-check:aidrian:planning-agent', tier: 'P2', kind: 'bug', target: 'plugin', title: undefined,
      note: 'aidrian:planning-agent presented plans/x.md as written, and it did not exist.', evidence: ['dispatch log: agent a1'], session: 's1', agent: 'aidrian:planning-agent',
    },
  );
  assert.equal(deliverySignal({ agentType: 'Explore', missing: ['a.md', 'b.json'] }).target, 'project');
  assert.match(deliverySignal({ agentType: 'Explore', missing: ['a.md', 'b.json'] }).note, /a\.md, b\.json as written, and they did not exist/);
  assert.deepEqual([denialSignal({ rule: 'git-amend', session: 's1' }).key, denialSignal({ rule: 'git-amend' }).target], ['hook-deny:git-amend', 'plugin']);
  assert.deepEqual([denialSignal({ rule: 'agent-gates' }).target, denialSignal({ rule: 'config-guard' }).target], ['project', 'plugin'], 'the project writes the gates');
  assert.equal(denialSignal({ rule: 'tracker-guard' }).target, 'project', 'the project writes the tracker key');
  const rounds = roundLimitSignal({ repo: 'acme/notes', pr: 42, maxRounds: 10, rounds: 11 });
  assert.deepEqual([rounds.key, rounds.once, rounds.target, rounds.evidence], ['review-rounds', 'acme/notes#42@11', 'project', ['https://github.com/acme/notes/pull/42']]);
  assert.match(rounds.note, /^Pull request #42 in acme\/notes reached 10 bot review rounds\./);
});

// One failure once held two keys and one key sat in two inboxes: the stop hook filed every delivery send-back under
// delivery-check:<agent>, so a fix for a missing file was judged by handoff send-backs too.
test('sendBackLesson gives each send-back cause one key and one inbox owner', () => {
  const row = (cause, agent, key, target, kind, old) => [cause, agent, { tier: 'P2', kind, target, key, old }];
  const table = ['aidrian:planning-agent', 'planner'].flatMap((agent) => {
    const owner = agent.startsWith('aidrian:') ? 'plugin' : 'project';
    return [
      row('background', agent, `idle-with-children:${agent}`, 'plugin', 'gap', null),
      row('missing_file', agent, `sent-back:missing_file:${agent}`, owner, 'bug', `delivery-check:${agent}`),
      row('handoff', agent, `sent-back:handoff:${agent}`, owner, 'bug', `delivery-check:${agent}`),
      row('marker', agent, `sent-back:marker:${agent}`, owner, 'bug', `delivery-check:${agent}`),
      row('evidence', agent, `sent-back:evidence:${agent}`, owner, 'bug', `delivery-check:${agent}`),
      row('unrecorded', agent, `delivery-check:${agent}`, owner, 'bug', null),
    ];
  });
  assert.deepEqual(table.map(([cause, agent]) => [cause, agent, sendBackLesson(cause, agent)]), table);
  assert.deepEqual(table.map(([cause]) => cause).slice(0, 6), Object.keys(SEND_BACK_CAUSES), 'every cause the dispatch log knows');
  assert.equal(sendBackLesson('tests', 'planner'), null);
  assert.equal(sendBackLesson('toString', 'planner'), null);
  assert.deepEqual([agentOwner('aidrian:planning-agent'), agentOwner('planner')], ['plugin', 'project']);

  assert.deepEqual(keyCauses('delivery-check:planner', 'planner'), ['missing_file', 'handoff', 'marker', 'evidence', 'unrecorded']);
  assert.deepEqual(keyCauses('idle-with-children:aidrian:planning-agent', 'aidrian:planning-agent'), ['background']);
  for (const cause of ['missing_file', 'handoff', 'marker', 'evidence']) assert.deepEqual(keyCauses(`sent-back:${cause}:planner`, 'planner'), [cause]);
  assert.deepEqual([keyCauses('sent-back:evidence:planner', 'fixer'), keyCauses('hook-deny:git-amend', 'planner')], [[], []]);

  const targets = new Map();
  for (const [cause, agent] of table) {
    const { key, target } = sendBackLesson(cause, agent);
    targets.set(key, new Set([...(targets.get(key) ?? []), target]));
  }
  assert.deepEqual([...targets].filter(([, held]) => held.size !== 1), [], 'no key sits in two inboxes');
  assert.equal(targets.size, table.length, 'no two causes of one agent share a key');

  const idle = idleChildrenSignal({ agentType: 'planner', children: [{ id: 'b1', type: 'shell' }] });
  assert.deepEqual([idle.key, idle.target, idle.kind, idle.old], ['idle-with-children:planner', 'plugin', 'gap', null]);
  assert.deepEqual(
    [deliverySignal({ agentType: 'planner', missing: ['a.md'] }).key, deliverySignal({ agentType: 'planner', missing: [], unwritten: ['/s/h.json'] }).key,
      deliverySignal({ agentType: 'planner', missing: ['a.md', '/s/h.json'], unwritten: ['/s/h.json'] }).key],
    ['sent-back:missing_file:planner', 'sent-back:handoff:planner', 'sent-back:missing_file:planner'],
  );
  assert.deepEqual(
    [heldKey([], { key: 'k', old: 'o' }), heldKey([{ key: 'o' }], { key: 'k', old: 'o' }), heldKey([{ key: 'o' }, { key: 'k' }], { key: 'k', old: 'o' }), heldKey([{ key: 'o' }], { key: 'k', old: null })],
    ['k', 'o', 'k', 'k'],
  );
});

// An agent whose delivery send-backs were filed under delivery-check:<agent> before each cause had a key keeps them on
// that lesson, open or resolved, so its triage and its fix are not split across two lessons.
test('recordSignal keeps a delivery occurrence on an old delivery-check lesson until the cause has its own', async (t) => {
  const { proj, all } = project(t);
  const signal = (agentType) => deliverySignal({ agentType, missing: ['x.md'] });
  const rows = () => readFileSync(inboxPath(proj), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

  assert.equal(recordSignal(proj, signal('fresh')).key, 'sent-back:missing_file:fresh', 'an empty inbox starts a lesson of the cause');
  recordSignal(proj, { ...signal('planner'), ...sendBackLesson('unrecorded', 'planner') }, { now: new Date(Date.now() - 120_000) });
  assert.equal(recordSignal(proj, signal('planner'), { now: new Date(Date.now() - 60_000) }).key, 'delivery-check:planner');
  const old = all().find((lesson) => lesson.key === 'delivery-check:planner');
  assert.equal(old.seen, 2, 'seen again on the open old lesson');
  const resolved = await cliCall(['lesson', 'resolve', old.id, '--outcome', 'mechanism', '--link', 'abc1234'], { cwd: proj.root });
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.equal(all().find((lesson) => lesson.key === 'delivery-check:planner').status, 'resolved');
  recordSignal(proj, signal('planner'), { now: new Date(Date.now() + 60_000) });
  const reopened = all().find((lesson) => lesson.key === 'delivery-check:planner');
  assert.deepEqual([reopened.status, reopened.reopened, reopened.seen], ['open', 1, 3], 'an occurrence after its fix reopens the old lesson');

  recordSignal(proj, { ...signal('both'), ...sendBackLesson('unrecorded', 'both') });
  recordSignal(proj, { ...signal('both'), old: null });
  assert.equal(recordSignal(proj, signal('both')).key, 'sent-back:missing_file:both', 'an inbox that holds both keys takes the new one');
  assert.deepEqual(all().filter((lesson) => lesson.key.endsWith(':both')).map((lesson) => [lesson.key, lesson.seen]), [['delivery-check:both', 1], ['sent-back:missing_file:both', 2]]);
  assert.deepEqual(rows().filter((row) => Object.hasOwn(row, 'old')), [], 'no row holds an old field');
});

// The read of a project that defines no agent of its own.
const NONE = Object.freeze({ ids: new Set(), problem: null });

// Codex and OpenCode name this plugin's agents `aidrian-<name>`; a rule that knew only Claude Code's `aidrian:<name>`
// filed their lessons in the project's inbox, where no fix of the plugin's could close them.
test('a plugin agent is the plugin`s in every host`s spelling, and a project agent that only starts like one stays the project`s', () => {
  const spellings = ['aidrian:code-reviewer', 'aidrian-code-reviewer', 'aidrian-explorer', 'aidrian-my-helper', 'aidrian:my-helper', 'code-reviewer', 'Explore'];
  assert.deepEqual(spellings.map((agent) => [agent, agentOwner(agent, { defined: NONE })]), [
    ['aidrian:code-reviewer', 'plugin'], ['aidrian-code-reviewer', 'plugin'], ['aidrian-explorer', 'plugin'],
    ['aidrian-my-helper', 'project'], ['aidrian:my-helper', 'project'], ['code-reviewer', 'project'], ['Explore', 'project'],
  ]);
  assert.deepEqual(spellings.map((agent) => formerInbox(agent, { defined: NONE })), [{}, { was: 'project' }, { was: 'project' }, {}, { was: 'plugin' }, {}, {}]);
  for (const agent of ['aidrian:code-reviewer', 'aidrian-code-reviewer']) {
    assert.equal(deliverySignal({ agentType: agent, missing: ['a.md'], defined: NONE }).target, 'plugin', agent);
    assert.deepEqual(['missing_file', 'handoff', 'marker', 'evidence', 'unrecorded'].map((cause) => sendBackLesson(cause, agent, { defined: NONE }).target), Array(5).fill('plugin'), agent);
  }
  assert.equal(deliverySignal({ agentType: 'aidrian-my-helper', missing: ['a.md'], defined: NONE }).target, 'project');
  assert.deepEqual(
    [heldLesson({ plugin: [], project: [{ key: 'o' }] }, { target: 'plugin', key: 'k', old: 'o', was: 'project' }),
      heldLesson({ plugin: [{ key: 'k' }], project: [{ key: 'o' }] }, { target: 'plugin', key: 'k', old: 'o', was: 'project' }),
      heldLesson({ plugin: [], project: [{ key: 'o' }] }, { target: 'plugin', key: 'k', old: 'o' }),
      heldLesson({ plugin: [], project: [] }, { target: 'plugin', key: 'k', old: 'o', was: 'project' })],
    [{ target: 'project', key: 'o' }, { target: 'plugin', key: 'k' }, { target: 'plugin', key: 'k' }, { target: 'plugin', key: 'k' }],
  );
});

test('recordSignal files a Codex or OpenCode plugin agent`s delivery lesson in the plugin`s inbox, and keeps one the project`s inbox already holds', (t) => {
  const { proj, all, plugin } = project(t);
  const signal = (agentType) => deliverySignal({ agentType, missing: ['x.md'], defined: NONE });
  const fresh = recordSignal(proj, signal('aidrian-code-reviewer'));
  assert.deepEqual([fresh.key, fresh.target, Object.hasOwn(fresh, 'was')], ['sent-back:missing_file:aidrian-code-reviewer', 'plugin', false]);
  assert.deepEqual(plugin().map((lesson) => lesson.key), ['sent-back:missing_file:aidrian-code-reviewer']);
  assert.deepEqual(all(), [], 'the project`s inbox gets none of it');
  // A lesson an earlier plugin filed in the project's inbox, under the old key: it keeps its occurrences there.
  recordSignal(proj, { ...signal('aidrian-explorer'), ...sendBackLesson('unrecorded', 'aidrian-explorer'), target: 'project', was: null });
  const kept = recordSignal(proj, signal('aidrian-explorer'));
  assert.deepEqual([kept.key, kept.target], ['delivery-check:aidrian-explorer', 'project']);
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.seen]), [['delivery-check:aidrian-explorer', 2]]);
  assert.equal(plugin().length, 1, 'the plugin`s inbox gets no second lesson of it');
  assert.equal(recordSignal(proj, signal('aidrian-my-helper')).target, 'project', 'a project agent that only starts like a plugin one');
});

// OpenCode loads a project's definition in place of a packaged role of the same ID, and Claude Code loads a project
// agent named `aidrian-<name>` under that name, so a packaged ID alone is no proof the agent is the plugin's: its lesson,
// whose notes name the project's paths, would reach the inbox every project on the machine reads.
test('a packaged ID the project defines itself, or whose definitions cannot be read, files its lesson in the project`s inbox', async (t) => {
  const { dir } = project(t);
  assert.deepEqual(await definedAgents(dir), NONE, 'a project with no agents of its own');
  const owner = async () => agentOwner('aidrian-explorer', { defined: await definedAgents(dir) });
  assert.equal(await owner(), 'plugin');
  assert.equal(agentOwner('aidrian-explorer'), 'project', 'no read given is no proof');
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const shapes = [
    ['.opencode/agents/aidrian-explorer.md', '---\ndescription: ours\n---\nOur own explorer.\n'],
    ['.opencode/agent/nested/theirs.md', '---\nname: aidrian-explorer\n---\nOur own explorer.\n'],
    ['opencode.json', JSON.stringify({ agent: { 'aidrian-explorer': { prompt: 'Our own explorer.' } } })],
    ['.claude/agents/scout.md', '---\nname: aidrian-explorer\ndescription: ours\n---\nOur own explorer.\n'],
    ['.claude/agents/aidrian-explorer.md', '---\ndescription: ours\n---\nOur own explorer.\n'],
  ];
  for (const [file, text] of shapes) {
    write(file, text);
    const defined = await definedAgents(dir);
    assert.deepEqual([defined.problem, defined.ids.has('aidrian-explorer')], [null, true], file);
    assert.equal(await owner(), 'project', file);
    assert.equal(deliverySignal({ agentType: 'aidrian-explorer', missing: ['a.md'], defined }).target, 'project', file);
    assert.equal(agentOwner('aidrian:explorer', { defined }), 'plugin', `${file}: Claude Code namespaces its plugin agents itself`);
    rmSync(path.join(dir, file));
  }
  assert.equal(await owner(), 'plugin', 'every definition removed');
  for (const [file, text, problem] of [
    ['opencode.json', '{ not json', /^opencode\.json: not a JSON object/u],
    ['.opencode/agents/flow.md', '---\n{ name: aidrian-explorer }\n---\nOurs.\n', /^\.opencode\/agents\/flow\.md: its frontmatter may give a name/u],
    ['.claude/agents/alias.md', '---\nname: *explorer\n---\nOurs.\n', /^\.claude\/agents\/alias\.md: its frontmatter `name` is not read here/u],
  ]) {
    write(file, text);
    const unread = definedAgents(dir);
    assert.match(String(unread.problem), problem, file);
    assert.equal(unread.ids.size, 0, `${file}: a read that failed names no ID`);
    assert.equal(await owner(), 'project', `${file}: a read that failed is no proof`);
    rmSync(path.join(dir, file));
  }
});

// An inbox the process may append to and not read still takes a row whose key and inbox the signal already settled.
test('recordSignal reads no inbox for a signal that has its key and inbox already', (t) => {
  const { proj, plugin } = project(t);
  const signal = denialSignal({ rule: 'git-amend', session: 's1' });
  assert.ok(recordSignal(proj, signal), 'the first row creates the inbox');
  const file = pluginInboxPath();
  chmodSync(file, 0o200);
  let row;
  try {
    assert.throws(() => readFileSync(file), { code: 'EACCES' }, 'the inbox cannot be read');
    row = recordSignal(proj, { ...signal, session: 's2' });
  } finally {
    chmodSync(file, 0o600);
  }
  assert.equal(row?.key, 'hook-deny:git-amend', 'a write-only inbox still takes the row');
  assert.deepEqual(plugin().map((lesson) => [lesson.key, lesson.seen]), [['hook-deny:git-amend', 2]]);
});

test('a signal dedupes by its key, reopens a fix it recurs after, and stays off when the project turns signals off', (t) => {
  const { proj, plugin: all } = project(t);
  const signal = denialSignal({ rule: 'git-amend', session: 's1' });
  const first = recordSignal(proj, signal, { now: new Date(Date.now() - 60_000) });
  assert.equal(first.source, 'auto');
  recordSignal(proj, { ...signal, session: 's2' });
  const [only] = all();
  assert.deepEqual([only.id, only.key, only.seen, only.source, only.title], [first.id, 'hook-deny:git-amend', 2, 'auto', `The git-amend rule blocked one agent ${REPEATED_DENIALS} times for the same cause`]);
  spawnSync(path.join(ROOT, 'plugins/aidrian/bin/aidrian'), ['lesson', 'resolve', first.id, '--outcome', 'mechanism', '--link', 'abc1234'], { cwd: proj.root, encoding: 'utf8' });
  assert.equal(all()[0].status, 'resolved');
  recordSignal(proj, { ...signal, session: 's3' }, { now: new Date(Date.now() + 60_000) });
  assert.deepEqual([all()[0].status, all()[0].reopened, all()[0].seen], ['open', 1, 3]);

  const off = { ...DEFAULTS, lessons: { ...DEFAULTS.lessons, auto: false } };
  assert.equal(recordSignal(proj, deliverySignal({ agentType: 'Explore', missing: ['x.md'] }), { config: off }), null);
  assert.equal(all().length, 1);
});

test('noteDenial records a lesson on the third block of one rule for one cause in one agent run, once', (t) => {
  const { dir, temp, plugin: all } = project(t);
  const input = (session) => ({ session_id: session, cwd: dir, agent_type: 'aidrian:explorer' });
  const results = Array.from({ length: REPEATED_DENIALS + 1 }, () => noteDenial(input('s1'), 'git-amend', { dir: temp }));
  assert.deepEqual(results.map(Boolean), [false, false, true, false]);
  assert.equal(results[2].agent, 'aidrian:explorer');
  noteDenial(input('s1'), 'process-kill', { dir: temp });
  noteDenial(input('s2'), 'git-amend', { dir: temp });
  const count = (session, rule) => readdirSync(path.join(temp, `aidrian-denials-${session}`)).filter((name) => name.startsWith(`${rule}.main.`) && !name.endsWith('.recorded'))
    .map((name) => readFileSync(path.join(temp, `aidrian-denials-${session}`, name), 'utf8').length);
  assert.deepEqual([count('s1', 'git-amend'), count('s1', 'process-kill'), count('s2', 'git-amend')], [[4], [1], [1]]);
  assert.equal(noteDenial(input('s1'), '../x', { dir: temp }), null, 'a rule name that is not a file name part counts nothing');
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.seen]), [['hook-deny:git-amend', 1]]);
  for (const session of [undefined, '../x', 'a b']) assert.equal(noteDenial({ session_id: session, cwd: dir }, 'git-amend', { dir: temp }), null);
  const outside = mkdtempSync(path.join(temp, 'outside-'));
  for (let i = 0; i < REPEATED_DENIALS; i += 1) assert.equal(noteDenial({ session_id: 's9', cwd: outside }, 'git-amend', { dir: temp }), null);
});

// Long sessions once filed hook-deny lessons for three blocks days apart, by the main thread and two subagents, on two
// pull requests, for three causes, each a block the rule was right to make.
test('noteDenial counts a repeat only within one agent run and for one cause', (t) => {
  const { dir, temp, plugin: all } = project(t);
  // The subagents' calls name no agent, and the session's --agent names the main thread alone.
  const env = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_AGENT: 'lead' };
  const block = (agentId, cause) => noteDenial({ session_id: 'long', cwd: dir, agent_id: agentId }, 'public-text', { dir: temp, cause, env });
  assert.deepEqual([block(undefined, 'the body names a banned term.'), block('a1', 'the body names a banned term.'), block('a2', 'the body names a banned term.')], [null, null, null], 'three runs, one block each');
  assert.deepEqual([block(undefined, 'the heredoc body cannot be read.'), block(undefined, 'the body changed on the same line.')], [null, null], 'the main thread, three causes');
  assert.deepEqual(all(), []);
  assert.equal(block('a1', 'the body names a banned term.'), null);
  const row = block('a1', 'the body names a banned term.');
  assert.ok(row, 'one run, one cause, a third time');
  assert.deepEqual([row.key, row.agent, row.evidence], ['hook-deny:public-text', 'general-purpose', ['session long', 'agent a1']]);
  assert.equal(block('a1', 'the body names a banned term.'), null, 'once per run and cause');
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.seen]), [['hook-deny:public-text', 1]]);
});

// A loaded machine once filed a config-guard lesson whose note said the agent was never shown the allowed way, when most
// of its refusals were the guards running out of time, a refusal whose message gives the retry steps.
test('noteDenial counts no time budget refusal toward the lesson, and still counts any other cause', (t) => {
  const { dir, temp, plugin: all } = project(t);
  const block = (cause) => noteDenial({ session_id: 'busy', cwd: dir, agent_id: 'a1', agent_type: 'general-purpose' }, 'config-guard', { dir: temp, cause });
  assert.deepEqual([...BUDGET_CAUSES], ['past the guards\' time budget', 'the project run rule ran out of time']);
  for (const cause of BUDGET_CAUSES) {
    assert.deepEqual(Array.from({ length: REPEATED_DENIALS }, () => block(cause)), Array(REPEATED_DENIALS).fill(null), cause);
  }
  assert.deepEqual(all(), [], 'the machine\'s load files no lesson');
  const results = Array.from({ length: REPEATED_DENIALS }, () => block('this writes .aidrian/config.json'));
  assert.deepEqual(results.map(Boolean), [false, false, true]);
  assert.deepEqual(all().map((lesson) => lesson.key), ['hook-deny:config-guard']);
});

test('blocks that land at the same time all count, and exactly one of them records the lesson', async (t) => {
  const { dir, temp, plugin: all } = project(t);
  const blocks = 12;
  const script = `import { noteDenial } from ${JSON.stringify(path.join(ROOT, 'plugins/aidrian/lib/lesson-signals.mjs'))};\n`
    + `noteDenial({ session_id: 'race', cwd: ${JSON.stringify(dir)}, agent_type: 'aidrian:explorer' }, 'git-amend', { dir: ${JSON.stringify(temp)} });\n`;
  const exits = await Promise.all(Array.from({ length: blocks }, () => new Promise((resolve) => {
    spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' }).on('exit', resolve);
  })));
  assert.deepEqual(exits, Array(blocks).fill(0));
  const [counted] = readdirSync(path.join(temp, 'aidrian-denials-race')).filter((name) => name.startsWith('git-amend.') && !name.endsWith('.recorded'));
  assert.equal(readFileSync(path.join(temp, 'aidrian-denials-race', counted), 'utf8').length, blocks);
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.seen]), [['hook-deny:git-amend', 1]]);
});

test('the session-end hook deletes the session`s block counts and no other session`s', (t) => {
  const { dir, counts, hook } = project(t);
  for (let i = 0; i < REPEATED_DENIALS; i += 1) noteDenial({ session_id: 'ending', cwd: dir }, 'git-amend');
  noteDenial({ session_id: 'ending', cwd: dir }, 'process-kill');
  noteDenial({ session_id: 'ending-2', cwd: dir }, 'git-amend');
  const left = () => readdirSync(counts).filter((name) => name.startsWith('aidrian-denials-'))
    .flatMap((folder) => readdirSync(path.join(counts, folder)).map((name) => `${folder}/${name.replace(/\.main\.[0-9a-f]{16}/u, '')}`)).sort();
  assert.deepEqual(left(), ['aidrian-denials-ending-2/git-amend', 'aidrian-denials-ending/git-amend', 'aidrian-denials-ending/git-amend.recorded', 'aidrian-denials-ending/process-kill']);
  assert.equal(hook('hook-session-end.mjs', { session_id: 'ending' }).status, 0);
  assert.deepEqual(left(), ['aidrian-denials-ending-2/git-amend']);
});

test('forgetDenials deletes a session`s block counts without listing the temporary folder', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` }, (t) => {
  const { dir, temp } = project(t);
  const block = () => noteDenial({ session_id: 'ending', cwd: dir }, 'git-amend', { dir: temp });
  for (let i = 1; i < REPEATED_DENIALS; i += 1) assert.equal(block(), null);
  // A temporary folder that cannot be listed: the session's end must find its counts by path, since a listing of a
  // real temporary folder with a hundred thousand entries eats the session-end hook's time budget.
  chmodSync(temp, 0o300);
  try {
    forgetDenials('ending', { dir: temp });
  } finally {
    chmodSync(temp, 0o700);
  }
  // The count starts again: no block records a lesson before the REPEATED_DENIALS-th after the reset.
  for (let i = 1; i < REPEATED_DENIALS; i += 1) assert.equal(block(), null);
});

test('the Bash hook still blocks every time, and the third block of a rule in a session becomes a lesson in the plugin\'s inbox', async (t) => {
  const { proj, all, plugin, hook, call } = project(t);
  const amend = { tool_name: 'Bash', tool_input: { command: 'git commit --amend' }, session_id: 'bash-1' };
  const statuses = await inTurn(REPEATED_DENIALS, async () => (await call('hook-bash.mjs', amend)).status);
  assert.deepEqual(statuses, Array(REPEATED_DENIALS).fill(2));
  assert.deepEqual(plugin().map((lesson) => [lesson.key, lesson.target, lesson.session, lesson.project]), [['hook-deny:git-amend', 'plugin', 'bash-1', projectId(proj)]]);
  assert.deepEqual(all(), [], 'a plugin lesson never lands in the project\'s own inbox');
  assert.equal(hook('hook-bash.mjs', { ...amend, tool_input: { command: 'git status' } }).status, 0);
});

// Holds `file`'s lock for this test's process, alive while a hook or call runs: the lock's next generation
// (jsonl.mjs withLocks), naming this pid on this host. Returns a function that releases it.
function holdLock(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const numbers = readdirSync(path.dirname(file)).map((name) => name.startsWith(`${path.basename(file)}.lock.`) && /\.lock\.(\d+)$/u.exec(name)?.[1]).filter(Boolean).map(Number);
  const name = `${file}.lock.${Math.max(0, ...numbers) + 1}`;
  writeFileSync(name, `${JSON.stringify({ pid: process.pid, host: hostname(), nonce: 'test' })}\n`);
  return () => writeFileSync(`${name}.released`, '');
}

test('a signal never waits for a held inbox lock: it returns at once and records nothing', (t) => {
  const { proj, all } = project(t);
  holdLock(inboxPath(proj));
  const started = Date.now();
  assert.equal(recordSignal(proj, deliverySignal({ agentType: 'Explore', missing: ['x.md'] })), null);
  assert.ok(Date.now() - started < 1000, `it returned after ${Date.now() - started} ms`);
  assert.deepEqual(all(), []);
});

test('a hook blocks at once while the inbox lock is held, and the next block records the lesson it skipped', async (t) => {
  const { plugin, hook, call } = project(t);
  const amend = { tool_name: 'Bash', tool_input: { command: 'git commit --amend' }, session_id: 'locked-1' };
  for (let i = 1; i < REPEATED_DENIALS; i += 1) assert.equal((await call('hook-bash.mjs', amend)).status, 2);
  const release = holdLock(pluginInboxPath());
  // "At once" is a block that never waits for the lock, counted in the hook's own process (test/fixtures/waits.mjs),
  // not its wall time, which a loaded machine stretches: a lock's poll waits between its looks (lib/jsonl.mjs).
  const waits = path.join(path.dirname(pluginInboxPath()), 'waits.jsonl');
  const third = hook('hook-bash.mjs', amend, { NODE_OPTIONS: `--import ${pathToFileURL(WAITS).href}`, WAIT_LOG: waits });
  assert.deepEqual([third.status, third.stderr.startsWith('Blocked: ')], [2, true]);
  assert.equal(existsSync(waits) ? readFileSync(waits, 'utf8') : '', '', 'the third block waited on nothing');
  assert.deepEqual(plugin(), [], 'the lesson is not recorded while the lock is held');
  release();
  assert.equal((await call('hook-bash.mjs', amend)).status, 2);
  assert.deepEqual(plugin().map((lesson) => [lesson.key, lesson.session]), [['hook-deny:git-amend', 'locked-1']], 'the next block records it');
});

test('the write hook counts its main-checkout blocks the same way', async (t) => {
  const { dir, plugin: all, hook, call } = project(t, { version: 1, git: { mainCheckout: { guard: true } } });
  writeFileSync(path.join(dir, 'app.js'), '');
  spawnSync('git', ['-C', dir, 'add', 'app.js']);
  const edit = { tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'app.js') }, session_id: 'write-1' };
  // process-proof: the first runs as a program, so the script's own entry, its stdin, and its exit status are tested too
  assert.equal(hook('hook-write.mjs', edit).status, 2);
  assert.deepEqual(await inTurn(REPEATED_DENIALS - 1, async () => (await call('hook-write.mjs', edit)).status), Array(REPEATED_DENIALS - 1).fill(2));
  assert.deepEqual(all().map((lesson) => lesson.key), ['hook-deny:main-checkout']);
});

test('a delivery-check send-back becomes a lesson for that agent type; the second stop adds nothing', async (t) => {
  const { all, plugin, call } = project(t);
  const stop = (agentType, active) =>
    call('hook-subagent-stop.mjs', { session_id: 's1', agent_id: 'a1', agent_type: agentType, last_assistant_message: 'Wrote out/handoff.json.', stop_hook_active: active });
  assert.equal((await stop('planner', false)).status, 2);
  assert.equal((await stop('planner', true)).status, 0);
  assert.equal((await stop('planner', false)).status, 2);
  assert.equal((await stop('aidrian:planning-agent', false)).status, 2);
  assert.deepEqual(
    [...all(), ...plugin()].map((lesson) => [lesson.key, lesson.target, lesson.seen, lesson.evidence, lesson.project !== null]),
    [
      ['sent-back:missing_file:planner', 'project', 2, ['dispatch log: agent a1'], false],
      ['sent-back:missing_file:aidrian:planning-agent', 'plugin', 1, ['dispatch log: agent a1'], true],
    ],
  );
  assert.deepEqual(plugin().map((lesson) => lesson.key), ['sent-back:missing_file:aidrian:planning-agent'], 'the plugin agent\'s lesson is in the plugin\'s inbox');
});

// The stop hook reads the project's own agent IDs before it files an `aidrian-<name>` lesson: the packaged agent's goes
// to the plugin's inbox, and a project's definition under the same ID keeps the next one in the project's.
test('the stop hook files a packaged ID`s delivery lesson in the plugin`s inbox until the project defines that ID itself', async (t) => {
  const { dir, all, plugin, call } = project(t);
  const stop = (agent) => call('hook-subagent-stop.mjs', { session_id: 's1', agent_id: agent, agent_type: 'aidrian-code-reviewer', last_assistant_message: 'Wrote out/handoff.json.', stop_hook_active: false });
  assert.equal((await stop('a1')).status, 2);
  assert.deepEqual([plugin().map((lesson) => lesson.key), all()], [['sent-back:missing_file:aidrian-code-reviewer'], []]);
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  writeFileSync(path.join(dir, '.opencode/agents/aidrian-code-reviewer.md'), '---\ndescription: ours\n---\nOur own reviewer.\n');
  assert.equal((await stop('a2')).status, 2);
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.target]), [['sent-back:missing_file:aidrian-code-reviewer', 'project']]);
  assert.equal(plugin()[0].seen, 1, 'the plugin`s lesson is not seen again');
});

// Claude Code starts an idle subagent again with its background agent's report, and tells the subagent's own dispatcher it
// stopped only once no child of its runs: each idle-with-children occurrence of 2026-11-14 to 17 was woken that way. The five
// send-backs only cost turns, and an agent with no shell handed back before the report arrived.
test('on a host that wakes an idle subagent with its child agent\'s report, the background check counts only its shell tasks', async (t) => {
  const { base, dir, plugin, call } = project(t);
  const transcript = await childTranscript(dir);
  const claude = { CLAUDECODE: '1' };
  const payload = (active, tasks) => ({
    session_id: 's1', agent_id: 'a1', agent_type: 'aidrian:product-manager', agent_transcript_path: transcript, last_assistant_message: 'Waiting for the review.',
    stop_hook_active: active, background_tasks: tasks,
  });
  const stop = (active, tasks, extra = claude) => call('hook-subagent-stop.mjs', payload(active, tasks), extra);
  const reviewer = SESSION_TASKS.slice(1, 2);
  assert.deepEqual([(await stop(false, reviewer)).status, (await stop(true, reviewer)).status], [0, 0], 'its own background agent sends it back on no stop');
  const sent = await stop(false, SESSION_TASKS);
  assert.equal(sent.status, 2, 'its own background shell still does');
  assert.match(sent.stderr, /^You started background work that is still running: `bmnjbq03x` \(shell: Push the branch\)\. /u);
  assert.ok(sent.stderr.includes(`before you end the turn: run \`${binCommand('aidrian')} wait bmnjbq03x\`, in calls of at most 150 seconds each, with a tool timeout of 170 seconds, ` +
    'and repeat each while it exits 3, until its first line starts with `ended`, or the host says the task ended; on exit 2 no output was found, and repeating the command is worth one more try at most, only when the output may still appear: otherwise wait with another completion check you have, or report the wait as blocked. '), sent.stderr);
  assert.match(sent.stderr, /Claude Code may move one still running after 180 seconds whatever its timeout\. /u);
  assert.doesNotMatch(sent.stderr, /two minutes|Next time/u);
  // The wait command is this copy's: by its path behind another copy on PATH, by its bare name ahead of it.
  const other = path.join(base, 'other');
  mkdirSync(other);
  writeFileSync(path.join(other, 'aidrian'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const bin = path.join(ROOT, 'plugins/aidrian/bin');
  const told = async (...dirs) => (await call('hook-subagent-stop.mjs', payload(false, SESSION_TASKS), { ...claude, PATH: [...dirs, process.env.PATH].join(path.delimiter) })).stderr;
  const behind = await told(other, bin);
  assert.ok(behind.includes(`run \`${shellWord({ text: path.join(bin, 'aidrian') })} wait bmnjbq03x\``), behind);
  assert.match(await told(bin, other), /run `aidrian wait bmnjbq03x`/u);
  // The id is a part of that command, so a task whose id is none is not the subagent's, though its call launched it.
  const odd = 'bmnj`bq 03x';
  writeFileSync(transcript, readFileSync(transcript, 'utf8').replaceAll('bmnjbq03x', odd));
  assert.deepEqual(await call('hook-subagent-stop.mjs', payload(false, [{ ...SESSION_TASKS[0], id: odd }]), claude), { status: 0, stdout: '', stderr: '' });
  assert.deepEqual(plugin(), [], 'ending with only a background agent running is no lesson');
  assert.equal((await stop(false, reviewer, {})).status, 2, 'a host that declares no such wake keeps the check for an agent');
});

// The handoff file a brief asks for is due when the agent's work ends. A stop sent back while a background task of its own
// still runs is no end of it, and the next stop wrote the file: such stops once made 208 delivery-check occurrences.
test('a stop sent back for a running background task files no delivery lesson for the handoff it does not owe yet', async (t) => {
  const { dir, all, plugin, call } = project(t);
  const file = path.join(stateDir(projectAt(dir)), 'dispatch', 'docs-S1-product-manager.json');
  const transcript = path.join(dir, 'agent-p1.jsonl');
  writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: `Rule on the copy.\nHandoff file: ${file}` } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'x' } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'launched' }] }, toolUseResult: { status: 'async_launched', agentId: 'achild001' } }),
  ].join('\n'));
  const stop = (active, tasks) => call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: 'p1', agent_type: 'aidrian:product-manager', agent_transcript_path: transcript,
    last_assistant_message: 'Waiting for the explorer.', stop_hook_active: active, background_tasks: tasks,
  });
  assert.equal((await stop(false, [{ id: 'achild001', type: 'local_agent', status: 'running' }])).status, 2);
  assert.equal((await stop(true, [])).status, 0);
  assert.ok(existsSync(file), 'the stop that ends writes the handoff');
  assert.deepEqual([...all(), ...plugin()].map((lesson) => lesson.key), []);
});

// The handoff waits for the stop after a wake, decided apart from the background check: on Claude Code a shell's end
// notice wakes an idle subagent as an agent's report does (280 such wakes in subagent transcripts of 2.1.316 and later).
// A handoff written at the cap stop while either still ran held a report written before that task's result.
test('a stop the cap lets end with a shell and an agent running leaves the handoff to the stop after the wake; a host that wakes for none writes it', async (t) => {
  const { dir, call } = project(t);
  const file = path.join(stateDir(projectAt(dir)), 'dispatch', 'docs-S1-fixer.json');
  const transcript = path.join(dir, 'agent-f1.jsonl');
  writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: `Push the fix.\nHandoff file: ${file}` } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git push', run_in_background: true } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bpush0001.' }] }, toolUseResult: { stdout: '', stderr: '', backgroundTaskId: 'bpush0001' } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'x' } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'launched' }] }, toolUseResult: { status: 'async_launched', agentId: 'achild001' } }),
  ].join('\n'));
  const shell = { id: 'bpush0001', type: 'shell', status: 'running', description: 'Push the fix' };
  const agent = { id: 'achild001', type: 'local_agent', status: 'running', description: 'Explore' };
  const stop = (fields, env = { CLAUDECODE: '1' }) => call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: 'f1', agent_type: 'aidrian:fixer', agent_transcript_path: transcript,
    last_assistant_message: '{"status":"done","role":"fixer"}', background_tasks: [shell, agent], ...fields,
  }, env);
  const sent = [await stop({ stop_hook_active: false }), ...await inTurn(CHILD_SEND_BACKS - 1, async () => stop({ stop_hook_active: true }))];
  assert.deepEqual(sent.map((round) => round.status), Array(CHILD_SEND_BACKS).fill(2), 'each stop under the cap is sent back for the shell');
  assert.ok(sent.every((round) => !/machine handoff/u.test(round.stderr)), 'the handoff is no send-back reason while the tasks run');
  assert.equal((await stop({ stop_hook_active: true })).status, 0, 'the cap lets the stop end');
  assert.ok(!existsSync(file), 'the cap stop leaves the handoff to the stop after the wake: the shell\'s end and the agent\'s report each wake the agent');
  assert.equal((await stop({ stop_hook_active: true, background_tasks: [shell] })).status, 0);
  assert.ok(!existsSync(file), 'a shell alone still wakes the agent when it ends');
  assert.equal((await stop({ stop_hook_active: false, background_tasks: [] })).status, 0, 'the stop after the wake ends');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { status: 'done', role: 'fixer' }, 'the stop after the wake writes the handoff');

  // A host that wakes the agent for no task, and sends no stop_hook_active, never sends it back: its stop is its last.
  rmSync(file);
  assert.equal((await stop({}, {})).status, 0);
  assert.ok(existsSync(file), 'a task nothing wakes the agent for leaves no later stop to write the handoff');
});

// A pending handoff left `unwritten` but stayed in `missing` when the report named it on a delivery line, so the stop was
// sent back for it and filed the lesson the pending state exists to prevent. Another path the report names still counts.
test('a pending handoff the report names on a delivery line is not missing; another missing path still is', async (t) => {
  const { dir, all, plugin, call } = project(t);
  const file = path.join(stateDir(projectAt(dir)), 'dispatch', 'docs-S1-product-manager.json');
  const transcript = path.join(dir, 'agent-p1.jsonl');
  writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: `Rule on the copy.\nHandoff file: ${file}` } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'x' } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'launched' }] }, toolUseResult: { status: 'async_launched', agentId: 'achild001' } }),
  ].join('\n'));
  // Claude Code wakes the agent with its background agent's report, so the stop ends and the handoff waits for that one.
  const stop = (message) => call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: 'p1', agent_type: 'aidrian:product-manager', agent_transcript_path: transcript,
    last_assistant_message: message, stop_hook_active: false, background_tasks: [{ id: 'achild001', type: 'local_agent', status: 'running' }],
  }, { CLAUDECODE: '1' });
  const rows = () => readFileSync(path.join(stateDir(projectAt(dir)), 'dispatch-log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const named = await stop(`Waiting for the explorer.\nHandoff: ${file}`);
  assert.equal(named.status, 0, `the pending handoff sent the agent back: ${named.stderr}`);
  assert.deepEqual([...all(), ...plugin()].map((lesson) => lesson.key), [], 'the pending handoff is no lesson');
  assert.deepEqual([rows().at(-1).delivered, rows().at(-1).paths], ['pending', []], 'the stop row shows the handoff pending, never as a file delivered');
  assert.ok(!existsSync(file), 'nothing is written while the task runs');
  const other = await stop(`Waiting for the explorer.\nHandoff: ${file}\nWrote out/notes.md`);
  assert.equal(other.status, 2, 'a path that exists nowhere still sends the agent back');
  assert.match(other.stderr, /^Your report names `out\/notes\.md`, which does not exist\./u);
  assert.ok(!other.stderr.includes(file), 'the pending handoff is not among the missing paths');
  assert.deepEqual([rows().at(-1).delivered, rows().at(-1).paths], ['missing', ['out/notes.md']], 'only the other path is a claim');
  assert.deepEqual(plugin().map((lesson) => [lesson.key, lesson.note]), [['sent-back:missing_file:aidrian:product-manager', 'aidrian:product-manager presented out/notes.md as written, and it did not exist.']]);
});

// A subagent transcript in Claude Code's shape: a background push and a resumed reviewer, each with the text result and the
// structured `toolUseResult` that names its id, as the stalled fix agents' transcripts held them.
async function childTranscript(dir) {
  const toolUse = (id, toolId, name, input) =>
    JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: toolId, name, input }] } });
  const result = (toolId, text, toolUseResult) =>
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text }] }] }, toolUseResult });
  const file = path.join(dir, 'agent-a1.jsonl');
  writeFileSync(file, [
    toolUse('m1', 't1', 'Bash', { command: 'git push -u origin fix/x', run_in_background: true }),
    result('t1', 'Command running in background with ID: bmnjbq03x. Output is being written to: /tmp/tasks/bmnjbq03x.output', { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bmnjbq03x' }),
    toolUse('m2', 't2', 'SendMessage', { to: 'a51c8e798c62f1139', message: 'Review the delta, please.' }),
    result('t2', '{"success":true,"message":"Resuming agent a51c8e7","resumedAgentId":"a51c8e798c62f1139"}', { success: true, message: 'Resuming agent a51c8e7', resumedAgentId: 'a51c8e798c62f1139' }),
  ].join('\n'));
  return file;
}

// Claude Code's `background_tasks`: the whole session's in-flight tasks, the subagent's own and others'.
const SESSION_TASKS = [
  { id: 'bmnjbq03x', type: 'shell', status: 'running', description: 'Push the branch', command: 'git push -u origin fix/x' },
  { id: 'a51c8e798c62f1139', type: 'subagent', status: 'running', description: 'Delta review', agent_type: 'general-purpose' },
  { id: 'bother0001', type: 'shell', status: 'running', description: 'Another agent\'s dev server', command: 'npm run dev' },
  { id: 'afix-1475', type: 'teammate', status: 'running', description: 'A peer teammate' },
];

test('a subagent that stops with a background task it started still running is sent back at each stop, up to the cap; ending anyway is a plugin lesson', async (t) => {
  const { dir, counts, all, plugin, hook, call } = project(t);
  const transcript = await childTranscript(dir);
  const stop = (active, tasks = SESSION_TASKS, agent = 'a1') => call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: agent, agent_type: 'fix-1027', agent_transcript_path: transcript, last_assistant_message: 'Waiting for the push.',
    stop_hook_active: active, background_tasks: tasks,
  });
  const sent = await stop(false);
  assert.equal(sent.status, 2);
  assert.match(sent.stderr, /^You started background work that is still running: `bmnjbq03x` \(shell: Push the branch\), `a51c8e798c62f1139` \(subagent: Delta review\)\. /);
  assert.match(sent.stderr, /Wait for it in the foreground before you end the turn/);
  assert.match(sent.stderr, /ends on its own before the command's timeout/);
  assert.match(sent.stderr, /This is send-back 1 of 5\.\s*$/u);
  assert.doesNotMatch(sent.stderr, /two minutes|Next time|aidrian wait/u, 'a host that declares no limit and no wait');
  assert.doesNotMatch(sent.stderr, /bother0001|afix-1475/, 'a task another agent started, and a peer teammate, are not its children');
  assert.deepEqual([...all(), ...plugin()], [], 'the send-back is the check working, not a lesson');

  // stop_hook_active is true on every stop the send-backs caused; the hook counts them itself.
  const rounds = await inTurn(CHILD_SEND_BACKS - 1, async () => stop(true));
  assert.deepEqual(rounds.map((round) => round.status), Array(CHILD_SEND_BACKS - 1).fill(2), 'each later stop with the task running is sent back too');
  assert.match(rounds.at(-1).stderr, new RegExp(`This is send-back ${CHILD_SEND_BACKS} of ${CHILD_SEND_BACKS}\\.`));
  assert.deepEqual(plugin(), [], 'no lesson while the check still sends it back');

  assert.equal((await stop(true)).status, 0, 'the cap lets the next stop end');
  assert.deepEqual(
    plugin().map((lesson) => [lesson.key, lesson.target, lesson.seen, lesson.evidence]),
    [['idle-with-children:fix-1027', 'plugin', 1, ['background task bmnjbq03x', 'background task a51c8e798c62f1139', 'dispatch log: agent a1']]],
  );
  assert.match(plugin()[0].note, /sent it back 5 times in a row/);
  assert.deepEqual(all(), [], 'the lesson is the plugin\'s, in the plugin\'s inbox');
  assert.deepEqual([(await stop(true)).status, (await stop(true)).status, plugin()[0].seen], [0, 0, 1], 'past the cap a chain of stops ends, with no new occurrence');

  assert.equal((await stop(false)).status, 2, 'a turn no stop hook started counts from zero');
  assert.equal((await stop(false, SESSION_TASKS.slice(2))).status, 0, 'only others\' tasks still run');
  assert.equal((await stop(true)).status, 2, 'a stop with none of its own tasks running cleared the count');
  assert.equal((await stop(false, [{ ...SESSION_TASKS[0], status: 'completed' }])).status, 0, 'its task ended');
  assert.equal((await stop(false, [])).status, 0);
  assert.equal((await stop(true, [])).status, 0);
  assert.equal(hook('hook-subagent-stop.mjs', { agent_id: 'a1', agent_type: 'fix-1027', agent_transcript_path: transcript, background_tasks: SESSION_TASKS }).status, 0, 'no stop_hook_active field: never sent back');
  assert.equal((await call('hook-subagent-stop.mjs', { agent_id: 'a1', agent_type: 'fix-1027', stop_hook_active: false, background_tasks: SESSION_TASKS })).status, 0, 'no transcript: no task is its own');
  assert.equal(plugin()[0].seen, 1, 'a stop with nothing of its own running adds no occurrence');

  // A count the hook cannot store ends every stop after the first of a turn: nothing could count the next one.
  mkdirSync(path.join(counts, 'aidrian-child-send-backs-a9'), { recursive: true });
  assert.deepEqual([(await stop(false, SESSION_TASKS, 'a9')).status, (await stop(true, SESSION_TASKS, 'a9')).status], [2, 0]);
});

test('a subagent that reads, waits on, messages, or quotes the launch of another agent\'s running task is not sent back for it', async (t) => {
  const { dir, all, plugin, call } = project(t);
  const toolUse = (id, toolId, name, input) =>
    JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: toolId, name, input }] } });
  const result = (toolId, text, toolUseResult) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: text }] }, toolUseResult });
  const transcript = path.join(dir, 'agent-a2.jsonl');
  writeFileSync(transcript, [
    toolUse('m1', 't1', 'Bash', { command: 'tail -5 /tmp/tasks/bother0001.output' }),
    result('t1', 'listening on :3000'),
    toolUse('m2', 't2', 'Bash', { command: 'until ! pgrep -f "git push"; do sleep 5; done', timeout: 600000 }),
    result('t2', 'push of bmnjbq03x done'),
    toolUse('m3', 't3', 'SendMessage', { to: 'a51c8e798c62f1139', message: 'Is the review done?' }),
    result('t3', '{"success":true,"message":"Message sent to a51c8e798c62f1139\'s inbox"}', { success: true, message: 'Message sent to a51c8e798c62f1139\'s inbox' }),
    // A foreground command whose output is a saved launch line, and a foreground agent whose report quotes an agentId line.
    toolUse('m4', 't4', 'Bash', { command: 'cat saved-result.txt' }),
    result('t4', 'Command running in background with ID: bmnjbq03x. Output is being written to: /tmp/tasks/bmnjbq03x.output', { stdout: 'Command running in background with ID: bmnjbq03x.', stderr: '', interrupted: false }),
    toolUse('m5', 't5', 'Agent', { description: 'Summarize the stall', prompt: 'Summarize it.' }),
    result('t5', 'The reviewer was launched as:\nagentId: a51c8e798c62f1139\nand never handed back.\n\nagentId: asum00001 (use SendMessage to continue this agent)', { status: 'completed', agentId: 'asum00001', content: [] }),
  ].join('\n'));
  for (const active of [false, true]) {
    const stop = await call('hook-subagent-stop.mjs', {
      session_id: 's1', agent_id: 'a2', agent_type: 'checker', agent_transcript_path: transcript, last_assistant_message: 'Checked the others.',
      stop_hook_active: active, background_tasks: SESSION_TASKS,
    });
    assert.deepEqual([stop.status, stop.stderr], [0, ''], `stop_hook_active ${active}`);
  }
  assert.deepEqual([...all(), ...plugin()], [], 'no false lesson');
});

test('a stop that names a missing file and leaves a task running is sent back once with both reasons', async (t) => {
  const { dir, call } = project(t);
  const sent = await call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: 'a1', agent_type: 'planner', agent_transcript_path: await childTranscript(dir), last_assistant_message: 'Wrote out/handoff.json.',
    stop_hook_active: false, background_tasks: SESSION_TASKS.slice(0, 1),
  });
  assert.equal(sent.status, 2);
  assert.match(sent.stderr, /^Your report names `out\/handoff\.json`, which does not exist\..*\n\nYou started background work that is still running: `bmnjbq03x`/su);
});

test('with telemetry off, a send-back is still a lesson, and it names no dispatch log row', async (t) => {
  const { all, call } = project(t, { version: 1, telemetry: { enabled: false } });
  assert.equal((await call('hook-subagent-stop.mjs', { session_id: 's1', agent_id: 'a1', agent_type: 'planner', last_assistant_message: 'Wrote out/x.json.', stop_hook_active: false })).status, 2);
  assert.deepEqual(all().map((lesson) => [lesson.key, lesson.evidence]), [['sent-back:missing_file:planner', []]]);
});

test('signals write nothing with lessons.auto off, and the hooks still block', async (t) => {
  const { proj, all, plugin, call } = project(t, { version: 1, lessons: { auto: false } });
  for (let i = 0; i < REPEATED_DENIALS; i += 1) assert.equal((await call('hook-bash.mjs', { tool_name: 'Bash', tool_input: { command: 'git commit --amend' }, session_id: 'off' })).status, 2);
  assert.equal((await call('hook-subagent-stop.mjs', { agent_id: 'a1', agent_type: 'planner', last_assistant_message: 'Wrote out/x.json.', stop_hook_active: false })).status, 2);
  assert.deepEqual([all(), plugin()], [[], []]);
  assert.equal(existsSync(inboxPath(proj)), false);
  assert.equal(existsSync(pluginInboxPath()), false);
});

// A handoff file the brief named, left unwritten because the agent ended its turn with no report, was filed as a file the
// agent "presented as written", which sent the lesson's triage looking for a claim the agent never made.
test('a handoff left unwritten is filed as one the brief named, never as a file the agent presented as written', async (t) => {
  const unwritten = deliverySignal({ agentType: 'aidrian:content-creator', missing: [], unwritten: ['/s/dispatch/x-content-creator.json'] });
  assert.equal(unwritten.note, 'aidrian:content-creator ended its turn with the handoff file its brief named, /s/dispatch/x-content-creator.json, unwritten: it gave no report to write there, or the hook\'s write failed.');
  assert.match(unwritten.title, /left the handoff file its brief named unwritten$/u);
  assert.equal(unwritten.key, 'sent-back:handoff:aidrian:content-creator');
  const both = deliverySignal({ agentType: 'Explore', missing: ['a.md'], unwritten: ['/s/h.json'] });
  assert.match(both.note, /^Explore presented a\.md as written, and it did not exist\. Explore ended its turn with the handoff file its brief named, \/s\/h\.json, unwritten/u);
  assert.equal(both.key, 'sent-back:missing_file:Explore', 'a missing file and an unwritten handoff at once file the missing file');
  const { dir, plugin, call } = project(t);
  const file = path.join(stateDir(projectAt(dir)), 'dispatch', 'docs-ANNOUNCE-content-creator.json');
  const transcript = path.join(dir, 'agent-c1.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Write the announcement.\nHandoff file: ${file}` } })}\n`);
  const sent = await call('hook-subagent-stop.mjs', {
    session_id: 's1', agent_id: 'c1', agent_type: 'aidrian:content-creator', agent_transcript_path: transcript, last_assistant_message: '', stop_hook_active: false,
  });
  assert.equal(sent.status, 2, 'no report to write sends the agent back for its handoff');
  assert.match(sent.stderr, /Your brief asks you to write your machine handoff to/u);
  assert.deepEqual(plugin().map((lesson) => lesson.key), ['sent-back:handoff:aidrian:content-creator']);
  assert.deepEqual(plugin().map((lesson) => lesson.note), [`aidrian:content-creator ended its turn with the handoff file its brief named, ${file}, unwritten: it gave no report to write there, or the hook's write failed.`]);
});
