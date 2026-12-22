import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { summary } from './opencode-compaction-proof.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const retirement = 'FIRST completed in chat. Retire that assignment; do not resume it.';

async function observe(ctx, record, prompts, bridge, fresh) {
  const paths = bridge ? null : new Map();
  let completed = 0;
  let requested = false;
  const session = async sessionID => {
    const { id, parentID, agent, time } = await ctx.session.get({ sessionID });
    return { id, parentID, agent, created: time.created };
  };
  const key = (root, child) => JSON.stringify([root.id, root.created, child.id, child.created]);
  await ctx.session.hook('http.request', event => {
    event.request.headers.set('x-kind', event.kind);
    event.request.headers.set('x-session', event.sessionID);
  });
  await ctx.tool.hook('execute.after', async ({ tool, sessionID, agent, input, result, status }) => {
    if (tool !== 'subagent') return;
    const output = result.output;
    const metadata = result.metadata;
    const [root, child] = await Promise.all([session(sessionID), session(output.sessionID)]);
    const resumed = Object.hasOwn(input, 'sessionID');
    const id = key(root, child);
    if (status !== 'completed' || output.status !== 'running' || metadata.status !== 'running' ||
        output.sessionID !== metadata.sessionID || child.id !== output.sessionID || root.id !== sessionID ||
        child.parentID !== root.id || child.agent !== input.agent || (resumed && input.sessionID !== child.id)) return;
    const boundary = (await ctx.session.context({ sessionID })).some(m => m.type === 'compaction' && m.status === 'completed');
    if (paths && !resumed && !paths.has(id)) {
      paths.set(id, [...input.prompt.matchAll(/^Handoff file: (\/fixture\/dispatch\/[\w-]+\.json)$/gmu)].map(m => m[1]));
    }
    record({ stage: 'after', version: ctx.app.version, root, child, sessionID, agent, target: input.agent, boundary,
      resumed, resumeID: input.sessionID, exact: input.prompt === prompts[completed], status,
      outputID: output.sessionID, metadataID: metadata.sessionID, outputStatus: output.status, metadataStatus: metadata.status });
    completed++;
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const atEntry = paths && new Map(paths);
    const afterCount = completed;
    const child = await session(sessionID);
    if (!child.parentID) {
      const last = (await ctx.session.context({ sessionID })).at(-1);
      if (!requested && last.tokens?.input === 63_000) {
        requested = true;
        if (fresh) record({ stage: 'retired', sessionID, text: last.content.find(p => p.type === 'text')?.text });
        const text = fresh ? 'Launch a new assignment with a fresh child.' : 'Resume the original child.';
        await ctx.session.synthetic({ sessionID, text });
      }
      return;
    }
    const root = await session(child.parentID);
    const history = await ctx.session.context({ sessionID: root.id });
    record({ stage: 'idle', root, child, afterCount, paths: atEntry?.get(key(root, child)),
      boundaries: history.filter(m => m.type === 'compaction').map(m => m.status),
      originals: history.filter(m => m.type === 'assistant').flatMap(m => m.content)
        .filter(p => p.type === 'tool' && p.name === 'subagent' && p.id === 'launch').length });
  });
}

export function verify(events, bridge = false, fresh = false) {
  const stages = bridge ? ['after', 'idle', 'idle'] : ['after', 'idle'];
  assert.deepEqual(events.map(e => e.stage), [...stages, ...stages]);
  const { root } = events[0];
  const children = [events[0].child, events[stages.length].child];
  assert.equal(new Set(children.map(c => c.id)).size, fresh ? 2 : 1);
  if (!fresh) assert.deepEqual(children[1], children[0]);
  for (const session of [root, ...children]) {
    assert.match(session.id, /^ses_[a-zA-Z0-9]+$/u);
    assert.ok(Number.isSafeInteger(session.created) && session.created > 0);
  }
  assert.equal(root.parentID, undefined);
  for (const [index, child] of children.entries()) {
    assert.notEqual(root.id, child.id);
    assert.equal(child.parentID, root.id);
    assert.equal(child.agent, 'general');
    assert.ok(root.created <= child.created);
    const boundary = index === 1;
    const resumed = boundary && !fresh;
    const offset = stages.length * index;
    assert.deepEqual(events[offset], { stage: 'after', version: proofVersion(events[0].version), root, child, sessionID: root.id,
      agent: 'build', target: 'general', resumed, boundary, ...(resumed && { resumeID: child.id }), exact: true,
      status: 'completed', outputID: child.id, metadataID: child.id, outputStatus: 'running', metadataStatus: 'running' });
    for (const idle of events.slice(offset + 1, offset + stages.length)) {
      assert.deepEqual(idle, { stage: 'idle', root, child, afterCount: index + 1,
        ...(!bridge && { paths: ['/fixture/dispatch/start-general.json'] }),
        boundaries: boundary ? ['completed'] : [], originals: boundary ? 0 : 1 });
    }
  }
}

export function verifyBridge({ events, rows, turns, folder, snapshots, lifecycle }, fresh = false) {
  if (fresh) {
    assert.deepEqual(events[3], { stage: 'retired', sessionID: events[0].root.id, text: retirement });
    events = events.toSpliced(3, 1);
  }
  verify(events, true, fresh);
  const { root } = events[0];
  const ids = [events[0].child.id, events[3].child.id];
  if (fresh) {
    assert.deepEqual(lifecycle, [ids[0], 'compaction', ids[1]]);
    const dispatches = rows.filter(r => r.event === 'dispatch');
    assert.deepEqual(dispatches.map(r => [r.session_id, r.agent_id, r.agent_type, r.resumed]),
      ids.map(id => [root.id, id, 'general', false]));
  }
  const stops = rows.filter(row => row.event === 'stop');
  const expected = ids.flatMap(id => [true, false].map(sent => [root.id, id, 'general', sent, sent ? ['handoff'] : [], 'missing', 0]));
  assert.deepEqual(stops.map(r => [r.session_id, r.agent_id, r.agent_type, r.sent_back, r.sent_back_for,
    r.delivered, r.handoffs_written]), expected);
  assert.deepEqual(turns.map(t => t.session), ids.flatMap(id => [id, root.id]));
  for (const [index, result] of ['FIRST', 'FINAL'].entries()) {
    const reason = turns[index * 2].text;
    const marker = fresh && index === 1 ? 'fresh-general.json' : 'start-general.json';
    assert.ok(reason.includes(`\`${path.join(folder, marker)}\``));
    assert.deepEqual(reason.match(/[\w-]+-general\.json/gu), [marker]);
    assert.match(reason, /The hook will not write it\./u);
    assert.equal(turns[index * 2 + 1].text, `<background-result kind="subagent" sessionID="${ids[index]}" state="completed" description="Check launch marker">
${result}
</background-result>`);
  }
  const stale = fresh ? ['start-general.json'] : [];
  assert.deepEqual(snapshots, [[], [], stale, stale, stale]);
}

async function run(bridge, fresh) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'launch-proof-'));
  const dir = bridge ? path.join(home, 'project') : home;
  const file = name => path.join(dir, name);
  const state = path.join(home, 'records');
  const folder = bridge ? path.join(state, 'dispatch') : '/fixture/dispatch';
  const original = `Original assignment.\nHandoff file: ${folder}/start-general.json`;
  const next = fresh ? 'fresh' : 'resume';
  const follow = `Different assignment.\nHandoff file: ${folder}/${next}-general.json`;
  const lifecycle = [];
  const turns = [];
  const snapshots = [];
  let child;
  let launchedSecond = false;
  let compacted = false;
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, stream: streaming } = JSON.parse(text);
      const kind = req.headers['x-kind'];
      const answer = (content, tokens = 42) => {
        const message = { role: 'assistant', content };
        const usage = { prompt_tokens: tokens, completion_tokens: 4 };
        if (streaming) return stream(res, message, false, usage);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl-test', model: 'probe', created: 1, object: 'chat.completion',
          usage, choices: [{ index: 0, message, finish_reason: 'stop' }] }));
      };
      if (kind === 'compaction') {
        assert.ok(child && !launchedSecond && !compacted);
        lifecycle.push('compaction');
        compacted = true;
        return answer(summary(messages.at(-1).content));
      }
      if (kind !== 'primary') return answer('DONE');
      // SHORTCUT: the last user message identifies the scripted turn but can hide bundled corrections
      // or duplicate deliveries. Compare full dialogue histories to count each fresh child's messages.
      const last = messages.findLast(m => m.role === 'user')?.content;
      if (last.endsWith(original) || last.endsWith(follow)) lifecycle.push(req.headers['x-session']);
      if (last.endsWith(original)) return answer(bridge ? 'INITIAL' : 'FIRST');
      if (last.endsWith(follow)) {
        if (fresh) return answer('SECOND DRAFT');
        return answer(bridge ? 'RESUMED' : 'FINAL');
      }
      if (bridge && messages.at(-1).role !== 'tool' && (last.includes('<background-result') || last.includes('The hook will not write it.'))) {
        turns.push({ session: req.headers['x-session'], text: last });
        snapshots.push(readdirSync(folder));
        if (last.includes('The hook will not write it.')) return answer(launchedSecond ? 'FINAL' : 'FIRST');
      }
      if (launchedSecond || messages.at(-1).role === 'tool') return answer('DONE');
      if (!child && last.includes('<background-result')) {
        child = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)" state="completed"[^>]*>\nFIRST\n<\/background-result>/u)[1];
        if (fresh) {
          // Late fixture evidence, not a file delivered by either child.
          writeFileSync(path.join(folder, 'start-general.json'), JSON.stringify({ status: 'done', decision: 'FIRST only' }), { flag: 'wx' });
          return answer(retirement, 63_000);
        }
        return answer('READY', 63_000);
      }
      if (child && !compacted) return answer('READY');
      launchedSecond = Boolean(child);
      if (fresh && launchedSecond) assert.deepEqual(readdirSync(folder), ['start-general.json']);
      const args = { agent: 'general', description: 'Check launch marker', prompt: launchedSecond ? follow : original };
      if (child && !fresh) args.sessionID = child;
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: launchedSecond ? next : 'launch', type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (bridge) {
      mkdirSync(folder, { recursive: true });
      mkdirSync(file('.aidrian'), { recursive: true });
      writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state }, telemetry: { enabled: true } }));
    }
    const plugin = name => JSON.stringify(new URL(`../plugins/aidrian/opencode/${name}`, import.meta.url).href);
    writeFileSync(file('package.json'), JSON.stringify({ name: 'launch-proof', type: 'module', exports: { '.': './observer.mjs' } }));
    writeFileSync(file('observer.mjs'), `import { appendFileSync } from 'node:fs';
      export default { id: 'launch-proof', async setup(ctx) {
        ${bridge ? `const { setup } = await import(${plugin('bridge.mjs')});
        const { GUARDS } = await import(${plugin('routes.mjs')});
        await setup(ctx, { guards: [...GUARDS, { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }] });` : ''}
        await (${observe})(ctx, event => appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(event) + '\\n'),
          ${JSON.stringify([original, follow])}, ${bridge}, ${fresh});
      } };`);
    writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe', small_model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true, limit: { context: 64000, output: 4096 } } } } } }));
    const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, SHELL: '/bin/sh', AIDRIAN_NODE: process.execPath,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
    const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
    await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, binary, 'run', '--standalone', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    if (failure) throw failure;
    const events = readFileSync(file('events'), 'utf8').trim().split('\n').map(JSON.parse);
    if (bridge) {
      snapshots.push(readdirSync(folder));
      const rows = readFileSync(path.join(state, 'dispatch-log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      verifyBridge({ events, rows, turns, folder, snapshots, lifecycle }, fresh);
    } else verify(events);
    assert.equal(events[0].child.id, child);
    const version = events[0].version;
    if (fresh) return console.log(`OpenCode ${version}: scripted retirement, two fresh launches, one correction and chat result each. Stale file ignored.`);
    console.log(bridge ? `OpenCode ${version}: bridge requested the original missing handoff once per turn across parent compaction. No handoff written.`
      : `OpenCode ${version}: execute.after preceded both child idle events. The original marker survived parent compaction and resume.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

if (isProofEntry(import.meta)) {
  const fresh = process.argv.includes('--fresh');
  await run(fresh || process.argv.includes('--bridge'), fresh);
}
