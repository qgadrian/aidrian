import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { reply, runBrief, runBriefPair } from './opencode-brief-compaction-proof.mjs';
import { summary } from './opencode-compaction-proof.mjs';
import { stream } from './opencode-proof.mjs';

const roles = ['aidrian-explorer', 'aidrian-code-reviewer'];
const defaults = ['AMBER17', 'BLUE42'];

export async function observer(ctx, record) {
  await ctx.session.hook('http.request', ({ request, sessionID, kind, agent }) => {
    request.headers.set('x-kind', kind);
    request.headers.set('x-id', sessionID);
    request.headers.set('x-agent', agent);
  });
  await ctx.tool.hook('execute.after', async ({ tool, sessionID, input, status, result }) => {
    if (tool === 'read') {
      const history = await ctx.session.context({ sessionID });
      // Carry the bytes the read returned, not only the path it asked for. Both roots ask for a path
      // shaped the same way, so only the content tells one brief's checkout from the other's.
      record({ sessionID, status, path: input.path, content: result?.output?.content,
        boundaries: history.filter(m => m.type === 'compaction').map(m => m.status) });
    }
    if (tool === 'subagent') record({ sessionID, status, target: input.agent, child: result.metadata.sessionID });
  });
}

export function verify(mode, root, events, children, receipts, steps, markers = defaults) {
  const file = `${markers.join('-')}.txt`;
  // The bytes this brief's own checkout holds. `prepare` writes them there and nowhere else.
  const content = `READ_CONFIRMED:${file}`;
  assert.match(root, /^ses_\w+$/u);
  const ids = roles.map(role => children[role]);
  for (const id of ids) assert.match(id, /^ses_\w+$/u);
  assert.equal(new Set([root, ...ids]).size, 3);
  // Parallel launch callbacks can finish in either order. Receipt order is relative to the requested calls.
  const launches = events.slice(0, -1).sort((a, b) => roles.indexOf(a.target) - roles.indexOf(b.target));
  assert.deepEqual([...launches, events.at(-1)], [
    ...roles.map((target, i) => ({ sessionID: root, status: 'completed', target, child: ids[i] })),
    { sessionID: root, status: 'completed', path: file, content, boundaries: ['completed'] },
  ]);
  assert.deepEqual(receipts, [1, 0].map(i => [ids[i], markers[i]]));
  assert.deepEqual(steps, [mode, 'receipt', 'summary', 'receipt', file, 'read-ok']);
}

export function summaryMarker(content, [child, marker]) {
  // OpenCode 2.6.7 puts its own prose between the opening tag and the summary ("The following is a
  // summary and serialized record of earlier conversation."). Accept that preamble or none, because it
  // is host text that other releases may omit; `[^<]*` still refuses any other tag in between.
  const checkpoint = content.match(/<conversation-checkpoint>[^<]*<summary>([^<]*)<\/summary>\s*<recent-context>.*?<\/recent-context>\s*<\/conversation-checkpoint>/su);
  const tag = checkpoint?.[1].match(/(?:^|\s)assignment-result:(ses_\w+):(\w+)(?=\s|$)/u);
  assert.deepEqual(tag?.slice(1), [child, marker], 'Missing first receipt in delivered summary');
  // The match accounts for one opening and closing tag of each kind. Reject any others.
  assert.equal(content.match(/<\/?(?:conversation-checkpoint|summary|recent-context)\b/gu).length, 6);
  assert.equal(content.match(/assignment-result:/gu)?.length, 1);
  return tag[2];
}

function inRecentContext(content, match) {
  const open = content.indexOf('<recent-context>');
  const close = content.indexOf('</recent-context>', open + 1);
  return open !== -1 && close !== -1 &&
    match.index > open + '<recent-context>'.length - 1 && match.index + match[0].length <= close;
}

function receiptInHistory(messages, expected, first) {
  let receipt, checkpoint;
  for (const message of messages) {
    const { role, content } = message;
    if (role !== 'user' || typeof content !== 'string') {
      // Native system and tool instructions quote opening tags without a session ID.
      assert.doesNotMatch(JSON.stringify(content ?? ''), /<background-result\b[^>]*\bsessionID=|<\/background-result>|assignment-result:/u);
      continue;
    }
    if (content.includes('assignment-result:') || (first && content.includes('<summary>'))) {
      assert.ok(first, 'Summary before first receipt');
      assert.ok(!checkpoint, 'Multiple delivered summaries');
      summaryMarker(content, first);
      checkpoint = message;
    }
    const count = content.match(/<background-result\b/gu)?.length ?? 0;
    if (!count) continue;
    assert.ok(count === 1 && !receipt, 'Multiple child receipts');
    const match = content.match(/<background-result kind="subagent" sessionID="(ses_\w+)" state="completed"[^>]*>\n(\w+)\n<\/background-result>/u);
    assert.deepEqual(match?.slice(1), expected, 'Unexpected child receipt');
    const start = content.indexOf('<conversation-checkpoint>');
    if (start !== -1) {
      const end = content.lastIndexOf('</conversation-checkpoint>');
      const before = match.index + match[0].length <= start;
      const after = end > start && match.index > end;
      // On the turn that delivers the summary, the host hands the new receipt inside that checkpoint's
      // recent context, under "[Synthetic context]:". Before any summary, a receipt there is replayed
      // history, so it stays rejected; its identity is still checked against the expected pair above.
      assert.ok(before || after || (first && inRecentContext(content, match)),
        'Child receipt must be outside the checkpoint, or in the delivered summary\'s recent context');
    }
    receipt = message;
  }
  if (receipt && first) assert.ok(checkpoint === receipt, 'Missing checkpoint on second receipt');
  return receipt;
}

export function compactionReceipt(messages, expected) {
  assert.ok(receiptInHistory(messages, expected), 'Missing compaction receipt');
}

export function delivery(messages, expected, first) {
  const receipt = receiptInHistory(messages, expected, first);
  if (receipt && receipt === messages.at(-1)) return expected;
}

export function trial(mode, markers = defaults, overlap) {
  const file = `${markers.join('-')}.txt`;
  const output = `READ_CONFIRMED:${file}`;
  const agents = agentSnippet(roles).agents;
  if (mode === coordinator) {
    const source = agentSnippet(['aidrian-orchestrator']).agents;
    agents[mode] = { ...source['aidrian-orchestrator'], mode: 'primary' };
  }
  const children = {}, receipts = [], steps = [];
  const gate = Promise.withResolvers();
  let root, failure;
  async function handle(req, res) {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, stream: streaming } = JSON.parse(text);
      const { 'x-kind': kind, 'x-id': id, 'x-agent': agent } = req.headers;
      const last = messages.at(-1);
      const answer = (content, tokens) => reply(res, streaming, content, tokens);
      if (kind === 'compaction') {
        assert.equal(id, root);
        const [child, marker] = receipts[0];
        compactionReceipt(messages, receipts[0]);
        if (steps.at(-1) !== 'summary') steps.push('summary');
        answer(summary(last.content).replace('Loopback probe marker', `assignment-result:${child}:${marker}`));
        gate.resolve();
        return;
      }
      if (kind !== 'primary') return answer('DONE');
      if (roles.includes(agent)) {
        assert.equal(children[agent], undefined);
        children[agent] = id;
        if (agent === roles[0]) await gate.promise;
        return answer(markers[roles.indexOf(agent)]);
      }
      assert.equal(agent, mode);
      const call = (name, args, index = 0) => ({ index, id: `${name}_${index}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } });
      const send = tool_calls => stream(res, { role: 'assistant', tool_calls }, true);
      if (!root) {
        delivery(messages, []);
        root = id;
        steps.push(agent);
        const dispatch = () => send(roles.map((agent, i) => call('subagent', { agent, prompt: `Check ${i}`, description: `Check ${i}` }, i)));
        if (overlap) return overlap.withhold(kind, [{ correlation: req.headers['x-correlation'] }], res, dispatch);
        return dispatch();
      }
      assert.equal(id, root);
      if (last.role === 'tool' && JSON.stringify(last).includes(output)) steps.push('read-ok');
      const index = steps.includes('summary') ? 0 : 1;
      const receipt = delivery(messages, [children[roles[index]], markers[index]], receipts[0]);
      if (!receipt) return answer('DONE');
      steps.push('receipt');
      receipts.push(receipt);
      if (receipts.length === 1) return answer('READY', 63_000);
      const retained = summaryMarker(last.content, receipts[0]);
      const path = `${receipt[1]}-${retained}.txt`;
      assert.equal(path, file);
      steps.push(path);
      return send([call('read', { path })]);
    } catch (error) {
      failure ??= error;
      gate.resolve();
      res.writeHead(400).end();
    }
  }
  return { handle, observer, config: { agents, default_agent: mode },
    prompt: 'Dispatch both checks. Read the file named by both results in dispatch order, separated by a hyphen, extension .txt.',
    prepare: dir => writeFileSync(join(dir, file), output),
    check(events) {
      if (failure) throw failure;
      verify(mode, root, events, children, receipts, steps, markers);
      console.log(mode, steps);
    } };
}

export function runAssignments(run = runBrief) {
  return runBriefPair(run, mode => {
    const probe = trial(mode);
    return { ...probe, server: createServer(probe.handle) };
  }, 'build', coordinator);
}

if (process.argv[1] === import.meta.filename) {
  const version = await runAssignments();
  console.log(`OpenCode ${version}: Build and coordinator assignments verified.`);
}
