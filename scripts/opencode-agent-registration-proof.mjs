// Opt-in standalone probe. The generated agent exists only in the plugin transform.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { renderAgents } from './build.mjs';
import { dispatch, run } from './opencode-identity-proof.mjs';

const agent = 'aidrian-explorer';
const input = { ...dispatch, agent };
const read = { path: 'marker.txt' };
const actions = ['shell', 'subagent', 'edit'];
const project = {
  description: 'Project explorer', mode: 'subagent', system: 'Report the project explorer marker.',
  permissions: actions.map(action => ({ action, resource: '*', effect: 'allow' })),
};

export function generated() {
  const markdown = renderAgents('opencode').get(`${agent}.md`);
  const end = markdown.indexOf('\n---\n');
  const fields = parse(markdown.slice(4, end));
  assert.deepEqual(fields.permissions, actions.map(action => ({ action, resource: '*', effect: 'deny' })));
  const system = markdown.slice(end + 5).trim();
  assert.ok(system);
  return { ...fields, system };
}

function configure(dir, write, definition, existing) {
  if (existing) {
    mkdirSync(path.join(dir, '.opencode'), { recursive: true });
    write('.opencode/opencode.json', { agents: { [agent]: project } });
  }
  writeFileSync(path.join(dir, read.path), 'registration marker');
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      const agentID = ${JSON.stringify(agent)};
      await ctx.agent.transform(editor => {
        if (editor.get(agentID)) return;
        editor.update(agentID, target => {
          const { permissions, ...fields } = ${JSON.stringify(definition)};
          Object.assign(target, fields);
          // Replacing the default rules makes even a local file read ask for permission.
          target.permissions = [...target.permissions, ...permissions];
        });
      });
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const session = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, id: session.id, sessionID, parentID: session.parentID, tool, agent, input };
        if (agent === agentID) {
          const { data: info } = await ctx.agent.get({ agentID });
          row.description = info.description;
          row.mode = info.mode;
          row.allowed = {};
          const file = ${JSON.stringify(path.join(dir, read.path))};
          const resources = { read: file, shell: 'pwd', subagent: 'general', edit: file };
          for (const [action, resource] of Object.entries(resources)) {
            try {
              await ctx.permission.assert({ sessionID, agent, action, resources: [resource], save: [] });
              row.allowed[action] = true;
            } catch (error) {
              if (error.message !== 'Permission denied: ' + action) throw error;
              row.allowed[action] = false;
            }
          }
        }
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

export function probe(existing) {
  const definition = generated();
  const expected = existing ? project : definition;
  const requests = [];
  return {
    configure: (dir, write) => configure(dir, write, definition, existing),
    calls: child => child ? [['read', read]] : [['subagent', input]],
    observe({ model, messages, tools }, { child, index }) {
      if (!child || !tools?.some(t => t.function?.name === 'read')) return;
      if (index) {
        const result = messages.findLast(m => m.role === 'tool');
        requests.push({ read: result?.content?.endsWith('1: registration marker') });
        return;
      }
      const contains = text => messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes(text));
      requests.push({ model, generated: contains(definition.system), project: contains(project.system) });
    },
    verify(_, events) {
      assert.deepEqual(requests, [{ model: 'probe', generated: !existing, project: existing }, { read: true }]);
      const root = events[0].sessionID;
      const child = events[1].sessionID;
      for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
      assert.notEqual(root, child);
      const version = '2.6.4';
      assert.deepEqual(events, [
        { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input },
        { version, sessionID: child, id: child, parentID: root, tool: 'read', agent, input: read,
          description: expected.description, mode: 'subagent',
          allowed: { read: true, shell: existing, subagent: existing, edit: existing } },
      ]);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  try {
    for (const existing of [false, true]) await run(probe(existing));
    console.log('OpenCode 2.6.4: native explorer registration, instructions, permissions and project precedence verified.');
  } catch {
    console.error('OpenCode agent registration proof failed.');
    process.exitCode = 1;
  }
}
