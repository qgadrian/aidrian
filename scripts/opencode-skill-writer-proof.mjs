// Exercise the audit instructions and their prerequisite without editing a skill.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runSkillProof } from './opencode-health-proof.mjs';

const sequence = ['skill-writer', 'knowledge'].map(id => {
  const source = readFileSync(new URL(`../plugins/aidrian/skills/${id}/SKILL.md`, import.meta.url), 'utf8');
  return { id, body: source.split('\n---\n').slice(1).join('\n---\n').trim() };
});

await runSkillProof(() => ({
  call({ messages }, step) {
    const results = messages.filter(message => message.role === 'tool');
    assert.equal(results.length, step);
    if (!step) assert.ok(JSON.stringify(messages).includes('Create, update, audit, rename, or retire a skill'));
    for (const [index, result] of results.entries()) {
      const { id, body } = sequence[index];
      assert.ok(body && result.content.includes(body), `missing shared ${id} instructions`);
    }
    return step < sequence.length ? ['skill', { id: sequence[step].id }] : null;
  },
  verify() {
    console.log('OpenCode delivered skill-writer and its knowledge prerequisite to the scripted model.');
  },
}));
