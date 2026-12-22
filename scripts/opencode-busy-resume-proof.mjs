import assert from 'node:assert/strict';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { markerTrial } from './opencode-marker-proof.mjs';
import { stream } from './opencode-proof.mjs';

const turns = ['initial', 'first', 'second'];
const prompt = (folder, id) => `Check ${id}.\nHandoff file: ${folder}/${id}-general.json`;

const result = (child, turn) => `<background-result kind="subagent" sessionID="${child}" state="completed" description="Check marker">
answer-${turn}
</background-result>`;

export function verifyBusy({ root, child, folder, events, tools, rows, files, history }) {
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  // Compare whole messages: an extra result can share a request or even a user message.
  const deliveries = history.filter(m => m.role === 'user' || /<background-result\b[^>]*\bsessionID=/u.test(m.content));
  assert.deepEqual(deliveries.map(m => m.content),
    ['Run the probe', result(child, 'initial'), result(child, 'second')]);
  assert.deepEqual(tools, turns.map(id => [id, child]));
  assert.deepEqual(events, ['initial', 'correct-initial', 'received-initial', 'hold', 'send-second',
    'ack-second', 'release', 'second', 'correct-second', 'received-second']);
  assert.deepEqual(files, Array(12).fill([]));
  const log = rows.filter(r => ['dispatch', 'stop'].includes(r.event));
  for (const row of log) assert.deepEqual([row.session_id, row.agent_id, row.agent_type], [root, child, 'general']);
  assert.deepEqual(log.filter(r => r.event === 'dispatch').map(r => [r.resumed, r.prompt_sha256]),
    turns.map(id => [id !== 'initial', reportHash(prompt(folder, id))]));
  const stops = log.filter(r => r.event === 'stop');
  assert.deepEqual(stops.map(r => [r.sent_back, r.sent_back_for, r.delivered, r.handoffs_written]),
    ['initial', 'second'].flatMap(() => [[true, ['handoff'], 'missing', 0], [false, [], 'missing', 0]]));
}

function probe([folder]) {
  const events = [], tools = [];
  let root, child, held, ready, timer, turn, history;
  function send(res, id) {
    const args = { agent: 'general', description: 'Check marker', prompt: prompt(folder, id), sessionID: child };
    const call = { index: 0, id, type: 'function', function: { name: 'subagent', arguments: JSON.stringify(args) } };
    stream(res, { role: 'assistant', tool_calls: [call] }, true);
  }
  function release(reason) {
    clearTimeout(timer);
    events.push(reason);
    held?.answer('draft-first');
    held = undefined;
  }
  function attempt() {
    if (!held || !ready) return;
    events.push('send-second');
    send(ready, 'second');
    ready = undefined;
  }
  function parent(last, res, answer, tool) {
    if (tool) {
      const id = last.tool_call_id;
      const match = /^The subagent is working in the background \(sessionID: (ses_\w+)\)/u.exec(last.content);
      if (id === 'second') {
        const open = held && performance.now() < held.deadline && !held.res.destroyed
          && !held.res.headersSent && !held.res.socket?.destroyed;
        if (match) events.push('ack-second');
        release('release');
        assert.ok(open, 'No live overlap established');
      }
      assert.ok(match, last.content);
      tools.push([id, match[1]]);
      if (id === 'first') {
        ready = res;
        return attempt();
      }
      return answer('DONE');
    }
    if (!child) return send(res, 'initial');
    assert.equal(last.content, result(child, turn));
    events.push(`received-${turn}`);
    if (turn === 'initial') return send(res, 'first');
    return answer('DONE');
  }
  return {
    close() { clearTimeout(timer); },
    reply({ session, messages, tool, answer, res, snapshot }) {
      snapshot();
      root ??= session;
      const last = messages.at(-1);
      if (session === root) {
        history = messages;
        return parent(last, res, answer, tool);
      }
      child ??= session;
      assert.equal(session, child);
      const id = turns.find(name => last.content.endsWith(prompt(folder, name)));
      if (!id) {
        assert.match(last.content, /The hook will not write it\./u);
        assert.ok(last.content.includes(`\`${folder}/initial-general.json\``));
        assert.deepEqual(last.content.match(/[\w-]+-general\.json/gu), ['initial-general.json']);
        events.push(`correct-${turn}`);
        return answer(`answer-${turn}`);
      }
      turn = id;
      if (id === 'second') {
        assert.equal(messages.at(-2).role, 'assistant');
        assert.equal(messages.at(-2).content, 'draft-first');
      }
      if (id !== 'first') {
        events.push(id);
        return answer(`draft-${id}`);
      }
      assert.ok(!held);
      events.push('hold');
      held = { res, answer, deadline: performance.now() + 8000 };
      timer = setTimeout(() => release('deadline'), 8000);
      attempt();
    },
    verify(data) {
      verifyBusy({ root, child, folder, events, tools, history, ...data });
      console.log(`OpenCode ${data.version}: second resume acknowledged while held; final parent history shows initial and second answers only.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await markerTrial(probe);
