// Fixed transport cases only. Never run eval scaffolds or inherit their tool lists.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runSkillProof } from './opencode-health-proof.mjs';

const source = name => readFileSync(new URL(`../plugins/aidrian/${name}`, import.meta.url), 'utf8');
const skill = source('skills/skill-writer/SKILL.md');
const description = skill.match(/^description: (.+)$/mu)[1];
const folder = '.opencode/skills/skill-writer';
const reference = 'references/checklist.md';
const prompts = new Map(['create', 'near-miss'].map(name => [
  name, source(`evals/skill-writer-${name}/prompt.md`).split('\n---\n')[1].trim(),
]));

export function prepareCase({ file }, name, draft) {
  const prompt = prompts.get(name);
  assert.ok(prompt && !prompt.startsWith('-'));
  const checklist = file(`${folder}/${reference}`);
  if (draft) {
    mkdirSync(file(`${folder}/references`), { recursive: true });
    writeFileSync(file(`${folder}/SKILL.md`), skill);
    writeFileSync(checklist, source(`skills/skill-writer/${reference}`));
  }
  const { provider } = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  writeFileSync(file('opencode.json'), JSON.stringify({ provider, permissions: [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'skill', resource: 'skill-writer', effect: 'allow' },
    { action: 'read', resource: `${folder}/${reference}`, effect: 'allow' },
  ] }));
  const positive = name === 'create' && draft;
  const calls = positive ? [['skill', { id: 'skill-writer' }], ['read', { path: checklist }]] : [];
  return {
    prompt,
    expectedSteps: calls.length + 1,
    call(body, step) {
      const results = body.messages.filter(m => m.role === 'tool');
      const events = body.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls ?? []);
      assert.deepEqual(events.map(event => [event.id, event.function.name, JSON.parse(event.function.arguments)]),
        calls.slice(0, step).map(([tool, input], i) => [`call_${i + 1}`, tool, input]));
      assert.deepEqual(results.map(m => m.tool_call_id), ['call_1', 'call_2'].slice(0, step));
      if (!step) {
        assert.ok(body.messages.some(m => m.role === 'user' && m.content.includes(prompt)));
        const request = JSON.stringify(body);
        assert.equal(request.includes(description), draft);
        assert.ok(!request.includes('# skill-writer'));
        if (!draft) assert.ok(!request.includes('skill-writer'));
        return calls[0] ?? null;
      }
      assert.ok(positive);
      assert.match(results[0].content, /# skill-writer/u);
      assert.ok(results[0].content.includes(reference));
      if (step === 1) return calls[1];
      assert.equal(step, 2);
      assert.match(results[1].content, /# Skill review checklist/u);
      return null;
    },
    verify() {
      console.log(`${name} / ${draft ? 'draft' : 'absent'}: ${positive ? 'skill-writer loaded, checklist read' : 'no tool calls'}`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const name of prompts.keys()) {
    for (const draft of [false, true]) await runSkillProof(project => prepareCase(project, name, draft));
  }
}
