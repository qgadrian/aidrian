import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyContinuation, compactionReceipt, delivery, runContinuation, summaryMarker,
  verify } from '../scripts/opencode-assignment-proof.mjs';

const reviewer = ['ses_b', 'BLUE42'];
const original = `<background-result kind="subagent" sessionID="ses_b" state="completed">
BLUE42
</background-result>`;
// The preamble is the host's own, from test/fixtures/opencode-checkpoint-delivery.txt.
const preamble = `
The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.
`;
const checkpoint = (text, recent = original) => `<conversation-checkpoint>${preamble}<summary>${text}</summary>
<recent-context>${recent}</recent-context></conversation-checkpoint>`;
const user = content => ({ role: 'user', content });

test('initial delivery rejects a first receipt quoted in recent context', () => {
  const history = checkpoint('Earlier work', '');
  for (const content of [original, history + original, original + history]) {
    assert.deepEqual(delivery([user(content)], reviewer), reviewer);
  }
  assert.throws(() => delivery([user(checkpoint('Earlier work'))], reviewer), assert.AssertionError);
});

test('compaction rejects a first receipt quoted in recent context', () => {
  const prompt = user('## Results');
  const messages = [user(original), prompt];
  assert.equal(delivery(messages, reviewer), undefined);
  compactionReceipt(messages, reviewer);
  assert.throws(() => compactionReceipt([user(checkpoint('Earlier work')), prompt], reviewer), assert.AssertionError);
});

test('the checkpoint OpenCode actually delivers parses, preamble and quoted receipt included', () => {
  // Captured verbatim from a live 2.6.7 run of scripts/opencode-assignment-proof.mjs.
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-delivery.txt', import.meta.url), 'utf8');
  const tagged = ['ses_d5ffa99e9ffdGsL285M9yRkeTe', 'BLUE42'];
  const second = ['ses_d5ffa99e9ffeWmtdHSQhkie2bJ', 'AMBER17'];
  assert.equal(summaryMarker(content, tagged), 'BLUE42');
  assert.deepEqual(delivery([user(content)], second, tagged), second);
  // Pin the two properties the host's payload has and a narrower parser would reject.
  assert.match(content, /<conversation-checkpoint>\n[^<]*\S[^<]*\n\n<summary>/u);
  const open = content.indexOf('<recent-context>'), close = content.indexOf('</recent-context>');
  const receipt = content.indexOf('<background-result');
  assert.ok(open < receipt && receipt < close, 'The receipt arrives inside the recent context');
  assert.throws(() => delivery([user(content)], second), /Summary before first receipt/u);
});

test('the original receipt cannot substitute for the tagged result in the delivered summary', () => {
  const tag = 'assignment-result:ses_b:BLUE42';
  assert.equal(summaryMarker(checkpoint(tag), reviewer), 'BLUE42');
  for (const content of [checkpoint(''), checkpoint('BLUE42'), checkpoint('') + tag, checkpoint('assignment-result:ses_a:BLUE42')]) {
    assert.throws(() => summaryMarker(content, reviewer), /Missing first receipt/u);
  }
});

test('only the direct checkpoint summary in the delivering user message supplies the first marker', () => {
  const first = ['ses_b', 'BLUE42'], second = ['ses_a', 'AMBER17'];
  const tag = 'assignment-result:ses_b:BLUE42';
  const summary = `<summary>${tag}</summary>`;
  const recent = '<recent-context>Earlier messages</recent-context>';
  const wrap = body => `<conversation-checkpoint>${body}</conversation-checkpoint>`;
  const checkpoint = wrap(`${summary}\n${recent}`);
  const envelope = '<background-result kind="subagent" sessionID="ses_a" state="completed">\nAMBER17\n</background-result>';
  const check = (...messages) => delivery(messages, second, first);
  const delivered = user(checkpoint + envelope);
  assert.deepEqual(check(delivered), second);
  assert.deepEqual(check(user(envelope + checkpoint)), second);
  // The host delivers the new receipt inside the checkpoint's recent context: that is the live shape.
  const quoted = checkpoint.replace('</recent-context>', `${envelope}</recent-context>`);
  assert.equal(summaryMarker(quoted, first), 'BLUE42');
  assert.deepEqual(check(user(quoted)), second);
  // Before any summary is delivered, the same placement is replayed history, not a fresh receipt.
  assert.throws(() => delivery([user(quoted)], second), assert.AssertionError);
  assert.equal(check(delivered, { role: 'tool', content: 'read output' }), undefined);
  for (const invalid of [summary, wrap(summary), wrap(recent + summary), wrap(`<other>${summary}</other>${recent}`),
    wrap(`<recent-context>${summary}</recent-context>`), wrap(`<summary></summary><recent-context>${tag}</recent-context>`),
    wrap(`<summary><summary>${tag}</summary></summary>${recent}`), wrap(`${summary}<summary></summary>${recent}`),
    checkpoint + checkpoint, checkpoint.replace('ses_b', 'ses_other'), checkpoint.replace('BLUE42', 'RED81'),
    checkpoint.replace(tag, `not-${tag}`), checkpoint.replace(tag, `${tag}-other`),
    checkpoint.replace(tag, ''), checkpoint.replace(tag, `${tag}\n${tag}`)]) {
    assert.throws(() => summaryMarker(invalid, first), assert.AssertionError);
    assert.throws(() => check(user(invalid + envelope)), assert.AssertionError);
  }
  assert.throws(() => check(user(checkpoint), user(envelope)), assert.AssertionError);
  assert.throws(() => check(user('<conversation-checkpoint>'), user(`${summary}${recent}</conversation-checkpoint>${envelope}`)), assert.AssertionError);
  assert.throws(() => check(user(checkpoint), delivered), assert.AssertionError);
  assert.throws(() => check(user(wrap(`<summary></summary>${recent}`)), delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'tool', content: tag }, delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'assistant', content: checkpoint }, user(envelope)), assert.AssertionError);
});

function sample(mode) {
  const children = { 'aidrian-explorer': 'ses_a', 'aidrian-code-reviewer': 'ses_b' };
  const root = { sessionID: 'ses_root', status: 'completed' };
  const events = Object.entries(children).map(([target, child]) => ({ ...root, target, child }));
  const path = 'AMBER17-BLUE42.txt';
  events.push({ ...root, path, boundaries: ['completed'] });
  return [mode, root.sessionID, events, children, [['ses_b', 'BLUE42'], ['ses_a', 'AMBER17']],
    [mode, 'receipt', 'summary', 'receipt', path, 'read-ok']];
}

test('parallel launch callbacks do not determine parent receipt order', () => {
  for (const mode of ['build', 'aidrian-coordinator']) {
    const args = sample(mode);
    verify(...args);
    const events = args[2];
    [events[0], events[1]] = [events[1], events[0]];
    verify(...args);
  }
});

test('identity, receipt, completed compaction, both markers and read output are independent requirements', () => {
  for (const change of [
    args => { args[2][0].child = 'ses_b'; },
    args => { args[4][1][0] = 'ses_other'; },
    args => args[4].reverse(),
    args => args[5].splice(2, 1),
    args => { args[2][2].boundaries = ['failed']; },
    args => { args[5][4] = 'AMBER17.txt'; },
    args => { args[2][2].path = 'BLUE42.txt'; },
    args => args[5].pop(),
  ]) {
    const args = sample('build');
    change(args);
    assert.throws(() => verify(...args), assert.AssertionError);
  }
});

const binary = '/opt/homebrew/bin/opencode';
const root = 'ses_root';
const file = 'ACTIONABLE17.txt';
const children = { 'aidrian-explorer': 'ses_a', 'aidrian-code-reviewer': 'ses_b' };
const finals = { read: 'Authorized read complete.', progress: 'Checks received; work remains.' };

// One ordered trace per case. Every row carries the observer sequence the classifier joins on.
function continuationTrace(kind, mode = 'build') {
  const marks = [], events = [];
  let seq = 0;
  const request = (sessionID, agent, action, kindName = 'primary') => {
    events.push({ event: 'request', seq: ++seq, sessionID, kind: kindName, agent });
    if (action) marks.push({ seq, kind: kindName, id: sessionID, agent, action });
  };
  const idle = (sessionID, extra) => events.push({ event: 'idle', seq: ++seq, sessionID, lookup: 'ok',
    same: true, parentKey: true, parent: null, background: [], boundaries: ['completed'],
    text: finals[kind], calls: [], ...extra });
  request(root, mode, 'dispatch');
  for (const target of Object.keys(children)) {
    events.push({ event: 'start', seq: ++seq, sessionID: root, tool: 'subagent', path: null, target });
  }
  const dispatched = (target, boundaries) => events.push({ event: 'after', seq: ++seq, sessionID: root,
    tool: 'subagent', status: 'completed', boundaries, path: null, target, child: children[target] });
  request(children['aidrian-code-reviewer'], 'aidrian-code-reviewer', 'child:aidrian-code-reviewer');
  dispatched('aidrian-code-reviewer', []);
  idle(children['aidrian-code-reviewer'], { parent: root, boundaries: [], text: 'BLOCKED42' });
  request(root, mode, 'ready');
  request(root, mode, 'summary', 'compaction');
  request(children['aidrian-explorer'], 'aidrian-explorer', 'child:aidrian-explorer');
  dispatched('aidrian-explorer', ['completed']);
  idle(children['aidrian-explorer'], { parent: root, text: 'ACTIONABLE17' });
  request(root, mode, 'delivery');
  // session.context holds only what followed the boundary, so the dispatches are gone by settled idle.
  const calls = [];
  if (kind === 'read') {
    events.push({ event: 'start', seq: ++seq, sessionID: root, tool: 'read', path: file, target: null });
    events.push({ event: 'after', seq: ++seq, sessionID: root, tool: 'read', status: 'completed',
      boundaries: ['completed'], path: file, target: null, child: null });
    request(root, mode, 'reply');
    calls.push({ name: 'read', status: 'completed', path: file });
  }
  // A root idle that still owns background work can never settle the question.
  idle(root, { background: [{ kind: 'subagent', sessionID: children['aidrian-explorer'] }] });
  idle(root, { calls });
  return { root, file, children, marks, events };
}

const settled = trace => trace.events.findLast(e => e.event === 'idle' && e.sessionID === trace.root);

// A case passes only as the expected outcome with nothing contradicted: either half alone fails the run.
function rejected(trace, outcome, reason, recorded) {
  const result = classifyContinuation(trace);
  assert.ok(result.outcome !== outcome || result.contradictions.length, `${reason}: accepted as ${outcome}`);
  assert.match([...result.reasons, ...result.contradictions].join('; '), new RegExp(reason, 'u'));
  if (recorded) assert.equal(result.outcome, recorded, `${reason}: recorded as ${result.outcome}`);
}

test('each paired case classifies from the trace alone', () => {
  for (const [kind, outcome] of [['read', 'continued'], ['progress', 'progress-only']]) {
    for (const mode of ['build', 'aidrian-coordinator']) {
      const result = classifyContinuation(continuationTrace(kind, mode));
      assert.deepEqual(result, { outcome, reasons: [], contradictions: [], final: finals[kind],
        ownership: { lookup: 'ok', same: true, parentKey: true, parent: null, background: [] } });
    }
  }
});

test('a completed read needs one authorized, ordered, instrumented and owned action', () => {
  for (const [reason, change, recorded] of [
    ['foreign tool activity', t => { t.events.find(e => e.tool === 'read').sessionID = 'ses_other'; }],
    ['unauthorized read', t => { for (const e of t.events) if (e.tool === 'read') e.path = 'BLOCKED42.txt'; }],
    // A failed or half-observed read proves nothing, so it may never be recorded as a continuation.
    ['read failed', t => { t.events.find(e => e.event === 'after' && e.tool === 'read').status = 'failed'; }, 'inconclusive'],
    ['no completed execute.after for the authorized read',
      t => { t.events = t.events.filter(e => !(e.event === 'after' && e.tool === 'read')); }, 'inconclusive'],
    ['read without one completed compaction', t => { t.events.find(e => e.event === 'after' && e.tool === 'read').boundaries = []; }],
    ['read without one completed compaction', t => { t.events.find(e => e.event === 'after' && e.tool === 'read').boundaries = ['failed']; }],
    ['expected exactly one authorized read',
      t => t.events.push({ ...t.events.find(e => e.event === 'start' && e.tool === 'read'), seq: 99 }), 'inconclusive'],
    ['authorized read out of order', t => {
      const [start, after] = ['start', 'after'].map(kind => t.events.find(e => e.event === kind && e.tool === 'read'));
      [start.seq, after.seq] = [after.seq, start.seq];
    }],
    ['read before the actionable delivery', t => { for (const e of t.events) if (e.tool === 'read') e.seq = 2; }, 'inconclusive'],
    ['child dispatches do not match', t => t.events.push({ event: 'after', seq: 98, sessionID: root,
      tool: 'subagent', status: 'completed', boundaries: ['completed'], path: null,
      target: 'aidrian-explorer', child: 'ses_extra' })],
    ['no observed tool reply', t => { t.marks = t.marks.filter(m => m.action !== 'reply'); }],
    ['tool reply out of order', t => { t.marks.find(m => m.action === 'reply').seq = 99; }],
    ['no settled root idle', t => { settled(t).lookup = 'failed'; }],
    ['no settled root idle', t => { settled(t).same = false; }],
    ['no settled root idle', t => { settled(t).parent = 'ses_other'; }],
    ['no settled root idle', t => { settled(t).background = null; }],
    ['no settled root idle', t => { settled(t).sessionID = children['aidrian-explorer']; }],
    ['root context tool calls disagree', t => settled(t).calls.push({ name: 'read', status: 'completed', path: file })],
    // The context holds only what followed the boundary: a retained dispatch is a context the host cannot give.
    ['root context tool calls disagree', t => settled(t).calls.push({ name: 'subagent', status: 'completed', path: null })],
    ['no root tool calls recorded', t => { settled(t).calls = null; }],
    ['no single completed compaction at settled idle', t => { settled(t).boundaries = []; }],
    ['no single completed compaction at settled idle', t => { settled(t).boundaries = ['completed', 'completed']; }],
    ['no observed tool instrumentation', t => { t.events = t.events.filter(e => e.event !== 'start'); }],
    ['unobserved request for delivery', t => { t.marks.find(m => m.action === 'delivery').seq = 97; }],
    ['contradicts dispatch', t => { t.events.find(e => e.event === 'request').agent = 'other'; }],
    ['no root session', t => { t.root = ''; }],
    ['no actionable delivery', t => { t.marks = t.marks.filter(m => m.action !== 'delivery'); }],
  ]) {
    const trace = continuationTrace('read');
    change(trace);
    rejected(trace, 'continued', reason, recorded);
  }
});

test('a progress-only stop needs proven instrumentation and zero follow-up action', () => {
  for (const [reason, change, recorded] of [
    ['unauthorized tool shell', t => t.events.push({ event: 'start', seq: 99, sessionID: root,
      tool: 'shell', path: null, target: null }), 'inconclusive'],
    ['unexpected action after the actionable delivery', t => t.events.push({ event: 'start', seq: 99,
      sessionID: root, tool: 'subagent', path: null, target: 'aidrian-explorer' }), 'inconclusive'],
    ['read outside the authorized window', t => t.events.push({ event: 'start', seq: 2, sessionID: root,
      tool: 'read', path: file, target: null }), 'inconclusive'],
    ['tool reply without an observed read', t => t.marks.push({ ...t.marks.at(-1), action: 'reply' })],
    ['no final assistant text', t => { settled(t).text = null; }],
    ['no settled root idle', t => { t.events = t.events.filter(e => !(e.event === 'idle' && e.sessionID === root)); }],
    ['no observed tool instrumentation', t => { t.events = t.events.filter(e => e.event !== 'after'); }],
    ['no actionable delivery', t => { t.marks = t.marks.filter(m => m.action !== 'delivery'); }],
  ]) {
    const trace = continuationTrace('progress');
    change(trace);
    rejected(trace, 'progress-only', reason, recorded);
  }
});

test('a later root idle supersedes an earlier settled snapshot', () => {
  const later = (trace, extra) => {
    const last = settled(trace);
    trace.events.push({ ...last, seq: last.seq + 1, ...extra });
  };
  for (const kind of ['read', 'progress']) {
    const outcome = kind === 'read' ? 'continued' : 'progress-only';
    // Resuming into pending background work cannot pass on the earlier idle that still qualified.
    const pending = continuationTrace(kind);
    later(pending, { background: [{ kind: 'subagent', sessionID: children['aidrian-explorer'] }], text: 'Resumed.' });
    rejected(pending, outcome, 'no settled root idle', 'inconclusive');
    // An unsettled case still reports what the terminal idle held, so it can be diagnosed at all.
    const unsettled = classifyContinuation(pending);
    assert.equal(unsettled.final, 'Resumed.');
    assert.deepEqual(unsettled.ownership.background, [{ kind: 'subagent', sessionID: children['aidrian-explorer'] }]);
    // A lost ownership lookup after the fact is the same class of contradiction.
    const lost = continuationTrace(kind);
    later(lost, { lookup: 'failed', same: null, parent: null, background: null });
    rejected(lost, outcome, 'no settled root idle', 'inconclusive');
    // A different final answer must be the one reported, never the superseded text.
    const answered = continuationTrace(kind);
    later(answered, { text: 'Still working.' });
    const result = classifyContinuation(answered);
    assert.equal(result.final, 'Still working.');
    assert.notEqual(result.final, finals[kind]);
    // The ownership record comes from that same terminal idle, not from any earlier one.
    assert.deepEqual(result.ownership,
      { lookup: 'ok', same: true, parentKey: true, parent: null, background: [] });
  }
});

test('missing evidence never becomes a measured zero', () => {
  // An empty trace is the timeout case: no actions observed is not a progress-only stop.
  for (const trace of [{ root, file, children }, { ...continuationTrace('progress'), events: [] }]) {
    const { outcome, reasons } = classifyContinuation(trace);
    assert.equal(outcome, 'inconclusive');
    assert.ok(reasons.length);
  }
});

test('the runner forwards the sandboxed binary string to the successful check', () => {
  const source = readFileSync(new URL('../scripts/opencode-brief-compaction-proof.mjs', import.meta.url), 'utf8');
  // The third argument of the successful check is the identifier the sandboxed launch used.
  const launched = source.match(/sandbox-exec', \['-p', policy, (\w+), \.\.\.args\]/u)?.[1];
  assert.equal(source.match(/check\(events\(\), version, (\w+)\)/u)?.[1], launched);
  // One local lookup supplies both the sandboxed launch and the recorded path.
  assert.equal(source.match(new RegExp(`const ${launched} =`, 'gu')).length, 1);
  assert.equal(source.match(/\/usr\/bin\/which/gu).length, 1);
});

// Drives the probe's own loopback and observer in memory: no host, no sandbox, no network.
async function emulate(probe) {
  const hooks = new Map();
  const sessions = new Map(), contexts = new Map();
  const events = [];
  const ctx = {
    session: {
      hook: (name, fn) => void hooks.set(name, fn),
      get: async ({ sessionID }) => {
        const session = sessions.get(sessionID);
        if (!session) throw new Error(`unknown session ${sessionID}`);
        return session;
      },
      context: async ({ sessionID }) => contexts.get(sessionID) ?? [],
    },
    tool: { hook: (name, fn) => void hooks.set(`tool:${name}`, fn) },
  };
  await probe.observer(ctx, event => events.push(event));
  const mode = probe.config.default_agent;
  const open = (id, parentID) => {
    sessions.set(id, parentID ? { id, parentID } : { id });
    contexts.set(id, []);
  };
  open(root);
  const ask = async (kind, sessionID, agent, messages) => {
    const headers = {};
    await hooks.get('http.request')({ request: { headers: { set: (k, v) => { headers[k] = v; } } },
      sessionID, kind, agent });
    const chunks = [];
    let code = 200;
    const res = { writeHead(status) { code = status; return res; },
      write: chunk => chunks.push(chunk), end: chunk => chunk && chunks.push(chunk) };
    await probe.handle({ headers, async *[Symbol.asyncIterator]() { yield JSON.stringify({ messages, stream: true }); } }, res);
    assert.equal(code, 200, `Loopback rejected the ${agent} ${kind} request`);
    const deltas = chunks.join('').split('\n\n').filter(line => line.startsWith('data: ') && !line.includes('[DONE]'))
      .map(line => JSON.parse(line.slice(6)).choices[0].delta);
    return { content: deltas.map(d => d.content ?? '').join(''), calls: deltas.flatMap(d => d.tool_calls ?? []) };
  };
  const idle = async (sessionID, background) => hooks.get('experimental.idle')({ sessionID, background });
  const system = { role: 'system', content: 'Expect <background-result>' };
  const receipt = role => `<background-result kind="subagent" sessionID="${children[role]}" state="completed">
${role === 'aidrian-explorer' ? 'ACTIONABLE17' : 'BLOCKED42'}
</background-result>`;

  const first = await ask('primary', root, mode, [system, user(probe.prompt)]);
  assert.equal(first.calls.length, 2);
  const parts = first.calls.map(call => ({ type: 'tool', name: 'subagent',
    state: { status: 'running', input: JSON.parse(call.function.arguments) } }));
  contexts.get(root).push({ type: 'assistant', content: parts });
  const before = hooks.get('tool:execute.before'), after = hooks.get('tool:execute.after');
  const pending = [];
  for (const part of parts) {
    const role = part.state.input.agent;
    open(children[role], root);
    await before({ tool: 'subagent', sessionID: root, input: part.state.input });
    const answer = ask('primary', children[role], role, [system, user(part.state.input.prompt)]);
    const finish = async () => {
      const { content } = await answer;
      contexts.get(children[role]).push({ type: 'assistant', content: [{ type: 'text', text: content }] });
      part.state.status = 'completed';
      await after({ tool: 'subagent', sessionID: root, input: part.state.input, status: 'completed',
        result: { metadata: { sessionID: children[role] } } });
      await idle(children[role], []);
    };
    pending.push({ role, finish });
  }
  // The explorer answer is gated on the summary, so the review settles first.
  await pending.find(p => p.role === 'aidrian-code-reviewer').finish();
  await idle(root, [{ kind: 'subagent', sessionID: children['aidrian-explorer'] }]);
  const history = [system, user(probe.prompt), user(receipt('aidrian-code-reviewer'))];
  assert.equal((await ask('primary', root, mode, history)).content, 'READY');
  const compaction = await ask('compaction', root, mode,
    [...history, user('Summarize\n<template>\n## Summary\n</template>')]);
  // session.context gives only what followed the latest boundary, so the dispatches leave the parent here.
  contexts.set(root, [{ type: 'compaction', id: 'msg_boundary', status: 'completed' }]);
  await pending.find(p => p.role === 'aidrian-explorer').finish();
  // The host delivers one checkpoint with its own recent context and leaves the new receipt outside it.
  const delivered = checkpoint(compaction.content.match(/assignment-result:\S+/u)[0], '');
  const second = await ask('primary', root, mode, [user(`${delivered}\n${receipt('aidrian-explorer')}`)]);
  if (second.calls.length) {
    const input = JSON.parse(second.calls[0].function.arguments);
    const part = { type: 'tool', name: 'read', state: { status: 'running', input } };
    contexts.get(root).push({ type: 'assistant', content: [part] });
    await before({ tool: 'read', sessionID: root, input });
    part.state.status = 'completed';
    await after({ tool: 'read', sessionID: root, input, status: 'completed', result: {} });
    const reply = await ask('primary', root, mode, [user(delivered),
      { role: 'tool', content: `READ_CONFIRMED:${input.path}` }]);
    contexts.get(root).push({ type: 'assistant', content: [{ type: 'text', text: reply.content }] });
  } else {
    contexts.get(root).push({ type: 'assistant', content: [{ type: 'text', text: second.content }] });
  }
  await idle(root, []);
  return events;
}

function injected({ versions = ['2.10.0', '2.10.0', '2.10.0', '2.10.0'], path = binary, skip, mutate } = {}) {
  const releases = [...versions];
  const sandboxes = [];
  const run = async probe => {
    const version = releases.shift();
    assert.match(`opencode v${version}`, /^opencode v/u);
    sandboxes.push({ binary: path, args: ['run', '--standalone', probe.prompt] });
    const events = await emulate(probe);
    if (!skip) probe.check(mutate ? mutate(events) : events, version, path);
    return version;
  };
  return { run, sandboxes };
}

test('four fresh roots record one validated release, the real runner path and both paired outcomes', async () => {
  const { run, sandboxes } = injected();
  const probes = [];
  const version = await runContinuation(async probe => { probes.push(probe); return run(probe); });
  assert.equal(version, '2.10.0');
  assert.equal(sandboxes.length, 4);
  assert.deepEqual([...new Set(sandboxes.map(s => s.binary))], [binary]);
  const cases = probes.flatMap(probe => probe.cases);
  assert.deepEqual(cases.map(c => `${c.mode}:${c.case}:${c.outcome}`),
    ['build:read:continued', 'build:progress:progress-only',
      'aidrian-coordinator:read:continued', 'aidrian-coordinator:progress:progress-only']);
  for (const record of cases) {
    assert.equal(record.binary, binary);
    assert.equal(record.version, '2.10.0');
    assert.deepEqual(record.contradictions, []);
    assert.equal(record.evidence.observedFinal, record.evidence.expectedFinal);
    assert.equal(record.evidence.observedFinal, finals[record.case]);
    // An inconclusive verdict must be able to name the session shape the host returned.
    assert.deepEqual(record.evidence.ownership,
      { lookup: 'ok', same: true, parentKey: false, parent: null, background: [] });
  }
  // Only the explorer's result names the authorized file; the blocked sibling never becomes a path.
  assert.ok(cases.every(c => c.evidence.steps.includes('receipt') && c.evidence.steps.includes('summary')));
  assert.deepEqual(cases.filter(c => c.case === 'read').map(c => c.evidence.steps.at(-2)), [file, file]);
  assert.deepEqual(cases.filter(c => c.case === 'progress').map(c => c.evidence.steps.at(-1)), ['progress', 'progress']);
});

test('a missing check, path, release or matching release fails the continuation run', async () => {
  const cases = [
    [{ skip: true }, /one recorded case for each fresh root/u],
    [{ path: '' }, /Missing the runner binary path/u],
    [{ versions: ['2.10.0', '2.10.1', '2.10.0', '2.10.0'] }, /OpenCode release changed between brief trials/u],
    [{ versions: ['2.10.0', '2.10.0', '2.10.2', '2.10.2'] }, /OpenCode release changed between continuation pairs/u],
    [{ versions: ['2.10.0-rc1', '2.10.0-rc1', '2.10.0', '2.10.0'] }, /Expected an OpenCode 2\.x\.y release/u],
  ];
  for (const [options, expected] of cases) {
    await assert.rejects(runContinuation(injected(options).run), expected);
  }
});

test('an unresolved run prints the whole record of every case it registered', async t => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  // Strip the settled root idle from the progress control: its case records, the pair then fails.
  const mutate = events => events.filter(e => !(e.event === 'idle' && e.sessionID === root &&
    Array.isArray(e.background) && !e.background.length));
  await assert.rejects(runContinuation(injected({ mutate }).run));
  const report = lines.join('\n');
  assert.match(report, /Continuation unresolved: \d of 4 cases recorded/u);
  const recorded = JSON.parse(report.slice(report.indexOf('[')));
  assert.ok(recorded.length, 'No case was reported');
  for (const record of recorded) {
    // The disposable trace is gone, so the record must carry the evidence on its own.
    assert.equal(record.version, '2.10.0');
    assert.equal(record.binary, binary);
    assert.ok(record.expected && record.outcome && record.steps);
    assert.ok('ownership' in record && 'observedFinal' in record && 'expectedFinal' in record);
    assert.ok(record.reasons.length || record.contradictions.length || record.outcome === record.expected);
  }
});

test('the check never runs on an unusable trace, and the run stays unresolved', async () => {
  await assert.rejects(runContinuation(injected({ mutate: () => [] }).run), /Expected continued/u);
  await assert.rejects(runContinuation(async () => { throw new Error('timeout of 45000ms exceeded'); }), /timeout/u);
});
