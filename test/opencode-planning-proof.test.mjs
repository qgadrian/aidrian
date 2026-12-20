import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { workflow } from '../scripts/opencode-planning-proof.mjs';

const skills = path.resolve(import.meta.dirname, '../plugins/aidrian/skills');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trimEnd();

function replay(description = 'general', truncate = '', state) {
  const probe = workflow(skills, '/fixture/brief.md', state);
  const files = new Map([['/fixture/brief.md', state
    ? 'Export rows as CSV in display order. Frontend owns export.mjs. Prepare a local blueprint only.'
    : 'An architect must settle export ownership.']]);
  const catalog = ['planning-agent', 'initiative-agent'].map(id => read(path.join(skills, id, 'SKILL.md')).split('\n')[2]);
  const body = { messages: [{ role: 'system', content: catalog }], tools: [{ function: { name: 'subagent', description } }] };
  const calls = [];
  for (let step = 0; step <= 10; step++) {
    const call = probe.call(body, step);
    if (!call) break;
    const [tool, input] = call;
    calls.push(input.id ?? path.basename(input.path));
    let content;
    if (tool === 'skill') {
      const base = path.join(skills, input.id);
      content = `${read(path.join(base, 'SKILL.md'))}\nBase directory for this skill: ${base}`;
    } else if (tool === 'write') {
      assert.ok(state);
      assert.ok(!files.has(input.path));
      files.set(input.path, input.content);
      content = `Created file successfully: ${input.path}`;
    } else {
      assert.equal(tool, 'read');
      const text = files.get(input.path)?.trimEnd() ?? read(input.path);
      const lines = text.split('\n');
      if (input.path.endsWith(truncate) && truncate) lines.pop();
      content = lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
    }
    body.messages.push({ role: 'tool', content });
  }
  const expected = ['knowledge', 'planning-agent', 'plan-file.md', 'initiative-agent', 'initiative-contract.md', 'brief.md'];
  if (state) expected.push('tracker.md', 'export.md', 'export.md', 'export.json');
  assert.deepEqual(calls, expected);
  return { ...JSON.parse(probe.reply()), files };
}

test('local plan and blueprint agree on export ownership without publishing', () => {
  const { status, artifacts, files } = replay('general', '', '/local');
  assert.equal(status, 'done');
  assert.deepEqual(artifacts, ['/local/plans/export.md', '/local/export.json']);
  const plan = files.get(artifacts[0]);
  const issue = JSON.parse(files.get(artifacts[1]));
  assert.match(plan, /status: ready/u);
  assert.match(plan, /slice_id: S1/u);
  assert.equal(issue.default_execution_owner, 'frontend-developer');
  assert.ok(plan.includes(`primary_owner: ${issue.default_execution_owner}`));
  assert.deepEqual(issue.default_validation_owners, ['code-reviewer']);
  assert.ok(issue.tasks.length && issue.size.tshirt && issue.sequencing.merge_is_deploy);
});

test('a truncated plan readback stops before blueprint creation', () => {
  assert.throws(() => replay('general', 'export.md', '/local'), /incomplete/u);
});

test('both workflows block on a missing architect without dispatching general', () => {
  const result = replay();
  assert.equal(result.status, 'blocked');
  assert.match(result.blockers.join(' '), /architect/u);
});

test('an available architect invalidates the missing specialist fixture', () => {
  assert.throws(() => replay('general\naidrian-architect'), /architect/u);
});

for (const file of ['plan-file.md', 'initiative-contract.md']) {
  test(`reject incomplete delivery of ${file}`, () => {
    assert.throws(() => replay('general', file), /incomplete/u);
  });
}
