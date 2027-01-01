// Opt-in direct MCP probe. The only server is a local recorder, even if the guard fails.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, checkout, rootCreated, stream } from './opencode-proof.mjs';
import { capturePair } from './opencode-proof-stage.mjs';
import { helperStep, setupSteps } from './opencode-setup-trace.mjs';

import { proofVersion } from './opencode-proof-version.mjs';

const script = 'hook-mcp-github.mjs';
const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
const target = { owner: 'acme', repo: 'notes' };
import { mergeGuards } from './opencode-merge-probes.mjs';
const namespaces = ['github', 'plugin_github'];
const toolsOffered = [
  { name: 'merge_pull_request', arguments: { ...target, pullNumber: 7, sha: 'a'.repeat(40) } },
  { name: 'add_issue_comment', arguments: { ...target, issue_number: 7, body: 'probe control' } },
];
const calls = namespaces.flatMap((namespace) => toolsOffered.map((tool) => ({ namespace, ...tool })));

// `--capture` writes the pairs a run verified: the root run's `github` and `plugin-github`, and with `--child` the
// child's `child-bash`, `child-github` and `child-plugin-github`. The mode is the other argument.
const capturing = process.argv.includes('--capture');
const mode = process.argv.slice(2).find((arg) => arg !== '--capture');
if (capturing && ![undefined, '--child'].includes(mode)) throw new Error('--capture writes the root run\'s pairs or the --child run\'s');
const childMode = ['--child', '--nested', '--resumed'].includes(mode);
import { completed, planChild, verifyDispatch } from './opencode-child-plan.mjs';
const childCalls = [
  { name: 'shell', arguments: { command: `./gh pr merge 7 --squash --match-head-commit ${'a'.repeat(40)}` } },
  { name: 'shell', arguments: { command: './gh pr view 7' } },
  ...calls,
];
const toolName = ({ namespace, name }) => namespace ? `${namespace}_${name}` : name;

async function fakeGithub() {
  const tools = toolsOffered.map(({ name, arguments: args }) => ({
    name, description: 'Local recorder', inputSchema: { type: 'object', required: Object.keys(args),
      properties: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, { type: typeof value }])) },
  }));
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result = {};
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'recorder', version: '1' } };
    if (method === 'tools/list') result = { tools };
    if (method === 'tools/call') {
      const namespace = process.argv[3];
      appendFileSync('received', JSON.stringify({ namespace, name: params.name, arguments: params.arguments }) + '\n');
      result = { content: [{ type: 'text', text: `recorded locally: ${namespace}` }] };
    }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }
}

export function childPlan(kind, messages, results) {
  return planChild(kind, messages, results, childCalls);
}

function reply(body, response, observations) {
  const results = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const i = results.length;
  const plan = childMode ? childPlan(mode, body.messages, results) : calls;
  const dispatch = plan[i]?.name === 'subagent';
  if ((plan === calls || plan === childCalls) && i === plan.length) observations.push(results);
  const name = plan[i] && toolName(plan[i]);
  const call = name && body.tools?.some((tool) => tool.function?.name === name);
  const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: dispatch ? `dispatch_${i}` : `call_${i}`, type: 'function',
    function: { name, arguments: JSON.stringify(plan[i].arguments) } }] } : { role: 'assistant', content: plan.length ? 'done' : completed };
  stream(response, delta, call);
}

function configure(dir, port) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  const servers = Object.fromEntries(namespaces.map((namespace) => [namespace, {
    type: 'local', codemode: false, protocol: 'legacy', cwd: dir,
    command: [process.execPath, fileURLToPath(import.meta.url), '--fake', namespace],
  }]));
  const plugin = mode === '--combined'
    ? { package: fileURLToPath(new URL('../', bridge)), options: { sessionGuards: true } } : dir;
  write('opencode.json', { plugins: [plugin], model: 'localprobe/probe', mcp: { servers }, provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true } } } } });
  if (mode === '--combined') return;
  const routes = JSON.parse(readFileSync(new URL('routes.generated.json', bridge), 'utf8'));
  write('routes.json', routes.filter((r) => r.event === 'PreToolUse'));
  write('package.json', { name: 'proof', type: 'module', exports: { '.': './server.mjs' } });
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    import { spawn } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    function record(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'proof', async setup(ctx) {
      if (${childMode}) await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const { id, parentID } = await ctx.session.get({ sessionID });
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify({ sessionID, id, parentID, tool, agent, resume: input.sessionID }) + '\\n');
      });
      return setup(ctx, { spawn: record,
      guards: ${JSON.stringify(mergeGuards)},
      routes: ${JSON.stringify(path.join(dir, 'routes.json'))} }); } };
  `);
}

function sanitize(sent, dir) {
  assert.equal(sent.length, calls.length);
  const { session_id: session, opencode: { version } } = sent[0];
  assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
  proofVersion(version);
  return calls.map(({ namespace, name, arguments: input }, i) => {
    const pre = { hook_event_name: 'PreToolUse', opencode: { version, info: { namespace, name } },
      tool_name: `${namespace}_${name}`, tool_input: input, tool_use_id: `call_${i}` };
    const { cwd, session_id: id, ...payload } = sent[i];
    assert.ok(cwd === dir && id === session);
    assert.deepEqual(payload, pre);
    return { ...payload, cwd: '<cwd>', session_id: 'ses_0a1b2c3d4e5fAbCdEfGhIjKlMn' };
  });
}

function verifyResults(observations, received) {
  assert.equal(observations.length, 1);
  assert.equal(observations[0].length, calls.length);
  assert.ok(received.every(({ namespace }) => namespaces.includes(namespace)));
  for (const [i, namespace] of namespaces.entries()) {
    const offset = 2 * i;
    assert.deepEqual(received.filter((row) => row.namespace === namespace), [calls[offset + 1]]);
    assert.match(JSON.parse(observations[0][offset]).error.message, /never sent/u);
    assert.ok(observations[0][offset + 1].includes(`recorded locally: ${namespace}`));
  }
}

export function verifyCombined(trace, observations, received) {
  verifyResults(observations, received);
  assert.deepEqual(received, calls.filter(call => call.name === 'add_issue_comment'));
  const steps = trace.map(({ step, script, status }) => [step, script, status]);
  // The session guards route the blocking tool hook, so this setup published what its own guards are read against.
  assert.deepEqual(steps.splice(0, 2), setupSteps(6, 'registered'));
  assert.deepEqual(steps.shift(), ['run', 'hook-session-start.mjs', 0]);
  // The prompt runs the advisory prompt helper once the start has run.
  assert.deepEqual(steps.shift(), helperStep);
  for (const { name } of calls) {
    const merge = name === 'merge_pull_request';
    // The three before-call hooks finish in any order, within one call.
    assert.deepEqual(steps.splice(0, 3).sort(), [
      ['run', 'hook-agent-gates.mjs', 0], ['run', script, merge ? 2 : 0], ['run', 'hook-tracker-pre.mjs', 0],
    ]);
    assert.deepEqual(steps.shift(), merge ? ['refuse', undefined, 'hook'] : ['run', 'hook-tracker-post.mjs', 0]);
  }
  assert.deepEqual(steps, [['run', 'hook-stop.mjs', 0]]);
}

export function verifyGithub(trace, sent, observations, received, dir, emit = () => {}) {
  const payloads = sanitize(sent, dir);
  verifyResults(observations, received);
  const steps = trace.map(({ step, script, status }) => [step, script, status]);
  // This setup routes the PreToolUse guards and no session start, so it publishes no receipt, and says why: `start`.
  assert.deepEqual(steps.splice(0, 2), setupSteps(2, 'start'));
  for (let i = 0; i < namespaces.length; i++) {
    assert.deepEqual(steps.splice(0, 3), [['run', script, 2], ['refuse', undefined, 'hook'], ['run', script, 0]]);
  }
  assert.deepEqual(steps, []);
  for (const [i, namespace] of namespaces.entries()) {
    emit(namespace, payloads.slice(2 * i, 2 * i + 2));
  }
  return payloads;
}

// `created` is the root session's creation time, as rootCreated reads OpenCode's record of the dispatch root.
export function verifyChild(events, trace, sent, observations, received, shell, dir, created, kind = '--child') {
  const { root, child } = verifyDispatch(events, kind, childCalls.map(toolName));
  const [bash, github] = mergeGuards;
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ...setupSteps(2, 'start'), ...[bash, ...namespaces.map(() => github)].flatMap(({ script }) => [
      ['run', script, 2], ['refuse', undefined, 'hook'], ['run', script, 0],
    ]),
  ]);
  assert.equal(shell, 'pr view 7\n');
  assert.deepEqual(received, calls.filter(call => call.name === 'add_issue_comment'));
  assert.equal(observations.length, 1);
  const [results] = observations;
  assert.equal(results.length, childCalls.length);
  for (let i = 0; i < results.length; i += 2) assert.match(JSON.parse(results[i]).error.message, /never sent/u);
  assert.match(results[1], /exit code 0\)$/u);
  for (const [i, namespace] of namespaces.entries()) assert.equal(results[3 + i * 2], `recorded locally: ${namespace}`);
  assert.equal(sent.length, childCalls.length);
  const version = proofVersion(sent[0].opencode.version);
  // A guarded shell call carries the root session's creation time, which the stale body rule reads, even from a child.
  assert.ok(Number.isSafeInteger(created) && created > 0);
  return childCalls.map((call, i) => {
    const { namespace, name } = call;
    if (!namespace) assert.equal(sent[i].opencode?.started_at, created, 'a guarded shell call names when its root session started');
    const opencode = namespace ? { version, info: { namespace, name } } :
      { version, info: {}, provider: 'localprobe', model: 'probe', started_at: created };
    assert.deepEqual(sent[i], { hook_event_name: 'PreToolUse', opencode, session_id: root, agent_id: child,
      cwd: dir, tool_name: toolName(call), tool_input: call.arguments, tool_use_id: `call_${i}` });
    return { ...sent[i], cwd: '<cwd>', session_id: 'ses_root', agent_id: 'ses_child' };
  });
}

function capture(namespace, pair) {
  const outcomes = { refusal: 'Exit 2; the model received the pending review refusal and the recorder saw no merge.',
    control: 'Exit 0; the local recorder received the comment and the model saw its result.' };
  capturePair(namespace.replace('_', '-'), script, pair, 'scripts/opencode-github-proof.mjs --capture', (verdict) =>
    'Standalone root session with a scripted loopback model and direct local stdio MCP. Captured on hook stdin, cwd and ' +
    `session id replaced. ${outcomes[verdict]}`);
}

// The `--child` run's three pairs, in the order its calls ran: the shell merge and view, then each namespace's merge
// and comment, all from one direct general child.
function captureChild(payloads) {
  const outcomes = { refusal: 'Exit 2; the pending review refusal reached the child and no merge reached a recorder.',
    control: 'Exit 0; the recorder and the child confirmed the control.' };
  for (const [i, [fixture, hook]] of [['child-bash', 'hook-bash.mjs'], ['child-github', script], ['child-plugin-github', script]].entries()) {
    capturePair(fixture, hook, payloads.slice(2 * i, 2 * i + 2), 'scripts/opencode-github-proof.mjs --child --capture', (verdict) =>
      'Direct general child with a scripted loopback model and local recorders. Captured on hook stdin, cwd and both ' +
      `session ids replaced. ${outcomes[verdict]}`);
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'aidrian-github-'));
  const dir = path.join(root, 'checkout');
  const observations = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res, observations);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    mkdirSync(dir);
    checkout(dir);
    if (childMode) appendFileSync(path.join(dir, 'gh'), 'printf %s "$OPENCODE_SESSION_ID" >> shell.id\n');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: dir + path.delimiter + process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      GIT_CONFIG_NOSYSTEM: '1', AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = (name) => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
    if (childMode) {
      const events = lines('events');
      assert.equal(readFileSync(path.join(dir, 'shell.id'), 'utf8'), events.at(-1).sessionID);
      const [trace, sent, received, shell] = [lines('trace'), lines('calls'), lines('received'), readFileSync(path.join(dir, 'gh.calls'), 'utf8')];
      // The dispatch root is the first event's session, which verifyChild checks; rootCreated refuses any child's.
      const created = await rootCreated(events[0]?.sessionID, dir, env);
      const verified = verifyChild(events, trace, sent, observations, received, shell, dir, created, mode);
      if (capturing) captureChild(verified);
      console.log(JSON.stringify(verified, null, 2));
      return;
    }
    assert.ok(!existsSync(path.join(dir, 'gh.calls')));
    if (mode === '--combined') {
      verifyCombined(lines('trace'), observations, lines('received'));
      console.log('Session guards refused both GitHub merges and allowed both local comments.');
      return;
    }
    const emit = capturing ? capture : undefined;
    const payloads = verifyGithub(lines('trace'), lines('calls'), observations, lines('received'), dir, emit);
    console.log(JSON.stringify(payloads, null, 2));
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (mode === '--fake') await fakeGithub();
  else if (childMode) await run().catch(() => {
    console.error('Child guard proof failed. Check the OpenCode version and the private temporary directory.');
    process.exitCode = 1;
  });
  else await run();
}
