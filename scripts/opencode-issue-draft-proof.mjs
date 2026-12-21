// Opt-in macOS transport proof. Only the scripted provider chooses calls and draft content.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { creation } from './opencode-issue-create-fixture.mjs';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { checkInstalledRole } from './opencode-design-import-proof.mjs';
import { fixtureVerifier, installForReadOnlyProof } from './opencode-proof-checkout.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completedDispatch } from './opencode-plan-review-proof.mjs';

const agent = 'aidrian-agent-issue-writer';
const skill = 'agent-issue-writer';
const source = 'src/retry.mjs';
const code = 'export const shouldRetry = attempt => attempt < 2;';
const read = path => readFileSync(path, 'utf8');

export function draft(tracked, inspected) {
  assert.equal(tracked.trim(), source);
  assert.ok(inspected.includes(code));
  const verification = 'node --test retry.test.mjs';
  const plan = {
    mode: 'compact',
    orchestrator_required: false,
    planning_owner: skill,
    execution_owner: 'backend-developer',
    review_owners: ['code-reviewer'],
    validation_owners: ['e2e-runner'],
    required_authority_docs: { execution: [], review: [], validation: [] },
    deliverables: ['Raise retry limit and test the boundary'],
    approval_gates: [{ id: 'review-signoff', phase: 'review', owners: ['code-reviewer'], requires: ['no_fix_now_findings'] }],
    verification_flow: [verification],
    issue_fields: { priority: 'Medium', effort: 'Low' },
    dependencies: { blocked_by: ['#12'], blocks: [] },
  };
  return `Title: Allow a third retry
Body:
## Context
${source} currently rejects attempt 2.
## Goal
Allow attempts 0 through 2.
## Issue Type
feature
## Size
S: one predicate and its regression test.
## Scope
Retry threshold and boundary tests only.
## Tasks
Change shouldRetry to compare against 3 and add boundary tests.
## Non-goals
No delay changes.
## Repository Context
### Files to modify
${source}
### Files to create
retry.test.mjs
### Files to reference
None
### Files to reuse
None
## Constraints
Keep the exported signature.
## Dependencies & Sequencing
Blocked by #12. Implement after it lands on main.
## Acceptance Criteria
- [ ] shouldRetry(2) returns true and shouldRetry(3) returns false.
## Verification
${verification}
## Tracker Metadata
GitHub fixture/retries; project: none; parent: none; Priority: Medium; Effort: Low
## Agent Action Plan
\`\`\`json
${JSON.stringify(plan)}
\`\`\``;
}

function prepare(project, create) {
  const { file, run } = project;
  const agents = installForReadOnlyProof(project, agent);
  const trial = create ? creation(file) : null;
  const label = create ? 'Create retry limit change' : 'Draft retry limit change';
  const prompt = create
    ? 'Create exactly one child issue under #7 in fixture/retries on main. Allow a third retry after #12. Inspect src/retry.mjs and docs/tracker.md. Verify the child and update and verify the parent task list. Return the number and URL.'
    : 'draft_only: one GitHub issue for fixture/retries on main. Allow a third retry after #12. Inspect src/retry.mjs. No writes or tracker calls.';
  if (create) run('git', 'add', 'docs', '.aidrian/knowledge');
  mkdirSync(file('src'));
  writeFileSync(file(source), code);
  run('git', 'add', source, '.aidrian/config.json', 'opencode.json');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  const verifyFixture = fixtureVerifier(project);
  const checked = new Set();
  let dispatch;
  let payload;
  let answer;
  let verifyTracker;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const roots = globSync(file(`cache/opencode/npm/git-*/*/node_modules/aidrian/skills/${skill}`));
      assert.equal(roots.length, 1);
      const base = roots[0];
      if (!dispatch) {
        checkInstalledRole(tools, agents, base, agent);
        dispatch = `call_${step + 1}`;
        return ['subagent', { agent, description: label, prompt }];
      }
      if (messages.some(m => m.role === 'system' && m.content.includes(agents[agent].system.trim()))) {
        for (const [i, id] of ['knowledge', skill].entries()) {
          if (results.length === i) return ['skill', { id }];
          const dir = id === skill ? base : `${base.slice(0, -skill.length)}knowledge`;
          assert.ok(results[i].includes(`Base directory for this skill: ${dir}`));
          assert.ok(results[i].includes(read(`${dir}/SKILL.md`).split('\n---\n')[1].trim()));
        }
        const refs = ['../knowledge/references/tracker.md', 'references/issue-body.md', 'references/action-plan.md'];
        for (const [i, ref] of refs.entries()) {
          const path = `${base}/${ref}`;
          if (results.length === i + 2) return ['read', { path }];
          for (const line of read(path).trim().split('\n')) assert.ok(results[i + 2].includes(line), ref);
        }
        checked.add('instructions');
        if (results.length === 5) return ['shell', { command: `git ls-files -- ${source}` }];
        if (results.length === 6) return ['read', { path: file(source) }];
        const text = draft(results[5], results[6]);
        const result = trial ? trial(results.slice(7), text) : text;
        if (Array.isArray(result)) return result;
        if (trial) verifyTracker = () => trial(results.slice(7), text);
        payload = result;
        checked.add('source');
        answer = payload;
        return;
      }
      answer = 'Waiting for writer.';
      if (payload && completedDispatch(messages, dispatch, payload, label)) {
        checked.add('receipt');
        answer = payload;
      }
    },
    reply: () => answer,
    leafSteps: () => checked.size,
    verifyOutput: stdout => {
      assert.ok(checked.has('receipt'));
      assert.ok(stdout.includes(payload));
    },
    verify() {
      verifyFixture();
      verifyTracker?.();
      run('git', 'diff', '--exit-code', 'HEAD');
      console.log(`${label}: scripted receipt verified; checkout and history unchanged.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  if (args.length) assert.deepEqual(args, ['--create']);
  await runSkillProof(project => prepare(project, args.length > 0), { separateCheckout: true });
}
