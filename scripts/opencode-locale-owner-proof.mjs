// Opt-in macOS trial: a disposable standalone host and a synthetic loopback provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readProposal } from './supervised-locales/opencode.mjs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { reply, runBrief } from './opencode-brief-compaction-proof.mjs';
import { stream } from './opencode-proof.mjs';

async function observer(ctx, record) {
  await ctx.session.hook('http.request', event => event.request.headers.set('x-kind', event.kind));
  async function listen() {
    for await (const { type, data } of ctx.event.subscribe()) {
      if (type === 'session.step.ended' && data.finish === 'stop') {
        record({ sessionID: data.sessionID, messageID: data.assistantMessageID });
      }
    }
  }
  void listen();
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const child = await ctx.session.get({ sessionID });
    if (!child.parentID) return;
    record({ parent: child.parentID, sessionID, agent: child.agent });
  });
}

function provider(request, outputs) {
  let step = 0;
  const children = [];
  const toolsSeen = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages, tools, stream: streaming } = JSON.parse(text);
      const answer = content => reply(res, streaming, content);
      if (req.headers['x-kind'] !== 'primary') return answer('DONE');
      const last = messages.findLast(m => m.role === 'user').content;
      if (last.endsWith('SCOUT')) {
        toolsSeen.push(tools.map(t => t.function.name));
        return answer('INSPECTED');
      }
      if (last.endsWith('TRANSLATE')) {
        toolsSeen.push(tools.map(t => t.function.name));
        return answer(JSON.stringify({ request, ...outputs[step - 2] }));
      }
      if (messages.at(-1).role === 'tool') return answer('DONE');
      const id = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)" state="completed"/u)?.[1];
      if (id) children.push(id);
      if (step === 3 || step !== children.length) return answer('DONE');
      const agent = step ? 'translator' : 'scout';
      const prompt = step ? 'TRANSLATE' : 'SCOUT';
      const args = { agent, prompt, description: 'Inspect locale', sessionID: children[1] };
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `dispatch${step++}`, type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
    } catch {
      res.writeHead(400).end();
    }
  });
  return { server, children, toolsSeen };
}

function snapshot(directory, events, children) {
  const file = name => join(directory, name);
  const env = { PATH: '/usr/bin:/bin', HOME: directory, TMPDIR: directory, SHELL: '/bin/sh',
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
  const responses = new Map();
  function read(path) {
    const args = ['-p', policy, binary, 'api', '--standalone', 'get', path];
    const text = execFileSync('/usr/bin/sandbox-exec', args, {
      cwd: directory, env, timeout: 10000, stdio: 'pipe', maxBuffer: 256 * 1024,
    });
    responses.set(path, JSON.parse(text));
  }
  const sessions = events.filter(e => e.parent);
  const parent = sessions[0].parent;
  assert.deepEqual(sessions.map(e => e.agent), ['scout', 'translator', 'translator']);
  assert.ok(sessions.every((e, i) => e.parent === parent && e.sessionID === children[i]));
  assert.ok(children[0] !== children[1] && children[1] === children[2]);
  const ids = events.filter(e => e.messageID && e.sessionID === children[1]).map(e => e.messageID);
  assert.equal(ids.length, 2);
  assert.ok(ids[0] !== ids[1] && ids.every(id => /^msg_[a-zA-Z0-9]+$/u.test(id)));
  assert.ok([parent, ...children].every(id => /^ses_[a-zA-Z0-9]+$/u.test(id)));
  for (const id of new Set([parent, ...children])) read(`/api/session/${id}`);
  for (const id of ids) read(`/api/session/${children[1]}/message/${id}`);
  return { parent, ids, transport: path => responses.get(path) };
}

export async function trial(proposals) {
  const request = randomUUID();
  const entry = values => [{ namespace: 'news', key: ['updates'], values }];
  const expected = proposals ?? [{ phase: 'new-key', entries: entry({ en: 'Updates' }) },
    { phase: 'sync', entries: entry({ fr: 'Actualités' }) }];
  const { server, children, toolsSeen } = provider(request, expected);
  const role = { mode: 'subagent', description: 'Read locale', permissions: [
    { action: '*', resource: '*', effect: 'deny' }, { action: 'read', resource: 'locale.json', effect: 'ask' },
  ] };
  let directory, captured;
  await runBrief({
    server, observer, config: { agents: { translator: role, scout: role } },
    prepare(dir) { directory = dir; },
    check(events) {
      assert.deepEqual(toolsSeen, [['read'], ['read'], ['read']]);
      captured = snapshot(directory, events, children);
    },
  });
  const { parent, ids, transport } = captured;
  const spec = { owner: 'translator', session: children[1], parent, directory, request };
  await assert.rejects(readProposal({ ...spec, session: children[0] }, ids[0], transport));
  const records = await Promise.all(ids.map(id => readProposal(spec, id, transport)));
  assert.ok(JSON.stringify(records) === JSON.stringify(expected));
  return records;
}

if (process.argv[1] === import.meta.filename) {
  try {
    await trial();
    console.log('OpenCode 2.6.6: scout excluded, fresh and resumed translator proposals verified.');
  } catch {
    console.error('OpenCode locale proof failed. Check the standalone host and sandbox.');
    process.exitCode = 1;
  }
}
