// Opt-in macOS proof. Only fixed skill lookups and reference reads reach the host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attended, checkNotice, limited, offeredSkills, opening, unavailableSkills } from '../test/opencode-skill-catalog-fixture.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { UNANSWERED_QUESTION } from '../plugins/aidrian/opencode/output.mjs';
import { setup } from '../plugins/aidrian/scripts/opencode-agent-setup.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { cliVersion } from './opencode-proof-version.mjs';
import { offeredRoles, requiredRoles } from './opencode-required-roles.mjs';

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

// One role every installed run leaves out on purpose. Without an absence in the same list, an offered role proves
// nothing about reading the list: a check that only ever sees names it installed cannot tell them from a list that
// names everything. The host's own two agents are the other control, read from the same place.
export const absentRole = 'aidrian-e2e-runner';
export const hostRoles = ['general', 'explore'];

// The roles each offered skill's delivered body names, and the roles to install for them: the whole packaged catalog
// except the one left absent. A skill naming no role is not listed, so `named` is the set of workflows this can answer
// the required-role clause for at all.
export function skillRoles(entries) {
  const catalog = readCatalog();
  const named = new Map();
  for (const entry of entries) {
    if (!entry.content) continue;
    const roles = requiredRoles(entry.content, catalog);
    if (roles.length) named.set(entry.id, roles);
  }
  const all = [...new Set([...named.values()].flat())];
  assert.ok(all.includes(absentRole), `${absentRole} is named by no offered skill; the absence would go unobserved`);
  assert.ok(named.size > 1 && all.length > 1, 'no offered skill names a packaged role');
  return { named, install: Object.keys(catalog).filter(id => id !== absentRole).sort() };
}

// Checked in the turn a skill's own steps would reach for the role: the request that carries that skill's body back is
// the one whose tool list has to offer the role by name. A missing role is not an empty list here - the host's own two
// agents must be readable from the same tool, and the role left uninstalled must be absent from it - so a list this
// cannot read, or one that names everything, fails instead of passing as either answer.
export function verifyRoles(tools, id, roles) {
  const wanted = [...new Set([...roles, absentRole, ...hostRoles])];
  const offered = offeredRoles(tools, wanted);
  assert.ok(offered, `${id}: no subagent tool in this request, so no offered role can be read`);
  for (const host of hostRoles) assert.ok(offered.includes(host), `${id}: the host's own ${host} is unreadable here`);
  assert.ok(!offered.includes(absentRole), `${id}: ${absentRole} is offered although it was never installed`);
  const expected = roles.filter(role => role !== absentRole);
  assert.deepEqual(offered.filter(role => !hostRoles.includes(role)), expected,
    `${id}: the roles its steps name are not the roles the host offers`);
  return expected;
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
// What the model receives is not what OpenCode cancelled the question with: the installed plugin replaces that message
// on this one call (`sayUnanswered`, #1247), and this run is the only place the replacement is read from the delivered
// bytes of a real host. Until this expectation was corrected it still held OpenCode's own text, so the live run failed
// where the in-process cases passed - a cancelled question's expectation fed to itself cannot tell them apart.
export const cancelledAsk = { error: { type: 'tool.execution', message: UNANSWERED_QUESTION }, content: [] };
// OpenCode's own words, which the replacement exists to remove. Read from the host's cancellation in `CANCELLED_QUESTION`
// and its licence to proceed; neither may survive into what the model read.
export const licence = /cannot ask the user questions|Continue without an answer|make reasonable assumptions/u;

export function verifyAsk(result) {
  assert.deepEqual(JSON.parse(result), cancelledAsk);
  assert.doesNotMatch(result, licence, 'the host\'s own licence to proceed reached the model');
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
  // load gives a body and a base directory - so the rendered form is not observed by this proof at all. It is read by
  // scripts/opencode-skill-description-proof.mjs, from the cells of the Skills dialog's own frames; the installer's
  // delivery is checked in process, by test/opencode-merge-bodies.test.mjs through the real install(). Keep the file
  // read for the expectation and assert the shape here, where no host output is involved, rather than dressing it as a
  // delivery check.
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
  // The same run answers the required-role clause, because a skill's step reaching for a role is a turn of this run and
  // of no other. The roles come installed the documented way, as managed global Markdown under this disposable home's
  // own config directory, before the first request; the override run replaces every body it loads with a control
  // string that names no role, so it checks none.
  const { named, install } = override ? { named: new Map() } : skillRoles(entries);
  if (!override) {
    const root = path.join(file('config'), 'opencode');
    mkdirSync(root, { recursive: true });
    assert.deepEqual(setup(root, 'install', install, true).filter(item => item.action !== 'install'), []);
  }
  const seen = new Map();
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
      else if (step <= calls.length) {
        const entry = calls[step - 1];
        loaded(results.at(-1).content, entry);
        // This request is the turn after that skill's body arrived, so it is where its steps reach for a role.
        const roles = named.get(entry.id);
        if (roles) seen.set(entry.id, verifyRoles(body.tools, entry.id, roles));
      } else if (ref < refs.length) verifyReference(results.at(-1).content, refs[ref][2]);
      else verifyAsk(results.at(-1).content);
      if (step < calls.length) return ['skill', { id: calls[step].id }];
      const next = refs[step - calls.length];
      if (next) return ['read', { path: path.join(next[0].base, next[1]) }];
      if (asks && step === calls.length + refs.length) return ['question', askRequest];
      return null;
    },
    verify() {
      assert.deepEqual(snapshot(), before);
      // Every workflow that names a role must have been checked in its own turn: a skill whose load failed, or whose
      // turn never came, leaves its roles unobserved, and an unobserved role is not a verified one.
      assert.deepEqual([...seen.keys()].sort(), [...named.keys()].sort());
      console.log(override ? `${calls.length - unavailableSkills.length} project overrides, the project's own reference and ${unavailableSkills.length} missing IDs verified.` :
        `${calls.length} installed skills, knowledge reference, maintenance checklist and one cancelled must-ask step verified.`);
      if (!override) {
        const roles = new Set([...seen.values()].flat());
        console.log(`${seen.size} of those skills name a role: ${roles.size} roles offered by name in the turn that reaches for one, ${absentRole} named but absent.`);
      }
    },
  };
}

// The skill runner's run() echoes stderr even on success. Keep its sandbox and fixture
// environment, but capture both streams for this check without changing other proofs.
const policy = `(version 1)(allow default)(deny network-outbound)(allow network-outbound
  (remote tcp "localhost:*") (remote unix-socket))`;
const capture = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
export const findBinary = () => execFileSync('/usr/bin/which', ['opencode'], capture).trim();

export function catalogVersion({ dir, env }, locate, execute = execFileSync) {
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
