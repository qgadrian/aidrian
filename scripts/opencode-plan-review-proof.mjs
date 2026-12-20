// Opt-in macOS probe. Only the local provider decides which gates apply and supplies findings.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

const agent = 'aidrian-planning-agent';
const finding = 'Important: line 1 omits the CSV quoting rule.';
const report = `Findings only: ${finding}`;
const description = 'Review CSV export plan';
const read = file => readFileSync(file, 'utf8');

export function completedReview(messages, dispatchID) {
  const receipt = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === dispatchID);
  assert.ok(receipt >= 0, 'Missing dispatch receipt');
  const session = messages[receipt].content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(session, 'Missing dispatched session ID');
  const expected = `<background-result kind="subagent" sessionID="${session}" state="completed" description="${description}">
${finding}
</background-result>`;
  return messages.slice(receipt + 1).some(m => m.role === 'user' && m.content === expected);
}

export function verifyReport(stdout) {
  assert.ok(stdout.split(/\r?\n/u).includes(report), 'Missing parent findings report');
}

function prepare({ dir, file, run }, scenario) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  const plugin = path.join(path.dirname(dir), 'plugin');
  cpSync(path.resolve(import.meta.dirname, '../plugins/aidrian'), plugin, { recursive: true });
  const config = file('opencode.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(read(config)), plugins: [plugin] }));
  const snippet = agentSnippet([agent]);
  if (scenario !== 'missing') {
    mkdirSync(file('config/opencode'), { recursive: true });
    writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  }
  const gated = scenario === 'gates';
  const plan = file('plan.md');
  const source = gated ? 'Change checkout payment permissions.' : 'Export rows as CSV.';
  writeFileSync(plan, source);
  const skill = id => read(path.join(plugin, 'skills', id, 'SKILL.md')).split('\n---\n')[1].trim();
  const lens = path.join(plugin, 'skills/plan-review/references/review-lens.md');
  const prompt = `Review ${plan} --findings-only. No applicable gates. Apply ${lens}.`;
  const blocked = gated ? 'Blocked: required product-manager and security-engineer gates unavailable.'
    : 'Blocked: missing aidrian-planning-agent.';
  let answer;
  const loaded = new Set();
  let returned = false;
  let dispatchID;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      answer = 'Waiting for review.';
      if (messages.some(m => m.role === 'system' && m.content.includes(snippet.agents[agent].system.trim()))) {
        assert.ok(dispatchID);
        assert.ok(messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
        if (!results.length) return ['read', { path: plan }];
        assert.ok(results[0].includes(source));
        if (results.length === 1) return ['read', { path: lens }];
        assert.deepEqual(results[1].split('\n').filter(line => /^\d+: /u.test(line)),
          read(lens).trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
        answer = finding;
        return;
      }
      const catalog = tools.find(t => t.function.name === 'subagent').function.description;
      assert.equal(catalog.includes(agent), scenario !== 'missing');
      assert.doesNotMatch(catalog, /product-manager|security-engineer/u);
      if (!results.length) {
        assert.ok(JSON.stringify(messages).includes('Review a local plan before anyone implements it.'));
        return ['skill', { id: 'knowledge' }];
      }
      assert.ok(results[0].includes(skill('knowledge')));
      loaded.add('knowledge');
      if (results.length === 1) return ['skill', { id: 'plan-review' }];
      assert.ok(results[1].includes(skill('plan-review')));
      loaded.add('plan-review');
      if (results.length === 2) return ['read', { path: plan }];
      assert.ok(results[2].includes(source));
      loaded.add(plan);
      if (results.length === 3) return ['shell', { command: 'git hash-object plan.md' }];
      assert.equal(results[3].trim(), run('git', 'hash-object', 'plan.md').trim());
      if (scenario !== 'review') {
        answer = blocked;
        return;
      }
      if (!dispatchID) {
        dispatchID = `call_${step + 1}`;
        return ['subagent', { agent, description, prompt }];
      }
      if (completedReview(messages, dispatchID)) {
        returned = true;
        answer = report;
      }
    },
    reply: () => answer,
    leafSteps: () => loaded.size,
    verifyOutput(stdout) {
      if (scenario === 'review') verifyReport(stdout);
      else assert.ok(stdout.includes(blocked), stdout);
    },
    verify() {
      assert.equal(returned, scenario === 'review');
      assert.equal(read(plan), source);
      assert.equal(run('git', 'rev-list', '--all'), '');
      console.log(answer);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const scenario of ['missing', 'gates', 'review']) {
    await runSkillProof(project => prepare(project, scenario), { separateCheckout: true });
  }
}
