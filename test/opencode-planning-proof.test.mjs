import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { workflow } from '../scripts/opencode-planning-proof.mjs';

const skills = path.resolve(import.meta.dirname, '../plugins/aidrian/skills');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trimEnd();

function replay(description = 'general', truncate = '') {
  const probe = workflow(skills, '/fixture/brief.md');
  const catalog = ['planning-agent', 'initiative-agent'].map(id => read(path.join(skills, id, 'SKILL.md')).split('\n')[2]);
  const body = { messages: [{ role: 'system', content: catalog }], tools: [{ function: { name: 'subagent', description } }] };
  const calls = [];
  for (let step = 0; step <= 6; step++) {
    const call = probe.call(body, step);
    if (!call) break;
    const [tool, input] = call;
    calls.push(input.id ?? path.basename(input.path));
    let content;
    if (tool === 'skill') {
      const base = path.join(skills, input.id);
      content = `${read(path.join(base, 'SKILL.md'))}\nBase directory for this skill: ${base}`;
    } else {
      assert.equal(tool, 'read');
      const text = input.path === '/fixture/brief.md' ? 'An architect must settle export ownership.' : read(input.path);
      const lines = text.split('\n');
      if (input.path.endsWith(truncate) && truncate) lines.pop();
      content = lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
    }
    body.messages.push({ role: 'tool', content });
  }
  assert.deepEqual(calls, ['knowledge', 'planning-agent', 'plan-file.md', 'initiative-agent', 'initiative-contract.md', 'brief.md']);
  return JSON.parse(probe.reply());
}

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
