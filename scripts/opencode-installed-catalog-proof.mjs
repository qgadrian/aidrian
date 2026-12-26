// Opt-in macOS proof. Only fixed skill lookups and reference reads reach the host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attended, checkNotice, limited, offeredSkills, opening, unavailableSkills } from '../test/opencode-skill-catalog-fixture.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { cliVersion } from './opencode-proof-version.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const reference = 'references/code-style.md';
// Deliberately unlike the packaged file at the same relative path, so a read that returns it can only have resolved
// inside the project's own skill folder.
const projectReference = `# Project code style\n\nThe project's own ${reference}, which the installed copy never carries.\n`;

// A body OpenCode receives in place of the shared steps, found by its own name rather than by the installer's map, so
// the expectation is independent of the code it checks. test/opencode-merge-bodies.test.mjs holds the two in agreement.
const REPLACED = path.join(plugin, 'opencode/skill-bodies');
export const replacedBody = id => {
  const file = path.join(REPLACED, `${id}.md`);
  return existsSync(file) ? read(file) : null;
};
// R9-29: the proof checked the body the host returned and took the description from SKILL.md, so a wrong replacement
// description would have passed the one run quoted as proof that the host received the right bytes. Found by its own
// name here too, so the comparison stays independent of the installer's own map.
export const replacedDescription = id => {
  const file = path.join(REPLACED, `${id}.description`);
  return existsSync(file) ? read(file).trim() : null;
};

export function catalog(copy) {
  const skills = path.join(plugin, 'skills');
  const shipped = readdirSync(skills, { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.deepEqual(shipped.map(entry => entry.name).sort(), [...offeredSkills, ...unavailableSkills].sort());
  const offered = offeredSkills.map(id => {
    const source = read(path.join(skills, id, 'SKILL.md'));
    const [, shared] = source.match(/^description: (.+)$/mu);
    const description = replacedDescription(id) ?? shared;
    const content = replacedBody(id) ?? source.slice(source.indexOf('\n---\n\n') + 6);
    return { id, description, shared, content: content.trimEnd(), base: path.join(copy, 'skills', id) };
  });
  return [...offered, ...unavailableSkills.map(id => ({ id }))];
}

export function guidance(body, entries) {
  const serialized = JSON.stringify(body);
  const request = serialized.replaceAll('\\n', '\n');
  const listed = [...request.matchAll(/<skill>\s*<id>(.*?)<\/id>\s*<name>(.*?)<\/name>\s*<description>(.*?)<\/description>/gu)];
  const shipped = new Set(entries.map(entry => entry.id));
  // What the host did render, compared with what the files say it should: this is the one positive description check a
  // loopback run can make, and it covers every listed skill. An attended skill is not listed at all, which the loop
  // below asserts by its absence; its description reaches a person through the TUI, which this run cannot see.
  assert.deepEqual(listed.filter(([, id]) => shipped.has(id)).map(([, id, name, description]) => [id, name, description]).sort(),
    entries.filter(entry => entry.base && (entry.override || !attended.includes(entry.id))).map(({ id, description }) => [id, id, description]).sort());
  for (const entry of entries.filter(item => attended.includes(item.id) && !item.override)) {
    assert.ok(!listed.some(([, id]) => id === entry.id), `${entry.id} is listed, and an attended skill must not be`);
  }
  assert.ok(!serialized.includes(opening));
  // JSON escapes can put a letter immediately before an ID at the start of a line.
  const words = new Set(serialized.replaceAll(/\\(?:[bfnrt]|u[\da-f]{4})/gu, ' ').split(/[^\w-]+/u));
  for (const entry of entries.filter(entry => attended.includes(entry.id) && !entry.override)) {
    if (limited.includes(entry.id)) assert.ok(!words.has(entry.id), entry.id);
    for (const text of [entry.description, entry.shared, entry.content, `<id>${entry.id}</id>`].filter(Boolean)) {
      assert.ok(!serialized.includes(JSON.stringify(text).slice(1, -1)), entry.id);
    }
  }
}

export function loaded(result, { id, content, base, override }) {
  if (!base) {
    assert.deepEqual(JSON.parse(result), {
      error: { type: 'tool.execution', message: `Unable to load skill ${id}` }, content: [],
    });
    return;
  }
  const header = `<skill_content name="${id}">\n# Skill: ${id}\n\n`;
  assert.ok(result.startsWith(header), id);
  const suffix = `${content}\n\nBase directory for this skill: ${base}\n`;
  const offset = result.indexOf(suffix, header.length);
  assert.ok(offset >= header.length, id);
  if (!override && limited.includes(id)) checkNotice(id, result.slice(header.length, offset));
  else assert.equal(offset, header.length);
}

export function verifyReference(result, source) {
  assert.deepEqual(result.split('\n').filter(line => /^\d+: /u.test(line)),
    source.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
}

// What a skill step that must ask a person gets here, measured on 2.6.7 rather than carried over from the unattended
// project role of #1236, which refuses with `permission.rejected` on another path. This run reaches the host's own
// `question` tool, offered in the tool list even with no one attending, and the answer is not a refusal that holds the
// step: the question is cancelled and the message instructs the session to continue without an answer and assume. So a
// step whose whole purpose is a human decision is handed a nudge to proceed without one, which is the half a skill has
// to plan for. Pinned exactly, because the consequence changes if a release ever holds the step or drops the
// instruction - either is a different behaviour for every skill step that must ask.
export const askRequest = { questions: [{ question: 'Approve the route that needs the Human?', header: 'Route approval',
  options: [{ label: 'Approve', description: 'route it now' }, { label: 'Hold', description: 'leave it pending' }] }] };
export const cancelledAsk = { error: { type: 'tool.execution',
  message: 'This non-interactive run cannot ask the user questions, so the question was cancelled. ' +
    'Continue without an answer; make reasonable assumptions and state them.' }, content: [] };

export function verifyAsk(result) {
  assert.deepEqual(JSON.parse(result), cancelledAsk);
}

function prepare({ dir, file, run }, override) {
  const copy = path.join(path.dirname(dir), 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const config = JSON.parse(read(file('opencode.json')));
  writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [copy] }));
  const entries = catalog(copy);
  const knowledge = entries.find(entry => entry.id === 'knowledge');
  assert.ok(knowledge.base && knowledge.content.includes(reference));
  const writer = entries.find(entry => entry.id === 'skill-writer');
  const checklist = 'references/checklist.md';
  assert.ok(writer.content.includes(checklist));
  // R10-32: the earlier version filled the entry from the sidecar and then compared it with another read of the same
  // file, which proves the file equals itself. What this run can honestly establish about a replaced description is
  // negative, and `guidance` makes it: neither the replacement nor the shared text appears anywhere in the request,
  // because the host lists no attended skill. Nothing the host returns here carries a description for one - the skill
  // load gives a body and a base directory - so the rendered form is not observed by this proof at all. The only
  // evidence for that is a manual reading of the TUI at 2.6.7; the installer's own delivery is checked in process, by
  // test/opencode-merge-bodies.test.mjs through the real install(). Keep the file read for the expectation and assert
  // the shape here, where no host output is involved, rather than dressing it as a delivery check.
  for (const entry of entries.filter(item => replacedDescription(item.id))) {
    assert.notEqual(entry.description, entry.shared, `${entry.id}: the expectation is still the shared description`);
    assert.ok(entry.description.startsWith('OpenCode: ') && entry.description.length <= 160, entry.id);
  }
  if (override) {
    for (const entry of entries.filter(item => item === knowledge || limited.includes(item.id))) {
      Object.assign(entry, { override, base: file(`.opencode/skills/${entry.id}`),
        description: `Project catalog control ${entry.id}`, content: `PROJECT_CONTROL ${entry.id}` });
      mkdirSync(entry.base, { recursive: true });
      writeFileSync(path.join(entry.base, 'SKILL.md'),
        `---\nname: ${entry.id}\ndescription: ${entry.description}\n---\n\n${entry.content}\n`);
    }
    // The project's own copy of the one reference path the packaged skill also carries. The override was checked on the
    // body and on the base string; a base is only a string in the result until a file inside it is read, so the read
    // below answers what an override actually wins: the directory the body's own references resolve from.
    mkdirSync(path.join(knowledge.base, path.dirname(reference)), { recursive: true });
    writeFileSync(path.join(knowledge.base, reference), projectReference);
  }
  const calls = entries.filter(entry => override ? !entry.base || entry.override : entry.base);
  const packaged = (entry, ref) => read(path.join(plugin, 'skills', entry.id, ref));
  // Each reference read carries the text it must return, so the override run expects the project's file where the
  // installed run expects the packaged one, at the same relative path.
  const refs = override ? [[knowledge, reference, projectReference]]
    : [[knowledge, reference, packaged(knowledge, reference)], [writer, checklist, packaged(writer, checklist)]];
  // Were the two identical, the read could not tell the project's copy from the installed one and would prove nothing.
  if (override) assert.notEqual(projectReference, packaged(knowledge, reference));
  // Only the installed run asks: one measurement of the host's answer is enough, and an override changes no part of it.
  const asks = !override;
  const snapshot = () => [run('git', 'status', '--porcelain', '-uall', '--', '.', ':!cache/', ':!data/', ':!state/',
    ':!.bun-*.node', ':!.bun-*.dylib'), read(path.join(writer.base, 'SKILL.md')), read(path.join(copy, 'skills/skill-writer', checklist))];
  const before = snapshot();
  return {
    expectedSteps: calls.length + refs.length + (asks ? 2 : 1),
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      const ref = step - calls.length - 1;
      if (!step) guidance(body, entries);
      else if (step <= calls.length) loaded(results.at(-1).content, calls[step - 1]);
      else if (ref < refs.length) verifyReference(results.at(-1).content, refs[ref][2]);
      else verifyAsk(results.at(-1).content);
      if (step < calls.length) return ['skill', { id: calls[step].id }];
      const next = refs[step - calls.length];
      if (next) return ['read', { path: path.join(next[0].base, next[1]) }];
      if (asks && step === calls.length + refs.length) return ['question', askRequest];
      return null;
    },
    verify() {
      assert.deepEqual(snapshot(), before);
      console.log(override ? `${calls.length - unavailableSkills.length} project overrides, the project's own reference and ${unavailableSkills.length} missing IDs verified.` :
        `${calls.length} installed skills, knowledge reference, maintenance checklist and one cancelled must-ask step verified.`);
    },
  };
}

// The skill runner's run() echoes stderr even on success. Keep its sandbox and fixture
// environment, but capture both streams for this check without changing other proofs.
const policy = `(version 1)(allow default)(deny network-outbound)(allow network-outbound
  (remote tcp "localhost:*") (remote unix-socket))`;
const capture = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
const findBinary = () => execFileSync('/usr/bin/which', ['opencode'], capture).trim();

function catalogVersion({ dir, env }, locate, execute) {
  try {
    const args = ['-p', policy, locate(), '--version'];
    const line = execute('/usr/bin/sandbox-exec', args, { ...capture, cwd: dir, env });
    return cliVersion(line.replace(/\r?\n$/u, ''));
  } catch {
    throw new Error('OpenCode catalog version check failed.');
  }
}

export async function runCatalog(runProof = runSkillProof, locate = findBinary, execute = execFileSync) {
  let version;
  for (const override of [false, true]) {
    await runProof(context => {
      const observed = catalogVersion(context, locate, execute);
      if (override) assert.ok(observed === version, 'OpenCode release changed between catalog checks');
      else version = observed;
      return prepare(context, override);
    }, { separateCheckout: true });
  }
  return version;
}

if (process.argv[1] === import.meta.filename) {
  try {
    const version = await runCatalog();
    console.log(`OpenCode ${version}: installed and project override catalogs verified.`);
  } catch {
    console.error('OpenCode installed catalog proof failed.');
    process.exitCode = 1;
  }
}
