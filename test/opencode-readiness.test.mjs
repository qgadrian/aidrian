import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readiness, unsupportedCapabilities } from '../scripts/opencode-readiness.mjs';
import { deliveredBody, requiredRoles } from '../scripts/opencode-required-roles.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { coordinator, nativeConsent, nativeRoles } from '../plugins/aidrian/opencode/orchestration.mjs';

const directory = '/fixture with spaces';
const location = { directory };
const native = { id: 'translator', mode: 'subagent', hidden: false, permissions: [], system: 'private' };
const catalog = readCatalog();
const packaged = { ...catalog['aidrian-explorer'], id: 'aidrian-explorer', hidden: false };
const args = [directory, '--agent', native.id, '--agent', packaged.id, '--skill', 'aidrian:knowledge'];
const skills = { location, data: [{ id: 'knowledge', path: 'private' }] };
const agents = { location, data: [native, packaged] };

test('invalid inputs never reach the host; unselected lists and sessions stay unread', async () => {
  const calls = [];
  const transport = async argv => {
    calls.push(argv[1]);
    return agents;
  };
  for (const invalid of [[directory], ['.', '--agent', 'translator'], [directory, '--agent', '*'],
    [directory, '--skill', 'aidrian:nonexistent'], [...args, '--session', '../other']]) {
    await assert.rejects(readiness(invalid, transport));
  }
  await readiness([directory, '--agent', 'translator'], transport);
  assert.deepEqual(calls, ['agent.list']);
});

test('unreadable skills and root do not erase agent evidence', async () => {
  const result = await readiness([...args, '--session', 'ses_test'], async ([, op]) => {
    if (op === 'agent.list') return agents;
    throw Error('private');
  });
  assert.equal(result.agents.translator, 'native');
  assert.equal(result.skills.knowledge, 'unknown');
  assert.deepEqual(result.session, { mode: 'unknown' });
});

test('only exact selections from the requested location, retrying cold lists independently', async () => {
  const calls = [];
  const report = await readiness(args, async argv => {
    calls.push(argv);
    if (argv[1] === 'skill.list') return skills;
    return calls.length === 1 ? { location, data: [] } : agents;
  });
  assert.deepEqual(report.agents, { translator: 'native', 'aidrian-explorer': 'packaged' });
  assert.deepEqual(report.skills, { knowledge: 'visible' });
  assert.deepEqual(calls.map(a => a[1]).sort(), ['agent.list', 'agent.list', 'skill.list']);
  for (const argv of calls) assert.deepEqual(argv, ['api', argv[1], '--header', `x-opencode-directory:${directory}`]);
  assert.doesNotMatch(JSON.stringify(report), /private|fixture/);
});

test('a failed, wrong-location or persistently empty inventory cannot prove absence', async () => {
  for (const page of [null, { ...agents, location: { directory: '/private' } }, { location, data: [] }]) {
    let attempts = 0;
    const report = await readiness(args, async ([, op]) => {
      if (op === 'skill.list') return skills;
      attempts++;
      if (!page) throw Error('private');
      return page;
    });
    assert.equal(report.agents.translator, 'unknown');
    assert.equal(report.skills.knowledge, 'visible');
    assert.equal(attempts, page?.data.length === 0 ? 2 : 1);
    assert.doesNotMatch(JSON.stringify(report), /private/);
  }
});

test('changed definitions and near matches are not ready', async () => {
  const data = [{ ...native, hidden: true }, { ...packaged, system: 'changed' }];
  const result = await readiness(args, async ([, op]) => op === 'agent.list'
    ? { location, data } : { location, data: [{ id: 'knowledge-extra' }] });
  assert.deepEqual(result.agents, { translator: 'ineligible', 'aidrian-explorer': 'conflict' });
  assert.equal(result.skills.knowledge, 'missing');
});

// Build apart from the optional coordinator: a root that never opted into orchestration carries no profile metadata, so
// nothing but the agent says what it is, and the agent and skill evidence still stands beside it.
test('a native Build root reports build without any coordinator metadata', async () => {
  const root = { id: 'ses_test', location, agent: 'build' };
  const report = await readiness([...args, '--session', root.id], async ([, op]) => {
    if (op === 'agent.list') return agents;
    if (op === 'skill.list') return skills;
    return { data: root };
  });
  assert.deepEqual(report.session, { mode: 'build' });
  assert.deepEqual(report.agents, { translator: 'native', 'aidrian-explorer': 'packaged' });
  assert.deepEqual(report.skills, { knowledge: 'visible' });
  // A Build root makes no named-profile claim, so no role is reported as confirmed or outside a profile.
  assert.equal(report.session.roles, undefined);
  // The coordinator is never asked to replay a choice for a root that is not it.
  assert.doesNotMatch(JSON.stringify(report), /confirmed|outside profile|private|fixture|ses_test/);
});

test('only a matching root can prove named choices, including the native fingerprint', async () => {
  const choice = { model: 'private/model' };
  const consent = nativeConsent(directory, nativeRoles([native], catalog)[0], choice);
  const metadata = { coordinatorProfile: 'private', aidrianModels: { [packaged.id]: choice },
    aidrianNativeModels: { translator: consent } };
  const root = { id: 'ses_test', location, agent: coordinator, metadata };
  const check = async changes => {
    const result = await readiness([...args, '--session', root.id], async argv => {
      if (argv[1] === 'agent.list') return agents;
      if (argv[1] === 'skill.list') return skills;
      assert.deepEqual(argv, ['api', 'session.get', '--header', `x-opencode-directory:${directory}`, '--param', 'sessionID=ses_test']);
      return { data: { ...root, ...changes } };
    });
    assert.doesNotMatch(JSON.stringify(result), /private|fixture|ses_test/);
    return result.session;
  };
  assert.deepEqual(await check({}), { mode: 'named', roles: { translator: 'confirmed', 'aidrian-explorer': 'confirmed' } });
  consent.fingerprint = 'changed';
  assert.equal((await check({})).roles.translator, 'outside profile');
  assert.equal((await check({ agent: 'build' })).mode, 'build');
  assert.equal((await check({ metadata: {} })).mode, 'native inheritance');
  for (const coordinatorProfile of [null, false, 0, '', 'bad name', 'a'.repeat(49)]) {
    assert.deepEqual(await check({ metadata: { coordinatorProfile } }), { mode: 'unknown' });
  }
  for (const changes of [{ parentID: 'other' }, { fork: {} }, { revert: {} }, { id: 'other' }, { location: { directory: '/other' } }]) {
    assert.deepEqual(await check(changes), { mode: 'unknown' });
  }
});

// Criterion 3's explicit report. Each line names a capability this host does not offer, read from the adapter's own
// declarations, so a host that gains one stops reporting it without this file being touched.
test('each unsupported capability is named from the declaration that makes it unsupported', () => {
  const live = unsupportedCapabilities();
  // The merge-guard line states the condition rather than a flat gap, because this adapter declares the weaker
  // conditional claim: whether a conditional delivery is live is the install's own answer, and no environment this
  // script reads settles it, since this report is about the directory it was given and the environment is the shell's
  // (configured merge, docs/providers/opencode.md#the-merge-gates-host-row).
  for (const line of ['capability transcripts', 'capability merge guard unless configured',
    'capability background sessions', 'capability confined project start']) {
    assert.ok(live.includes(line), line);
  }
  // The compact and background routes are declared, so no continuation line; an adapter that lists no route again reports it.
  assert.ok(!live.includes('capability handoff continuation'));
  assert.ok(unsupportedCapabilities({ ...opencode.capabilities, handoffContinue: { routes: [] } }).includes('capability handoff continuation'));
  // Each line answers to one declaration and to no other: granting it drops that line and leaves the rest standing.
  const granted = [[{ transcripts: true }, 'capability transcripts'], [{ mergeGuard: true }, 'capability merge guard unless configured'],
    [{ backgroundSessions: {} }, 'capability background sessions'],
    [{ projectStart: { confineProof: true } }, 'capability confined project start']];
  for (const [change, line] of granted) {
    const lines = unsupportedCapabilities({ ...opencode.capabilities, ...change });
    assert.ok(!lines.includes(line), line);
    assert.deepEqual(lines, live.filter(other => other !== line));
  }
  // Nothing about what a capability would have made possible: the lines name capabilities and roles only.
  for (const line of live) assert.match(line, /^capability [a-z ]+$/u);
});

const roleAgent = (id, extra = {}) => ({ id, mode: 'subagent', hidden: false, permissions: [], system: 'private', ...extra });

test('a selected skill reports the roles its own body names, against this directory\'s agent list', async () => {
  const required = requiredRoles(deliveredBody('pr-review-loop'), catalog);
  assert.deepEqual(required, ['aidrian-orchestrator']);
  const present = roleAgent('aidrian-orchestrator');
  const list = data => async ([, op]) => op === 'agent.list'
    ? { location, data } : { location, data: [{ id: 'pr-review-loop' }] };
  const select = [directory, '--skill', 'aidrian:pr-review-loop'];
  // Offered by name in this directory: present, and nothing unsupported but the host's own capabilities.
  const ready = await readiness(select, list([present]));
  assert.deepEqual(ready.roles, { 'pr-review-loop': { 'aidrian-orchestrator': 'present' } });
  assert.deepEqual(ready.unsupported, unsupportedCapabilities());
  assert.deepEqual(ready.agents, {});
  // Absent from it, although the skill itself is visible: named before the step that would reach for it.
  for (const data of [[roleAgent('aidrian-explorer')], [roleAgent('aidrian-orchestrator', { disabled: true })],
    [roleAgent('aidrian-orchestrator', { hidden: true })]]) {
    const report = await readiness(select, list(data));
    assert.equal(report.skills['pr-review-loop'], 'visible');
    assert.deepEqual(report.roles, { 'pr-review-loop': { 'aidrian-orchestrator': 'missing' } });
    assert.deepEqual(report.unsupported.at(-1), 'role aidrian-orchestrator');
  }
  // An unreadable agent list proves no absence, so no role reaches the unsupported report from it.
  const unread = await readiness(select, async ([, op]) => {
    if (op === 'agent.list') throw Error('private');
    return { location, data: [{ id: 'pr-review-loop' }] };
  });
  assert.deepEqual(unread.roles, { 'pr-review-loop': { 'aidrian-orchestrator': 'unknown' } });
  assert.deepEqual(unread.unsupported, unsupportedCapabilities());
  for (const report of [ready, unread]) assert.doesNotMatch(JSON.stringify(report), /private|fixture/u);
});

test('a skill this plugin does not ship has no body here, and no required roles are invented for it', async () => {
  assert.equal(deliveredBody('local-guide'), null);
  const report = await readiness([directory, '--skill', 'local-guide', '--skill', 'aidrian:knowledge'],
    async ([, op]) => op === 'agent.list' ? { location, data: [roleAgent('aidrian-explorer')] }
      : { location, data: [{ id: 'local-guide' }, { id: 'knowledge' }] });
  assert.deepEqual(Object.keys(report.roles), ['knowledge']);
  assert.deepEqual(report.roles.knowledge, { 'aidrian-explorer': 'present', 'aidrian-harness-librarian': 'missing' });
  assert.deepEqual(report.unsupported.at(-1), 'role aidrian-harness-librarian');
});
