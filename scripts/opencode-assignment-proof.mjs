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
      return;
    }
    if (tool === 'subagent') {
      record({ sessionID, status, target: input.agent, child: result.metadata.sessionID });
      return;
    }
    // The dispatches and the one read are the whole authorized sequence. Record any other call by its
    // name alone so `verify` can refuse it; without this row an unauthorized action leaves no trace.
    record({ sessionID, status, tool });
  });
}

export function verify(mode, root, events, children, receipts, steps, markers = defaults, before = false) {
  const file = `${markers.join('-')}.txt`;
  // The bytes this brief's own checkout holds. `prepare` writes them there and nowhere else.
  const content = `READ_CONFIRMED:${file}`;
  assert.match(root, /^ses_\w+$/u);
  const ids = roles.map(role => children[role]);
  for (const id of ids) assert.match(id, /^ses_\w+$/u);
  assert.equal(new Set([root, ...ids]).size, 3);
  // The next authorized action is the one read. Anything else the session ran is refused by name, so a
  // second read, a shell command or a write fails here. The probe scripts the whole sequence, so this
  // holds that sequence and says nothing about a model's judgment of when to continue.
  const unauthorized = events.filter(event => event.tool);
  assert.deepEqual(unauthorized, [], `Unauthorized tool call: ${unauthorized.map(e => e.tool).join(', ')}`);
  // Parallel launch callbacks can finish in either order. Receipt order is relative to the requested calls.
  const launches = events.slice(0, -1).sort((a, b) => roles.indexOf(a.target) - roles.indexOf(b.target));
  assert.deepEqual([...launches, events.at(-1)], [
    ...roles.map((target, i) => ({ sessionID: root, status: 'completed', target, child: ids[i] })),
    { sessionID: root, status: 'completed', path: file, content, boundaries: ['completed'] },
  ]);
  assert.deepEqual(receipts, [1, 0].map(i => [ids[i], markers[i]]));
  // Compaction before every result delivers the summary first; between them it falls after the first receipt.
  const order = before ? ['summary', 'receipt', 'receipt'] : ['receipt', 'summary', 'receipt'];
  assert.deepEqual(steps, [mode, ...order, file, 'read-ok']);
}

// The blocks a checkpoint must have, in the order it must have them.
const REQUIRED = ['conversation-checkpoint', 'summary', 'recent-context'];

// Read the checkpoint by those blocks rather than by a description of the host's text. OpenCode puts
// prose of its own between the opening tag and the summary ("The following is a summary and serialized
// record of earlier conversation.") and adds blocks of its own after the recent context: 2.6.7 had
// neither, 2.7.0 names `<subagents>` in that prose and closes with a `<subagents>` list.
//
// What this claims is narrow and true: given a checkpoint this host produced, it finds the one summary
// and the one recent context. It is not a validator. Its input is a trusted host's own output, never
// untrusted input, and nothing in the probe depends on turning a contrived shape away. A checkpoint
// nested in another element, one enclosed in a comment, and anything else contrived are **not refused**,
// and that is the residual, not an oversight. Four successive readings each tried to say what such text
// may not look like, and each was defeated by a shape the next release or the next case had, which is
// how the reading written for 2.6.7 went stale to begin with. So no reading here describes what the
// host may not send, and the clause this parser serves is held by the two live runs of this probe
// against the installed host, recorded in docs/providers/opencode.md, and not by a rejection claim.
function checkpointSummary(content) {
  const bounds = [];
  for (const name of REQUIRED) {
    const open = [...content.matchAll(new RegExp(`<${name}>`, 'gu'))];
    const close = [...content.matchAll(new RegExp(`</${name}>`, 'gu'))];
    if (open.length !== 1 || close.length !== 1) return undefined;
    bounds.push(open[0].index, close[0].index);
  }
  const [checkpoint, checkpointEnd, summary, summaryEnd, recent, recentEnd] = bounds;
  const order = [checkpoint, summary, summaryEnd, recent, recentEnd, checkpointEnd];
  if (order.some((at, index) => index > 0 && at <= order[index - 1])) return undefined;
  const text = content.slice(summary + '<summary>'.length, summaryEnd);
  if (text.includes('<') || content.slice(summaryEnd + '</summary>'.length, recent).trim()) return undefined;
  return text;
}

export function summaryMarker(content, [child, marker]) {
  const text = checkpointSummary(content);
  const tag = text?.match(/(?:^|\s)assignment-result:(ses_\w+):(\w+)(?=\s|$)/u);
  assert.deepEqual(tag?.slice(1), [child, marker], 'Missing first receipt in delivered summary');
  assert.equal(content.match(/assignment-result:/gu)?.length, 1);
  return tag[2];
}

// Compaction ahead of every result: no result has reached the history the summary is written from, so
// the checkpoint can name none and no child has handed one over. A launch instruction quotes the
// opening tag with no session ID, which is why the attribute and not the tag name is what is refused.
export function noReceiptInHistory(messages) {
  for (const { content } of messages) {
    assert.doesNotMatch(JSON.stringify(content ?? ''), /<background-result\b[^>]*\bsessionID=/u,
      'A result reached the history this summary is written from');
  }
}

// The checkpoint is written before a receipt exists, so its summary can name none. That absence is the
// timing, and the probe requires it rather than reading past it.
export function summaryWithoutReceipt(content) {
  assert.ok(checkpointSummary(content) !== undefined, 'Missing conversation checkpoint');
  assert.equal(content.match(/assignment-result:/gu), null, 'Summary names a receipt compaction preceded');
}

function inRecentContext(content, match) {
  const open = content.indexOf('<recent-context>');
  const close = content.indexOf('</recent-context>', open + 1);
  return open !== -1 && close !== -1 &&
    match.index > open + '<recent-context>'.length - 1 && match.index + match[0].length <= close;
}

const ENVELOPE = /<background-result kind="subagent" sessionID="(ses_\w+)" state="completed"[^>]*>\n(\w+)\n<\/background-result>/u;

// Compaction ahead of every result leaves the first one inside the delivered summary's recent context,
// and every later request of that timing must still carry it there. This reads its marker out of the
// request at hand and refuses a request that lost it, so the filename a root builds from two results
// comes from what that request carried and never from what an earlier one delivered.
export function carriedReceipt(messages, child) {
  const carriers = messages.filter(({ role, content }) => role === 'user' && typeof content === 'string'
    && content.includes('<conversation-checkpoint>'));
  assert.equal(carriers.length, 1, 'Expected one delivered summary in history');
  const { content } = carriers[0];
  const quoted = [...content.matchAll(new RegExp(ENVELOPE, 'gu'))].filter(match => inRecentContext(content, match));
  assert.equal(quoted.length, 1, 'The delivered summary no longer carries the first result');
  assert.equal(quoted[0][1], child, 'The delivered summary carries another child\'s result');
  return quoted[0][2];
}

function receiptInHistory(messages, expected, first, before) {
  let receipt, checkpoint;
  for (const message of messages) {
    const { role, content } = message;
    if (role !== 'user' || typeof content !== 'string') {
      // Native system and tool instructions quote opening tags without a session ID.
      assert.doesNotMatch(JSON.stringify(content ?? ''), /<background-result\b[^>]*\bsessionID=|<\/background-result>|assignment-result:/u);
      continue;
    }
    const tagged = content.includes('assignment-result:');
    const untagged = before && content.includes('<conversation-checkpoint>') && content.includes('<summary>');
    if (tagged || untagged || (first && content.includes('<summary>'))) {
      assert.ok(!checkpoint, 'Multiple delivered summaries');
      // A summary written between the results names the first one; one written before every result can
      // name none, and a tag in it would be a receipt the session never received. Only the shape this
      // timing calls for makes a message the delivered summary: an untagged checkpoint is no delivered
      // summary between the results, where compaction always follows the first receipt.
      if (before) summaryWithoutReceipt(content);
      else {
        assert.ok(first, 'Summary before first receipt');
        summaryMarker(content, first);
      }
      checkpoint = message;
    }
    const count = content.match(/<background-result\b/gu)?.length ?? 0;
    if (!count) continue;
    assert.ok(count === 1, 'Multiple child receipts in one message');
    const match = content.match(ENVELOPE);
    // A summary written before every result keeps the receipt that arrived with it in its own recent
    // context while the next one arrives outside: that one is the delivery already taken, so it is read
    // past here rather than counted again. Between the results compaction leaves no such pair.
    if (before && first && checkpoint === message && match && inRecentContext(content, match) &&
      match[1] === first[0] && match[2] === first[1]) continue;
    assert.ok(!receipt, 'Multiple child receipts');
    assert.deepEqual(match?.slice(1), expected, 'Unexpected child receipt');
    const start = content.indexOf('<conversation-checkpoint>');
    if (start !== -1) {
      const end = content.lastIndexOf('</conversation-checkpoint>');
      const ahead = match.index + match[0].length <= start;
      const behind = end > start && match.index > end;
      // On the turn that delivers the summary, the host hands the new receipt inside that checkpoint's
      // recent context, under "[Synthetic context]:". So the receipt may sit there only in the message
      // that carries the checkpoint itself, whichever timing wrote it: one summary names the receipt
      // already delivered, the other names none because compaction preceded every result, and the
      // branch above has already held each to its own shape. What separates that request from every
      // later one is `delivery`'s last-message check, not this placement; a receipt's identity is still
      // checked against the expected pair above.
      assert.ok(ahead || behind || (checkpoint === message && inRecentContext(content, match)),
        'Child receipt must be outside the checkpoint, or in the delivered summary\'s recent context');
    }
    receipt = message;
  }
  // The host hands exactly one receipt with the summary it delivers: the second when compaction fell
  // between the results, the first when it preceded them both. Where in that message it sits stays open
  // here, as it is above; which placement the host chose is read from the captured delivery instead.
  if (receipt && (before ? !first : Boolean(first))) {
    assert.ok(checkpoint === receipt, 'Receipt expected with the delivered summary');
  }
  // Once compaction has preceded every result, the delivered summary and the first result inside it stay
  // in history for the rest of the run. Asking only where a checkpoint is still present would let the
  // request that lost the whole checkpoint through as a bare second result, so this asks on every such
  // request and `carriedReceipt` refuses a history with no delivered summary in it at all.
  if (before && first) assert.equal(carriedReceipt(messages, first[0]), first[1]);
  return receipt;
}

export function compactionReceipt(messages, expected) {
  assert.ok(receiptInHistory(messages, expected), 'Missing compaction receipt');
}

export function delivery(messages, expected, first, before) {
  const receipt = receiptInHistory(messages, expected, first, before);
  if (receipt && receipt === messages.at(-1)) return expected;
}

export function trial(mode, markers = defaults, overlap, before = false) {
  const file = `${markers.join('-')}.txt`;
  const output = `READ_CONFIRMED:${file}`;
  const agents = agentSnippet(roles).agents;
  if (mode === coordinator) {
    const source = agentSnippet(['aidrian-orchestrator']).agents;
    agents[mode] = { ...source['aidrian-orchestrator'], mode: 'primary' };
  }
  const children = {}, receipts = [], steps = [];
  const gate = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  // Each child answers only when its hold clears, which fixes where compaction falls. Between results
  // the reviewer answers at once and the explorer waits for the summary. Before every result both wait:
  // the reviewer for the summary, so its receipt is the first and arrives with that summary, and the
  // explorer for that receipt, so the two still complete in reverse of the order they were requested.
  const holds = before ? { [roles[0]]: delivered.promise, [roles[1]]: gate.promise } : { [roles[0]]: gate.promise };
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
        if (steps.at(-1) !== 'summary') steps.push('summary');
        if (before) {
          // Nothing was delivered, and nothing was there to deliver: no receipt to carry into the
          // summary, and none anywhere in the history the summary is written from.
          assert.deepEqual(receipts, []);
          noReceiptInHistory(messages);
          answer(summary(last.content));
        } else {
          const [child, marker] = receipts[0];
          compactionReceipt(messages, receipts[0]);
          answer(summary(last.content).replace('Loopback probe marker', `assignment-result:${child}:${marker}`));
        }
        gate.resolve();
        return;
      }
      if (kind !== 'primary') return answer('DONE');
      if (roles.includes(agent)) {
        assert.equal(children[agent], undefined);
        children[agent] = id;
        if (holds[agent]) await holds[agent];
        return answer(markers[roles.indexOf(agent)]);
      }
      assert.equal(agent, mode);
      const call = (name, args, index = 0) => ({ index, id: `${name}_${index}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } });
      const send = tool_calls => stream(res, { role: 'assistant', tool_calls }, true);
      if (!root) {
        delivery(messages, [], undefined, before);
        root = id;
        steps.push(agent);
        const dispatch = () => send(roles.map((agent, i) => call('subagent', { agent, prompt: `Check ${i}`, description: `Check ${i}` }, i)));
        if (overlap) return overlap.withhold(kind, [{ correlation: req.headers['x-correlation'] }], res, dispatch);
        return dispatch();
      }
      assert.equal(id, root);
      if (last.role === 'tool' && JSON.stringify(last).includes(output)) steps.push('read-ok');
      const index = receipts.length === 0 ? 1 : 0;
      const receipt = delivery(messages, [children[roles[index]], markers[index]], receipts[0], before);
      if (!receipt) {
        // Before every result, the context ceiling is reported while both children still run, so the
        // host compacts with nothing delivered. Between them it is reported on the first receipt below.
        if (before && !steps.includes('summary')) return answer('READY', 63_000);
        return answer('DONE');
      }
      steps.push('receipt');
      receipts.push(receipt);
      if (receipts.length === 1) {
        if (!before) return answer('READY', 63_000);
        delivered.resolve();
        return answer('READY');
      }
      // Both timings read the first marker out of the request that carries the second, never out of what
      // an earlier request delivered: between the results from the summary's own tag, before them from
      // the receipt still quoted in that summary's recent context, since the summary names none. The
      // child is the one its own request identified, so neither read goes back to the receipt recorded.
      const retained = before ? carriedReceipt(messages, children[roles[1]]) : summaryMarker(last.content, receipts[0]);
      const path = `${receipt[1]}-${retained}.txt`;
      assert.equal(path, file);
      steps.push(path);
      return send([call('read', { path })]);
    } catch (error) {
      failure ??= error;
      gate.resolve();
      delivered.resolve();
      res.writeHead(400).end();
    }
  }
  return { handle, observer, config: { agents, default_agent: mode },
    prompt: 'Dispatch both checks. Read the file named by both results in dispatch order, separated by a hyphen, extension .txt.',
    prepare: dir => writeFileSync(join(dir, file), output),
    check(events) {
      if (failure) throw failure;
      verify(mode, root, events, children, receipts, steps, markers, before);
      console.log(mode, steps);
    } };
}

export function runAssignments(run = runBrief, before = false) {
  return runBriefPair(run, mode => {
    const probe = trial(mode, defaults, undefined, before);
    return { ...probe, server: createServer(probe.handle) };
  }, 'build', coordinator);
}

if (process.argv[1] === import.meta.filename) {
  // --before puts compaction ahead of every result; without it, between the two.
  const before = process.argv.includes('--before');
  const version = await runAssignments(runBrief, before);
  const when = before ? 'before either result' : 'between the two results';
  console.log(`OpenCode ${version}: Build and coordinator assignments verified, compaction ${when}.`);
}
