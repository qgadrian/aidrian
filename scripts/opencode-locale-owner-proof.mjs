// Opt-in macOS trial: a disposable standalone host and a synthetic loopback provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readProposal, readStandalone } from './supervised-locales/opencode.mjs';
import { createServer } from 'node:http';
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
  const responses = new Map();
  function read(path) {
    responses.set(path, readStandalone(path, directory));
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
  const version = await runBrief({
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
  if (process.argv[1] === import.meta.filename) {
    console.log(`OpenCode ${version}: scout excluded, fresh and resumed translator proposals verified.`);
  }
  return records;
}

if (process.argv[1] === import.meta.filename) {
  try {
    await trial();
  } catch {
    console.error('OpenCode locale proof failed. Check the standalone host and sandbox.');
    process.exitCode = 1;
  }
}
