// Opt-in macOS probe. The loopback provider remembers the child ID independently of the summary.
import assert from 'node:assert/strict';
import { cliVersion, proofVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { summary } from './opencode-compaction-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

async function observe(ctx, record) {
  await ctx.session.hook('http.request', event => event.request.headers.set('x-kind', event.kind));
  async function snapshot(stage, parent, child) {
    const messages = await ctx.session.context({ sessionID: parent });
    const boundaries = messages.filter(m => m.type === 'compaction').map(({ id, status }) => ({ id, status }));
    const calls = messages.filter(m => m.type === 'assistant').flatMap(m => m.content
      .filter(p => p.type === 'tool' && p.name === 'subagent')
      .map(({ id, state }) => ({ id, message: m.id, agent: m.agent, input: state.input,
        status: state.status, sessionID: state.metadata?.sessionID })));
    record({ stage, parent, child, boundaries, calls });
  }
  await ctx.tool.hook('execute.before', async ({ tool, sessionID, input }) => {
    if (tool === 'subagent' && input.sessionID) await snapshot('before', sessionID, input.sessionID);
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const child = await ctx.session.get({ sessionID });
    if (!child.parentID) return;
    const history = await ctx.session.context({ sessionID });
    const answer = history.findLast(m => m.type === 'assistant').content.find(p => p.type === 'text').text;
    await snapshot(answer, child.parentID, sessionID);
  });
}

const start = { agent: 'general', description: 'Check original brief', prompt: 'ORIGINAL_BRIEF' };
const follow = sessionID => ({ ...start, prompt: 'FOLLOWUP_BRIEF', sessionID });

export function verify(events, child, compact) {
  assert.deepEqual(events.map(e => e.stage), ['FIRST', 'before', 'FINAL']);
  const [first, before, final] = events;
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  assert.match(first.parent, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(first.parent, child);
  for (const event of events) {
    assert.equal(event.parent, first.parent);
    assert.equal(event.child, child);
  }
  assert.deepEqual(first.boundaries, []);
  assert.deepEqual(before.boundaries.map(b => b.status), compact ? ['completed'] : []);
  assert.deepEqual(final.boundaries, before.boundaries);
  const call = (id, message, input) => ({ id, message, input, sessionID: child, agent: 'build', status: 'completed' });
  const original = first.calls[0];
  assert.deepEqual(first.calls, [call('dispatch', original.message, start)]);
  const retained = compact ? [] : [original];
  const resumed = final.calls.at(-1);
  const ids = [original.message, resumed.message, ...before.boundaries.map(b => b.id)];
  for (const id of ids) assert.match(id, /^msg_[a-zA-Z0-9]+$/u);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(before.calls, [...retained, { id: 'resume', message: resumed.message, agent: 'build',
    input: follow(child), status: 'running' }]);
  assert.deepEqual(final.calls, [...retained, call('resume', resumed.message, follow(child))]);
}

export function reply(res, streaming, content, tokens = 42) {
  const message = { role: 'assistant', content };
  const usage = { prompt_tokens: tokens, completion_tokens: 4 };
  if (streaming) return stream(res, message, false, usage);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ id: 'chatcmpl-test', model: 'probe', created: 1, object: 'chat.completion',
    usage, choices: [{ index: 0, message, finish_reason: 'stop' }] }));
}

function provider(compact) {
  let child;
  let summaries = 0;
  let secondTurn = false;
  let resumed = false;
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, stream: streaming } = JSON.parse(text);
      const kind = req.headers['x-kind'];
      const answer = (content, tokens) => reply(res, streaming, content, tokens);
      if (kind === 'compaction') {
        assert.ok(child && compact && !resumed);
        summaries++;
        return answer(summary(messages.at(-1).content));
      }
      if (kind !== 'primary') return answer('DONE');
      const last = messages.findLast(m => m.role === 'user')?.content;
      if (last.endsWith(start.prompt)) return answer('FIRST');
      if (last.endsWith('FOLLOWUP_BRIEF')) return answer('FINAL');
      if (resumed || messages.at(-1).role === 'tool') return answer('DONE');
      if (!child && last.includes('<background-result')) {
        child = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)" state="completed"[^>]*>\nFIRST\n<\/background-result>/u)[1];
        return answer('READY', compact ? 63_000 : 42);
      }
      if (child && !secondTurn) return answer('READY');
      if (child) resumed = true;
      const args = child ? follow(child) : start;
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: child ? 'resume' : 'dispatch', type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  return { server, beginResume() { secondTurn = true; }, check(events) {
    if (failure) throw failure;
    assert.equal(summaries > 0, compact);
    verify(events, child, compact);
  } };
}

export async function runBrief({ server, beginResume, check, config = {}, observer = observe, prepare, prompt = 'Run the probe' }) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'brief-compact-'));
  const file = name => path.join(dir, name);
  try {
    prepare?.(dir);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(file('package.json'), JSON.stringify({ name: 'brief-compact', type: 'module', exports: { '.': './observer.mjs' } }));
    writeFileSync(file('observer.mjs'), `import { appendFileSync } from 'node:fs';
      export default { id: 'brief-compact', setup: ctx => (${observer})(ctx,
        event => appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(event) + '\\n')) };`);
    writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [dir], model: 'localprobe/probe', small_model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true, limit: { context: 64000, output: 4096 } } } } } }));
    const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, SHELL: '/bin/sh',
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
    const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
    const exec = (...args) => promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, binary, ...args],
      { cwd: dir, env, timeout: 45000 });
    const version = cliVersion((await exec('--version')).stdout.trim());
    await exec('run', '--standalone', prompt);
    const events = () => readFileSync(file('events'), 'utf8').trim().split('\n').map(JSON.parse);
    if (beginResume) {
      beginResume();
      await exec('run', '--standalone', '-s', events()[0].parent, 'Resume the child');
    }
    check(events(), version, binary);
    return version;
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runBriefPair(run, make, first, second) {
  const version = proofVersion(await run(make(first)));
  assert.ok(await run(make(second)) === version, 'OpenCode release changed between brief trials');
  return version;
}

export function runCompaction(run = runBrief) {
  return runBriefPair(run, provider, false, true);
}

if (process.argv[1] === import.meta.filename) {
  const version = await runCompaction();
  console.log(`OpenCode ${version}: original dispatch retained in control and absent after automatic compaction in parent session.context before resume and at child idle.`);
}
