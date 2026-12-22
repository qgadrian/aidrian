import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { probe, verifyFirst } from '../scripts/opencode-checkout-discovery-proof.mjs';

const request = name => [{ role: 'system', content: `Read now: docs/${name}-only.md.` },
  { role: 'user', content: 'Run the probe' }];

test('only the first request can prove checkout-specific knowledge delivery', () => {
  for (const name of ['main', 'linked', 'unrelated']) {
    const correct = request(name);
    verifyFirst(name, [correct]);
    assert.throws(() => verifyFirst(name, []), /missing first/);
    assert.throws(() => verifyFirst(name, [[correct[0]]]), /missing first/);
    assert.throws(() => verifyFirst(name, [[correct[1]], correct]), /missing knowledge/);
    for (const other of ['main', 'linked', 'unrelated']) {
      if (other === name) continue;
      assert.throws(() => verifyFirst(name, [request(other)]), /missing knowledge/);
      assert.throws(() => verifyFirst(name, [[...correct, request(other)[0]]]), /received/);
    }
  }
});

const doc = '/checkout/docs/main-only.md';
const marker = 'Fixture main current';
function read(id, path = doc, text = marker) {
  return [
    { role: 'assistant', tool_calls: [{ id, function: { name: 'read', arguments: JSON.stringify({ path }) } }] },
    { role: 'tool', tool_call_id: id, content: `Read file\n1: ${text}` },
  ];
}

function delegated() {
  const trial = probe('main', doc, marker);
  const root = request('main');
  assert.deepEqual(trial.call({ messages: root }, 0), ['read', { path: doc }]);
  root.push(...read('call_1'));
  const [tool, input] = trial.call({ messages: root }, 1);
  assert.equal(tool, 'subagent');
  assert.equal(input.agent, 'project-reader');
  const child = [{ role: 'system', content: 'Inspect project guidance as a specialist.' },
    request('main')[0], { role: 'user', content: input.prompt }];
  root.push({ role: 'tool', tool_call_id: 'call_2',
    content: 'The subagent is working in the background (sessionID: ses_123).' },
  { role: 'user', content: `<background-result kind="subagent" sessionID="ses_123" state="completed" description="${input.description}">
${marker}
</background-result>` });
  return { trial, root, child, pending: root.slice(0, -1) };
}

for (const wait of [false, true]) {
  const timing = wait ? 'with a pending receipt' : 'without a pending receipt';
  test(`delegated knowledge completes in five leaf steps ${timing}`, () => {
    const { trial, root, child, pending } = delegated();
    let step = 2;
    if (wait) {
      assert.equal(trial.call({ messages: pending }, step++), undefined);
      assert.equal(trial.reply(), 'Waiting.');
    }
    const id = `call_${step + 1}`;
    assert.deepEqual(trial.call({ messages: child }, step++), ['read', { path: doc }]);
    assert.equal(trial.call({ messages: [...child, ...read(id)] }, step++), undefined);
    assert.equal(trial.reply(), marker);
    assert.equal(trial.call({ messages: root }, step), undefined);
    assert.equal(trial.reply(), 'Done.');
    trial.verify();
    assert.equal(trial.expectedSteps, 5);
    assert.equal(trial.leafSteps(), trial.expectedSteps);
  });
}

test('a second pending dispatch is rejected', () => {
  const { trial, pending } = delegated();
  trial.call({ messages: pending }, 2);
  assert.throws(() => trial.call({ messages: pending }, 3), /repeated pending dispatch/);
});

test('a completed dispatch cannot substitute for the specialist reminder and read', () => {
  const { trial, root, child } = delegated();
  assert.throws(() => trial.call({ messages: root }, 2), /missing child read/);
  assert.throws(() => trial.call({ messages: [child[0], child[2]] }, 2), /missing knowledge/);
  assert.throws(() => trial.call({ messages: [...child, request('linked')[0]] }, 2), /received linked/);
  assert.deepEqual(trial.call({ messages: child }, 2), ['read', { path: doc }]);
  assert.throws(() => trial.verify(), /missing child read/);
  trial.call({ messages: [...child, ...read('call_3')] }, 3);
  assert.throws(() => trial.verify(), /missing child completion/);
  trial.call({ messages: root }, 4);
  trial.verify();
});

test('each reader needs its own read call, checkout path and fresh tool output', () => {
  for (const specialist of [false, true]) {
    const { trial, child } = specialist ? delegated() : { trial: probe('main', doc, marker) };
    const first = child ?? request('main');
    const step = specialist ? 2 : 0;
    trial.call({ messages: first }, step);
    const id = `call_${step + 1}`;
    const check = parts => trial.call({ messages: [...first, ...parts] }, step + 1);
    assert.throws(() => check([{ role: 'assistant', content: JSON.stringify({ loaded_docs: [doc] }) }]), /missing read/);
    assert.throws(() => check(read('call_other')), /missing read/);
    assert.throws(() => check(read(id, '/other/docs/main-only.md')), assert.AssertionError);
    assert.throws(() => check(read(id, doc, 'Fixture main old')), /missing current content/);
    assert.throws(() => check(read(id, doc, 'Fixture linked current')), /missing current content/);
    assert.throws(() => check(read(id).reverse()), /missing current content/);
  }
});
