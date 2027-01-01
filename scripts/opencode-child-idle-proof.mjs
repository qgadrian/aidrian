import assert from 'node:assert/strict';
import { cliVersion, proofVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { capturePair } from './opencode-proof-stage.mjs';

const reminder = 'IDLE_RECHECK';
const prompt = 'CHILD_PROBE';
const initial = 'CHILD_INITIAL';
const revised = 'CHILD_REVISED';

const missing = 'docs/idle-proof-missing.md';

const childScript = 'hook-subagent-stop.mjs';

// The child route as the default registry holds it, for the evidence pair its fixtures carry (opencode-evidence.mjs).
export const candidate = GUARDS.find((row) => row.script === childScript);
export const replies = { '<missing_report>': `Wrote \`${missing}\`.`, '<clean_report>': initial };

// Only the first stop of each independent run is evidence. The corrected stop is never the control.
export function sanitizedStop(enabled, calls, events, dir, version) {
  proofVersion(version);
  const { sessionID, parentID } = events.find(event => event.parentID);
  const [first] = calls;
  const reply = enabled ? '<missing_report>' : '<clean_report>';
  assert.match(first.evidence_turn_id, /^msg_[a-zA-Z0-9]+$/u);
  // The child's cumulative tokens from the verified child session read, which the scripted model reports none of.
  const tokens = first.child_token_total;
  assert.ok(Number.isSafeInteger(tokens) && tokens >= 0, 'a child stop carries its token total');
  const expected = { hook_event_name: candidate.event, opencode: { version, background: [] },
    session_id: parentID, cwd: dir, stop_hook_active: false, agent_id: sessionID, agent_type: 'general',
    evidence_turn_id: first.evidence_turn_id, child_token_total: tokens, last_assistant_message: replies[reply] };
  const corrected = { ...expected, stop_hook_active: true, evidence_turn_id: null, last_assistant_message: revised };
  assert.ok(isDeepStrictEqual(calls, enabled ? [expected, corrected] : [expected]), 'Unexpected child stop stdin');
  return { ...first, session_id: 'ses_root', agent_id: 'ses_child', cwd: '<cwd>',
    evidence_turn_id: '<turn>', last_assistant_message: reply };
}

export function verifyBridge(enabled, events, requests, rows, trace) {
  const child = events.find(event => event.parentID);
  assert.ok(child);
  const dispatches = rows.filter(row => row.event === 'dispatch');
  assert.deepEqual(dispatches.map(row => [row.session_id, row.agent_id, row.agent_type, row.main_thread,
    row.resumed, row.description, row.prompt_sha256]),
  [[child.parentID, child.sessionID, 'general', true, false, 'Check idle delivery', reportHash(prompt)]]);
  const actions = trace.filter(row => row.script === childScript || row.step === 'send-back');
  assert.deepEqual(actions.map(row => [row.step, row.script, row.status]), [
    ...(enabled ? [['run', childScript, 2], ['send-back', undefined, 'stop']] : []),
    ['run', childScript, 0],
  ]);
  assert.ok(trace.some(row => row.step === 'run' && row.script === 'hook-stop.mjs' && row.status === 0));
  verifyIdle(enabled, events, requests, rows.filter(row => row.event === 'stop'), true);
}

export function verifyIdle(enabled, events, requests, rows, bridge = false) {
  const children = events.filter(event => event.parentID);
  const { sessionID: child, parentID: root } = children[0] ?? {};
  for (const id of [child, root]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(children, (enabled ? [true, false] : [false]).map(send =>
    ({ sessionID: child, parentID: root, ...(!bridge && { send }) })));
  assert.ok(events.some(event => event.sessionID === root));
  for (const event of events.filter(event => !event.parentID)) {
    assert.deepEqual(event, { sessionID: root, ...(!bridge && { send: false }) });
  }
  const turns = requests.filter(r => r.sessionID === child);
  assert.equal(turns.length, enabled ? 2 : 1);
  assert.ok(turns[0].users.at(-1).endsWith(prompt));
  const marker = rows ? missing : reminder;
  if (enabled) {
    const reason = turns[1].users.at(-1);
    if (rows) assert.ok(reason.includes(`\`${missing}\`, which does not exist`));
    else assert.equal(reason, reminder);
    assert.deepEqual(turns[1].users, [...turns[0].users, reason]);
  }
  if (rows) {
    if (bridge) for (const row of rows) assert.equal(row.agent_type, 'general');
    assert.deepEqual(rows.map(row => row.paths), enabled ? [[missing], []] : [[]]);
    assert.deepEqual(rows.map(row => [row.event, row.session_id, row.agent_id, row.delivered,
      row.sent_back, row.sent_back_for, row.output_sha256]), [
      ...(enabled ? [['stop', root, child, 'missing', true, ['missing_file'], null]] : []),
      ['stop', root, child, 'chat', false, [], reportHash(enabled ? revised : initial)],
    ]);
  }
  const deliveries = requests.flatMap(r => r.users.filter(text => text.includes(marker)).map(() => r.sessionID));
  assert.deepEqual(deliveries, enabled ? [child] : []);
  assert.equal(requests.at(-1).sessionID, root);
  const completion = requests.findIndex(r => r.users.some(text => text.includes('<background-result')));
  assert.ok(completion > requests.findLastIndex(r => r.sessionID === child),
    'Parent completion must follow the final child request');
  const results = requests.flatMap(r => r.users.filter(text => text.includes('<background-result'))
    .map(text => [r.sessionID, text]));
  assert.deepEqual(results, [[root, `<background-result kind="subagent" sessionID="${child}" state="completed" description="Check idle delivery">
${enabled ? revised : initial}
</background-result>`]]);
}

function configure(dir, port, enabled, shared, bridge) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  if (shared) {
    mkdirSync(path.join(dir, '.aidrian'));
    write('.aidrian/config.json', { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } });
  }
  const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
  write('package.json', { name: 'idle-proof', type: 'module', exports: { '.': './observer.mjs' } });
  const modulePath = name => JSON.stringify(path.join(plugin, 'opencode', name));
  const imports = bridge ? `
    import { spawn } from 'node:child_process';
    import * as bridge from ${modulePath('bridge.mjs')};
    import { GUARDS } from ${modulePath('routes.mjs')};
    function record(...args) {
      const child = spawn(...args);
      if (args[1][0] !== ${JSON.stringify(path.join(plugin, 'scripts', childScript))}) return child;
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }` : `
    import { spawnSync } from 'node:child_process';
    ${shared ? `import { lastAssistantText } from ${modulePath('call.mjs')};` : ''}`;
  // The default registry, which holds the child route: the probe exercises what an install without the option runs.
  const setup = bridge ? 'await bridge.setup(ctx, { spawn: record, guards: GUARDS });' : 'let sent = false;';
  const correction = bridge ? '' : `
        let text = parentID && !sent && ${enabled && !shared} ? '${reminder}' : '';
        if (${shared} && parentID) {
          const cwd = ${JSON.stringify(dir)};
          const input = { cwd, session_id: parentID, agent_id: sessionID, stop_hook_active: sent,
            hook_event_name: 'SubagentStop', opencode: { version: ctx.app.version },
            last_assistant_message: lastAssistantText(await ctx.session.context({ sessionID })) };
          const result = spawnSync(${JSON.stringify(process.execPath)},
            [${JSON.stringify(path.join(plugin, 'scripts/hook-subagent-stop.mjs'))}],
            { cwd, input: JSON.stringify(input), encoding: 'utf8', timeout: 5000 });
          if (result.status !== 0 && result.status !== 2) throw Error(result.stderr || 'Hook failed');
          if (sent && result.status === 2) throw Error('Repeated correction');
          text = result.status === 2 ? result.stderr.trim() : '';
        }
        const send = Boolean(text);
        if (send) {
          sent = true;
          await ctx.session.synthetic({ sessionID, text });
        }
  `;
  const fields = bridge ? 'sessionID, parentID' : 'sessionID, parentID, send';
  writeFileSync(path.join(dir, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    ${imports}
    export default { id: 'idle-proof', async setup(ctx) {
      ${setup}
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-proof-session', event.sessionID);
        event.request.headers.set('x-proof-kind', event.kind);
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        const { parentID } = await ctx.session.get({ sessionID });
        ${correction}
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))},
          JSON.stringify({ ${fields} }) + '\\n');
      });
    } };
  `);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

async function run(enabled, shared, bridge, captured) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'idle-proof-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const users = messages.filter(m => m.role === 'user').map(m => m.content);
      const child = users.some(text => text.includes(prompt));
      const dispatch = !child && !messages.some(m => m.role === 'tool') &&
        tools?.some(t => t.function?.name === 'subagent');
      if (req.headers['x-proof-kind'] === 'primary') requests.push({ sessionID: req.headers['x-proof-session'], users });
      const report = shared && enabled ? replies['<missing_report>'] : initial;
      const content = child ? users.join('').includes(shared ? missing : reminder) ? revised : report : 'PARENT_DONE';
      stream(res, dispatch ? { role: 'assistant', tool_calls: [{ index: 0, id: 'dispatch', type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify({ agent: 'general',
          description: 'Check idle delivery', prompt }) } }] } : { role: 'assistant', content }, dispatch);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    if (bridge) env.AIDRIAN_OPENCODE_TRACE = path.join(dir, 'trace');
    const options = { cwd: dir, env, timeout: 45000 };
    const exec = promisify(execFile);
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, enabled, shared, bridge);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
    const rows = shared ? lines('records/dispatch-log.jsonl') : undefined;
    const events = lines('events');
    if (bridge) {
      verifyBridge(enabled, events, requests, rows, lines('trace'));
      const pre = sanitizedStop(enabled, lines('calls'), events, dir, version);
      captured?.push(pre);
    } else verifyIdle(enabled, events, requests, rows);
    let mode = shared ? 'shared hook and dispatch log' : 'synthetic';
    if (bridge) mode = 'bridge';
    console.log(`OpenCode ${version} (${mode}): ${enabled ? 'one child reminder and revised result' : 'clean child and initial result'} verified.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

// `--bridge --capture` writes the first child stop of each run as the `subagent-stop` pair: the run whose report names
// a missing file is the refusal, the clean one the control.
if (process.argv[1] === import.meta.filename) {
  const bridge = process.argv.includes('--bridge');
  const capturing = process.argv.includes('--capture');
  if (capturing && !bridge) throw new Error('--capture writes the pair of --bridge alone');
  const captured = capturing ? [] : undefined;
  for (const enabled of [true, false]) await run(enabled, bridge || process.argv.includes('--shared'), bridge, captured);
  if (captured) {
    const outcomes = { refusal: 'The missing file claim caused exit 2, one child correction and a revised result at the parent.',
      control: 'A clean report caused exit 0 and reached the parent unchanged.' };
    capturePair(candidate.fixture, candidate.script, captured, 'scripts/opencode-child-idle-proof.mjs --bridge --capture', (verdict) =>
      'The first general child stop on hook-subagent-stop.mjs stdin, in a standalone loopback session of its own with the ' +
      `default registry. Replaced cwd, session IDs, turn ID and scripted reply. ${outcomes[verdict]}`);
  }
}
