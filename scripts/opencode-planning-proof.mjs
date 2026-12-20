// Opt-in macOS transport proof. The provider scripts the blocker, including the decision to stop.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runSkillProof } from './opencode-health-proof.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const brief = 'An architect must settle export ownership.';
const references = {
  'planning-agent': 'plan-file.md',
  'initiative-agent': 'initiative-contract.md',
};

export function workflow(skills, file) {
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
  document(file, brief);
  let reads = 0;
  let blocked = false;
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
        if (previous.call[0] === 'read') reads++;
      }
      if (step < steps.length) return steps[step].call;
      blocked = true;
      return null;
    },
    leafSteps: () => reads,
    reply: () => JSON.stringify({ status: blocked ? 'blocked' : 'error', blockers: ['Missing architect for export ownership.'] }),
    verify() {
      assert.ok(blocked);
      assert.equal(read(file), brief);
      console.log('Both planning skills and full schemas delivered. Scripted missing architect blocker; no delegation.');
    },
  };
}

function prepare({ dir, file }) {
  const copy = path.join(path.dirname(dir), 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const server = path.join(copy, 'opencode/server.mjs');
  const source = read(server);
  const entries = Object.keys(references).filter(id => !source.includes(`'${id}':`))
    .map(id => `  '${id}': new URL('../skills/${id}/SKILL.md', import.meta.url),`);
  writeFileSync(server, source.replace('const skills = {', `const skills = {\n${entries.join('\n')}`));
  const config = file('opencode.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(read(config)), plugins: [copy] }));
  writeFileSync(file('brief.md'), brief);
  return workflow(path.join(copy, 'skills'), file('brief.md'));
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
