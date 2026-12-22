import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { install } from './opencode-proof-install.mjs';
import { promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { verifyBridge } from './opencode-child-idle-proof.mjs';
import { reply, verifyEvidence, writeTinyTest } from './opencode-child-evidence-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const missing = 'docs/idle-proof-missing.md';
const claim = `Wrote \`${missing}\`.`;
const childScript = 'hook-subagent-stop.mjs';
const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
const sandbox = '/usr/bin/sandbox-exec';

export function verifyPackageChild({ guarded, clean, events, requests, rows, trace, rerun, checks }) {
  const roots = events.filter(e => !e.parentID);
  assert.ok(roots.length > 0);
  const rootTrace = trace.filter(r => r.script === 'hook-stop.mjs');
  const skipped = rootTrace.filter(r => r.step === 'skip');
  assert.deepEqual(skipped.map(r => r.status), guarded ? [] : ['subagent']);
  assert.deepEqual(rootTrace.filter(r => r.step !== 'skip').map(r => [r.step, r.status]), roots.map(() => ['run', 0]));
  const children = events.filter(e => e.parentID);
  const { parentID: root, sessionID: child } = children[0];
  if (rerun !== undefined) {
    assert.equal(guarded, true);
    assert.ok(roots.every(e => e.sessionID === root));
    return verifyEvidence(rerun, children, checks, rows, trace, requests);
  }
  const primary = requests.filter(r => r.sessionID === root);
  assert.ok(primary.length > 0);
  assert.equal(requests[0].sessionID, root);
  assert.ok(requests.every(r => r.sessionID === root || r.sessionID === child));
  assert.ok(primary[0].users.at(-1).endsWith('Run the probe'));
  for (const request of primary) {
    assert.ok(request.users.every(text => text.endsWith('Run the probe') || text.startsWith('<background-result')));
  }
  if (guarded) return verifyBridge(!clean, events, requests, rows, trace);
  assert.equal(clean, false);
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(children, [{ sessionID: child, parentID: root }]);
  assert.ok(roots.every(e => e.sessionID === root));
  assert.deepEqual(trace.filter(r => r.script === childScript || r.step === 'send-back'), []);
  assert.deepEqual(rows.filter(r => r.event === 'stop'), []);
  assert.deepEqual(rows.filter(r => r.event === 'dispatch').map(r => [r.session_id, r.agent_id, r.agent_type, r.resumed, r.prompt_sha256]),
    [[root, child, 'general', false, reportHash('CHILD_PROBE')]]);
  const turns = requests.filter(r => r.sessionID !== root);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].sessionID, child);
  assert.ok(turns[0].users.at(-1).endsWith('CHILD_PROBE'));
  assert.deepEqual(primary.flatMap(r => r.users.filter(text => text.includes('<background-result'))),
    [`<background-result kind="subagent" sessionID="${child}" state="completed" description="Check idle delivery">
${claim}
</background-result>`]);
  assert.equal(requests.at(-1).sessionID, root);
}

async function run({ guarded, clean, rerun }) {
  const evidence = rerun !== undefined;
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'package-child-'));
  const file = name => path.join(home, name);
  const cwd = file('project');
  const requests = [];
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages } = JSON.parse(text);
      const answer = content => stream(res, { role: 'assistant', content });
      if (req.headers['x-kind'] !== 'primary') return answer('DONE');
      if (evidence) return reply(res, messages, rerun, requests, req.headers['x-session']);
      const users = messages.filter(m => m.role === 'user').map(m => m.content);
      const sessionID = req.headers['x-session'];
      requests.push({ sessionID, users });
      if (requests.length === 1) {
        const args = { agent: 'general', description: 'Check idle delivery', prompt: 'CHILD_PROBE' };
        return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'dispatch', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
      }
      if (sessionID === requests[0].sessionID) return answer('PARENT_DONE');
      if (users.at(-1).endsWith('CHILD_PROBE')) return answer(clean ? 'CHILD_INITIAL' : claim);
      return answer('CHILD_REVISED');
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  try {
    mkdirSync(file('project/.aidrian'), { recursive: true });
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: home, SHELL: '/bin/sh',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: file('trace'),
      XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    if (evidence) {
      mkdirSync(file('bin'));
      symlinkSync(process.execPath, file('bin/node'));
      env.PATH = `${file('bin')}:${env.PATH}`;
      writeTinyTest(cwd);
    }
    const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    const exec = (...args) => promisify(execFile)(sandbox, ['-p', policy, binary, ...args], { cwd, env, timeout: 45000 });
    const version = cliVersion((await exec('--version')).stdout.trim());
    const spec = install(file('source'), env);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const write = (name, value) => writeFileSync(path.join(cwd, name), JSON.stringify(value));
    write('.aidrian/config.json', { version: 1, state: { dir: file('records') }, telemetry: { enabled: true } });
    write('package.json', { name: 'package-child-observer', type: 'module', exports: { '.': './observer.mjs' } });
    writeFileSync(file('project/observer.mjs'), `import { appendFileSync } from 'node:fs';
      export default { id: 'package-child-observer', async setup(ctx) {
        await ctx.session.hook('http.request', event => {
          event.request.headers.set('x-kind', event.kind);
          event.request.headers.set('x-session', event.sessionID);
        });
        await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
          const { parentID } = await ctx.session.get({ sessionID });
          let turn;
          if (${evidence} && parentID) {
            const messages = await ctx.session.context({ sessionID });
            turn = messages.findLast(m => m.type === 'user').id;
          }
          appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify({ sessionID, parentID, turn }) + '\\n');
        });
      } };`);
    write('opencode.json', { plugins: [cwd, guarded ? { package: spec, options: { sessionGuards: true } } : spec],
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } });
    await exec('run', '--standalone', '-m', 'localprobe/probe', 'Run the probe');
    if (failure) throw failure;
    const installed = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: home });
    assert.equal(installed.length, 1);
    for (const name of ['opencode/server.mjs', 'opencode/routes.mjs', 'opencode/bridge.mjs', `scripts/${childScript}`]) {
      assert.ok(readFileSync(file(`${installed[0]}/${name}`)).equals(readFileSync(file(`source/plugins/aidrian/${name}`))));
    }
    const lines = name => readFileSync(file(name), 'utf8').trim().split('\n').map(JSON.parse);
    const events = lines('events');
    const checks = evidence ? lines(`records/sessions/${events.find(e => e.parentID).parentID}/checks.jsonl`) : undefined;
    verifyPackageChild({ guarded, clean, rerun, checks, requests, events, rows: lines('records/dispatch-log.jsonl'), trace: lines('trace') });
    if (evidence) {
      const outcome = rerun ? 'resumed run accepted' : 'stale claim corrected once';
      console.log(`OpenCode ${version} Git package: ${outcome}; root Stop passed.`);
      return;
    }
    console.log(`OpenCode ${version} Git package: ${guarded ? clean ? 'clean child accepted' : 'missing file corrected once' : 'default skipped child Stop'}; root Stop passed.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const [guarded, clean] of [[false, false], [true, false], [true, true]]) {
    await run({ guarded, clean });
  }
  for (const rerun of [false, true]) await run({ guarded: true, rerun });
}
