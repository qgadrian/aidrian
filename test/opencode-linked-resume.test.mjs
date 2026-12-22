import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { applyChoices, coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const catalog = readCatalog();
const agent = 'aidrian-frontend-developer';
const model = { providerID: 'local', id: 'fixture', variant: 'medium' };
const metadata = { coordinatorProfile: 'fixture', aidrianModels: { [agent]: { model: 'local/fixture', effort: 'medium' } } };
const parent = { id: 'ses_root', agent: coordinator, projectID: 'repo', location: { directory: '/repo' }, metadata };
const author = { id: 'ses_author', parentID: parent.id, agent, model, projectID: parent.projectID,
  location: { directory: '/checkout' }, metadata: structuredClone(metadata) };
const role = { ...catalog[agent], id: agent, hidden: false, permissions: [{ action: 'edit', resource: '*', effect: 'ask' }] };

async function resume({ root = parent, child = author, fields, linked = true, target = role, after = child,
  returned = author.location, stillLinked = linked, source = role } = {}) {
  let reads = 0;
  let checks = 0;
  const context = {
    location: parent.location,
    session: { get: async ({ sessionID }) => sessionID === parent.id ? root : reads++ ? after : child },
    agent: { list: async ({ location }) => {
      if (!location) return { location: parent.location, data: [source] };
      assert.deepEqual(location, author.location);
      return { location: returned, data: [target] };
    } },
  };
  const input = Object.freeze({ agent, sessionID: author.id, prompt: 'continue', ...fields });
  const event = { agent: coordinator, sessionID: parent.id, tool: 'subagent', input };
  await applyChoices(context, event, catalog, (from, to) => {
    assert.equal(from, '/repo');
    assert.equal(to, '/checkout');
    return checks++ ? stillLinked : linked;
  });
  assert.equal(event.input, input);
}

test('a verified linked checkout preserves the original packaged author without rewriting the correction', async () => {
  await resume();
  const fixed = { ...role, model };
  await resume({ source: fixed, target: fixed });
  const conflict = { ...role, model: { ...model, variant: 'high' } };
  await assert.rejects(resume({ source: conflict, target: conflict }), /direct child/);
});

test('linked continuation rejects ambiguous ownership, checkout, assignment and role drift', async () => {
  for (const change of [{ id: 'ses_other' }, { parentID: 'ses_other' }, { projectID: 'other' }, { fork: {} },
    { agent: 'aidrian-backend-developer' }, { subpath: 'src' }, { metadata: { ...metadata, coordinatorProfile: 'old' } },
    { revert: {} }, { time: { archived: 1 } }, { metadata: {} }, { model: { ...model, variant: 'high' } },
    { location: { ...author.location, workspaceID: 'remote' } }]) {
    await assert.rejects(resume({ child: { ...author, ...change } }), /direct child/);
  }
  for (const options of [{ linked: false }, { fields: { agent: undefined } }, { fields: { model: 'local/other' } },
    { root: { ...parent, fork: {} } }, { root: { ...parent, id: 'ses_wrong' } }, { target: { ...role, system: 'changed' } },
    { target: { ...role, request: { temperature: 1 } } }, { target: { ...role, hidden: true } },
    { target: { ...role, permissions: [] } }, { after: { ...author, parentID: 'ses_other' } },
    { returned: parent.location }, { stillLinked: false }, { child: { ...author, permissions: role.permissions } }]) {
    await assert.rejects(resume(options), /direct child/);
  }
});

test('location-bound native consent never transfers to another checkout', async () => {
  const native = 'project-author';
  await assert.rejects(resume({ fields: { agent: native }, child: { ...author, agent: native } }), /direct child/);
});
