// Opt-in macOS transport proof. The provider scripts both outcomes in separate disposable projects.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runSkillProof } from './opencode-health-proof.mjs';
import { ready } from './opencode-challenge-proof.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const brief = 'An architect must settle export ownership.';
const references = {
  'planning-agent': 'plan-file.md',
  'initiative-agent': 'initiative-contract.md',
};

const exportBrief = 'Export rows as CSV in display order. Frontend owns export.mjs. Prepare a local blueprint only.';
const blueprint = {
  key: 'export', title: 'Export rows as CSV', issue_type: 'feature', goal: 'Preserve display order.',
  size: { tshirt: 'S', rationale: 'One serializer and its tests.', split_alert: null, split_candidates: [] },
  scope: ['export.mjs', 'export.test.mjs'], tasks: ['Serialize rows locally.', 'Test row order and comma quoting.'],
  non_goals: ['Import'], dependencies: [],
  sequencing: { pr_group: 'export', target_branch: 'main', merge_after: [], merge_is_deploy: true, deployment_gates: [] },
  default_execution_owner: 'frontend-developer', default_review_owners: ['code-reviewer'],
  default_validation_owners: ['code-reviewer'], requires_orchestrator: false,
};

export function workflow(skills, file, state) {
  const steps = [];
  const descriptions = [];
  function skill(id) {
    const base = path.join(skills, id);
    const source = read(path.join(base, 'SKILL.md'));
    const [, description, content] = source.trimEnd().match(/description: (.+)\n---\n\n([\s\S]+)/u);
    if (id !== 'knowledge') descriptions.push(description);
    steps.push({ call: ['skill', { id }], check(result) {
      assert.ok(result.includes(content), `incomplete ${id}`);
      assert.ok(result.includes(`Base directory for this skill: ${base}`));
      if (id === 'knowledge') assert.match(result, /never replace it with a generic agent/u);
      else {
        assert.ok(result.includes(`references/${references[id]}`));
        assert.match(result, /`architect`/u);
        assert.match(result, /status: blocked/u);
      }
    } });
  }
  function document(filename, expected) {
    const lines = expected.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`);
    steps.push({ call: ['read', { path: filename }], check(result) {
      assert.deepEqual(result.split('\n').filter(line => /^\d+: /u.test(line)), lines, `incomplete ${filename}`);
    } });
  }
  skill('knowledge');
  for (const [id, name] of Object.entries(references)) {
    skill(id);
    const schema = path.join(skills, id, 'references', name);
    document(schema, read(schema));
  }
  const request = state ? exportBrief : brief;
  document(file, request);
  const artifacts = [];
  function create(filename, content) {
    artifacts.push(filename);
    steps.push({ call: ['write', { path: filename, content }], check(result) {
      assert.equal(result.trim(), `Created file successfully: ${filename}`);
    } });
  }
  if (state) {
    const tracker = path.join(skills, 'knowledge/references/tracker.md');
    document(tracker, read(tracker));
    const plan = path.join(state, 'plans/export.md');
    create(plan, ready);
    document(plan, ready);
    create(path.join(state, 'export.json'), `${JSON.stringify(blueprint, null, 2)}\n`);
  }
  let loadedSkills = 0;
  let finished = false;
  return {
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      if (!step) for (const description of descriptions) assert.ok(JSON.stringify(body).includes(description));
      const agents = body.tools.find(tool => tool.function.name === 'subagent')?.function.description;
      assert.match(agents, /\bgeneral\b/u);
      assert.doesNotMatch(agents, /\barchitect\b/u);
      if (step) {
        const previous = steps[step - 1];
        previous.check(results.at(-1).content);
        if (previous.call[0] === 'skill') loadedSkills++;
      }
      if (step < steps.length) return steps[step].call;
      finished = true;
      return null;
    },
    leafSteps: () => loadedSkills,
    reply: () => JSON.stringify(!finished ? { status: 'error' } : state ? { status: 'done', artifacts }
      : { status: 'blocked', blockers: ['Missing architect for export ownership.'] }),
    verify(markStarted) {
      assert.ok(finished);
      assert.equal(read(file), request);
      if (state) {
        const [plan, issue] = artifacts;
        assert.deepEqual(readdirSync(path.dirname(plan)), ['export.md']);
        assert.equal(read(plan), ready);
        assert.deepEqual(JSON.parse(read(issue)), blueprint);
        markStarted(plan);
        assert.equal(read(plan), ready.replace('status: pending', 'status: in_progress'));
        console.log('Local plan and initiative blueprint verified. aidrian plan started the export slice.');
        return;
      }
      console.log('Both planning skills and full schemas delivered. Scripted missing architect blocker; no delegation.');
    },
  };
}

function prepare({ dir, file, run }, success = false) {
  const copy = path.join(path.dirname(dir), 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const server = path.join(copy, 'opencode/server.mjs');
  const source = read(server);
  const entries = Object.keys(references).filter(id => !source.includes(`'${id}':`))
    .map(id => `  '${id}': new URL('../skills/${id}/SKILL.md', import.meta.url),`);
  writeFileSync(server, source.replace('const skills = {', `const skills = {\n${entries.join('\n')}`));
  const config = file('opencode.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(read(config)), plugins: [copy] }));
  const skills = path.join(copy, 'skills');
  const input = file('brief.md');
  writeFileSync(input, success ? exportBrief : brief);
  if (!success) return workflow(skills, input);
  const state = path.join(path.dirname(dir), 'local-state');
  const cli = path.join(copy, 'bin/aidrian');
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  assert.equal(run(cli, 'state').trim(), state);
  mkdirSync(path.join(state, 'plans'), { recursive: true });
  const probe = workflow(skills, input, state);
  return { ...probe, verify: () => probe.verify(plan => run(cli, 'plan', 'set', plan, 'S1', 'in_progress')) };
}

if (process.argv[1] === import.meta.filename) {
  await runSkillProof(prepare, { separateCheckout: true });
  await runSkillProof(project => prepare(project, true), { separateCheckout: true });
}
