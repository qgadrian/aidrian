import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { checks, claim, revised, command as testCommand, verifyChildStop, verifyEvidence } from './opencode-shell-evidence-proof.mjs';

const script = 'hook-subagent-stop.mjs';

export async function flushEvents(events, record, wait = () => new Promise(resolve => setTimeout(resolve, 500))) {
  await wait();
  // Repeated root idles must not submit the same observations twice.
  try {
    for (const event of events.splice(0)) await record(await event);
  } catch (error) {
    events.push({ type: 'delivery.error' });
    throw error;
  }
}

function configure(dir, url, bridge, evidence, stopMode) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  if (bridge) {
    mkdirSync(path.join(dir, '.aidrian'));
    const records = path.join(dir, evidence ? '../records' : 'records');
    write('.aidrian/config.json', { version: 1, state: { dir: records }, telemetry: { enabled: true } });
  }
  const plugin = name => JSON.stringify(path.resolve(import.meta.dirname, '../plugins/aidrian/opencode', name));
  const imports = bridge ? `
    import { setup } from ${plugin('bridge.mjs')};
    import { GUARDS } from ${plugin('routes.mjs')};` : '';
  const proof = path.resolve(import.meta.dirname, 'opencode-shell-evidence-proof.mjs');
  const seam = evidence ? `observer(${JSON.stringify(dir)}, ${JSON.stringify(process.execPath)}, events, ${JSON.stringify(stopMode)})` : 'null';
  const setup = bridge ? `await setup(ctx, { ${stopMode ? 'spawn: evidence.spawn, shellWakeTurn: evidence.wake,' : ''} observeShellCall: evidence?.after, guards: [...GUARDS,
        { event: 'SubagentStop', script: '${script}', fixture: 'subagent-stop' }] });` : '';
  write('package.json', { name: 'child-shell-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    ${imports}
    ${evidence ? `import { observer } from ${JSON.stringify(proof)};` : ''}
    export default { id: 'child-shell-proof', async setup(ctx) {
      const events = [];
      const evidence = ${seam};
      ${stopMode ? `await ctx.session.hook('experimental.idle', event => evidence.beforeIdle(event, ctx.session));` : ''}
      ${setup}
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-session', event.sessionID);
        event.request.headers.set('x-kind', event.kind);
      });
      const record = async data => {
        const response = await fetch('${url}/event', { method: 'POST', body: JSON.stringify(data), signal: AbortSignal.timeout(2000) });
        if (!response.ok) throw new Error('Observation rejected');
      };
      const flush = ${flushEvents.toString()};
      void (async () => {
        for await (const { type, data } of ctx.event.subscribe()) {
          evidence?.observe({ type, data });
          if (type === 'shell.created') {
            events.push({ type, sessionID: data.info.metadata.sessionID, shellID: data.info.id });
          } else if (type === 'shell.exited') {
            events.push({ type, shellID: data.id, status: data.status, exit: data.exit });
          } else if (type === 'session.shell.ended') {
            events.push({ type, sessionID: data.sessionID, shellID: data.shell?.id,
              status: data.shell?.status, exit: data.shell?.exit });
          }
        }
        events.push({ type: 'subscription.closed' });
      })().catch(() => events.push({ type: 'subscription.error' }));
      await ctx.tool.hook('execute.after', async ({ sessionID, tool, status, result }) => {
        if (tool === 'shell') await record({ sessionID, tool, status, task: result.metadata.status,
          shellID: result.metadata.shellID, outputID: result.output.shellID, exit: result.output.exitCode });
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID, background }) => {
        const { parentID } = await ctx.session.get({ sessionID });
        if (evidence && parentID && background.length) {
          const history = await ctx.session.context({ sessionID });
          const users = history.filter(message => message.type === 'user');
          events.push({ type: 'original', child: sessionID, turn: users.length === 1 ? users[0].id : null });
        }
        if (!parentID && background.length === 0) await flush(events, record);
        await record({ sessionID, parentID, background });
      });
    } };
  `);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `${url}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

const cases = {
  success: { command: 'sleep 2 && printf SHELL_FINISHED', timeout: 6000, result: 'SHELL_FINISHED' },
  nonzero: { command: 'sleep 2 && printf SHELL_FAILED && exit 7', timeout: 6000,
    result: 'SHELL_FAILED\n\nExit code: 7' },
  timeout: { command: 'printf SHELL_STARTED && sleep 5 && printf TOO_LATE', timeout: 2000,
    result: `SHELL_STARTED

Command timed out after 2 seconds. If it needs longer and isn't waiting for input, rerun with a larger timeout.
Exit code: 143 (SIGTERM)` },
};
const dispatch = { agent: 'general', description: 'Check shell wake', prompt: 'CHILD_SHELL' };

function verifyBridge({ pending, rows, trace }, root, child, correction = false, report = 'CHILD_2') {
  const stops = log => log.filter(row => row.event === 'stop').map(row => [
    row.session_id, row.agent_id, row.running, row.sent_back, row.sent_back_for, row.output_sha256,
  ]);
  const running = [root, child, 1, false, [], null];
  assert.deepEqual(stops(pending), [running]);
  const expected = [running];
  if (correction) expected.push([root, child, 0, true, ['evidence'], null]);
  expected.push([root, child, 0, false, [], reportHash(correction ? revised : report)]);
  assert.deepEqual(stops(rows), expected);
  const actions = trace.filter(row => row.script === script || row.step === 'send-back');
  assert.deepEqual(actions.map(row => [row.step, row.status]), [
    ['run', 0], ...(correction ? [['run', 2], ['send-back', 'stop']] : []), ['run', 0],
  ]);
}

export function verifyShell(trace, mode = 'success', bridge) {
  const events = trace.filter(e => !e.type);
  const shell = cases[mode];
  const root = events.find(e => e.role === 'ROOT')?.sessionID;
  const first = events.find(e => e.role === 'CHILD');
  const child = first?.sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const schemas = events.filter(e => e.schema);
  assert.equal(schemas.length, 1);
  const { required, properties } = schemas[0].schema;
  assert.deepEqual(required, ['command']);
  assert.equal(properties.command.type, 'string');
  assert.equal(properties.background.type, 'boolean');
  assert.equal(properties.timeout.type, 'integer');
  assert.equal(properties.timeout.minimum, 0);
  const shellID = events.find(e => e.tool)?.shellID;
  assert.match(shellID, /^sh_[a-zA-Z0-9]+$/u);
  // Compare identities independently of delivery order and the model's wake sequence.
  const subscription = trace.filter(e => e.type);
  const outcome = mode === 'timeout' ? { status: 'timeout' } : { status: 'exited', exit: mode === 'success' ? 0 : 7 };
  assert.deepEqual(subscription.filter(e => e.type === 'shell.created'),
    [{ type: 'shell.created', sessionID: child, shellID }]);
  assert.deepEqual(subscription.filter(e => e.type !== 'shell.created'),
    [{ type: 'shell.exited', shellID, ...outcome }]);
  const task = { kind: 'shell', sessionID: child, shellID, command: shell.command };
  const running = `<background-result kind="subagent" sessionID="${child}" state="running" description="${dispatch.description}">
CHILD_1

Background work still running:
- shell (${shellID}): ${shell.command}
</background-result>`;
  const wake = `<background-result kind="shell" id="${shellID}" state="completed" command="${shell.command}">
${shell.result}
</background-result>`;
  const completed = completion(child, 'CHILD_2');
  // Initial calls can interleave. Check every retained history before comparing the order of wakes.
  assert.ok(first.users[0].endsWith(dispatch.prompt));
  assert.ok(!first.users[0].includes('<background-result'));
  const requests = events.filter(e => e.users);
  const histories = (sessionID, role) => requests.filter(e => e.sessionID === sessionID && e.role === role).map(e => e.users);
  const initial = [first.users[0]];
  assert.equal(requests.length, 7);
  assert.deepEqual(histories(root, 'ROOT'), [['ROOT'], ['ROOT'], ['ROOT', running], ['ROOT', running, completed]]);
  assert.deepEqual(histories(child, 'CHILD'), [initial, initial, [...initial, wake]]);
  const sequence = events.filter(e => !e.schema && (!e.users || e.users.length > 1));
  // The bridge can still be processing the parent's running idle when the child wakes.
  if (sequence[4]?.role === 'CHILD' && sequence[5]?.sessionID === root && sequence[5].background) {
    [sequence[4], sequence[5]] = [sequence[5], sequence[4]];
  }
  assert.deepEqual(sequence, [
    { sessionID: root, background: [{ kind: 'subagent', sessionID: root, childSessionID: child,
      agent: 'General', description: dispatch.description }] },
    { sessionID: child, tool: 'shell', status: 'completed', task: 'running', shellID, outputID: shellID, exit: null },
    { sessionID: child, parentID: root, background: [task] },
    { sessionID: root, role: 'ROOT', users: ['ROOT', running] },
    { sessionID: root, background: [task] },
    { sessionID: child, role: 'CHILD', users: [first.users[0], wake] },
    { sessionID: child, parentID: root, background: [] },
    { sessionID: root, role: 'ROOT', users: ['ROOT', running, completed] },
    { sessionID: root, background: [] },
  ]);
  if (bridge) verifyBridge(bridge, root, child);
}

function completion(child, report) {
  return `<background-result kind="subagent" sessionID="${child}" state="completed" description="${dispatch.description}">
${report}
</background-result>`;
}

export function parentDelivery(final, child, matched) {
  const exact = Boolean(child) && final === completion(child, matched ? claim : revised);
  return matched ? { accepted: exact } : { revised: exact };
}

function fixture(events, mode, onRunning, evidence, stopMode) {
  const seen = new Set();
  const rootIdle = Promise.withResolvers();
  let count = 0;
  return createServer(async (req, res) => {
    try {
      // The Stop trial also records three hook inputs, two histories and the pre-claim rows.
      if (++count > (stopMode ? 36 : 24)) return res.writeHead(400).end();
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const body = JSON.parse(text);
      if (req.url === '/event') {
        events.push(body);
        if (body.background && !body.parentID) rootIdle.resolve();
        return res.end();
      }
      const answer = content => stream(res, { role: 'assistant', content });
      if (req.headers['x-kind'] !== 'primary') return answer('TITLE');
      const sessionID = req.headers['x-session'];
      const users = body.messages.filter(m => m.role === 'user').map(m => m.content);
      const child = users[0].endsWith(dispatch.prompt);
      const role = child ? 'CHILD' : 'ROOT';
      events.push(evidence ? { sessionID, role } : { sessionID, role, users });
      if (!child && users.length === 2) onRunning();
      if (stopMode && child && users.length > 1) {
        if (users.at(-1).includes('Correct the report') && users.at(-1).includes(testCommand)) {
          events.push({ correction: sessionID });
          return answer(revised);
        }
        return answer(claim);
      }
      if (stopMode && !child && users.length > 2) {
        const owner = events.find(e => e.role === 'CHILD')?.sessionID;
        events.push({ final: sessionID, ...parentDelivery(users.at(-1), owner, stopMode === 'matched') });
      }
      if (seen.has(role)) return answer(`${role}_${users.length}`);
      seen.add(role);
      if (child) {
        const schema = body.tools.find(t => t.function.name === 'shell').function.parameters;
        events.push({ schema });
        await rootIdle.promise;
      }
      const name = child ? 'shell' : 'subagent';
      const { command, timeout } = evidence ? { command: testCommand, timeout: mode === 'timeout' ? 3000 : 12000 } : cases[mode];
      const args = child ? { command, timeout, background: true } : dispatch;
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: name, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] }, true);
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run(mode, bridge, evidence, stopMode) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const sandbox = mkdtempSync(path.join(base, 'child-shell-proof-'));
  const dir = evidence ? path.join(sandbox, 'project') : sandbox;
  const events = [];
  const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
  const rows = () => lines(evidence ? '../records/dispatch-log.jsonl' : 'records/dispatch-log.jsonl');
  let pending;
  const server = fixture(events, mode, () => {
    if (bridge) pending = rows();
  }, evidence, stopMode);
  try {
    if (evidence) {
      mkdirSync(dir);
      writeFileSync(path.join(dir, 'fixture.test.mjs'), `
        import test from 'node:test';
        import { setTimeout as delay } from 'node:timers/promises';
        test('isolated shell', async () => {
          await delay(${mode === 'timeout' ? 9000 : 3000});
          if (${mode === 'nonzero'}) throw new Error('expected failure');
        });
      `);
    }
    const env = { PATH: process.env.PATH, HOME: sandbox, TMPDIR: sandbox,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(sandbox, 'state'), XDG_DATA_HOME: path.join(sandbox, 'data'),
      XDG_CACHE_HOME: path.join(sandbox, 'cache'), XDG_CONFIG_HOME: path.join(sandbox, 'config') };
    if (bridge) env.AIDRIAN_OPENCODE_TRACE = path.join(dir, 'trace');
    const options = { cwd: dir, env, timeout: 45000, killSignal: 'SIGKILL' };
    const exec = promisify(execFile);
    if (evidence) await exec('git', ['init', '-q'], options);
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, `http://127.0.0.1:${server.address().port}`, bridge, evidence, stopMode);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'ROOT'], options);
    if (evidence) {
      verifyEvidence(events.filter(e => e.type !== 'stop'), mode, checks(sandbox));
      verifyBridge({ pending, rows: rows(), trace: lines('trace') },
        events.find(e => e.role === 'ROOT').sessionID, events.find(e => e.role === 'CHILD').sessionID,
        Boolean(stopMode) && stopMode !== 'matched', stopMode === 'matched' ? claim : undefined);
      if (stopMode) {
        verifyChildStop(events, stopMode);
        if (stopMode === 'matched') console.log(`OpenCode ${version}: the test observer restored the verified launch turn and child Stop accepted the uncounted claim.`);
        else console.log(`OpenCode ${version} (${stopMode}): child Stop received a null turn after wake and corrected the claim once.`);
        return;
      }
      console.log(`OpenCode ${version} (${mode}): verified child turn and ${mode === 'timeout' ? 'no check row' : 'one exit-only check row'}.`);
      return;
    }
    verifyShell(events, mode, bridge && { pending, rows: rows(), trace: lines('trace') });
    console.log(`Subscription (${mode}): matched shell.created and shell.exited; no session.shell.ended through 500 ms after final root idle began.`);
    if (bridge) console.log(`Bridge (${mode}): no correction; only the final child report was hashed.`);
    console.log(`OpenCode ${version} (${mode}): background shell completion woke its child owner, then the parent received the final child report.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(sandbox, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  const stop = process.argv.includes('--child-stop');
  const evidence = stop || process.argv.includes('--evidence');
  const bridge = evidence || process.argv.includes('--bridge');
  for (const mode of Object.keys(cases)) await run(mode, bridge, evidence, stop && mode);
  if (stop) await run('success', true, true, 'late');
  if (stop) await run('success', true, true, 'matched');
}
