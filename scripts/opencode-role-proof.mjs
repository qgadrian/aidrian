// Opt in with node scripts/opencode-role-proof.mjs. Only synthetic sessions in a private home.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './opencode-identity-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

const direct = 'Check direct role';
const resumed = 'Dispatch nested role';
const nested = 'Check nested role';

function turn({ messages, tools }, root, dir) {
  const at = messages.findLastIndex(m => m.role === 'user');
  const text = JSON.stringify(messages[at]?.content) ?? '';
  if (!tools?.length || messages.slice(at + 1).some(m => m.role === 'tool')) return;
  const send = (agent, prompt, sessionID) => ['subagent', { agent, prompt, description: prompt, sessionID }, `call_${agent}_${sessionID ? 2 : 1}`];
  if (text.includes('<background-result')) {
    const calls = messages.filter(m => m.role === 'tool');
    if (calls.length === 1 && messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(root))) {
      // Resume from the child's own read, independently of the dispatch result.
      const { id } = JSON.parse(readFileSync(path.join(dir, 'events'), 'utf8').split('\n')[1]);
      return send('general', resumed, id);
    }
    return;
  }
  if (text.includes(root)) return send('general', direct);
  if (text.includes(resumed)) return send('explore', nested);
  if (text.includes(direct) || text.includes(nested)) return ['read', { path: 'marker.txt' }, 'call_read'];
}

function configure(dir, write) {
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  write('.aidrian/config.json', { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } });
  const config = JSON.parse(readFileSync(path.join(dir, 'opencode.json')));
  config.plugins.push(fileURLToPath(new URL('../plugins/aidrian/', import.meta.url)));
  write('opencode.json', config);
  writeFileSync(path.join(dir, 'marker.txt'), 'ok');
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'role-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const session = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, sessionID, id: session.id, parentID: session.parentID,
          role: session.agent, agent, tool, target: input.agent, resume: input.sessionID };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
      await ctx.tool.hook('execute.after', async ({ tool, sessionID, input, status, result }) => {
        if (tool !== 'subagent') return;
        const row = { sessionID, target: input.agent, resume: input.sessionID, status,
          outputID: result?.output?.sessionID, metadataID: result?.metadata?.sessionID };
        appendFileSync(${JSON.stringify(path.join(dir, 'results'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

export function verify(events) {
  assert.equal(events.length, 5);
  const version = proofVersion(events[0].version);
  const [root, child, , , leaf] = events.map(row => row.sessionID);
  for (const id of [root, child, leaf]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set([root, child, leaf]).size, 3);
  const build = { version, sessionID: root, id: root, agent: 'build', tool: 'subagent', target: 'general' };
  const general = { version, sessionID: child, id: child, parentID: root, agent: 'general' };
  const expected = [build, { ...general, tool: 'read' }, { ...build, resume: child },
    { ...general, tool: 'subagent', target: 'explore' },
    { version, sessionID: leaf, id: leaf, parentID: child, agent: 'explore', tool: 'read' }];
  assert.deepEqual(events.map(({ role, ...row }) => row), expected);
  const roles = events.map(({ role, agent }) => role === agent ? agent : role === undefined ? 'absent' : 'mismatch');
  // OpenCode 2.6.6 omits session.agent for the default build root on both dispatches.
  const anonymousRoot = roles[0] === 'absent' && roles[2] === 'absent';
  if (roles.some((role, i) => role !== expected[i].agent && !(anonymousRoot && expected[i].id === root))) {
    throw new RoleError(`OpenCode ${version}: IDs and event callers verified; session.agent (root, direct, resume caller, resumed child, nested): ${roles.join(', ')}`);
  }
  return { version, rootRole: roles[0] };
}

class RoleError extends Error {}

export function verifyResults(events, results) {
  const [root, child, , , leaf] = events;
  const expected = (caller, target) => ({ sessionID: caller.id, target: target.agent,
    status: 'completed', outputID: target.id, metadataID: target.id });
  assert.deepEqual(results, [expected(root, child), { ...expected(root, child), resume: child.id }, expected(child, leaf)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    let project;
    const { version, rootRole } = await run({ configure(dir, write) {
      project = dir;
      configure(dir, write);
    }, turn: (body, root) => turn(body, root, project), verify(_, events, load) {
      const observed = verify(events);
      verifyResults(events, load('results').trim().split('\n').map(JSON.parse));
      const rows = load('records/dispatch-log.jsonl').trim().split('\n').map(JSON.parse).filter(row => row.event === 'dispatch');
      assert.ok(rows.every(row => row.session_id === events[0].sessionID));
      assert.equal(rows.length, 3);
      assert.ok(rows.every(row => row.background === true && row.status === 'async_launched'));
      for (const row of rows) assert.equal(row.agent_id, events[row.agent_type === 'general' ? 1 : 4].id);
      assert.deepEqual(rows.map(row => [row.dispatcher, row.agent_type, row.main_thread, row.resumed]).sort(), [
        ['general', 'explore', false, false], ['main', 'general', true, false], ['main', 'general', true, true],
      ]);
      return observed;
    } });
    console.log(`OpenCode ${version}: execute.after result.output.sessionID and result.metadata.sessionID matched session.get for fresh, resumed and nested dispatches. Root event build → general twice (root session.agent: ${rootRole}). Direct and resumed session.agent: general → nested explore (session.agent: explore).`);
  } catch (error) {
    console.error(error instanceof RoleError ? error.message : 'OpenCode standalone role proof failed before role comparison.');
    process.exitCode = 1;
  }
}
