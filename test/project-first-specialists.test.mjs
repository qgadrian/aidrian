import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse as parseToml } from 'smol-toml';
import { CODEX_AGENTS, NO_SUBSTITUTE, PREFIX } from '../scripts/build.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { packagedRival, requiredSkill, rival, verifySelection } from '../scripts/opencode-project-specialists-proof.mjs';

const read = (file) => readFileSync(new URL(`../plugins/aidrian/${file}`, import.meta.url), 'utf8');

// A prompt shows what a model was told; only a dispatch shows which role ran. The live probe records one
// entry a dispatch, so this holds the verifier that reads those entries to the selection itself.
const selection = () => ({
  dispatches: [
    { requested: rival, sessionID: 'ses_child1', parent: 'root', reached: rival, foreign: false },
    { requested: packagedRival, sessionID: 'ses_child2', parent: 'root', reached: packagedRival, foreign: false },
  ],
  resume: { requested: rival, sessionID: 'ses_child1', parent: 'root', deliveries: ['dispatch', 'resume'],
    reached: rival, foreign: false },
  skill: { id: requiredSkill, root: 'loaded', child: 'rejected' },
});

test('the dispatch records prove which role each name reached, and the project role is never stood in for', () => {
  verifySelection('2.6.7', selection());
  const mutations = [
    // The packaged role answered the project role's own dispatch.
    [records => { records.dispatches[0].reached = packagedRival; }, /reached aidrian-code-reviewer/],
    // The name resolved to no exported role at all, so a host default ran the task.
    [records => { records.dispatches[1].reached = null; }, /reached no exported role/],
    // Both prompts reached one child, so the record cannot say which role ran.
    [records => { records.dispatches[0].foreign = true; }, /rival role's prompt also reached/],
    // One child answered both dispatches, so the second name selected nothing.
    [records => { records.dispatches[1].sessionID = records.dispatches[0].sessionID; }, /separate child session per dispatch/],
    // The root did the work itself instead of dispatching.
    [records => { records.dispatches[0].parent = null; }, /expected a child of the root session/],
    // Only one role was dispatched, so no selection was put to the host.
    [records => records.dispatches.pop(), /one record per dispatch/],
    // The resume opened a fresh child instead of reopening the one the project role's first dispatch created.
    [records => { records.resume.sessionID = 'ses_child3'; }, /not the child its first dispatch opened/],
    // The resume never reached the host at all, so no second turn can be credited.
    [records => { records.resume.sessionID = null; }, /reached no session/],
    // The resumed turn landed in the packaged rival's child, which the first dispatch's record cannot reveal.
    [records => { records.resume.sessionID = 'ses_child2'; }, /not the child its first dispatch opened/],
    // The session was never reopened, however the name resolved: only its first dispatch ever arrived.
    [records => { records.resume.deliveries = ['dispatch']; }, /receive its dispatch and then the resume, not dispatch/],
    // The resume arrived first, so it cannot be a continuation of that dispatch.
    [records => { records.resume.deliveries = ['resume', 'dispatch']; }, /not resume, dispatch/],
    // Something else was delivered into the child, so the record does not say the resume landed there.
    [records => { records.resume.deliveries = ['dispatch', 'other']; }, /not dispatch, other/],
    // The resumed child is no longer under the root, so the resume did not continue that dispatch.
    [records => { records.resume.parent = null; }, /expected the resumed child still under the root/],
    // The resumed turn arrived with no role prompt, so a host default answered the second turn.
    [records => { records.resume.reached = null; }, /the resume reached no exported role/],
    // The packaged role's prompt answered the resume under the project role's own name.
    [records => { records.resume.reached = packagedRival; records.resume.foreign = true; },
      /the resume reached aidrian-code-reviewer/],
    // Both prompts reached the resumed turn, so it cannot say which role continued the work.
    [records => { records.resume.foreign = true; }, /the packaged role's prompt reached the resumed turn/],
    // A resume named for the packaged role proves nothing about the project role's own name.
    [records => { records.resume.requested = packagedRival; }, /name the project role, not a packaged one/],
    // The required skill is not reachable here, which the finding must name by its ID.
    [records => { records.skill.root = 'missing'; }, /knowledge: unreachable on this host/],
    // The unattended project role loaded a required skill it may only ask for.
    [records => { records.skill.child = 'loaded'; }, /knowledge: the unattended project role must not load/],
  ];
  for (const [mutate, message] of mutations) {
    const records = selection();
    mutate(records);
    assert.throws(() => verifySelection('2.6.7', records), message);
  }
  for (const version of ['2.6', '1.9.9', '3.0.0']) assert.throws(() => verifySelection(version, selection()), assert.AssertionError);
});

test('OpenCode maps only plugin owners selected by the shared agent rule', () => {
  const prompt = read('opencode/agents/aidrian-orchestrator.md');
  assert.doesNotMatch(prompt, /Use these OpenCode agent IDs:/);
  assert.match(prompt, /Keep project agent IDs unchanged\. Only when the `knowledge` skill's agent rule selects a plugin agent, .*`aidrian-backend-developer`/);
});

// The ID list is the one place a prompt offers a packaged ID for a surface a project role owns, so the
// no-substitution rule is asserted on the text each host loads, not on the generator's inputs.
test('every host prompt that maps plugin IDs refuses to stand one in for a missing project role', () => {
  const codex = Object.fromEntries(readdirSync(CODEX_AGENTS).map((file) =>
    [path.basename(file, '.toml'), parseToml(readFileSync(path.join(CODEX_AGENTS, file), 'utf8')).developer_instructions]));
  const opencode = Object.fromEntries(Object.entries(readCatalog()).map(([id, { system }]) => [id, system]));
  const mapping = { opencode: /Only when the `knowledge` skill's agent rule selects a plugin agent, use its OpenCode ID: `aidrian-/,
    codex: /Spawn them by those names; any other agent named below is the project's own\./ };
  const listed = {};
  for (const [host, prompts] of Object.entries({ opencode, codex })) {
    listed[host] = Object.keys(prompts).filter((id) => mapping[host].test(prompts[id])).toSorted();
    assert.ok(listed[host].includes(`${PREFIX}orchestrator`), `${host} maps IDs for the orchestrator`);
    for (const id of listed[host]) assert.ok(prompts[id].includes(NO_SUBSTITUTE), `${host} ${id}: no substitution rule`);
    for (const id of Object.keys(prompts)) {
      if (!listed[host].includes(id)) assert.ok(!prompts[id].includes(NO_SUBSTITUTE), `${host} ${id}: rule without an ID list`);
    }
  }
  assert.deepEqual(listed.codex, listed.opencode, 'both hosts map IDs for the same agents');
});

test('issue and local plan phase zero share the named agent check before dependent work', () => {
  const contract = read('skills/issue-implement/SKILL.md');
  const check = contract.split('**Named agents.**')[1]?.split('\n- ')[0] ?? '';
  assert.match(check, /every agent named in the issue or plan.*`primary_owner`/);
  assert.match(check, /reviewers and validators.*before dependent work starts/);
  assert.match(check, /missing agents by name in `blockers`\. Stop and ask before any substitution/);
  assert.match(read('skills/issue-implement/steps/phase-0-resolve.md'), /authority contract's \*\*Named agents\*\* check/);
  const plan = read('skills/plan-implement/SKILL.md');
  assert.match(plan, /## Phase 0:[^]*?authority contract's \*\*Named agents\*\* check[^]*?\*\*Gates\.\*\*/);
});
