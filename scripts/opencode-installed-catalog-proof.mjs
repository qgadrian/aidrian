// Opt-in macOS proof. Only fixed skill lookups and one reference read reach the host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attended, offeredSkills, unavailableSkills } from '../test/opencode-skill-catalog-fixture.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const reference = 'references/code-style.md';

export function catalog(copy) {
  const skills = path.join(plugin, 'skills');
  const shipped = readdirSync(skills, { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.deepEqual(shipped.map(entry => entry.name).sort(), [...offeredSkills, ...unavailableSkills].sort());
  const offered = offeredSkills.map(id => {
    const source = read(path.join(skills, id, 'SKILL.md'));
    const [, description] = source.match(/^description: (.+)$/mu);
    const content = source.slice(source.indexOf('\n---\n\n') + 6);
    return { id, description, content: content.trimEnd(), base: path.join(copy, 'skills', id) };
  });
  return [...offered, ...unavailableSkills.map(id => ({ id }))];
}

export function guidance(body, entries) {
  const serialized = JSON.stringify(body);
  const request = serialized.replaceAll('\\n', '\n');
  const listed = [...request.matchAll(/<skill>\s*<id>(.*?)<\/id>\s*<name>(.*?)<\/name>\s*<description>(.*?)<\/description>/gu)];
  const shipped = new Set(entries.map(entry => entry.id));
  assert.deepEqual(listed.filter(([, id]) => shipped.has(id)).map(([, id, name, description]) => [id, name, description]).sort(),
    entries.filter(entry => entry.base && !attended.includes(entry.id)).map(({ id, description }) => [id, id, description]).sort());
  for (const entry of entries.filter(entry => attended.includes(entry.id))) {
    for (const text of [entry.description, entry.content]) {
      assert.ok(!serialized.includes(JSON.stringify(text).slice(1, -1)), entry.id);
    }
  }
}

export function loaded(result, { id, content, base }) {
  if (!base) {
    assert.deepEqual(JSON.parse(result), {
      error: { type: 'tool.execution', message: `Unable to load skill ${id}` }, content: [],
    });
    return;
  }
  const header = `<skill_content name="${id}">\n# Skill: ${id}\n\n`;
  assert.ok(result.startsWith(`${header}${content}\n\nBase directory for this skill: ${base}\n`), id);
}

export function verifyReference(result, source) {
  assert.deepEqual(result.split('\n').filter(line => /^\d+: /u.test(line)),
    source.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
}

function prepare({ dir, file, run }, override) {
  const copy = path.join(path.dirname(dir), 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const config = JSON.parse(read(file('opencode.json')));
  writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [copy] }));
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  const version = run(binary, '--version').trim();
  assert.match(version, /^opencode v2\.\d+\.\d+$/u);
  console.log(version);
  const entries = catalog(copy);
  const knowledge = entries.find(entry => entry.id === 'knowledge');
  assert.ok(knowledge.base && knowledge.content.includes(reference));
  if (override) {
    Object.assign(knowledge, { base: file('.opencode/skills/knowledge'),
      description: 'Project catalog control', content: 'PROJECT_CONTROL' });
    mkdirSync(knowledge.base, { recursive: true });
    writeFileSync(path.join(knowledge.base, 'SKILL.md'),
      `---\nname: knowledge\ndescription: ${knowledge.description}\n---\n\n${knowledge.content}\n`);
  }
  const calls = entries.filter(entry => override ? !entry.base || entry === knowledge : entry.base);
  return {
    expectedSteps: calls.length + (override ? 1 : 2),
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      if (!step) guidance(body, entries);
      else if (step <= calls.length) loaded(results.at(-1).content, calls[step - 1]);
      else verifyReference(results.at(-1).content, read(path.join(plugin, 'skills/knowledge', reference)));
      if (step < calls.length) return ['skill', { id: calls[step].id }];
      if (!override && step === calls.length) return ['read', { path: path.join(knowledge.base, reference) }];
      return null;
    },
    verify() {
      console.log(override ? `Project override and ${calls.length - 1} missing IDs verified.` :
        `${calls.length} installed skills and full knowledge reference verified.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const override of [false, true]) {
    await runSkillProof(context => prepare(context, override), { separateCheckout: true });
  }
}
