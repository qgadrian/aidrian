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

const command = 'node --test tiny.test.mjs';
const claim = `\`${command}\` passed.`;
const revised = 'No test run on resume.';
const description = 'Check turn evidence';
const script = 'hook-subagent-stop.mjs';

export function writeTinyTest(cwd) {
  writeFileSync(path.join(cwd, 'tiny.test.mjs'), "import test from 'node:test';\ntest('tiny', () => {});\n");
}

function configure(home, cwd, port) {
  const write = (name, value) => writeFileSync(path.join(cwd, name), JSON.stringify(value));
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  write('.aidrian/config.json', { version: 1, state: { dir: path.join(home, 'records') }, telemetry: { enabled: true } });
  write('package.json', { name: 'evidence-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeTinyTest(cwd);
  const plugin = name => JSON.stringify(path.resolve(import.meta.dirname, '../plugins/aidrian/opencode', name));
  writeFileSync(path.join(cwd, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { setup } from ${plugin('bridge.mjs')};
    import { GUARDS } from ${plugin('routes.mjs')};
    export default { id: 'evidence-proof', async setup(ctx) {
      await setup(ctx, { guards: [...GUARDS,
        { event: 'SubagentStop', script: '${script}', fixture: 'subagent-stop' }] });
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-session', event.sessionID);
        event.request.headers.set('x-kind', event.kind);
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        const { parentID } = await ctx.session.get({ sessionID });
        if (!parentID) return;
        const messages = await ctx.session.context({ sessionID });
        const turn = messages.findLast(m => m.type === 'user').id;
        appendFileSync(${JSON.stringify(path.join(home, 'events'))},
          JSON.stringify({ sessionID, parentID, turn }) + '\\n');
      });
    } };
  `);
  write('opencode.json', {
    plugins: [cwd],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

export function checkedPrompt(messages, rerun) {
  const users = messages.filter(m => m.role === 'user').map(m => m.content);
  const last = users.at(-1);
  const count = users.reduce((n, text) => n + text.split('Correct the report').length - 1, 0);
  assert.equal(count, !rerun && last.includes('Correct the report') && messages.at(-1).role !== 'tool' ? 1 : 0);
  return last;
}

export function reply(res, messages, rerun, requests, session) {
  const answer = content => stream(res, { role: 'assistant', content }, false);
  if (!session) return answer('DONE');
  const call = (name, id, args) => stream(res, { role: 'assistant', tool_calls: [
    { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
  ] }, true);
  const last = checkedPrompt(messages, rerun);
  const finished = messages.at(-1).role === 'tool';
  if (finished) return answer(last.endsWith('_CHILD') ? claim : 'DONE');
  requests.push([session, last]);
  if (last.endsWith('START_CHILD')) return call('shell', 'fresh', { command });
  if (last.endsWith('RESUME_CHILD')) return rerun ? call('shell', 'again', { command }) : answer(claim);
  if (last.includes('Correct the report')) return answer(revised);
  const sessionID = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)"/u)?.[1];
  if (!last.endsWith('Run the probe') && !sessionID) return answer('DONE');
  if (sessionID && requests.filter(([, text]) => text.includes('<background-result')).length > 1) return answer('DONE');
  const prompt = sessionID ? 'RESUME_CHILD' : 'START_CHILD';
  call('subagent', prompt, { agent: 'general', description, prompt, sessionID });
}

export function verifyEvidence(rerun, events, checks, rows, trace, requests) {
  const [{ sessionID: child, parentID: root, turn: first }, { turn: resume }] = events;
  for (const id of [child, root]) assert.match(id, /^ses_\w+$/u);
  for (const id of [first, resume]) assert.match(id, /^msg_\w+$/u);
  assert.notEqual(root, child);
  assert.notEqual(first, resume);
  const turns = rerun ? [first, resume] : [first];
  assert.deepEqual(checks.map(r => [r.agentId, r.turnId, r.command, r.status, r.pass, r.fail]),
    turns.map(turn => [child, turn, command, 'passed', 1, 0]));
  const stops = rerun ? [first, resume] : [first, resume, resume];
  assert.deepEqual(events, stops.map(turn => ({ sessionID: child, parentID: root, turn })));
  const final = rerun ? claim : revised;
  const dispatch = (prompt, resumed) => ['dispatch', resumed, reportHash(prompt)];
  const stop = text => ['stop', !text, text ? [] : ['evidence'], text ? reportHash(text) : null];
  const log = rows.filter(r => ['dispatch', 'stop'].includes(r.event)).map(r => {
    assert.deepEqual([r.session_id, r.agent_id, r.agent_type], [root, child, 'general']);
    if (r.event === 'dispatch') return [r.event, r.resumed, r.prompt_sha256];
    return [r.event, r.sent_back, r.sent_back_for, r.output_sha256];
  });
  assert.deepEqual(log, [dispatch('START_CHILD', false), stop(claim), dispatch('RESUME_CHILD', true),
    ...(!rerun ? [stop(null)] : []), stop(final)]);
  const actions = trace.filter(r => r.script === script || r.step === 'send-back');
  assert.deepEqual(actions.map(r => [r.step, r.status]), [
    ['run', 0], ...(!rerun ? [['run', 2], ['send-back', 'stop']] : []), ['run', 0],
  ]);
  const result = text => [root, `<background-result kind="subagent" sessionID="${child}" state="completed" description="${description}">
${text}
</background-result>`];
  const deliveries = requests.slice(1).map(([session, text]) => {
    if (text.endsWith('START_CHILD')) return [session, 'start'];
    if (text.endsWith('RESUME_CHILD')) return [session, 'resume'];
    if (text.includes(command) && text.includes('Correct the report')) return [session, 'correction'];
    return [session, text];
  });
  assert.equal(requests[0][0], root);
  assert.deepEqual(deliveries, [[child, 'start'], result(claim), [child, 'resume'],
    ...(!rerun ? [[child, 'correction']] : []), result(final)]);
}

async function run(rerun) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'evidence-proof-'));
  const cwd = path.join(home, 'project');
  const requests = [];
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      reply(res, JSON.parse(text).messages, rerun, requests, req.headers['x-kind'] === 'primary' && req.headers['x-session']);
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  try {
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, AIDRIAN_OPENCODE_TRACE: path.join(home, 'trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(home, 'state'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config') };
    const options = { cwd, env, timeout: 45000 };
    const exec = promisify(execFile);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(home, cwd, server.address().port);
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    if (failure) throw failure;
    const lines = name => readFileSync(path.join(home, name), 'utf8').trim().split('\n').map(JSON.parse);
    const events = lines('events');
    verifyEvidence(rerun, events, lines(`records/sessions/${events[0].parentID}/checks.jsonl`),
      lines('records/dispatch-log.jsonl'), lines('trace'), requests);
    console.log(`OpenCode ${version} verified:`, rerun ? 'resumed run accepted' : 'stale claim corrected once');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) for (const rerun of [false, true]) await run(rerun);
