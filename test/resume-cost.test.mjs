// The resume-cost rule (docs/hooks.md#resume-cost): Claude Code's SendMessage to a subagent of this session that handed
// back, idle past its prompt cache's life with a large context, is refused once; the same send within the retry window
// goes through. Small fake transcripts in a temporary folder, and an injected clock.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';

import { CACHE_LIFE_MS, LARGE_CONTEXT, RETRY_WINDOW_MS, claimMark, nextMark, resumeRefusal } from '../plugins/aidrian/lib/hosts/claude-code-resume.mjs';
import { hookCall } from './hook-call.mjs';

const ROOT = mkdtempSync(path.join(tmpdir(), 'aidrian-resume-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));
// The hook records its blocks in the state folder; keep those rows out of the real one.
process.env.XDG_STATE_HOME = path.join(ROOT, 'state');

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const SESSION = '5bfd0f1b-d309-4db1-8add-a8bfd28f7127';
const ID = 'a3c5d30093a06fa4b';
const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const MINUTE = 60_000;

let projects;
let marks;
let count = 0;
beforeEach(() => {
  count += 1;
  projects = path.join(ROOT, `projects-${count}`, '-work-repo');
  marks = path.join(ROOT, `marks-${count}`);
  mkdirSync(path.join(projects, SESSION, 'subagents'), { recursive: true });
  writeFileSync(path.join(projects, `${SESSION}.jsonl`), '');
});

const subagents = () => path.join(projects, SESSION, 'subagents');
const line = (entry) => `${JSON.stringify(entry)}\n`;
const usage = (context) => ({ input_tokens: 2, cache_read_input_tokens: context - 2 - 300, cache_creation_input_tokens: 300, output_tokens: 900 });
const reply = (at, context, content = [{ type: 'text', text: 'report' }]) => ({
  type: 'assistant', timestamp: new Date(at).toISOString(), message: { role: 'assistant', stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', content, usage: usage(context) },
});
const toolUse = (name) => [{ type: 'tool_use', id: 'toolu_1', name, input: {} }];
const toolResult = (at, extra = {}) => ({ type: 'user', timestamp: new Date(at + 500).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] }, ...extra });

// A subagent transcript of `entries` with its meta, under `id`.
function agent(entries, { id = ID, meta = { agentType: 'aidrian:code-reviewer', finished: true } } = {}) {
  const lead = line({ type: 'user', timestamp: new Date(NOW - 60 * MINUTE).toISOString(), message: { role: 'user', content: 'brief' } });
  writeFileSync(path.join(subagents(), `agent-${id}.jsonl`), lead + entries.map(line).join(''));
  if (meta) writeFileSync(path.join(subagents(), `agent-${id}.meta.json`), JSON.stringify(meta));
}

// An agent that handed back with a plain reply `idle` ago, its last request carrying `context` tokens.
const handedBack = (idle, context = 215_000, options) => agent([reply(NOW - idle, context)], options);

const send = (to, message = 'Look again at the new head.') => ({
  tool_name: 'SendMessage', tool_input: { to, message, summary: 'follow-up' },
  session_id: SESSION, transcript_path: path.join(projects, `${SESSION}.jsonl`), cwd: ROOT, hook_event_name: 'PreToolUse',
});
const ask = (input, now = NOW) => resumeRefusal(input, { now, dir: marks });

test('a send to a large agent idle past the cache life is refused, with the type, id, idle time, size, cost, and fresh dispatch', () => {
  handedBack(12 * MINUTE);
  const refusal = ask(send(ID));
  assert.ok(refusal);
  assert.equal(refusal.match, `resume of idle agent ${ID}`);
  assert.match(refusal.reason, /^aidrian: resume-cost: aidrian:code-reviewer \(agent a3c5d30093a06fa4b\) has been idle 12 minutes with 215K tokens of context/u);
  assert.match(refusal.reason, /rewrites about 215K tokens to the cache, and every later request carries 215K\./u);
  assert.match(refusal.reason, /dispatch a fresh aidrian:code-reviewer with its previous report and the new request as its brief\./u);
  assert.match(refusal.reason, /send the same message again within 10 minutes\.$/u);
});

test('the idle time counts from the last request: at the cache life it passes, a millisecond past it is refused', () => {
  handedBack(CACHE_LIFE_MS);
  assert.equal(ask(send(ID)), null);
  handedBack(CACHE_LIFE_MS + 1);
  assert.ok(ask(send(ID)));
});

test('the size is input plus cache read plus cache write: one token below it passes, at it is refused', () => {
  handedBack(20 * MINUTE, LARGE_CONTEXT - 1);
  assert.equal(ask(send(ID)), null);
  agent([{ ...reply(NOW - 20 * MINUTE, 0), message: { ...reply(0, 0).message, usage: { input_tokens: 40_000, cache_read_input_tokens: 59_000, cache_creation_input_tokens: 1000 } } }]);
  assert.match(ask(send(ID)).reason, /100K tokens of context/u);
});

test('an agent still running passes: a tool call with no result yet, or a result it has not answered', () => {
  agent([reply(NOW - 30 * MINUTE, 300_000, toolUse('Bash'))]);
  assert.equal(ask(send(ID)), null, 'a long tool call');
  agent([reply(NOW - 30 * MINUTE, 300_000, toolUse('Bash')), toolResult(NOW - 30 * MINUTE)]);
  assert.equal(ask(send(ID)), null, 'a request in flight');
  agent([reply(NOW - 30 * MINUTE, 300_000), { type: 'user', timestamp: new Date(NOW - MINUTE).toISOString(), message: { role: 'user', content: 'a message' } }]);
  assert.equal(ask(send(ID)), null, 'a message it has not answered');
  // A hand-back through the tool that ends its turn is no run.
  agent([reply(NOW - 30 * MINUTE, 300_000, toolUse('SubagentHandback')), toolResult(NOW - 30 * MINUTE, { toolEndsTurn: true }), { type: 'attachment', timestamp: new Date(NOW - 29 * MINUTE).toISOString() }]);
  assert.match(ask(send(ID)).reason, /idle 30 minutes with 300K/u);
});

test('a transcript it cannot read passes: missing, not JSON, with no request, a folder, or no session transcript path', () => {
  assert.equal(ask(send(ID)), null, 'missing');
  writeFileSync(path.join(subagents(), `agent-${ID}.jsonl`), 'not json\n{"type":"assistant"\n');
  assert.equal(ask(send(ID)), null, 'not JSON');
  agent([{ type: 'user', timestamp: new Date(NOW - 30 * MINUTE).toISOString(), message: { content: 'only a brief' }, toolEndsTurn: true }]);
  assert.equal(ask(send(ID)), null, 'no request');
  agent([{ ...reply(NOW - 30 * MINUTE, 300_000), timestamp: 'never' }]);
  assert.equal(ask(send(ID)), null, 'no time');
  rmSync(path.join(subagents(), `agent-${ID}.jsonl`));
  mkdirSync(path.join(subagents(), `agent-${ID}.jsonl`));
  assert.equal(ask(send(ID)), null, 'a folder');
  rmSync(path.join(subagents(), `agent-${ID}.jsonl`), { recursive: true });
  // A hand-back followed by a row still being written, or cut: the agent may be at work again.
  handedBack(30 * MINUTE);
  appendFileSync(path.join(subagents(), `agent-${ID}.jsonl`), '{"type":"user","timestamp":"2026-12-16T11:59:59.000Z","message":{"role":"user","con');
  assert.equal(ask(send(ID)), null, 'a partial last row');
  appendFileSync(path.join(subagents(), `agent-${ID}.jsonl`), '\n\n');
  assert.equal(ask(send(ID)), null, 'a partial row, then blank lines');
  // A row cut short, then a whole bookkeeping row: the cut row may have been the agent's new turn.
  appendFileSync(path.join(subagents(), `agent-${ID}.jsonl`), line({ type: 'attachment', timestamp: new Date(NOW - MINUTE).toISOString() }));
  assert.equal(ask(send(ID)), null, 'a partial row, then a whole one');
  handedBack(30 * MINUTE);
  assert.equal(ask({ ...send(ID), transcript_path: undefined }), null, 'no transcript path');
  assert.equal(ask({ ...send(ID), transcript_path: 'relative.jsonl' }), null, 'a relative transcript path');
  assert.equal(ask({ ...send(ID), session_id: '../other' }), null, 'a session id that is no name');
});

test('a target that is no subagent of this session passes: another session, main, a name with a ref, or a path', () => {
  handedBack(30 * MINUTE);
  for (const to of ['main', 'worker', 'worker [3fa9c1]', `../${ID}`, `${ID}/x`, '', 'a'.repeat(400)]) assert.equal(ask(send(to)), null, to);
  // The same agent in another session's folder is not this session's.
  assert.equal(ask({ ...send(ID), session_id: 'another-session' }), null);
});

test('a name maps to the one subagent whose meta gives that name, and its type is the agent it was spawned as', () => {
  const teammate = { agentType: 'reviewer', name: 'reviewer', customAgentType: 'aidrian:security-engineer' };
  agent([reply(NOW - 20 * MINUTE, 150_000)], { id: 'areviewer-2222222222222222', meta: teammate });
  const refusal = ask(send('reviewer'));
  assert.match(refusal.reason, /^aidrian: resume-cost: aidrian:security-engineer \(agent areviewer-2222222222222222\) has been idle 20 minutes with 150K/u);
  // A file whose name starts like it but whose meta gives another name is not it.
  agent([reply(NOW - 20 * MINUTE, 150_000)], { id: 'areview-3333333333333333', meta: { agentType: 'x', name: 'reviewer-two' } });
  assert.equal(ask(send('review')), null);
  // With no meta, an agent is named by its id alone.
  agent([reply(NOW - 20 * MINUTE, 150_000)], { id: 'a9999999999999999', meta: null });
  assert.match(ask(send('a9999999999999999')).reason, /^aidrian: resume-cost: Agent a9999999999999999 has been idle/u);
  assert.match(ask(send('a9999999999999999'), NOW + RETRY_WINDOW_MS + 1).reason, /dispatch a fresh agent of its type/u);
});

test('a name two subagents were given passes, even when the older one was written last', () => {
  const teammate = { agentType: 'reviewer', name: 'reviewer', customAgentType: 'aidrian:security-engineer' };
  const older = 'areviewer-1111111111111111';
  const newer = 'areviewer-2222222222222222';
  agent([reply(NOW - 40 * MINUTE, 400_000)], { id: older, meta: teammate });
  agent([reply(NOW - 2 * MINUTE, 150_000, toolUse('Bash'))], { id: newer, meta: teammate });
  // The older agent appended a row after its replacement started: its transcript is the one changed last.
  utimesSync(path.join(subagents(), `agent-${newer}.jsonl`), new Date(NOW - 20 * MINUTE), new Date(NOW - 20 * MINUTE));
  utimesSync(path.join(subagents(), `agent-${older}.jsonl`), new Date(NOW - MINUTE), new Date(NOW - MINUTE));
  assert.equal(ask(send('reviewer')), null);
  // By its id, each is still read.
  assert.match(ask(send(older)).reason, /idle 40 minutes with 400K/u);
  assert.equal(ask(send(newer)), null, 'the newer is at work');
});

test('a name a replacement was given passes before the replacement has a transcript', () => {
  const teammate = { agentType: 'reviewer', name: 'reviewer', customAgentType: 'aidrian:security-engineer' };
  agent([reply(NOW - 40 * MINUTE, 400_000)], { id: 'areviewer-1111111111111111', meta: teammate });
  writeFileSync(path.join(subagents(), 'agent-areviewer-2222222222222222.meta.json'), JSON.stringify(teammate));
  assert.equal(ask(send('reviewer')), null);
});

test('a copy of a meta file whose name holds no agent id never makes a name look given twice', () => {
  const teammate = { agentType: 'reviewer', name: 'reviewer', customAgentType: 'aidrian:security-engineer' };
  agent([reply(NOW - 40 * MINUTE, 400_000)], { id: 'areviewer-1111111111111111', meta: teammate });
  writeFileSync(path.join(subagents(), 'agent-areviewer-1111111111111111.bak.meta.json'), JSON.stringify(teammate));
  assert.match(ask(send('reviewer')).reason, /idle 40 minutes with 400K/u);
});

test('the same send within the retry window passes, at its end too, and one later is refused again', () => {
  handedBack(12 * MINUTE);
  assert.ok(ask(send(ID)));
  assert.equal(ask(send(ID), NOW + MINUTE), null, 'the retry');
  assert.equal(ask(send(ID), NOW + RETRY_WINDOW_MS), null, 'at the window\'s end');
  const again = NOW + RETRY_WINDOW_MS + 1;
  assert.ok(ask(send(ID), again), 'past the window');
  assert.equal(ask(send(ID), again + MINUTE), null, 'a refusal starts a new window');
  // A refusal of one agent lets no other through.
  handedBack(12 * MINUTE, 215_000, { id: 'a0000000000000001' });
  assert.ok(ask(send('a0000000000000001'), again + MINUTE));
});

test('two sends at once to one agent: one claims the refusal and the other passes, at the first refusal and at renewal', () => {
  const base = path.join(marks, `aidrian-resume-refused-${SESSION}-${ID}`);
  // Both read the marks before either claims one.
  const first = [nextMark(base, NOW), nextMark(base, NOW)];
  assert.deepEqual(first, [`${base}-0`, `${base}-0`]);
  assert.deepEqual(first.map((mark) => claimMark(mark, NOW)), [true, false]);
  assert.equal(nextMark(base, NOW + MINUTE), null, 'within the window');
  const later = NOW + RETRY_WINDOW_MS + 1;
  const renewal = [nextMark(base, later), nextMark(base, later)];
  assert.deepEqual(renewal, [`${base}-1`, `${base}-1`]);
  assert.deepEqual(renewal.map((mark) => claimMark(mark, later)), [true, false]);
  assert.equal(nextMark(base, later + MINUTE), null, 'the renewal starts a new window');
});

test('a mark later than this send\'s clock was claimed by a send that read the clock after it, so this one passes', () => {
  handedBack(12 * MINUTE);
  // The later-started send reads the clock, the marks, and claims mark 0, all before the earlier-started one reads them.
  assert.ok(ask(send(ID), NOW + 1000));
  assert.equal(ask(send(ID), NOW), null);
});

test('a mark with no time yet is a claim being written, so the send passes', () => {
  handedBack(12 * MINUTE);
  mkdirSync(marks, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(marks, `aidrian-resume-refused-${SESSION}-${ID}-0`), '', { mode: 0o600 });
  assert.equal(ask(send(ID)), null);
  assert.equal(ask(send(ID), NOW + RETRY_WINDOW_MS + 1), null, 'and stays so: it is never rewritten');
});

test('a refusal it cannot remember is never made, so a send is refused at most once', () => {
  handedBack(12 * MINUTE);
  writeFileSync(marks, 'a file where the marks folder goes');
  assert.equal(ask(send(ID)), null);
});

test('only a text SendMessage is read: another tool, or a protocol answer, passes', () => {
  handedBack(12 * MINUTE);
  assert.equal(ask({ ...send(ID), tool_name: 'Agent' }), null);
  assert.equal(ask({ ...send(ID), tool_input: { to: ID, message: { type: 'shutdown_request' } } }), null);
  assert.equal(ask({ ...send(ID), tool_input: null }), null);
});

// Through the agent gate hook, as Claude Code runs it before every tool call, with the clock held still.
async function hook(input, now) {
  const real = Date.now;
  Date.now = () => now;
  try {
    return await hookCall(HOOK, { input: JSON.stringify(input), cwd: ROOT, env: { ...process.env, CLAUDECODE: '1' } });
  } finally {
    Date.now = real;
  }
}

test('the agent gate hook refuses the send once on Claude Code, records it as resume-cost, and lets the retry run', async () => {
  handedBack(12 * MINUTE, 215_000, { id: 'a1111111111111111' });
  const first = await hook(send('a1111111111111111'), NOW);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^aidrian: resume-cost: aidrian:code-reviewer \(agent a1111111111111111\) has been idle 12 minutes/u);
  // Counted toward the automatic lesson as the main thread's block by resume-cost (lib/hook-deny.mjs).
  const counts = path.join(process.env.XDG_STATE_HOME, 'aidrian', 'hook-counts', `aidrian-denials-${SESSION}`);
  assert.ok(readdirSync(counts).some((name) => name.startsWith('resume-cost.main.')), readdirSync(counts).join(', '));
  const retry = await hook(send('a1111111111111111'), NOW + MINUTE);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stderr, '');
});

test('no other host gains the rule: a Codex payload passes', async () => {
  handedBack(12 * MINUTE, 215_000, { id: 'a2222222222222222' });
  const result = await hook({ ...send('a2222222222222222'), turn_id: 'turn-1' }, NOW);
  assert.equal(result.status, 0, result.stderr);
});
