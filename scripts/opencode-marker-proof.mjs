import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const script = 'hook-subagent-stop.mjs';
const description = 'Check original marker';
const initial = '{"status":"done","decision":"Initial report"}';
const revised = '{"status":"blocked","decision":"No handoff written"}';
const brief = target => `Report the result.${target ? `\nHandoff file: ${target}` : ''}`;

export function verifyMarker({ cause, target, requests, rows, trace, files }) {
  const dispatch = rows.filter(r => r.event === 'dispatch');
  assert.equal(dispatch.length, 1);
  const [{ session_id: root, agent_id: child, agent_type, resumed, prompt_sha256 }] = dispatch;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual([agent_type, resumed, prompt_sha256], ['general', false, reportHash(brief(target))]);
  const actions = trace.filter(r => r.script === script || r.step === 'send-back');
  assert.deepEqual(actions.map(r => [r.step, r.status]), [
    ...(cause ? [['run', 2], ['send-back', 'stop']] : []), ['run', 0],
  ]);
  const final = cause ? revised : initial;
  const stops = rows.filter(r => r.event === 'stop');
  // An outstanding valid request stays missing even after the one allowed correction.
  const missing = cause === 'handoff';
  for (const stop of stops) {
    assert.equal(stop.handoffs_written, 0);
    assert.equal(stop.delivered, missing ? 'missing' : 'chat');
  }
  assert.deepEqual(stops.map(r => [r.session_id, r.agent_id, r.agent_type, r.sent_back, r.sent_back_for, r.output_sha256]), [
    ...(cause ? [[root, child, 'general', true, [cause], null]] : []),
    [root, child, 'general', false, [], missing ? null : reportHash(final)],
  ]);
  assert.deepEqual(requests.map(r => r.session), [root, child, ...(cause ? [child] : []), root]);
  assert.ok(requests[0].text.endsWith('Run the probe'));
  assert.ok(requests[1].text.endsWith(brief(target)));
  if (cause) {
    const reason = requests[2].text;
    assert.ok(reason.includes(target), reason);
    assert.match(reason, cause === 'marker' ? /Write no file at that path/u : /The hook will not write it\./u);
    assert.doesNotMatch(reason, /this hook writes it there/iu);
  }
  assert.equal(requests.at(-1).text, `<background-result kind="subagent" sessionID="${child}" state="completed" description="${description}">
${final}
</background-result>`);
  assert.deepEqual(files, Array(stops.length + 1).fill([]));
}

export function checkedPrompt(messages, expected) {
  const users = messages.filter(m => m.role === 'user').map(m => m.content);
  const instructions = users.flatMap(text => text.match(/Write no file at that path|The hook will not write it\./gu) ?? []);
  const last = users.at(-1);
  assert.equal(instructions.length, expected ? 1 : 0);
  if (expected) assert.ok(last.includes(instructions[0]));
  return last;
}

function configure(home, cwd, port) {
  const write = (name, value) => writeFileSync(path.join(cwd, name), JSON.stringify(value));
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  write('.aidrian/config.json', { version: 1, state: { dir: path.join(home, 'records') }, telemetry: { enabled: true } });
  write('package.json', { name: 'marker-proof', type: 'module', exports: { '.': './observer.mjs' } });
  const plugin = name => JSON.stringify(new URL(`../plugins/aidrian/opencode/${name}`, import.meta.url).href);
  writeFileSync(path.join(cwd, 'observer.mjs'), `
    import { setup } from ${plugin('bridge.mjs')};
    import { GUARDS } from ${plugin('routes.mjs')};
    export default { id: 'marker-proof', async setup(ctx) {
      await setup(ctx, { guards: [...GUARDS, { event: 'SubagentStop', script: '${script}', fixture: 'subagent-stop' }] });
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-session', event.sessionID);
        event.request.headers.set('x-kind', event.kind);
      });
    } };`);
  write('opencode.json', { plugins: [cwd], provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' }, models: { probe: { name: 'probe', tool_call: true } } } } });
}

export async function markerTrial(create) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'marker-proof-'));
  const file = name => path.join(home, name);
  const cwd = file('project');
  const folders = [file('records/dispatch'), file('outside')];
  const files = [];
  const snapshot = () => files.push(folders.flatMap(folder => readdirSync(folder)));
  const trial = create(folders);
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) body += chunk;
      const { messages } = JSON.parse(body);
      const answer = content => stream(res, { role: 'assistant', content });
      if (req.headers['x-kind'] !== 'primary') return answer('DONE');
      const session = req.headers['x-session'];
      const tool = messages.at(-1).role === 'tool';
      trial.reply({ session, messages, tool, answer, res, snapshot });
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  try {
    for (const folder of folders) mkdirSync(folder, { recursive: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(home, cwd, server.address().port);
    const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, SHELL: '/bin/sh', AIDRIAN_NODE: process.execPath,
      AIDRIAN_OPENCODE_TRACE: file('trace'), OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'),
      XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
    const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
    const exec = (...args) => promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, binary, ...args],
      { cwd, env, timeout: 45000 });
    const version = cliVersion((await exec('--version')).stdout.trim());
    await exec('run', '--standalone', '-m', 'localprobe/probe', 'Run the probe');
    if (failure) throw failure;
    snapshot();
    const lines = name => readFileSync(file(name), 'utf8').trim().split('\n').map(JSON.parse);
    trial.verify({ version, files, rows: lines('records/dispatch-log.jsonl'), trace: lines('trace') });
  } finally {
    trial.close?.();
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

function run(cause) {
  return markerTrial(folders => {
    const target = cause && path.join(folders[Number(cause === 'marker')], 'probe-general.json');
    const requests = [];
    return {
      reply({ session, messages, tool, answer, res, snapshot }) {
        const text = checkedPrompt(messages, !tool && cause && requests.length === 2 && session === requests[1].session);
        if (tool) return answer('DONE');
        requests.push({ session, text });
        if (requests.length === 1) {
          const args = { agent: 'general', description, prompt: brief(target) };
          return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'launch', type: 'function',
            function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
        }
        if (requests.length > 2) snapshot();
        if (session === requests[0].session) return answer('DONE');
        assert.ok(requests.length <= 3, 'Unexpected extra child correction');
        answer(requests.length === 2 ? initial : revised);
      },
      verify(data) {
        verifyMarker({ cause, target, requests, ...data });
        console.log(`OpenCode ${data.version}: ${cause ? `one ${cause} correction` : 'clean control'}, parent received final report, both folders empty.`);
      },
    };
  });
}

if (process.argv[1] === import.meta.filename) {
  for (const cause of [null, 'handoff', 'marker']) await run(cause);
}
