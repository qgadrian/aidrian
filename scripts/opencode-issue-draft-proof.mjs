// Opt-in macOS transport proof. Only the scripted provider chooses calls and draft content.
import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { installWithAgents } from './opencode-design-import-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { checkInstalledRole } from './opencode-knowledge-update-proof.mjs';
import { completedReview } from './opencode-plan-review-proof.mjs';

const agent = 'aidrian-agent-issue-writer';
const skill = 'agent-issue-writer';
const label = 'Draft retry limit change';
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

export function fixtureVerifier(file) {
  const config = file('config/opencode/opencode.json');
  const original = readFileSync(config);
  return () => {
    assert.ok(readFileSync(config).equals(original), 'Exported writer config changed');
    assert.equal(readlinkSync(file('bin/node')), process.execPath);
  };
}

function prepare(project) {
  const { file, run } = project;
  // HOME is the checkout. Keep npm's install cache outside the fixture status check.
  project.env.npm_config_cache = file('../npm-cache');
  const agents = installWithAgents(project, [agent]);
  const verifyFixture = fixtureVerifier(file);
  mkdirSync(file('src'));
  writeFileSync(file(source), code);
  run('git', 'add', source, '.aidrian/config.json', 'opencode.json');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  const snapshot = () => [
    run('git', 'rev-list', '--all', '--reflog'),
    run('git', 'status', '--porcelain', '-uall', '--', '.', ':!cache/', ':!data/', ':!state/', ':!.bun-*.node', ':!.bun-*.dylib'),
  ];
  const before = snapshot();
  const checked = new Set();
  let dispatch;
  let payload;
  let answer;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const roots = globSync(file(`cache/opencode/npm/git-*/*/node_modules/aidrian/skills/${skill}`));
      assert.equal(roots.length, 1);
      const base = roots[0];
      if (!dispatch) {
        checkInstalledRole(tools, agents, base, agent);
        dispatch = `call_${step + 1}`;
        return ['subagent', { agent, description: label, prompt:
          'draft_only: one GitHub issue for fixture/retries on main. Allow a third retry after #12. Inspect src/retry.mjs. No writes or tracker calls.' }];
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
        payload = draft(results[5], results[6]);
        checked.add('source');
        answer = payload;
        return;
      }
      answer = 'Waiting for draft.';
      if (payload && completedReview(messages, dispatch, payload, label)) {
        checked.add('receipt');
        answer = payload;
      }
    },
    reply: () => answer,
    leafSteps: () => checked.size,
    verifyOutput: stdout => assert.ok(stdout.includes(payload)),
    verify() {
      verifyFixture();
      assert.deepEqual(snapshot(), before);
      assert.equal(run('git', 'remote'), '');
      run('git', 'diff', '--exit-code', 'HEAD');
      console.log('Named writer returned the scripted draft; fixture and history unchanged.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
