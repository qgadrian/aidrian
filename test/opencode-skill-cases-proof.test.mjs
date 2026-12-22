import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareCase } from '../scripts/opencode-skill-cases-proof.mjs';

for (const name of ['create', 'near-miss']) {
  test(`skill-writer ${name}: same prompt, isolated catalog and correlated results`, t => {
    let baseline;
    for (const draft of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), 'skill-case-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const file = path => join(dir, path);
      writeFileSync(file('opencode.json'), '{"plugins":["unexpected"],"provider":{}}');
      const { prompt, call, expectedSteps } = prepareCase({ file }, name, draft);
      baseline ??= prompt;
      assert.equal(prompt, baseline);
      assert.doesNotMatch(prompt, /allowed_tools|^---/u);
      const folder = '.opencode/skills/skill-writer';
      const checklist = `${folder}/references/checklist.md`;
      assert.equal(existsSync(file(folder)), draft);
      assert.deepEqual(JSON.parse(readFileSync(file('opencode.json'))), { provider: {}, permissions: [
        { action: '*', resource: '*', effect: 'deny' },
        { action: 'skill', resource: 'skill-writer', effect: 'allow' },
        { action: 'read', resource: checklist, effect: 'allow' },
      ] });
      const messages = [{ role: 'user', content: prompt }];
      if (draft) messages.push({ role: 'system', content: readFileSync(file(`${folder}/SKILL.md`), 'utf8').split('\n---')[0] });
      else assert.throws(() => call({ messages, catalog: 'skill-writer' }, 0));
      if (!draft || name === 'near-miss') {
        assert.equal(expectedSteps, 1);
        assert.equal(call({ messages }, 0), null);
        continue;
      }
      assert.equal(expectedSteps, 3);
      for (const [step, tool, input, content] of [
        [0, 'skill', { id: 'skill-writer' }, '# skill-writer references/checklist.md'],
        [1, 'read', { path: file(checklist) }, '# Skill review checklist'],
      ]) {
        assert.deepEqual(call({ messages }, step), [tool, input]);
        const id = `call_${step + 1}`;
        messages.push({ role: 'assistant', tool_calls: [{ id, function: { name: tool, arguments: JSON.stringify(input) } }] });
        const result = { role: 'tool', tool_call_id: id, content };
        assert.throws(() => call({ messages: [...messages, { ...result, content: 'denied' }] }, step + 1));
        assert.throws(() => call({ messages: [...messages, { ...result, tool_call_id: 'wrong' }] }, step + 1));
        messages.push(result);
      }
      assert.equal(call({ messages }, 2), null);
    }
  });
}
