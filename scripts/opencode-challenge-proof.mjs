// Opt-in macOS transport proof. The loopback provider scripts the decision and the parked question.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const plugin = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const [, description, content] = read(path.join(plugin, 'skills/challenge/SKILL.md'))
  .match(/description: (.+)\n---\n\n([\s\S]+)/u);
const sibling = '../planning-agent/references/plan-file.md';
const schema = read(path.join(plugin, 'skills/challenge', sibling));

export const ready = `---
generated_at: "2026-12-19T12:00:00Z"
status: ready
workspace_decision:
  mode: new_branch
  branch_name: feat/export
  rationale: Isolate the export change
plan_kind: implementation
related_plans: []
---
# Export rows
## Goal
Save rows as CSV.
## Current state
Rows appear on screen only.
## Scope
- Add export.
## Non-goals
- No import.
## Approach
Serialize rows locally.
## Affected surfaces
export.mjs
## Slices
### Slice S1
\`\`\`yaml
slice_id: S1
goal: Export CSV
primary_owner: frontend-developer
non_goals: [Import]
files_in_scope: [export.mjs, export.test.mjs]
closure_criteria: [CSV preserves row order]
verification_path: [node --test export.test.mjs]
planned_tests: [export.test.mjs]
upstream_dependency: null
planned_commit_subject: "feat: export rows"
acceptance_criteria_covered: []
status: pending
notes: ""
\`\`\`
## Risks
Test quoting of commas.
## Open questions

## Verification
node --test
`;
const decision = '- Preserve display order so exported rows match the screen.';
const question = '- Product owner: Should the export include filtered rows?';
export const revised = ready.replace('status: ready', 'status: open-questions')
  .replace('Serialize rows locally.', `Serialize rows locally.\n${decision}`)
  .replace('## Open questions\n', `## Open questions\n${question}\n`);

function verifyRead(result, expected) {
  const lines = result.split('\n').filter(line => /^\d+: /u.test(line));
  assert.deepEqual(lines, expected.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
}

export function nextCall(body, step, base, plan) {
  const replies = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(replies.length, step);
  if (!step) {
    assert.ok(JSON.stringify(body).includes(description));
    return ['skill', { id: 'challenge' }];
  }
  assert.ok(replies[0].includes(content.trimEnd()));
  assert.ok(replies[0].includes(`Base directory for this skill: ${base}`));
  if (step === 1) return ['read', { path: path.resolve(base, sibling) }];
  verifyRead(replies[1], schema);
  if (step === 2) return ['read', { path: plan }];
  verifyRead(replies[2], ready);
  if (step === 3) return ['edit', { path: plan, oldString: ready, newString: revised }];
  assert.match(replies[3], /^Edited .*export-plan\.md \(1 replacement\)/u);
  if (step === 4) return ['read', { path: plan }];
  assert.equal(step, 5);
  verifyRead(replies[4], revised);
  return null;
}

function challenge({ dir, file, run }) {
  const root = path.dirname(dir);
  const copy = path.join(root, 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const entry = path.join(copy, 'opencode/server.mjs');
  const registry = 'const skills = {';
  const original = read(entry);
  assert.ok(original.includes(registry));
  writeFileSync(entry, original.replace(registry, `${registry}
  challenge: new URL('../skills/challenge/SKILL.md', import.meta.url),`));
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [copy];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const state = path.join(root, 'local-state');
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  assert.equal(run(path.join(copy, 'bin/aidrian'), 'state').trim(), state);
  const plans = path.join(state, 'plans');
  mkdirSync(plans, { recursive: true });
  const plan = path.join(plans, 'export-plan.md');
  writeFileSync(plan, ready);
  // The runner uses the disposable checkout as HOME and TMPDIR too.
  const snapshot = () => [run('git', 'status', '--porcelain', '-uall', '--', '.',
    ':!cache/', ':!data/', ':!state/', ':!.bun-*.node', ':!.bun-*.dylib'), run('git', 'remote'),
    read(file('opencode.json')), read(file('.aidrian/config.json'))];
  const before = snapshot();
  let reads = 0;
  return {
    call(body, step) {
      const call = nextCall(body, step, path.join(copy, 'skills/challenge'), plan);
      if ([2, 3, 5].includes(step)) reads++;
      return call;
    },
    leafSteps: () => reads,
    reply: () => 'The local plan changed from ready to open-questions.',
    verify() {
      assert.deepEqual(readdirSync(plans), ['export-plan.md']);
      assert.equal(readFileSync(plan, 'utf8'), revised);
      assert.deepEqual(snapshot(), before);
      console.log('Temporary challenge registration delivered the skill and full sibling schema. Scripted local plan change verified.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(challenge, { separateCheckout: true });
