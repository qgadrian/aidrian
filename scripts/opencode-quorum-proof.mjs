// Opt-in macOS transport proof. The loopback provider scripts the reasoning, not the CLI or child receipts.
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { checkExports, installWithAgents, missingRoles } from './opencode-design-import-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completedDispatch, receiptFor } from './opencode-plan-review-proof.mjs';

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
const blocked = 'Blocked before dispatch: missing aidrian-architect. No replies; not validated.';
const checked = 'checked: mode plan, 1 objections, 0 opinion, 0 problems';
const success = 'quorum-check-ok';

export function assertLoadedQuorum(result, base) {
  const [wrapped, footer] = result.split('\nBase directory for this skill: ');
  assert.ok(footer?.split('\n')[0] === base, 'Wrong quorum base directory');
  const body = wrapped.trim().replace(/^<skill_content name="quorum">\s*/u, '').replace(/^# Skill: quorum\n/u, '').trim();
  const source = read(`${base}/SKILL.md`).replace(/^---\n[\s\S]*?\n---\n/u, '').trim();
  assert.ok(source && body === source, 'Loaded quorum body differs from installed skill');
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
    same_model_reason: 'Both adversaries configured as agents.',
    objections: [objection], notes: [{ by: 'B', claim, citations: evidence }], human_answers: [],
    ...(pass && { proportionality: pass }) };
}

// Child notifications can arrive on separate parent turns in either order. Keep
// only answers already matched to a receipt and its exact completed result.
export function completedAnswers(messages, calls, confirmed = new Map()) {
  assert.ok(new Set(calls.map(c => c.id)).size === calls.length, 'Duplicate dispatch');
  for (const call of calls) {
    if (confirmed.has(call.id) || !call.text) continue;
    if (completedDispatch(messages, call.id, call.text, call.description)) {
      // The scripted calls are all fresh, including the proportionality pass.
      const session = receiptFor(messages, call.id).content.match(/\(sessionID: (ses_\w+)\)/u)[1];
      assert.ok(![...confirmed.values()].some(entry => entry.session === session), 'Duplicate child for fresh dispatch');
      confirmed.set(call.id, { session, answer: JSON.parse(call.text) });
    }
  }
  if (calls.every(c => confirmed.has(c.id))) return calls.map(c => confirmed.get(c.id).answer);
}

export function checkPlan(value, hash) {
  return shell(`set -e
mkdir -p probe-state/quorum
cat > "probe-state/quorum/export-${hash}.json" <<'LEDGER'
${JSON.stringify(value)}
LEDGER
aidrian quorum check probe-state/quorum/export-${hash}.json --plan export.md && echo ${success}`);
}

export function validationReturned(messages, id) {
  const receipt = receiptFor(messages, id);
  if (!receipt) return false;
  assert.ok(receipt.content.trim() === `${checked}\n${success}`, 'Unexpected quorum check result for plan ledger');
  return true;
}

// Only this fixture's outcomes are scripted. Never print child sessions or tool bodies.
export function probeReport(messages, checks, confirmed) {
  const final = checks.get(answers.length);
  if (!final || confirmed.size !== answers.length || !validationReturned(messages, final)) return;
  return `Validated plan: ${checks.size} checks passed. ${confirmed.size} fresh agent replies, 0 external calls. ` +
    'Runner overlap. Reviewer: embedded commas split fields. Product: no better alternative. ' +
    'Architect: accepted quoting comma fields. Proportionality: none flagged.';
}

// Assertion diffs and child process errors can contain the entire host exchange.
export function probeFailure(error, missing) {
  const scenario = missing ? 'Missing-judge' : 'Plan quorum';
  const line = error.stack?.match(/opencode-quorum-proof\.mjs:(\d+):/u)?.[1];
  let stage = line ? `assertion at line ${line}` : 'host run';
  if (/quorum (body|base directory)/u.test(error.message)) stage = 'installed skill mismatch';
  if (/dispatch|session ID|Duplicate child/iu.test(error.message)) stage = 'dispatch receipt';
  if (/Unexpected quorum check/u.test(error.message)) stage = 'ledger validation';
  return `${scenario} probe failed: ${stage}.`;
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
    assertLoadedQuorum(results[1], `${root}/skills/quorum`);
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
      return checkPlan(value, hash);
    }
    assert.equal(checks.size, round - 1);
    if (round === answers.length) {
      report = probeReport(messages, checks, confirmed);
      if (!report) return;
    } else if (!validationReturned(messages, checks.get(round))) return;
    assert.deepEqual(JSON.parse(read(ledger)), value);
    if (round < answers.length) return dispatch(round, roles, step, JSON.stringify(value));
    answer = report;
  }

  return { call, reply: () => answer, leafSteps: () => loaded.size,
    verifyOutput(stdout) { assert.ok(report && stdout.includes(report), 'Missing quorum report'); },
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
  for (const missing of [true, false]) {
    try {
      await runSkillProof(project => prepare(project, missing), { separateCheckout: true });
    } catch (error) {
      console.error(probeFailure(error, missing));
      process.exitCode = 1;
      break;
    }
  }
}
