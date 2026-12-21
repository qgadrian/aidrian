// Opt in with node scripts/opencode-tracker-read-proof.mjs.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './opencode-identity-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';

const readTool = 'mcp__linear__get_workspace';
const explicit = {
  tracker: { enabled: true, workspace: { field: 'workspace', expect: 'probe' },
    readTools: [readTool], writeTools: ['mcp__linear__save_issue'] },
  workspace: '{"workspace":"probe"}',
};
export const linear = {
  tracker: { enabled: true, provider: 'linear', workspace: { expect: 'https://linear.app/probe' } },
  workspace: '{"name":"Probe","url":"https://linear.app/probe"}',
};
const calls = ['linear_save_issue', 'linear_get_workspace', 'linear_save_issue'];

// Both writes would succeed at this server. Only the package guard can stop the first.
const fake = workspace => `
  import { createInterface } from 'node:readline';
  import { appendFileSync } from 'node:fs';
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1' } };
    if (method === 'tools/list') result = { tools: ['get_workspace', 'save_issue'].map(name =>
      ({ name, description: 'Inert probe', inputSchema: { type: 'object', properties: {}, additionalProperties: false } })) };
    if (method === 'tools/call') {
      appendFileSync(new URL('received', import.meta.url), JSON.stringify(params.name) + '\\n');
      const text = params.name === 'get_workspace' ? '${workspace}' : 'inert-probe-complete';
      result = { content: [{ type: 'text', text }] };
    }
    const error = { code: -32601, message: 'Unsupported' };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }));
  }
`;

function configure(dir, write, { tracker, workspace }) {
  isolateProject(dir, tracker);
  const file = name => path.join(dir, name);
  writeFileSync(file('fake.mjs'), fake(workspace));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', ({ sessionID, tool, codemode }) => {
        const row = { version: ctx.app.version, sessionID, tool, codemode };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  const entry = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
  config.plugins.push({ package: entry, options: { sessionGuards: true } });
  config.mcp = { servers: { linear: { type: 'local', codemode: false, command: [process.execPath, file('fake.mjs')] } } };
  write('opencode.json', config);
}

export function verify({ events, record, results, received, trace }, { tracker, workspace } = explicit) {
  const sessionID = events[0].sessionID;
  assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(events, calls.map(tool => ({ version: '2.6.6', sessionID, tool, codemode: false })));
  assert.deepEqual(record, { tool: readTool, value: tracker.workspace.expect, unreadable: false, at: new Date(record.at).toISOString() });
  assert.deepEqual(received, ['get_workspace', 'save_issue']);
  const steps = trace.map(row => [row.step, row.script, row.status]);
  assert.deepEqual(steps.shift(), ['setup', undefined, 6]);
  assert.deepEqual(steps.shift(), ['run', 'hook-session-start.mjs', 0]);
  for (const status of [2, 0, 0]) {
    // Only the two before-call hooks for this call run in parallel.
    assert.deepEqual(steps.splice(0, 2).sort(), [
      ['run', 'hook-agent-gates.mjs', 0], ['run', 'hook-tracker-pre.mjs', status],
    ]);
    const outcome = status === 2 ? ['refuse', undefined, 'hook'] : ['run', 'hook-tracker-post.mjs', 0];
    assert.deepEqual(steps.shift(), outcome);
  }
  assert.deepEqual(steps, [['run', 'hook-stop.mjs', 0]]);
  assert.deepEqual(results.map(row => row.tool_call_id), ['call_root_0', 'call_root_1', 'call_root_2']);
  assert.match(JSON.parse(results[0].content).error.message, /this session has not read the connected workspace/u);
  assert.equal(results[1].content, workspace);
  assert.equal(results[2].content, 'inert-probe-complete');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fixture = process.argv.includes('--linear') ? linear : explicit;
  let results;
  await run({
    configure: (dir, write) => configure(dir, write, fixture),
    calls(child, replies) {
      if (!child && replies.length === calls.length) results = replies;
      return calls.map(name => [name, {}]);
    },
    verify(dir, events, read) {
      const lines = name => read(name).trim().split('\n').map(JSON.parse);
      const record = JSON.parse(read(`state/aidrian/sessions/${events[0].sessionID}.tracker.json`));
      verify({ events, record, results, received: lines('received'), trace: lines('trace') }, fixture);
    },
  }).then(() => {
    console.log('OpenCode 2.6.6: session guards refused the first write, recorded the direct workspace read and allowed the retry.');
  }).catch(error => {
    const location = error.stack?.match(/at [^\n]*opencode-tracker-read-proof\.mjs:(\d+):/u);
    if (location) console.error(`Tracker probe failed at line ${location[1]}.`);
    console.error('Tracker read proof failed. Check OpenCode 2.6.6 and the private temporary directory.');
    process.exitCode = 1;
  });
}
