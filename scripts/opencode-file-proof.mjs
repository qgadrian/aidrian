// The default observer registers no route. --write-guard uses the bridge in a disposable project, and with --capture
// writes its root calls as the `write`, `edit` and `patch` pairs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { completed, planChild, verifyDispatch } from './opencode-child-plan.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { capturePair } from './opencode-proof-stage.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { setupSteps } from './opencode-setup-trace.mjs';

const modes = ['--child', '--nested', '--resumed'].filter(flag => process.argv.includes(flag));
const [mode] = modes;
const childMode = Boolean(mode);
const guard = childMode || process.argv.includes('--write-guard');
const capturing = process.argv.includes('--capture');
if (capturing && (childMode || !guard)) throw new Error('--capture writes the pairs of --write-guard alone');
function patch(prefix, term) {
  return ['patch', { patchText: `*** Begin Patch
*** Add File: ${prefix}-first.md
+first
*** Add File: ${prefix}-second.md
+${term}
*** End Patch` }];
}
export const writePair = [
  ['write', { path: 'refused.md', content: 'organisation\n' }],
  ['write', { path: 'allowed.md', content: 'organization\n' }],
];
const guarded = [
  ...writePair,
  ['read', { path: 'untouched.md' }],
  ['read', { path: 'edited.md' }],
  ['edit', { path: 'untouched.md', oldString: 'before', newString: 'organisation' }],
  ['edit', { path: 'edited.md', oldString: 'before', newString: 'organization' }],
  patch('blocked', 'organisation'),
  patch('applied', 'organization'),
];
const calls = guard ? guarded : [
  ['read', { path: 'target.md' }],
  ['edit', { path: 'target.md', oldString: 'before', newString: 'after' }],
  ['write', { path: 'written.md', content: 'written\n' }],
  ['patch', { patchText: '*** Begin Patch\n*** Add File: added.md\n+added\n*** End Patch' }],
];

// OpenCode offers patch instead of edit and write for the second local model id.
const guardSequences = new Map([['probe', [0, 1, 2, 3, 4, 5]], ['gpt-5', [6, 7]]]);
const sequences = guard ? guardSequences
  : new Map([['probe', [0, 1, 2]], ['gpt-5', [3]]]);
const observations = [];
let readConfirmed = false;
function reply(body, res) {
  const results = body.messages.filter((m) => m.role === 'tool');
  const sequence = sequences.get(body.model);
  const replies = results.map(m => m.content);
  const plan = childMode ? planChild(mode, body.messages, replies, sequence) : sequence;
  const leaf = plan === sequence;
  const i = plan?.[results.length];
  if (leaf && guard && results.length === sequence?.length) observations.push(replies);
  if (!guard && i === 1 && results[0].content.includes('before')) readConfirmed = true;
  const [name, input] = leaf ? calls[i] ?? [] : [i?.name, i?.arguments];
  const offered = name && body.tools?.some(tool => tool.function?.name === name);
  const id = leaf ? `call_${i}` : results.length ? 'resume' : 'dispatch';
  const delta = offered ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
    function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: plan?.length === 0 ? completed : 'done' };
  stream(res, delta, offered);
}

export function setupTermsProject(dir) {
  for (const file of ['untouched.md', 'edited.md']) writeFileSync(path.join(dir, file), 'before\n');
  const folder = path.join(dir, '.aidrian');
  mkdirSync(folder);
  writeFileSync(path.join(folder, 'config.json'), JSON.stringify({ version: 1, terms: { file: '.aidrian/terms.json' } }));
  writeFileSync(path.join(folder, 'terms.json'), JSON.stringify({ version: 1, rules: [
    { id: 'spelling', paths: ['**/*.md'], terms: { organisation: 'organization' } },
  ] }));
}

function configure(dir, port) {
  const lib = new URL('../plugins/aidrian/', import.meta.url);
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  write('opencode.json', { plugins: [dir], provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' }, models: { probe: { name: 'probe', tool_call: true }, 'gpt-5': { name: 'gpt-5', tool_call: true } } } } });
  write('package.json', { name: 'file-proof', type: 'module', exports: { '.': './server.mjs' } });
  if (guard) {
    setupTermsProject(dir);
    const routes = JSON.parse(readFileSync(new URL('opencode/routes.generated.json', lib)));
    write('routes.json', routes.filter((route) => route.event === 'PreToolUse' && route.script === 'hook-write.mjs'));
    writeFileSync(path.join(dir, 'server.mjs'), `
      import { setup } from ${JSON.stringify(new URL('opencode/bridge.mjs', lib))};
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
      export default { id: 'file-proof', async setup(ctx) {
        if (${childMode}) await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, id, input }) => {
          const session = await ctx.session.get({ sessionID });
          const row = { sessionID, session: session.id, parent: session.parentID, tool, agent, id, target: input.agent, resume: input.sessionID };
          appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
        });
        return setup(ctx, { spawn: record,
          guards: [{ event: 'PreToolUse', script: 'hook-write.mjs', fixture: 'write' }],
          routes: ${JSON.stringify(path.join(dir, 'routes.json'))} });
      } };
    `);
    return;
  }
  writeFileSync(path.join(dir, 'target.md'), 'before\n');
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { infoRead } from ${JSON.stringify(new URL('lib/hosts/opencode-names.mjs', lib))};
    import { markOf } from ${JSON.stringify(new URL('opencode/call.mjs', lib))};
    export default { id: 'file-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async (event) => {
        const pre = { hook_event_name: 'PreToolUse', opencode: markOf(ctx, { info: infoRead(event.info) }),
          session_id: event.sessionID, cwd: ctx.location.directory, tool_name: event.tool,
          tool_input: event.input, tool_use_id: event.id };
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, JSON.stringify(pre) + '\\n');
      });
    } };
  `);
}

// Separate standalone roots for the two model tool sets. Match every child event,
// including the reads before editing, to the host's session lookup and hook stdin.
export function verifyChildren(events, rows, kind = '--child') {
  const ids = new Set();
  let offset = 0;
  let hook = 0;
  for (const sequence of guardSequences.values()) {
    const count = kind === '--child' ? 1 : 2;
    const group = events.slice(offset, offset + count + sequence.length);
    offset += group.length;
    // The file observer's id is the tool call id; session is the host lookup result.
    const sessions = group.map(({ id, target, session, parent, ...event }, i) => {
      assert.equal(target, i < count ? 'general' : undefined);
      const dispatch = i === 1 && kind === '--resumed' ? 'resume' : 'dispatch';
      assert.equal(id, i < count ? dispatch : `call_${sequence[i - count]}`);
      return { ...event, id: session, ...(parent === undefined ? {} : { parentID: parent }) };
    });
    const { root, child } = verifyDispatch(sessions, kind, sequence.map(index => guarded[index][0]));
    for (const id of new Set(sessions.map(event => event.sessionID))) {
      assert.ok(!ids.has(id));
      ids.add(id);
    }
    for (const index of sequence) {
      const [tool] = guarded[index];
      const id = `call_${index}`;
      if (tool === 'read') continue;
      const row = rows[hook++];
      assert.deepEqual([row.session_id, row.agent_id, row.tool_name, row.tool_use_id], [root, child, tool, id]);
    }
  }
  assert.equal(events.length, offset);
  assert.equal(rows.length, hook);
}

async function run() {
  assert.ok(modes.length <= 1);
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-file-proof-'));
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    for (const model of sequences.keys()) {
      await promisify(execFile)('opencode', ['run', '--standalone', '-m', `localprobe/${model}`, 'Run the probe'],
        { cwd: dir, env, timeout: 45000 });
    }
    const read = (file) => readFileSync(path.join(dir, file), 'utf8');
    const rows = read('calls').trim().split('\n').map(JSON.parse);
    if (childMode) verifyChildren(read('events').trim().split('\n').map(JSON.parse), rows, mode);
    const recorded = calls.filter(([name]) => !guard || name !== 'read');
    assert.equal(rows.length, recorded.length);
    const captured = capturing ? filePairs(rows, dir) : null;
    for (const [i, [name]] of recorded.entries()) {
      const verdict = i % 2 ? 'control' : 'refusal';
      const fixture = guard ? `${name}-${verdict}` : `file-${name}`;
      const pre = captured ? captured[i] :
        JSON.parse(readFileSync(new URL(`../test/fixtures/hosts/opencode/${fixture}.json`, import.meta.url))).pre;
      const session = rows[i].session_id;
      assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
      if (name === 'patch') assert.notEqual(session, rows[0].session_id);
      else assert.equal(session, rows[0].session_id);
      assert.deepEqual(rows[i], { ...pre, cwd: dir, session_id: session, ...(childMode ? { agent_id: rows[i].agent_id } : {}) });
    }
    if (guard) {
      const trace = read('trace').trim().split('\n').map(JSON.parse);
      verifyWrite(trace, observations, dir);
      if (captured) capture(captured);
      console.log(`OpenCode ${mode?.slice(2) ?? 'root'} write, edit and two-file patch refusals and controls verified.`);
      return;
    }
    assert.ok(readConfirmed);
    assert.equal(read('target.md'), 'after\n');
    assert.equal(read('written.md'), 'written\n');
    assert.equal(read('added.md'), 'added\n');
    console.log('OpenCode read, edit, write and patch inputs and file contents verified.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

// The root calls of a --write-guard run as the fixtures hold them, refusal then control for each tool, in the order the
// calls ran: each is the call this probe sent, in the shape the bridge sends a built-in file tool's call, with its
// folder and session replaced. A call of any other shape throws.
export function filePairs(rows, dir) {
  const version = proofVersion(rows[0]?.opencode?.version);
  const sent = guarded.map((call, index) => [index, ...call]).filter(([, name]) => name !== 'read');
  assert.equal(rows.length, sent.length);
  return sent.map(([index, name, input], i) => {
    const { cwd, session_id: session, ...payload } = rows[i];
    assert.ok(cwd === dir && /^ses_[a-zA-Z0-9]+$/u.test(session));
    assert.deepEqual(payload, { hook_event_name: 'PreToolUse', opencode: { version, info: {} }, tool_name: name,
      tool_input: input, tool_use_id: `call_${index}` });
    return { ...payload, session_id: '<session>', cwd: '<cwd>' };
  });
}

function capture(pairs) {
  const outcomes = {
    write: { refusal: 'Exit 2; the model received the terms refusal and refused.md remained absent.',
      control: 'Exit 0; the model received success and allowed.md held the replacement.' },
    edit: { refusal: 'Exit 2, original unchanged.', control: 'Exit 0, replacement written.' },
    patch: { refusal: 'Exit 2, neither file created.', control: 'Exit 0, both files created.' },
  };
  for (const [i, name] of ['write', 'edit', 'patch'].entries()) {
    capturePair(name, 'hook-write.mjs', pairs.slice(2 * i, 2 * i + 2), 'scripts/opencode-file-proof.mjs --write-guard --capture',
      (verdict) => `Standalone root session with a scripted loopback model${name === 'patch' ? ', whose gpt-5 id offers patch' : ''}. ` +
        `Captured on hook-write.mjs stdin through the bridge test entry, cwd and session id replaced. ${outcomes[name][verdict]}`);
  }
}

// Each of the two runs sets the bridge up once. It routes the write guard and no session start, so it publishes no
// receipt, and says why: `start`.
export const WRITE_SETUP = setupSteps(2, 'start');

export function verifyWrite(trace, results, dir) {
  const pair = [['run', 'hook-write.mjs', 2], ['refuse', undefined, 'hook'], ['run', 'hook-write.mjs', 0]];
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ...WRITE_SETUP, ...pair, ...pair, ...WRITE_SETUP, ...pair,
  ]);
  verifyFileEffects(results, dir);
}

export function verifyFileEffects(results, dir) {
  assert.deepEqual(results.map((session) => session.length), [6, 2]);
  const [direct, patched] = results;
  for (const [result, file] of [[direct[0], 'refused.md'], [direct[4], 'untouched.md'], [patched[0], 'blocked-second.md']]) {
    const { message } = JSON.parse(result).error;
    assert.match(message, /^Blocked: this write adds 1 banned term/u);
    assert.ok(message.includes(`${file}:1: "organisation" -> use "organization"`));
  }
  assert.equal(direct[1], 'Created file successfully: allowed.md');
  assert.equal(direct[5], 'Edited edited.md (1 replacement)');
  assert.equal(patched[1], 'Success. Updated the following files:\nA applied-first.md\nA applied-second.md');
  for (const file of ['refused.md', 'blocked-first.md', 'blocked-second.md']) {
    assert.equal(lstatSync(path.join(dir, file), { throwIfNoEntry: false }), undefined, file);
  }
  const read = (file) => readFileSync(path.join(dir, file), 'utf8');
  assert.equal(read('untouched.md'), 'before\n');
  assert.equal(read('applied-first.md'), 'first\n');
  for (const file of ['allowed.md', 'edited.md', 'applied-second.md']) assert.equal(read(file), 'organization\n', file);
}

if (process.argv[1] === import.meta.filename) {
  try {
    await run();
  } catch {
    console.error('OpenCode file proof failed. Check the private temporary directory and OpenCode version.');
    process.exitCode = 1;
  }
}
