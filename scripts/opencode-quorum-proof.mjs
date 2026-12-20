// Opt-in macOS transport proof. The loopback provider scripts the reasoning, not the CLI or child receipts.
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { installWithAgents, missingRoles } from './opencode-design-import-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completedReview } from './opencode-plan-review-proof.mjs';

const read = file => readFileSync(file, 'utf8');
const shell = command => ['shell', { command }];
const quote = 'Join raw fields with commas.';
const source = `# Export\n\n## Goal\nExport CSV rows.\n\n## Approach\n${quote}\n`;
const citations = [{ kind: 'plan', ref: '#Approach', quote }];
export const answers = [
  { objections: [{ severity: 'important', claim: 'Embedded commas split one field into two.', citations }] },
  { objections: [{ severity: 'improvement', claim: 'No simpler alternative beats a single CSV join.', citations }] },
  { rulings: [{ objection_id: 'A1', decision: 'accept', citations, inferences: [],
    tested: [{ citation: 0, supports: true, reason: 'Raw fields leave embedded commas unescaped.' }],
    change_or_reason: 'Covers: nothing\nQuote fields containing commas.\nCost: one CSV rule and test.\nRemoves: split fields.' }] },
  { flagged: [] },
];
const labels = ['Check CSV correctness', 'Check CSV scope', 'Rule on CSV objection', 'Check CSV proportionality'];
const names = ['aidrian-code-reviewer', 'aidrian-product-manager', 'aidrian-architect'];
const blocked = 'Blocked before dispatch: missing aidrian-architect.';
const checked = 'checked: mode plan, 1 objections, 0 opinion, 0 problems';

export function checkExports(agents, root) {
  const installed = readCatalog(pathToFileURL(`${root}/opencode/`));
  for (const [id, role] of Object.entries(agents)) {
    assert.deepEqual(installed[id], role, `Installed ${id} differs from the offered export`);
  }
}

export function rolesFor(result, tools) {
  const { mode, roles: { A, B }, judge, caps } = result;
  assert.equal(mode, 'plan');
  assert.deepEqual([A.provider, B.provider], ['agent', 'agent']);
  assert.ok(caps.maxDispatches >= 4 && caps.maxObjections >= 1);
  const roles = [A, B, judge].map(role => `aidrian-${role.agent}`);
  assert.deepEqual(roles, names);
  const missing = missingRoles(tools, roles);
  if (!missing.length) return roles;
  assert.deepEqual(missing, [roles[2]]);
  return null;
}

export function ledgerFor(plan, hash, [a, b, judge, pass]) {
  const objection = { ...a.objections[0], id: 'A1', by: 'A', status: 'pending', ruling: null, rebuttal: null };
  const { claim, citations: evidence } = b.objections[0];
  if (judge) {
    const { objection_id, ...ruling } = judge.rulings[0];
    assert.equal(objection_id, objection.id);
    Object.assign(objection, { ruling, status: 'accepted' });
  }
  return { mode: 'plan', plan, plan_hash: hash, status: pass ? 'complete' : 'open',
    trigger: 'the Human asked', runners: { A: 'agent', B: 'agent' }, same_model: true,
    same_model_reason: 'Both adversaries configured as agents on localprobe/probe.',
    objections: [objection], notes: [{ by: 'B', claim, citations: evidence }], human_answers: [],
    ...(pass && { proportionality: pass }) };
}

function receiptFor(messages, id) {
  const receipts = messages.filter(m => m.role === 'tool' && m.tool_call_id === id);
  assert.ok(receipts.length <= 1, `Duplicate tool receipt for ${id}`);
  return receipts[0];
}

// Child notifications can arrive on separate parent turns in either order. Keep
// only answers already matched to a receipt and its exact completed result.
export function completedAnswers(messages, calls, confirmed = new Map()) {
  for (const call of calls) {
    if (confirmed.has(call.id) || !call.text) continue;
    if (!receiptFor(messages, call.id)) continue;
    if (completedReview(messages, call.id, call.text, call.description)) {
      confirmed.set(call.id, JSON.parse(call.text));
    }
  }
  if (calls.every(c => confirmed.has(c.id))) return calls.map(c => confirmed.get(c.id));
}

export function validationReturned(messages, id) {
  const receipt = receiptFor(messages, id);
  if (!receipt) return false;
  assert.equal(receipt.content.trim(), checked);
  return true;
}

function prepare(project, missing) {
  const { file, run } = project;
  const exported = missing ? names.slice(0, 2) : names;
  const agents = installWithAgents(project, exported);
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'probe-state' },
    quorum: { plan: { b: { provider: 'agent', agent: 'product-manager' } } } }));
  const plan = file('export.md');
  writeFileSync(plan, source);
  const hash = run('git', 'hash-object', 'export.md').trim();
  const ledger = file(`probe-state/quorum/export-${hash}.json`);
  const calls = [];
  const confirmed = new Map();
  const checks = new Map();
  const loaded = new Set();
  let answer, report;

  function dispatch(index, roles, step, context = source) {
    const agent = roles[Math.min(index, 2)];
    const description = labels[index];
    const prompt = `${description}. Read ${plan}. Change nothing.\n${context}`;
    assert.equal(index, calls.length);
    calls.push({ agent, description, prompt, id: `call_${step + 1}` });
    return ['subagent', { agent, description, prompt }];
  }

  function check(value) {
    return shell(`set -e
mkdir -p probe-state/quorum
cat > "probe-state/quorum/export-${hash}.json" <<'LEDGER'
${JSON.stringify(value)}
LEDGER
aidrian quorum check probe-state/quorum/export-${hash}.json --plan export.md`);
  }

  function call({ messages, tools, model }, step) {
    assert.equal(model, 'probe');
    answer = 'Waiting for quorum.';
    const results = messages.filter(m => m.role === 'tool').map(m => m.content);
    const child = Object.entries(agents).find(([, role]) =>
      messages.some(m => m.role === 'system' && m.content.includes(role.system.trim())));
    if (child) {
      const index = calls.findIndex(c => c.agent === child[0] &&
        messages.some(m => m.role === 'user' && m.content.endsWith(c.prompt)));
      assert.ok(index >= 0);
      if (!results.length) return ['read', { path: plan }];
      assert.ok(results[0].includes(quote));
      answer = JSON.stringify(answers[index]);
      calls[index].text = answer;
      return;
    }
    if (!results.length) return ['skill', { id: 'knowledge' }];
    assert.ok(results[0].includes('# Project knowledge'));
    loaded.add('knowledge');
    if (results.length === 1) return ['skill', { id: 'quorum' }];
    const packages = globSync(file('cache/opencode/npm/git-*/*/node_modules/aidrian'));
    assert.equal(packages.length, 1);
    const root = packages[0];
    assert.ok(results[1].includes(`Base directory for this skill: ${root}/skills/quorum`));
    assert.ok(results[1].includes('It never rules, never edits the input, and never commits.'));
    loaded.add('quorum');
    if (results.length === 2) return ['read', { path: `${root}/skills/quorum/modes/plan.md` }];
    assert.ok(results[2].includes('## Proportionality pass'));
    loaded.add('plan');
    if (results.length === 3) return shell(`test "$(command -v aidrian)" = "${root}/bin/aidrian" && aidrian quorum roles plan`);
    const roles = rolesFor(JSON.parse(results[3]), tools);
    checkExports(agents, root);
    assert.equal(!roles, missing);
    if (!roles) {
      answer = report = blocked;
      return;
    }
    if (results.length === 4) return shell('aidrian state && git hash-object export.md');
    assert.deepEqual(results[4].trim().split('\n'), [file('probe-state'), hash]);
    const expected = new Set([...calls.map(c => c.id), ...checks.values()]);
    for (const receipt of messages.filter(m => m.role === 'tool').slice(5)) {
      assert.ok(expected.delete(receipt.tool_call_id), 'Unexpected or duplicate quorum tool receipt');
    }
    const completed = completedAnswers(messages, calls, confirmed);
    if (calls.length < 2) return dispatch(calls.length, roles, step);
    if (!completed) return;
    const value = ledgerFor(plan, hash, completed);
    // All three checks print the same line. Only this round's shell receipt
    // can unlock the next dispatch; never resend a write on a notification.
    const round = calls.length;
    if (!checks.has(round)) {
      assert.equal(checks.size, round - 2);
      checks.set(round, `call_${step + 1}`);
      return check(value);
    }
    assert.equal(checks.size, round - 1);
    if (!validationReturned(messages, checks.get(round))) return;
    assert.deepEqual(JSON.parse(read(ledger)), value);
    if (calls.length < 4) return dispatch(calls.length, roles, step, JSON.stringify(value));
    answer = report = `Validated ${ledger}. Same model. Accepted: quote comma fields. Proportionality: none flagged.`;
  }

  return { call, reply: () => answer, leafSteps: () => loaded.size,
    verifyOutput(stdout) { assert.ok(report && stdout.includes(report), stdout); },
    verify() {
      assert.equal(calls.length, missing ? 0 : 4);
      assert.equal(checks.size, missing ? 0 : 3);
      assert.equal(existsSync(ledger), !missing);
      assert.equal(read(plan), source);
      assert.equal(run('git', 'hash-object', 'export.md').trim(), hash);
      assert.equal(run('git', 'rev-list', '--all'), '');
      console.log(report);
    } };
}

if (process.argv[1] === import.meta.filename) {
  for (const missing of [true, false]) await runSkillProof(project => prepare(project, missing), { separateCheckout: true });
}
