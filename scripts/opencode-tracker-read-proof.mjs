// Opt in with node scripts/opencode-tracker-read-proof.mjs.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './opencode-identity-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';
import { failedStage, stage } from './opencode-proof-stage.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { verifyTrackerTrace } from './opencode-tracker-trace.mjs';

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
  const version = stage('the tool calls', () => {
    const observed = proofVersion(events[0].version);
    const sessionID = events[0].sessionID;
    assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
    assert.deepEqual(events, calls.map(tool => ({ version: observed, sessionID, tool, codemode: false })));
    return observed;
  });
  stage('the workspace record', () => assert.deepEqual(record,
    { tool: readTool, value: tracker.workspace.expect, unreadable: false, at: new Date(record.at).toISOString() }));
  stage('the calls the server received', () => assert.deepEqual(received, ['get_workspace', 'save_issue']));
  stage('the session tracker guard trace', () => verifyTrackerTrace(trace, [2, 0, 0]));
  stage('the results the model saw', () => {
    assert.deepEqual(results.map(row => row.tool_call_id), ['call_root_0', 'call_root_1', 'call_root_2']);
    assert.match(JSON.parse(results[0].content).error.message, /this session has not read the connected workspace/u);
    assert.equal(results[1].content, workspace);
    assert.equal(results[2].content, 'inert-probe-complete');
  });
  return version;
}

export const trackerFailure = error => `Tracker read proof failed at ${failedStage(error) ?? 'an unnamed stage'}. ` +
  'Check stable OpenCode 2.x and the private temporary directory.';

export function trackerProbe(fixture = explicit) {
  let results;
  return {
    configure: (dir, write) => configure(dir, write, fixture),
    calls(child, replies) {
      if (!child && replies.length === calls.length) results = replies;
      return calls.map(name => [name, {}]);
    },
    verify(dir, events, read) {
      const lines = name => read(name).trim().split('\n').map(JSON.parse);
      const evidence = stage('reading the evidence files', () => ({
        record: JSON.parse(read(`state/aidrian/sessions/${events[0].sessionID}.tracker.json`)), received: lines('received'), trace: lines('trace') }));
      return verify({ events, results, ...evidence }, fixture);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fixture = process.argv.includes('--linear') ? linear : explicit;
  await run(trackerProbe(fixture)).then(version => {
    console.log(`OpenCode ${version}: session guards refused the first write, recorded the direct workspace read and allowed the retry.`);
  }).catch(error => {
    console.error(trackerFailure(error));
    process.exitCode = 1;
  });
}
