import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LOCATIONS, probe, verifyBranch, verifyFirst, verifyLedger } from '../scripts/opencode-checkout-discovery-proof.mjs';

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

test('every start location names the checkout whose guidance it must receive', () => {
  assert.deepEqual(Object.keys(LOCATIONS), ['main', 'sub', 'worktree', 'linked', 'unrelated']);
  for (const [name, { knowledge, branch }] of Object.entries(LOCATIONS)) {
    assert.ok(['main', 'linked', 'unrelated'].includes(knowledge), name);
    assert.ok(['main', 'unrelated'].includes(branch), name);
  }
  // A subdirectory and the worktree root read the same guidance as the checkout above them.
  assert.equal(LOCATIONS.sub.knowledge, LOCATIONS.main.knowledge);
  assert.equal(LOCATIONS.worktree.knowledge, LOCATIONS.linked.knowledge);
  // Every location in the main repository is told that repository's main-checkout branch.
  assert.equal(LOCATIONS.worktree.branch, 'main');
  assert.equal(LOCATIONS.unrelated.branch, 'unrelated');
});

const branchRequest = (branch, extra = '') => [
  { role: 'system', content: `The main checkout is on ${branch}, not main; only worktrees change branch.${extra}` },
  { role: 'user', content: 'Run the probe' }];

test('the branch a location is told is named as the main checkout\'s, never the worktree\'s own', () => {
  const main = branchRequest('probe/main-checkout');
  for (const name of ['main', 'sub', 'worktree', 'linked']) verifyBranch(name, [main]);
  verifyBranch('unrelated', [branchRequest('probe/unrelated-checkout')]);
  // The other repository's branch must never stand in for this one's.
  assert.throws(() => verifyBranch('main', [branchRequest('probe/unrelated-checkout')]), /missing branch/);
  assert.throws(() => verifyBranch('unrelated', [main]), /missing branch/);
  // A worktree's own branch is not the branch the start lines report.
  assert.throws(() => verifyBranch('worktree', [branchRequest('probe/linked-worktree')]), /missing branch/);
  assert.throws(() => verifyBranch('main', [branchRequest('probe/main-checkout', ' probe/linked-worktree')]),
    /reported probe\/linked-worktree/);
  assert.throws(() => verifyBranch('main', [branchRequest('probe/main-checkout', ' probe/unrelated-checkout')]),
    /reported probe\/unrelated-checkout/);
  // No branch line at all is not a pass.
  assert.throws(() => verifyBranch('main', [request('main')]), /missing branch/);
  assert.throws(() => verifyBranch('main', []), /missing branch/);
});

function ledger(projects, origins) {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-ledger-'));
  for (const name of projects) mkdirSync(path.join(root, 'projects', name), { recursive: true });
  mkdirSync(path.join(root, 'session-origins'), { recursive: true });
  for (const [name, states] of Object.entries(origins)) {
    writeFileSync(path.join(root, 'session-origins', `${name}.json`),
      JSON.stringify({ states: states.map(each => path.join(root, 'projects', each)), at: 1 }));
  }
  return root;
}

test('a location records its session in its own project ledger and no other', t => {
  const roots = [];
  const build = (...args) => {
    const root = ledger(...args);
    roots.push(root);
    return root;
  };
  t.after(() => roots.forEach(root => rmSync(root, { recursive: true, force: true })));
  verifyLedger(build(['checkout-aaa'], { ses_one: ['checkout-aaa'] }), 'main');
  verifyLedger(build(['checkout-aaa'], { ses_one: ['checkout-aaa'] }), 'worktree');
  verifyLedger(build(['unrelated-bbb'], { ses_one: ['unrelated-bbb'] }), 'unrelated');
  // The checkout above, or beside, must not take this location's place.
  assert.throws(() => verifyLedger(build(['unrelated-bbb'], { ses_one: ['unrelated-bbb'] }), 'main'),
    /expected one checkout- project/);
  assert.throws(() => verifyLedger(build(['checkout-aaa'], { ses_one: ['checkout-aaa'] }), 'unrelated'),
    /expected one unrelated- project/);
  assert.throws(() => verifyLedger(build(['checkout-aaa', 'unrelated-bbb'], { ses_one: ['checkout-aaa'] }), 'main'),
    /expected one checkout- project/);
  // A session recorded against two state folders cannot say which one its ledger is.
  assert.throws(() => verifyLedger(build(['checkout-aaa'], { ses_one: ['checkout-aaa', 'checkout-aaa'] }), 'main'),
    /one state folder/);
  // An empty or missing ledger is not a measured zero.
  assert.throws(() => verifyLedger(build(['checkout-aaa'], {}), 'main'), /no session origin/);
  assert.throws(() => verifyLedger(path.join(tmpdir(), 'aidrian-ledger-absent'), 'main'), /expected one checkout- project/);
});
