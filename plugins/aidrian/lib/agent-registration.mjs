// What a project's own agents are, and what each one's state on OpenCode is: the data `aidrian agents`
// (lib/agents-cli.mjs) and `aidrian check` (lib/check.mjs) both read. The mapping to an OpenCode role, and every fact
// about the folders that host reads, live in lib/hosts/opencode-agent-files.mjs; this file reads the checkout.
// A read that fails never passes off an empty value as the answer: `stop` carries the read that failed, and the whole
// run then registers nothing, because a folder this scan cannot read whole may hold the definition that decides.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { stat } from './checkout-writes.mjs';
import { decodeScalar, definitionFields, frontmatter, frontmatterBody } from './frontmatter.mjs';
import { isDirectory, isObject } from './fs.mjs';
import { DEFINITION_CAP, SCAN_BUDGET, readDefinition } from './hosts/claude-code-agents.mjs';
import { HOSTS, probedSetUp } from './hosts/index.mjs';
import {
  DISCOVERY_FOLDERS, TARGET_FOLDER, declaredSkills, generatedByUs, permissionsFor, renderDefinition, systemPrompt,
} from './hosts/opencode-agent-files.mjs';
import { jsoncValue } from './hosts/opencode-setup.mjs';
import { projectSkillId } from '../opencode/install.mjs';
import { projectSpecialistId, reservedSpecialist } from '../opencode/orchestration.mjs';

// Where a project keeps its own agents, whichever host it dispatches them on. A test holds it equal to the Claude Code
// adapter's PROJECT_AGENTS, so the neutral source and that host's folder cannot drift apart; it is no host's fact, so
// no adapter is imported for it.
export const SOURCE_FOLDER = '.claude/agents';

// The frontmatter keys the mapping reads. Every other key is reported as ignored and its value never read.
const NEEDED = Object.freeze(['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills']);

// Every config file whose `agents` map can claim a role's ID for the project.
const CONFIG_FILES = Object.freeze(['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']);

// The agent definitions the project keeps: { sources: [{ id, file, text }], problem }. A subfolder and any entry that
// is not a `.md` file is left out. `text` is null for a source that could not be read, which refuses that role alone;
// a scan that would pass SCAN_BUDGET stops with a named refusal and registers nothing.
export function agentSources(root) {
  const folder = path.join(root, SOURCE_FOLDER);
  if (!isDirectory(folder)) return { sources: [], problem: null };
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    return { sources: [], problem: `${SOURCE_FOLDER}: cannot be listed (${error.code ?? 'unreadable'})` };
  }
  if (entries.length > SCAN_BUDGET.entries) return { sources: [], problem: overBudget(SOURCE_FOLDER, `${entries.length} entries, over ${SCAN_BUDGET.entries}`) };
  const names = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name).sort();
  if (names.length > SCAN_BUDGET.files) return { sources: [], problem: overBudget(SOURCE_FOLDER, `${names.length} definitions, over ${SCAN_BUDGET.files}`) };
  const sources = [];
  let left = SCAN_BUDGET.bytes;
  for (const name of names) {
    const file = `${SOURCE_FOLDER}/${name}`;
    const read = readDefinition(path.join(folder, name), left);
    if (read?.over) return { sources: [], problem: overBudget(file, `more bytes than the ${SCAN_BUDGET.bytes}-byte scan leaves`) };
    left -= read?.bytes ?? 0;
    sources.push({ id: name.slice(0, -3), file, text: read?.text ?? null });
  }
  return { sources, problem: null };
}

const overBudget = (where, what) => `${where}: ${what}; nothing is registered from a scan that cannot read the folder whole`;

// The state of every project agent on OpenCode: { stop, roles, removals }.
//   stop      the one read or ambiguity that stops the whole run, or null: nothing is written while it stands
//   roles     [{ id, file, target, state, reason, warnings, text }], one per source, in file-name order, with `state`
//             one of registered, out-of-sync, unregistered, hand-written, also-in-config, refused
//   removals  [{ id, target, current }], the generated definitions whose source is gone
export function registration(root) {
  const { sources, problem } = agentSources(root);
  if (problem) return { stop: problem, roles: [], removals: [] };
  const found = discover(root);
  if (found.problem) return { stop: found.problem, roles: [], removals: [] };
  const ambiguous = ambiguousDefinition(found.byId);
  if (ambiguous) return { stop: ambiguous, roles: [], removals: [] };
  const config = configAgents(root);
  if (config.problem) return { stop: config.problem, roles: [], removals: [] };
  const ids = new Set(sources.map((source) => source.id));
  const roles = sources.map((source) => roleOf(source, found.byId.get(source.id), config.ids));
  const removals = [...found.byId.values()]
    .filter((entry) => entry.generated && entry.file === `${TARGET_FOLDER}/${entry.stem}.md` && !ids.has(entry.stem))
    .map((entry) => ({ id: entry.stem, target: entry.file, current: entry.text }));
  return { stop: null, roles, removals };
}

// One source's state. A definition already there under the same ID is never overwritten, whichever of the folders the
// host reads holds it, and a config entry claiming the ID stops that role alone rather than guessing which layer wins.
function roleOf(source, existing, configured) {
  const target = `${TARGET_FOLDER}/${source.id}.md`;
  const role = { id: source.id, file: source.file, target, warnings: [], reason: '', text: null };
  if (configured.has(source.id)) {
    return { ...role, state: 'also-in-config', reason: `also defined in ${configured.get(source.id)}: review which definition should win` };
  }
  if (existing && !(existing.generated && existing.file === target)) {
    return { ...role, state: 'hand-written', reason: `kept, not regenerated: ${existing.file}` };
  }
  const built = build(source);
  if (built.problem) return { ...role, state: 'refused', reason: built.problem, warnings: built.warnings ?? [] };
  const state = stateOf(existing, built.text);
  return { ...role, state, text: built.text, warnings: built.warnings, current: existing?.text };
}

// Whether the generated definition at the target is what this source makes now.
function stateOf(existing, text) {
  if (!existing) return 'unregistered';
  return existing.text === text ? 'registered' : 'out-of-sync';
}

// The OpenCode definition one source becomes: { text, warnings }, or { problem } naming why the role carries nothing
// over. Every refusal is this role's alone.
function build({ id, file, text }) {
  if (text === null) return { problem: `${file}: not a readable regular file of at most ${DEFINITION_CAP} bytes` };
  if (!projectSpecialistId(id) || reservedSpecialist(id)) return { problem: 'its file name is no usable OpenCode agent ID, or names a reserved role' };
  const source = text.replaceAll('\r\n', '\n');
  const { fields, ignored, problem } = definitionFields(source, { needed: NEEDED });
  if (problem) return { problem };
  const body = frontmatterBody(source);
  const description = typeof fields.description === 'string' ? fields.description.trim() : '';
  if (!body) return { problem: 'no instructions below its frontmatter' };
  if (!description) return { problem: 'no description in its frontmatter' };
  if (fields.name !== undefined && fields.name !== id) return { problem: `its frontmatter name "${fields.name}" is not "${id}", its file name` };
  if ((fields.permissionMode ?? 'default') !== 'default') return { problem: `permissionMode "${fields.permissionMode}" has no OpenCode equivalent` };
  try {
    const skills = fields.skills ?? [];
    const { mapped, warnings: unresolved } = declaredSkills(skills, id, projectSkillId);
    const { permissions, warnings: restricted, unmapped } = permissionsFor({ tools: fields.tools, disallowedTools: fields.disallowedTools, skills: mapped });
    const { system, warnings: preload } = systemPrompt({ body, skills, mapped: [...mapped], permissions });
    const warnings = [...ignored.map((key) => `ignored: ${key}`), ...unresolved, ...restricted, ...preload];
    return { text: renderDefinition({ id, description, permissions, prompt: system, lostTools: unmapped, lostSettings: ignored }), warnings };
  } catch (error) {
    return { problem: error.message };
  }
}

// Every definition the host would load for this project, by the ID it would carry: { byId, problem }. Both spellings of
// the agents folder, their subfolders, and the mode folders are walked, because a definition in any of them claims the
// ID and a source whose ID is already taken is not unregistered (lib/hosts/opencode-agent-files.mjs).
function discover(root) {
  const byId = new Map();
  let left = SCAN_BUDGET.bytes;
  let files = 0;
  for (const { folder, recursive } of DISCOVERY_FOLDERS) {
    const base = path.join(root, folder);
    if (!isDirectory(base)) continue;
    let entries;
    try {
      entries = readdirSync(base, { recursive, withFileTypes: true });
    } catch (error) {
      return { problem: `${folder}: cannot be listed (${error.code ?? 'unreadable'})` };
    }
    if (entries.length > SCAN_BUDGET.entries) return { problem: overBudget(folder, `${entries.length} entries, over ${SCAN_BUDGET.entries}`) };
    for (const entry of entries.filter((each) => each.isFile() && each.name.endsWith('.md'))) {
      const full = path.join(entry.parentPath, entry.name);
      const file = `${folder}/${path.relative(base, full).split(path.sep).join('/')}`;
      if ((files += 1) > SCAN_BUDGET.files) return { problem: overBudget(folder, `more definitions than the scan's ${SCAN_BUDGET.files}`) };
      const read = readDefinition(full, left);
      if (read?.over) return { problem: overBudget(file, `more bytes than the ${SCAN_BUDGET.bytes}-byte scan leaves`) };
      if (!read) return { problem: `${file}: cannot be read, so which role it defines is unknown` };
      left -= read.bytes;
      const claim = claimedId(read.text, file.replace(/\.md$/u, '').slice(folder.length + 1), file);
      if (claim.problem) return { problem: claim.problem };
      const taken = byId.get(claim.id);
      if (taken) return { problem: `${taken.file} and ${file} both define the role "${claim.id}"; keep one, then run again` };
      byId.set(claim.id, { file, stem: claim.stem, claimed: claim.claimed, text: read.text, generated: generatedByUs(read.text) });
    }
  }
  return { byId, problem: null };
}

// The ID the host gives a definition: its path stem below the folder, unless a string `name` in its frontmatter
// overrides it, which an `id` is read as too. A `name` this reader cannot decode stops the run: which ID the file
// claims is then unknown, and a definition claiming another role's ID makes discovery ambiguous for every role.
function claimedId(text, stem, file) {
  const meta = frontmatter(text) ?? {};
  for (const key of ['name', 'id']) {
    if (meta[key] === undefined) continue;
    const decoded = decodeScalar(meta[key]);
    if (typeof decoded.value === 'string' && decoded.value !== '') return { id: decoded.value, stem, claimed: decoded.value };
    if (key === 'name') return { problem: `${file}: its \`name\` is ${decoded.problem}, so which role it defines is unknown` };
  }
  return { id: stem, stem, claimed: null };
}

// Whether any definition claims an ID that is not its own file name, which makes discovery ambiguous for every role:
// the one line that stops the run, or null.
export function ambiguousDefinition(byId) {
  for (const entry of byId.values()) {
    if (entry.claimed !== null && entry.claimed !== entry.stem) {
      return `${entry.file}: its frontmatter claims the role "${entry.claimed}", not "${entry.stem}", its file name, so discovery is ambiguous for every role; rename or move it, then run again`;
    }
  }
  return null;
}

// The IDs the project's OpenCode config files already define, each with the file that defines it: { ids, problem }.
// A config file that exists and cannot be read stops the run: it could be the one that claims a role's ID.
function configAgents(root) {
  const ids = new Map();
  for (const file of CONFIG_FILES) {
    const info = stat(path.join(root, file));
    if (!info) continue;
    if (!info.isFile()) return { problem: `${file}: expected a regular file` };
    let text;
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch (error) {
      return { problem: `${file}: cannot be read (${error.code ?? 'unreadable'})` };
    }
    const config = file.endsWith('.jsonc') ? jsoncValue(text) : parsed(text);
    if (config === undefined) return { problem: `${file}: invalid JSON, so whether it defines a role of the same name is unknown` };
    if (!isObject(config)) return { problem: `${file}: expected a JSON object` };
    for (const key of ['agent', 'agents']) {
      if (config[key] === undefined) continue;
      if (!isObject(config[key])) return { problem: `${file}: expected an object under "${key}"` };
      for (const id of Object.keys(config[key])) if (!ids.has(id)) ids.set(id, file);
    }
  }
  return { ids, problem: null };
}

// The lines `aidrian check` prints where a host this project is set up for cannot dispatch the agents it keeps: one
// per such host, naming the sources it has no definition for, each refused source with its reason, and the one command
// that fixes it. A project no host's own setup probe answers for adds nothing, and so does one with every source
// registered, kept by hand, or left to a config entry. The gap is a warning: the check's exit code does not change.
export function projectAgentWarnings({ env = process.env, hosts = HOSTS, root } = {}) {
  const targets = hosts.filter((host) => host.projectFolders.agents === TARGET_FOLDER && probedSetUp(host, { env, root }));
  if (!targets.length) return [];
  const { stop, roles, removals } = registration(root);
  if (stop) return targets.map((host) => `${host.name} is set up here, and no agent of this project can be registered for it: ${stop}`);
  const missing = roles.filter((role) => role.state === 'unregistered').map((role) => role.id);
  const refused = roles.filter((role) => role.state === 'refused');
  if (!missing.length && !refused.length && !removals.length) return [];
  return targets.map((host) => [
    `${host.name} is set up here, and ${counted(missing, refused, removals)}.`,
    ...(missing.length ? [` Not registered: ${named(missing)}.`] : []),
    ...refused.map((role) => ` Refused: ${role.id} (${role.reason}).`),
    ...(removals.length ? [` Generated with no source left: ${named(removals.map((each) => each.id))}.`] : []),
    ' Run aidrian agents sync --opencode to bring them in line',
  ].join(''));
}

// What the first sentence counts, so a refused source is never counted as merely unregistered.
function counted(missing, refused, removals) {
  const parts = [];
  if (missing.length) parts.push(`${missing.length} of its own agents ${missing.length === 1 ? 'is' : 'are'} registered for no host but the one whose folder they live in`);
  if (refused.length) parts.push(`${refused.length} ${refused.length === 1 ? 'is' : 'are'} refused by the translation`);
  if (removals.length) parts.push(`${removals.length} generated definition${removals.length === 1 ? ' has' : 's have'} no source left`);
  return parts.join(', and ');
}

// At most ten IDs, so one folder of agents cannot fill the check's output.
const named = (ids) => (ids.length > 10 ? `${ids.slice(0, 10).join(', ')} and ${ids.length - 10} more` : ids.join(', '));

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
