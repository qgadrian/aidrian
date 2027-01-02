// Opt in with node scripts/opencode-codemode-proof.mjs.
//
// What session guards do with a call made inside Code Mode, on an unmodified install with `sessionGuards: true`. The
// model makes one `execute` call, whose program writes to an inert tracker server before it read the workspace, reads
// it, writes again, then starts an OpenCode session, lists its worktrees, and searches its models, three tools no
// standard name stands for. The proof holds that the outer `execute` ran no route and was refused nothing, that each inner
// call reached execute.before in code mode under its own name with the program's own arguments, that the tracker guard
// judged each of them as it judges a direct call (lib/tracker-guard.mjs): the first write refused before the server saw
// it, the read and the retry allowed, the session start and the worktree list refused by name, the model search
// refused as an unidentified tool, and that the program read each
// refusal as a thrown error. Two more runs turn on `codemode_agents`, then `full_codemode`, and hold that the bridge
// refused the wrapper itself. `node scripts/opencode-codemode-proof.mjs --record` also writes the run to
// test/fixtures/opencode-codemode-proof.json and the flagged runs to test/fixtures/opencode-codemode-flagged.json,
// which the test holds the verifiers to.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { run } from './opencode-identity-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';
import { failedStage, stage } from './opencode-proof-stage.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

const tracker = { enabled: true, workspace: { field: 'workspace', expect: 'probe' },
  readTools: ['mcp__linear__get_workspace'], writeTools: ['mcp__linear__save_issue'] };
const workspace = '{"workspace":"probe"}';
export const PROGRAM = [
  'const out = [];',
  'try { out.push(await tools.linear.save_issue({ title: "first" })); } catch (error) { out.push({ refused: String(error?.message ?? error) }); }',
  'out.push(await tools.linear.get_workspace({}));',
  'out.push(await tools.linear.save_issue({ title: "retry" }));',
  'try { out.push(await tools.opencode.session.create({ title: "start" })); } catch (error) { out.push({ reserved: String(error?.message ?? error) }); }',
  'try { out.push(await tools.opencode.worktree_list({})); } catch (error) { out.push({ reserved: String(error?.message ?? error) }); }',
  'try { out.push(await tools.opencode.models({})); } catch (error) { out.push({ unknown: String(error?.message ?? error) }); }',
  'return out;',
].join('\n');

// Both writes would succeed at this server. Only the package guard can stop the first.
const fake = `
  import { createInterface } from 'node:readline';
  import { appendFileSync } from 'node:fs';
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1' } };
    if (method === 'tools/list') result = { tools: ['get_workspace', 'save_issue'].map(name =>
      ({ name, description: 'Inert probe', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } })) };
    if (method === 'tools/call') {
      appendFileSync(new URL('received', import.meta.url), JSON.stringify([params.name, params.arguments?.title ?? null]) + '\\n');
      const text = params.name === 'get_workspace' ? '${workspace}' : 'inert-probe-complete';
      result = { content: [{ type: 'text', text }] };
    }
    const error = { code: -32601, message: 'Unsupported' };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }));
  }
`;

function configure(dir, write) {
  isolateProject(dir, tracker);
  const file = name => path.join(dir, name);
  writeFileSync(file('fake.mjs'), fake);
  writeFileSync(file('received'), '');
  // An observer of its own, registered before the plugin: it records what each call hands the hooks and changes nothing.
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'codemode-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', ({ tool, codemode, info, input }) => {
        const row = { version: ctx.app.version, tool, codemode, name: info?.name ?? null,
          namespace: info?.options?.namespace ?? null, title: tool === 'execute' ? null : (input?.title ?? null) };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  const entry = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
  config.plugins.push({ package: entry, options: { sessionGuards: true } });
  config.mcp = { servers: { linear: { type: 'local', command: [process.execPath, file('fake.mjs')] } } };
  write('opencode.json', config);
}

const call = (tool, title) => ({ tool, codemode: true, name: tool.slice('linear_'.length), namespace: 'linear', title });
export const CALLS = [
  { tool: 'execute', codemode: false, name: 'execute', namespace: null, title: null },
  call('linear_save_issue', 'first'), call('linear_get_workspace', null), call('linear_save_issue', 'retry'),
  { tool: 'opencode_session_create', codemode: true, name: 'create', namespace: 'opencode.session', title: 'start' },
  { tool: 'opencode_worktree_list', codemode: true, name: 'worktree_list', namespace: 'opencode', title: null },
  { tool: 'opencode_models', codemode: true, name: 'models', namespace: 'opencode', title: null },
];

// The trace rows of the guarded calls, past setup and the session's start: the wrapper skipped, then each inner call
// judged by the agent gate and the tracker guard together, the first refused and the other two run with their result,
// then OpenCode's own session create and worktree list, each refused by name (lib/hosts/opencode-names.mjs
// ownToolRefusal), and its model search, which nothing names, refused as unidentified, all before any route ran.
export function guardSteps(trace) {
  const steps = trace.map(row => [row.step, row.script, row.status]);
  const from = steps.findIndex(([step, , status]) => step === 'skip' && status === 'wrapper');
  assert.ok(from !== -1, 'the outer execute ran no route');
  assert.equal(steps.slice(0, from).filter(([step]) => step === 'refuse').length, 0, 'nothing was refused before the wrapper');
  const rest = steps.slice(from + 1);
  for (const status of [2, 0, 0]) {
    assert.deepEqual(rest.splice(0, 2).sort(), [['run', 'hook-agent-gates.mjs', 0], ['run', 'hook-tracker-pre.mjs', status]]);
    assert.deepEqual(rest.shift(), status === 2 ? ['refuse', undefined, 'hook'] : ['run', 'hook-tracker-post.mjs', 0]);
  }
  assert.deepEqual(rest.splice(0, 2), [['refuse', undefined, 'reserved'], ['refuse', undefined, 'reserved']], 'OpenCode\'s session and worktree tools are refused by name');
  assert.deepEqual(rest.shift(), ['refuse', undefined, 'unknown'], 'a tool no standard name stands for is refused inside the program too');
  // The wrapper's own after-call is skipped too, and the session stops.
  assert.deepEqual(rest, [['skip', undefined, 'wrapper'], ['run', 'hook-stop.mjs', 0]]);
}

export function verify({ events, received, trace, results }) {
  const version = stage('the tool calls', () => {
    const observed = proofVersion(events[0].version);
    assert.deepEqual(events, CALLS.map(row => ({ version: observed, ...row })));
    return observed;
  });
  stage('the calls the server received', () => assert.deepEqual(received, [['get_workspace', null], ['save_issue', 'retry']]));
  stage('the session guard trace', () => guardSteps(trace));
  stage('the result the model saw', () => {
    assert.deepEqual(results.map(row => row.tool_call_id), ['call_root_0']);
    // The program returns one slot per call, in PROGRAM's order: each answer is read in its own call's slot, so a
    // refusal that reached the program for another call, or only as text elsewhere, is no answer to this one.
    let slots;
    try {
      slots = JSON.parse(results[0].content);
    } catch {
      // A parse error quotes the text it failed on, which is the tools' own output: this one says only what failed.
      throw new Error('the program returned no JSON');
    }
    assert.ok(Array.isArray(slots) && slots.length === 6, 'the program returned one slot per call');
    const [first, read, retry, start, list, models] = slots;
    const only = (slot, key) => (slot !== null && typeof slot === 'object' && Object.keys(slot).length === 1 && typeof slot[key] === 'string' ? slot[key] : null);
    assert.match(only(first, 'refused') ?? '', /this session has not read the connected workspace/u, 'the first write was refused in its own slot');
    assert.deepEqual(read, { workspace: 'probe' }, 'the read reached the program');
    assert.equal(retry, 'inert-probe-complete', 'the retry reached the program');
    assert.match(only(start, 'reserved') ?? '', /^Blocked: aidrian refuses OpenCode's `opencode_session_create` where session guards are on: starting a session is reserved for the Human/u, 'the session start was refused to the program by name');
    assert.match(only(list, 'reserved') ?? '', /^Blocked: aidrian refuses OpenCode's `opencode_worktree_list` where session guards are on: .*`git worktree list`/u, 'the worktree list was refused to the program by name');
    assert.match(only(models, 'unknown') ?? '', /^Blocked: aidrian cannot identify this OpenCode tool/u, 'the unidentified tool was refused to the program');
  });
  return version;
}

// The same run with one Code Mode flag on through OPENCODE_FLAGS, `codemode_agents` or `full_codemode`: the bridge reads
// the flag's tool in the registry's list and refuses the wrapper, so its program never runs, no inner call reaches a
// hook, and the server sees nothing.
export function verifyFlagged({ events, received, trace, results }, flag) {
  const version = stage('the tool calls', () => {
    const observed = proofVersion(events[0].version);
    assert.deepEqual(events, [{ version: observed, ...CALLS[0] }]);
    return observed;
  });
  stage('the calls the server received', () => assert.deepEqual(received, []));
  stage('the session guard trace', () => {
    const refusals = trace.filter(row => row.step === 'refuse').map(row => row.status);
    assert.deepEqual(refusals, ['codemode']);
    assert.equal(trace.some(row => row.step === 'skip' && row.status === 'wrapper'), false);
  });
  stage('the result the model saw', () => {
    assert.deepEqual(results.map(row => row.tool_call_id), ['call_root_0']);
    assert.match(results[0].content, new RegExp(`OpenCode's ${flag} flag is on`, 'u'));
  });
  return version;
}

// The flagged runs' evidence by flag, kept for --record.
const flaggedRuns = {};

export function codemodeProbe(flag) {
  let results;
  return {
    configure,
    calls(child, replies) {
      if (!child && replies.length === 1) results = replies;
      return [['execute', { code: PROGRAM }]];
    },
    verify(dir, events, read) {
      const lines = name => read(name).trim().split('\n').filter(Boolean).map(JSON.parse);
      const trace = stage('the recorded trace', () => lines('trace').map(({ at, ...row }) => row));
      const evidence = { events, results, received: stage('the calls the server recorded', () => lines('received')), trace };
      if (flag) {
        const version = verifyFlagged(evidence, flag);
        flaggedRuns[flag] = evidence;
        return version;
      }
      const version = verify(evidence);
      if (process.argv.includes('--record')) {
        const source = `OpenCode ${version}, node scripts/opencode-codemode-proof.mjs, sessionGuards true, inert local stdio server`;
        writeFileSync(new URL('../test/fixtures/opencode-codemode-proof.json', import.meta.url), `${JSON.stringify({ source, ...evidence }, null, 2)}\n`);
      }
      return version;
    },
  };
}

// What a failed run prints: the stage it failed at, in the proof's own fixed words, and never the error's message, whose
// parse error or assertion diff can quote what the tools returned (scripts/opencode-proof-stage.mjs).
export const failureLine = (error) => `Code Mode proof failed at ${failedStage(error) ?? 'an unnamed stage'}.`;

// The host's own launch with OPENCODE_FLAGS added to the environment the identity proof builds for it.
const flagged = flag => (command, args, options) => promisify(execFile)(command, args, { ...options, env: { ...options.env, OPENCODE_FLAGS: flag } });

// The command's whole run and its failure handler; `runProof` stands in for the live run in the test.
export async function main(runProof = run) {
  try {
    const version = await runProof(codemodeProbe());
    console.log(`OpenCode ${version}: the Code Mode wrapper ran no route; inside it the tracker guard refused the first write, allowed the read and the retry, refused the session start and the worktree list by name and the unidentified model search; the server saw only the read and the retry.`);
    for (const flag of ['codemode_agents', 'full_codemode']) {
      await runProof(codemodeProbe(flag), { launch: flagged(flag) });
      console.log(`OpenCode ${version} with OPENCODE_FLAGS=${flag}: the bridge refused the wrapper, no inner call ran, and the server saw nothing.`);
    }
    if (process.argv.includes('--record')) {
      const source = `OpenCode ${version}, node scripts/opencode-codemode-proof.mjs, sessionGuards true, OPENCODE_FLAGS set per run, inert local stdio server`;
      writeFileSync(new URL('../test/fixtures/opencode-codemode-flagged.json', import.meta.url), `${JSON.stringify({ source, runs: flaggedRuns }, null, 2)}\n`);
    }
  } catch (error) {
    console.error(failureLine(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
