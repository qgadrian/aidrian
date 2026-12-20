import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const reminder = 'IDLE_RECHECK';
const prompt = 'CHILD_PROBE';
const initial = 'CHILD_INITIAL';
const revised = 'CHILD_REVISED';

const missing = 'docs/idle-proof-missing.md';

export function verifyIdle(enabled, events, requests, rows) {
  const children = events.filter(event => event.parentID);
  const { sessionID: child, parentID: root } = children[0] ?? {};
  for (const id of [child, root]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(children, (enabled ? [true, false] : [false]).map(send =>
    ({ sessionID: child, parentID: root, send })));
  assert.ok(events.some(event => event.sessionID === root));
  for (const event of events.filter(event => !event.parentID)) {
    assert.deepEqual(event, { sessionID: root, send: false });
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
  const results = requests.flatMap(r => r.users.filter(text => text.includes('<background-result'))
    .map(text => [r.sessionID, text]));
  assert.deepEqual(results, [[root, `<background-result kind="subagent" sessionID="${child}" state="completed" description="Check idle delivery">
${enabled ? revised : initial}
</background-result>`]]);
}

function configure(dir, port, enabled, shared) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  if (shared) {
    mkdirSync(path.join(dir, '.aidrian'));
    write('.aidrian/config.json', { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } });
  }
  const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
  write('package.json', { name: 'idle-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { spawnSync } from 'node:child_process';
    ${shared ? `import { lastAssistantText } from ${JSON.stringify(path.join(plugin, 'opencode/call.mjs'))};` : ''}
    export default { id: 'idle-proof', async setup(ctx) {
      let sent = false;
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-proof-session', event.sessionID);
        event.request.headers.set('x-proof-kind', event.kind);
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        const { parentID } = await ctx.session.get({ sessionID });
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
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))},
          JSON.stringify({ sessionID, parentID, send }) + '\\n');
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

async function run(enabled, shared) {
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
      const report = shared && enabled ? `Wrote \`${missing}\`.` : initial;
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
    const options = { cwd: dir, env, timeout: 45000 };
    const exec = promisify(execFile);
    assert.equal((await exec('opencode', ['--version'], options)).stdout.trim(), 'opencode v2.6.6');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, enabled, shared);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
    verifyIdle(enabled, lines('events'), requests, shared ? lines('records/dispatch-log.jsonl') : undefined);
    const mode = shared ? 'shared hook and dispatch log' : 'synthetic';
    console.log(`OpenCode 2.6.6 (${mode}): ${enabled ? 'one child reminder and revised result' : 'clean child and initial result'} verified.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const enabled of [true, false]) await run(enabled, process.argv.includes('--shared'));
}
