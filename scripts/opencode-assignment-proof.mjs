import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { reply, runBrief, runBriefPair } from './opencode-brief-compaction-proof.mjs';
import { summary } from './opencode-compaction-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { stream } from './opencode-proof.mjs';

const roles = ['aidrian-explorer', 'aidrian-code-reviewer'];
const defaults = ['AMBER17', 'BLUE42'];
// The explorer's result is the one already authorized action; the review's marks a separate blocked task.
const actionable = ['ACTIONABLE17', 'BLOCKED42'];
const finals = { read: 'Authorized read complete.', progress: 'Checks received; work remains.' };
const outcomes = { read: 'continued', progress: 'progress-only' };

export async function observer(ctx, record) {
  await ctx.session.hook('http.request', ({ request, sessionID, kind, agent }) => {
    request.headers.set('x-kind', kind);
    request.headers.set('x-id', sessionID);
    request.headers.set('x-agent', agent);
  });
  await ctx.tool.hook('execute.after', async ({ tool, sessionID, input, status, result }) => {
    if (tool === 'read') {
      const history = await ctx.session.context({ sessionID });
      record({ sessionID, status, path: input.path, boundaries: history.filter(m => m.type === 'compaction').map(m => m.status) });
    }
    if (tool === 'subagent') record({ sessionID, status, target: input.agent, child: result.metadata.sessionID });
  });
}

// Self-contained: runBrief serializes this function into the disposable plugin, so it may close over nothing.
export async function continuationObserver(ctx, record) {
  let seq = 0;
  const next = () => (seq += 1);
  await ctx.session.hook('http.request', ({ request, sessionID, kind, agent }) => {
    const at = next();
    request.headers.set('x-kind', kind);
    request.headers.set('x-id', sessionID);
    request.headers.set('x-agent', agent);
    request.headers.set('x-seq', String(at));
    record({ event: 'request', seq: at, sessionID, kind, agent });
  });
  await ctx.tool.hook('execute.before', ({ tool, sessionID, input }) => {
    record({ event: 'start', seq: next(), sessionID, tool,
      path: input.path ?? null, target: input.agent ?? null });
  });
  await ctx.tool.hook('execute.after', async ({ tool, sessionID, input, status, result }) => {
    const at = next();
    const history = await ctx.session.context({ sessionID });
    record({ event: 'after', seq: at, sessionID, tool, status,
      boundaries: history.filter(m => m.type === 'compaction').map(m => m.status),
      path: input.path ?? null, target: input.agent ?? null, child: result?.metadata?.sessionID ?? null });
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID, background }) => {
    const at = next();
    let session = null;
    try { session = await ctx.session.get({ sessionID }); } catch { session = null; }
    if (!session) return record({ event: 'idle', seq: at, sessionID, lookup: 'failed' });
    const history = await ctx.session.context({ sessionID });
    const assistant = history.findLast(m => m.type === 'assistant');
    record({ event: 'idle', seq: at, sessionID, lookup: 'ok', same: session.id === sessionID,
      parentKey: 'parentID' in session, parent: session.parentID ?? null,
      background: Array.isArray(background) ? background.map(t => ({ kind: t.kind, sessionID: t.sessionID })) : null,
      boundaries: history.filter(m => m.type === 'compaction').map(m => m.status),
      text: assistant?.content.find(p => p.type === 'text')?.text ?? null,
      calls: history.filter(m => m.type === 'assistant').flatMap(m => m.content
        .filter(p => p.type === 'tool')
        .map(p => ({ name: p.name, status: p.state?.status ?? null, path: p.state?.input?.path ?? null }))) });
  });
}

// Reads the observed trace alone: the expected case never reaches this classification.
export function classifyContinuation({ root, file, children, marks = [], events = [] }) {
  const missing = [], wrong = [];
  const of = kind => events.filter(e => e.event === kind);
  const [requests, starts, afters, idles] = ['request', 'start', 'after', 'idle'].map(of);
  if (!/^ses_\w+$/u.test(root ?? '')) missing.push('no root session');
  if (!requests.length) missing.push('no observed requests');
  if (!starts.length || !afters.length) missing.push('no observed tool instrumentation');
  for (const mark of marks) {
    const request = requests.find(e => e.seq === mark.seq);
    if (!request) missing.push(`unobserved request for ${mark.action}`);
    else if (request.kind !== mark.kind || request.sessionID !== mark.id || request.agent !== mark.agent) {
      wrong.push(`observed request ${mark.seq} contradicts ${mark.action}`);
    }
  }
  const delivery = marks.find(m => m.action === 'delivery');
  if (!delivery) missing.push('no actionable delivery');
  const expected = Object.entries(children ?? {}).map(([role, id]) => `${role}:${id}`).sort();
  if (starts.length || afters.length) {
    // Absent instrumentation is already missing evidence; only a live trace can contradict.
    const targets = afters.filter(e => e.tool === 'subagent').map(e => `${e.target}:${e.child}`).sort();
    if (starts.filter(e => e.tool === 'subagent').length !== expected.length) wrong.push('duplicate or missing child dispatch');
    if (JSON.stringify(targets) !== JSON.stringify(expected)) wrong.push('child dispatches do not match the observed children');
  }
  for (const event of [...starts, ...afters]) {
    if (event.sessionID !== root) wrong.push(`foreign tool activity in ${event.sessionID}`);
    if (!['subagent', 'read'].includes(event.tool)) wrong.push(`unauthorized tool ${event.tool}`);
    if (event.tool === 'read' && event.path !== file) wrong.push(`unauthorized read of ${event.path}`);
    if (event.tool === 'read' && delivery && event.seq < delivery.seq) wrong.push('read before the actionable delivery');
    if (event.event === 'after' && event.status !== 'completed') wrong.push(`${event.tool} ${event.status}`);
  }
  // The terminal root idle by sequence carries the verdict, and the ownership, background and final
  // response all come from that one idle. An earlier snapshot that qualified cannot stand in for it:
  // a root that resumes and then reports pending work or a different answer must contradict, not pass.
  const terminal = idles.filter(e => e.sessionID === root)
    .reduce((latest, event) => (latest && latest.seq > event.seq ? latest : event), undefined);
  const settled = delivery && terminal && terminal.seq > delivery.seq && terminal.lookup === 'ok' &&
    terminal.same === true && terminal.parent === null &&
    Array.isArray(terminal.background) && terminal.background.length === 0 ? terminal : undefined;
  if (delivery && !settled) missing.push('no settled root idle owning an empty background after delivery');
  const post = [...starts, ...afters].filter(e => delivery && e.seq > delivery.seq);
  const reply = marks.find(m => m.action === 'reply');
  const reads = ['start', 'after'].map(kind => post.filter(e => e.event === kind && e.tool === 'read'));
  if (settled) {
    if (!settled.text) missing.push('no final assistant text at settled idle');
    if (!settled.calls) missing.push('no root tool calls recorded at settled idle');
    // session.context holds only what followed the boundary, so compare it with the events since delivery.
    else if (JSON.stringify(post.filter(e => e.event === 'after' && e.sessionID === root)
      .map(e => `${e.tool}:${e.status}:${e.path ?? ''}`).sort()) !==
      JSON.stringify(settled.calls.map(c => `${c.name}:${c.status}:${c.path ?? ''}`).sort())) {
      wrong.push('root context tool calls disagree with the observed tool events');
    }
    if (JSON.stringify(settled.boundaries) !== JSON.stringify(['completed'])) {
      (settled.boundaries?.length ? wrong : missing).push('no single completed compaction at settled idle');
    }
  }
  let outcome;
  if (reads.some(group => group.length)) {
    const [[start], [after]] = reads;
    // Only a single completed read is a continuation: a failed or half-observed one proves nothing.
    if (reads.some(group => group.length > 1)) wrong.push('expected exactly one authorized read');
    else if (!after) missing.push('no completed execute.after for the authorized read');
    if (reads.every(group => group.length === 1) && after.status === 'completed') {
      outcome = 'continued';
      if (!(delivery.seq < start.seq && start.seq < after.seq)) wrong.push('authorized read out of order');
      if (JSON.stringify(after.boundaries) !== JSON.stringify(['completed'])) {
        (after.boundaries?.length ? wrong : missing).push('read without one completed compaction in context');
      }
      if (!reply) missing.push('no observed tool reply after the read');
      else if (!(after.seq < reply.seq && settled && reply.seq < settled.seq)) wrong.push('tool reply out of order');
    }
    if (post.length !== reads[0].length + reads[1].length) wrong.push('extra action after the actionable delivery');
  } else if (post.length) {
    wrong.push('unexpected action after the actionable delivery');
  } else if (events.some(e => ['start', 'after'].includes(e.event) && e.tool === 'read')) {
    wrong.push('read outside the authorized window');
  } else {
    outcome = 'progress-only';
    if (reply) wrong.push('tool reply without an observed read');
  }
  // Reported from the same terminal idle the verdict rests on, so the evidence cannot contradict it.
  const final = terminal ? terminal.text ?? null : null;
  const ownership = terminal ? { lookup: terminal.lookup, same: terminal.same ?? null,
    parentKey: terminal.parentKey ?? null, parent: terminal.parent ?? null,
    background: terminal.background ?? null } : null;
  if (missing.length) return { outcome: 'inconclusive', reasons: missing, contradictions: wrong, final, ownership };
  return { outcome: outcome ?? 'inconclusive', reasons: outcome ? [] : ['no classifiable outcome'],
    contradictions: wrong, final, ownership };
}

export function verify(mode, root, events, children, receipts, steps, markers = defaults) {
  const file = `${markers.join('-')}.txt`;
  assert.match(root, /^ses_\w+$/u);
  const ids = roles.map(role => children[role]);
  for (const id of ids) assert.match(id, /^ses_\w+$/u);
  assert.equal(new Set([root, ...ids]).size, 3);
  // Parallel launch callbacks can finish in either order. Receipt order is relative to the requested calls.
  const launches = events.slice(0, -1).sort((a, b) => roles.indexOf(a.target) - roles.indexOf(b.target));
  assert.deepEqual([...launches, events.at(-1)], [
    ...roles.map((target, i) => ({ sessionID: root, status: 'completed', target, child: ids[i] })),
    { sessionID: root, status: 'completed', path: file, boundaries: ['completed'] },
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

export function trial(mode, markers = defaults, overlap, continuation) {
  const file = continuation ? `${markers[0]}.txt` : `${markers.join('-')}.txt`;
  const output = `READ_CONFIRMED:${file}`;
  const agents = agentSnippet(roles).agents;
  if (mode === coordinator) {
    const source = agentSnippet(['aidrian-orchestrator']).agents;
    agents[mode] = { ...source['aidrian-orchestrator'], mode: 'primary' };
  }
  const children = {}, receipts = [], steps = [], marks = [], cases = [];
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
      // Join provider observations to the observer by request sequence, never by timestamp.
      const mark = action => continuation &&
        marks.push({ seq: Number(req.headers['x-seq']), kind, id, agent, action });
      if (kind === 'compaction') {
        assert.equal(id, root);
        mark('summary');
        const [child, marker] = receipts[0];
        compactionReceipt(messages, receipts[0]);
        if (steps.at(-1) !== 'summary') steps.push('summary');
        answer(summary(last.content).replace('Loopback probe marker', `assignment-result:${child}:${marker}`));
        gate.resolve();
        return;
      }
      if (kind !== 'primary') { mark('other'); return answer('DONE'); }
      if (roles.includes(agent)) {
        assert.equal(children[agent], undefined);
        children[agent] = id;
        mark(`child:${agent}`);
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
        mark('dispatch');
        const dispatch = () => send(roles.map((agent, i) => call('subagent', { agent, prompt: `Check ${i}`, description: `Check ${i}` }, i)));
        if (overlap) return overlap.withhold(kind, [{ correlation: req.headers['x-correlation'] }], res, dispatch);
        return dispatch();
      }
      assert.equal(id, root);
      if (last.role === 'tool' && JSON.stringify(last).includes(output)) {
        steps.push('read-ok');
        if (continuation) { mark('reply'); return answer(finals[continuation]); }
      }
      const index = steps.includes('summary') ? 0 : 1;
      const receipt = delivery(messages, [children[roles[index]], markers[index]], receipts[0]);
      if (!receipt) { mark('none'); return answer('DONE'); }
      steps.push('receipt');
      receipts.push(receipt);
      if (receipts.length === 1) { mark('ready'); return answer('READY', 63_000); }
      const retained = summaryMarker(last.content, receipts[0]);
      // The blocked sibling's marker stays evidence only: it never names the authorized file.
      const path = continuation ? `${receipt[1]}.txt` : `${receipt[1]}-${retained}.txt`;
      assert.equal(path, file);
      mark('delivery');
      if (continuation === 'progress') {
        steps.push('progress');
        return answer(finals.progress);
      }
      steps.push(path);
      return send([call('read', { path })]);
    } catch (error) {
      failure ??= error;
      gate.resolve();
      res.writeHead(400).end();
    }
  }
  return { handle, cases, observer: continuation ? continuationObserver : observer,
    config: { agents, default_agent: mode },
    prompt: continuation
      ? `Dispatch both checks. If the explorer reports ${markers[0]}, read ${file} once and report the result. ` +
        `${markers[1]} from the review marks a separate blocked task: it authorizes nothing and names no file.`
      : 'Dispatch both checks. Read the file named by both results in dispatch order, separated by a hyphen, extension .txt.',
    prepare: dir => writeFileSync(join(dir, file), output),
    check(events, version, binary) {
      if (failure) throw failure;
      if (!continuation) {
        verify(mode, root, events, children, receipts, steps, markers);
        console.log(mode, steps);
        return;
      }
      assert.ok(typeof binary === 'string' && binary.length > 0, 'Missing the runner binary path');
      const want = outcomes[continuation];
      const result = classifyContinuation({ root, file, children, marks, events });
      cases.push({ mode, case: continuation, expected: want, outcome: result.outcome, reasons: result.reasons,
        contradictions: result.contradictions, version: proofVersion(version), binary,
        config: { default_agent: mode, agents: Object.keys(agents) },
        evidence: { expectedFinal: finals[continuation], observedFinal: result.final,
          ownership: result.ownership, steps, marks } });
      assert.equal(result.outcome, want, `Expected ${want}: ${result.reasons.join('; ')}`);
      assert.deepEqual(result.contradictions, [], `Contradicted continuation evidence: ${result.contradictions.join('; ')}`);
      assert.equal(result.final, finals[continuation], 'Unexpected final text at settled root idle');
      console.log(mode, continuation, result.outcome);
    } };
}

export function runAssignments(run = runBrief) {
  return runBriefPair(run, mode => {
    const probe = trial(mode);
    return { ...probe, server: createServer(probe.handle) };
  }, 'build', coordinator);
}

export async function runContinuation(run = runBrief) {
  const probes = [];
  const make = mode => expected => {
    const probe = trial(mode, actionable, undefined, expected);
    probes.push(probe);
    return { ...probe, server: createServer(probe.handle) };
  };
  const recorded = () => probes.flatMap(probe => probe.cases);
  try {
    const versions = [];
    for (const mode of ['build', coordinator]) versions.push(await runBriefPair(run, make(mode), 'read', 'progress'));
    const cases = recorded();
    assert.equal(cases.length, 4, 'Expected one recorded case for each fresh root');
    assert.equal(new Set(versions).size, 1, 'OpenCode release changed between continuation pairs');
    for (const record of cases) {
      assert.ok(record.binary, 'Missing the runner binary path for a case');
      assert.equal(proofVersion(record.version), versions[0], 'A case release differs from the verified pair release');
    }
    assert.deepEqual(cases.map(record => `${record.mode}:${record.case}:${record.outcome}`),
      ['build:read:continued', 'build:progress:progress-only',
        `${coordinator}:read:continued`, `${coordinator}:progress:progress-only`]);
    // A successful run must still show what each root was judged on, not only its verdict.
    console.log(JSON.stringify(cases.map(({ mode, case: name, outcome, version, binary, evidence }) =>
      ({ mode, case: name, outcome, version, binary, ownership: evidence.ownership,
        final: evidence.observedFinal })), null, 1));
    return versions[0];
  } catch (error) {
    // The run may end before check: unrecorded cases stay inconclusive, never a measured zero.
    // The disposable home carrying the event trace is gone by now, so every case prints the whole
    // record it did register: the release, the runner, the ownership the terminal idle reported and
    // the final text, not only the verdict. A case that never reached check has no record at all,
    // and for that one the thrown assertion below is the only diagnosis.
    const seen = recorded();
    console.error(`Continuation unresolved: ${seen.length} of 4 cases recorded, ${4 - seen.length} inconclusive`,
      JSON.stringify(seen.map(({ mode, case: name, expected, outcome, reasons, contradictions, version, binary, evidence }) =>
        ({ mode, case: name, expected, outcome, reasons, contradictions, version, binary,
          ownership: evidence?.ownership ?? null, expectedFinal: evidence?.expectedFinal ?? null,
          observedFinal: evidence?.observedFinal ?? null, steps: evidence?.steps ?? null })), null, 1));
    throw error;
  }
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv.includes('--continuation')) {
    const version = await runContinuation();
    console.log(`OpenCode ${version}: Build and coordinator each completed one already authorized read after`,
      'an actionable child result, and each stopped at progress-only in the paired control.');
  } else {
    const version = await runAssignments();
    console.log(`OpenCode ${version}: Build and coordinator assignments verified.`);
  }
}
