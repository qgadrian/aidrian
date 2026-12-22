import assert from 'node:assert/strict';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { markerTrial } from './opencode-marker-proof.mjs';
import { stream } from './opencode-proof.mjs';

const names = ['amber', 'blue'];
const prompt = (folder, turn) => `Check ${turn}.\nHandoff file: ${folder}/${turn}-general.json`;
const result = (id, turn) => `<background-result kind="subagent" sessionID="${id}" state="completed" description="Check marker">
answer-${turn}
</background-result>`;

export function verifyCorrelation({ folder, root, ids, corrections, deliveries, rows, files }) {
  const sessions = [root, ...names.map(name => ids[name])];
  for (const id of sessions) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set(sessions).size, 3);
  const order = ['amber', 'blue', 'again-blue', 'again-amber'];
  assert.deepEqual(deliveries, order.map(turn => result(ids[turn.split('-').at(-1)], turn)));
  assert.equal(corrections.length, 4);
  assert.deepEqual(files, Array(9).fill([]));
  const log = rows.filter(r => ['dispatch', 'stop'].includes(r.event));
  assert.equal(log.length, 12);
  for (const name of names) {
    const child = ids[name];
    const reasons = corrections.filter(c => c.session === child);
    assert.deepEqual(reasons.map(c => c.turn), [name, `again-${name}`]);
    for (const { text } of reasons) {
      assert.match(text, /The hook will not write it\./u);
      assert.ok(text.includes(`\`${folder}/${name}-general.json\``));
      assert.deepEqual(text.match(/[\w-]+-general\.json/gu), [`${name}-general.json`]);
    }
    const events = log.filter(r => r.agent_id === child).map(r => {
      assert.deepEqual([r.session_id, r.agent_type], [root, 'general']);
      if (r.event === 'dispatch') return [r.event, r.resumed, r.prompt_sha256];
      return [r.event, r.sent_back, r.sent_back_for, r.delivered, r.handoffs_written];
    });
    assert.deepEqual(events, [name, `again-${name}`].flatMap(turn => [
      ['dispatch', turn !== name, reportHash(prompt(folder, turn))],
      ['stop', true, ['handoff'], 'missing', 0], ['stop', false, [], 'missing', 0],
    ]));
  }
}

// Keep amber pending through blue's correction and delivery, not just its first response.
export function resumeGate() {
  const held = new Map();
  let blueReleased = false;
  let deadline, timer, failure;
  function fail() {
    failure ??= Error('Resume disconnected or exceeded 15 seconds');
    for (const { res } of held.values()) res.destroy();
  }
  function available(name) {
    if (performance.now() >= deadline) fail();
    if (failure) throw failure;
    const { res } = held.get(name);
    assert.ok(res.writable && !res.destroyed && !res.socket?.destroyed && !res.headersSent && !res.writableEnded);
  }
  function release(name) {
    available(name);
    const { res, answer } = held.get(name);
    held.delete(name);
    res.off('close', fail);
    answer('DRAFT');
  }
  return {
    hold(name, res, answer) {
      assert.ok(!blueReleased, 'blue already released');
      assert.ok(names.includes(name) && !held.has(name));
      if (!deadline) {
        deadline = performance.now() + 15000;
        timer = setTimeout(fail, 15000);
      }
      held.set(name, { res, answer });
      res.once('close', fail);
      if (held.size !== 2) return;
      assert.notEqual(held.get('amber').res, held.get('blue').res);
      available('amber');
      release('blue');
      blueReleased = true;
    },
    delivered() {
      assert.ok(blueReleased, 'blue not released');
      assert.equal(held.size, 1);
      release('amber');
      clearTimeout(timer);
    },
    close() { clearTimeout(timer); },
  };
}

function probe([folder]) {
  const ids = {}, deliveries = [], corrections = [], turns = new Map();
  const gate = resumeGate();
  let root;
  function parent(res, answer, text) {
    if (deliveries.length === 3) {
      assert.equal(text, result(ids.blue, 'again-blue'));
      gate.delivered();
      return answer('DONE');
    }
    if (deliveries.length === 4) return answer('DONE');
    const resume = deliveries.length === 2;
    const targets = resume ? names : [names[deliveries.length]];
    const tool_calls = targets.map((name, index) => {
      const id = resume ? `again-${name}` : name;
      const args = { agent: 'general', description: 'Check marker', prompt: prompt(folder, id), sessionID: ids[name] };
      return { index, id, type: 'function', function: { name: 'subagent', arguments: JSON.stringify(args) } };
    });
    stream(res, { role: 'assistant', tool_calls }, true);
  }
  return {
    close: gate.close,
    reply({ session, messages, tool, answer, res, snapshot }) {
      if (tool) return answer('DONE');
      const text = messages.findLast(m => m.role === 'user').content;
      if (!root) {
        assert.ok(text.endsWith('Run the probe'));
        root = session;
        return parent(res, answer, text);
      }
      if (session === root) {
        snapshot();
        deliveries.push(text);
        return parent(res, answer, text);
      }
      for (const name of names) {
        if (text.endsWith(prompt(folder, name))) {
          assert.equal(ids[name], undefined);
          ids[name] = session;
          turns.set(session, name);
          return answer('DRAFT');
        }
        if (text.endsWith(prompt(folder, `again-${name}`))) {
          assert.equal(ids[name], session);
          assert.equal(turns.get(session), name);
          turns.set(session, `again-${name}`);
          return gate.hold(name, res, answer);
        }
      }
      snapshot();
      const turn = turns.get(session);
      corrections.push({ session, turn, text });
      answer(`answer-${turn}`);
    },
    verify(data) {
      verifyCorrelation({ folder, root, ids, corrections, deliveries, ...data });
      console.log(`OpenCode ${data.version}: overlapping amber and blue resumes; blue delivered first, both original markers verified.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await markerTrial(probe);
