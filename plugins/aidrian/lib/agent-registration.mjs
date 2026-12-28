// What a project's own agents are, and what each one's state on OpenCode is: the data `aidrian agents`
// (lib/agents-cli.mjs) and `aidrian check` (lib/agent-check.mjs projectAgentWarnings) both read. The mapping to an
// OpenCode role, the verdict on a source, and every fact about the folders that host reads, live in
// lib/hosts/opencode-agent-files.mjs; this file reads the checkout and holds no wording of either command.
// A read that fails never passes off an empty value as the answer: `stop` carries the read that failed, and the whole
// run then registers nothing, because a folder this scan cannot read whole may hold the definition that decides.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { blockingSegment, stat } from './checkout-writes.mjs';
import { definitionFields } from './definition-fields.mjs';
import { frontmatterBody } from './frontmatter.mjs';
import { isDirectory, isObject } from './fs.mjs';
import { DEFINITION_CAP, PROJECT_AGENTS, SCAN_BUDGET, readDefinition } from './hosts/claude-code-agents.mjs';
import {
  DISCOVERY_FOLDERS, MAPPED_KEYS, TARGET_FOLDER, acceptDefinition, checkoutBytes, declaredSkills, generatedByUs,
  grantsMoreThan, permissionsFor, renderDefinition, shownValue, systemPrompt,
} from './hosts/opencode-agent-files.mjs';
import { opencodeMcpServers } from './hosts/opencode-mcp.mjs';
import { mcpNamespace } from './hosts/opencode-names.mjs';
import { jsoncValue } from './hosts/opencode-setup.mjs';
import { projectSkillId } from '../opencode/skill-catalog.mjs';
import { projectSpecialistId, reservedSpecialist } from '../opencode/orchestration.mjs';

// Where a project keeps its own agents, whichever host it dispatches them on: the folder the Claude Code adapter
// already declares, so the neutral source and that host's folder cannot drift apart.
export const SOURCE_FOLDER = PROJECT_AGENTS;

// The keys that say which role a definition already there claims, which is all a discovery read needs of it.
const IDENTITY = Object.freeze(['name', 'id']);

// Every config file whose `agents` map can claim a role's ID for the project.
const CONFIG_FILES = Object.freeze(['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']);

// The agent definitions the project keeps: { sources: [{ id, file, text }], problem }. A subfolder and any entry that
// is not a `.md` file is left out. `text` is null for a source that could not be read, which refuses that role alone;
// a scan that would pass SCAN_BUDGET stops with a named refusal and registers nothing.
export function agentSources(root) {
  const linked = blockingSegment(root, SOURCE_FOLDER);
  if (linked.problem) return { sources: [], problem: linked.problem };
  if (linked.segment) return { sources: [], problem: `${SOURCE_FOLDER}: ${linked.segment} is not a regular directory; nothing is read through a link where a folder belongs` };
  const folder = path.join(root, SOURCE_FOLDER);
  if (!isDirectory(folder)) return { sources: [], problem: null };
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    return { sources: [], problem: `${SOURCE_FOLDER}: cannot be listed (${error.code ?? 'unreadable'})` };
  }
  if (entries.length > SCAN_BUDGET.entries) return { sources: [], problem: overBudget(SOURCE_FOLDER, `${entries.length} entries, over ${SCAN_BUDGET.entries}`) };
  // Every `.md` entry is a source, whatever kind of entry it is. One that is not an unlinked regular file is refused by
  // name, with `kept` saying so: a filter that simply left it out would drop the ID from the run, and a generated
  // definition under an ID no source claims reads as a definition whose source is gone, which a sync then removes --
  // silently, and exiting 0, because nothing was refused. A link is refused rather than followed, which is also what
  // the checkout exporter does, so the two readers keep one verdict and no source resolves outside the project.
  const found = entries.filter((entry) => entry.name.endsWith('.md'))
    .map((entry) => ({ name: entry.name, kind: entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'link' : 'other' }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (found.length > SCAN_BUDGET.files) return { sources: [], problem: overBudget(SOURCE_FOLDER, `${found.length} definitions, over ${SCAN_BUDGET.files}`) };
  const sources = [];
  let left = SCAN_BUDGET.bytes;
  for (const { name, kind } of found) {
    const file = `${SOURCE_FOLDER}/${name}`;
    const id = name.slice(0, -3);
    if (kind !== 'file') {
      const kept = kind === 'link' ? 'a link, where an unlinked regular file is expected' : 'not a regular file';
      sources.push({ id, file, text: null, bytes: 0, kept: `${kept}; replace it with a regular file, then run again` });
      continue;
    }
    const read = readDefinition(path.join(folder, name), left);
    if (read?.over) return { sources: [], problem: overBudget(file, `more bytes than the ${SCAN_BUDGET.bytes}-byte scan leaves`) };
    left -= read?.bytes ?? 0;
    sources.push({ id, file, text: read?.text ?? null, bytes: read?.bytes ?? 0 });
  }
  return { sources, problem: null };
}

const overBudget = (where, what) => `${where}: ${what}; nothing is registered from a scan that cannot read the folder whole`;

// The state of every project agent on OpenCode: { stop, roles, removals, scan }.
//   stop      the one read or ambiguity that stops the whole run, or null: nothing is written while it stands
//   roles     [{ id, file, target, state, reason, warnings, text }], one per source, in file-name order, with `state`
//             one of registered, out-of-sync, unregistered, hand-written, also-in-config, conflict, refused, then one
//             `conflict` per generated definition a config entry claims whose source is gone (`file` is that
//             definition, there being no source to name)
//   removals  [{ id, target, current, why }], the generated definitions a sync retires: `gone`, their source removed,
//             `refused`, their source no longer one this mapping carries over, and `budget`, their source narrowed a
//             grant in a run this projection refuses to write. Each one's old rules must not stay available
//             (`aidrian agents sync --opencode` removes all three; the other three modes only say so)
//   scan      what the next discovery scan starts from: { folders, files, bytes }, the folders this one listed and the
//             definitions and bytes it read, which a run holds each write against as it completes (syncLedger)
// `names` leaves out what only a write needs: no definition is rendered and no generated file is compared, so the
// states a reader gets are `registered` rather than `out-of-sync`, and every role's `text` is null. `aidrian check`
// asks that way, since it reports only the unregistered, the refused, the retired, and the ambiguous.
export function registration(root, { names = false } = {}) {
  const empty = { roles: [], removals: [], scan: { folders: new Map(), files: 0, bytes: 0 } };
  const { sources, problem } = agentSources(root);
  if (problem) return { stop: problem, ...empty };
  const found = discover(root);
  if (found.problem) return { stop: found.problem, ...empty };
  const ambiguous = ambiguousDefinition(found.byId);
  if (ambiguous) return { stop: ambiguous, ...empty };
  const config = configAgents(root);
  if (config.problem) return { stop: config.problem, ...empty };
  const scan = { folders: found.folders, files: found.files, bytes: found.bytes };
  const ids = new Set(sources.map((source) => source.id));
  // A definition this command generated whose source is gone, by whether a config entry claims its ID as well. Without
  // the second half every one of them was retired, so a config entry added for a role whose source had been removed
  // silently deleted the generated file while the entry it conflicts with stood -- the one state where two layers
  // claim the ID and nothing said so. It is the same conflict a source's ID gets (roleOf): the file is kept exactly as
  // it is, nothing is written or retired for it, and `--check` fails on it.
  const orphans = [...found.byId.values()]
    .filter((entry) => owned(entry, `${TARGET_FOLDER}/${entry.stem}.md`) && !ids.has(entry.stem));
  const roles = [
    ...sources.map((source) => roleOf(source, found.byId.get(source.id), config, names)),
    ...orphans.filter((entry) => config.ids.has(entry.stem)).map((entry) => claimedOrphan(entry, config)),
  ];
  const removals = orphans.filter((entry) => !config.ids.has(entry.stem))
    .map((entry) => ({ id: shownValue(entry.stem), target: entry.file, current: entry.text, why: 'gone' }));
  // A source this mapping no longer carries over leaves rules of an earlier sync in place, so its generated file is
  // retired with the same mechanism: the role itself reports the refusal, and the removal reports the file.
  for (const role of roles.filter((each) => each.state === 'refused' && each.retire)) {
    removals.push({ id: role.id, target: role.target, current: role.retire, why: 'refused' });
  }
  const over = inventoryProblem(found, roles, removals);
  // Writing is refused; retiring is not. A stale grant must go whatever else the run cannot do, and removing a file
  // only makes the folders smaller, so the budget refuses each role a write would have touched and retires the
  // definition an earlier sync left behind it. An out-of-sync role is out of sync because its source changed, and a
  // source that narrowed a grant is the whole reason this mechanism exists: leaving its old file in place here would
  // keep the wider rules installed in the one state that also refuses to replace them. An unregistered role has no
  // file of its own to retire. `stop` stays for a read that failed, where nothing at all is known.
  if (over) {
    // A stale **grant** goes whatever else the run cannot do; a stale definition does not. `out-of-sync` covers a
    // changed description, a reordered tool list and a new lost-tool line as much as it covers a narrowed grant, and
    // retiring those buys no safety while costing a project a role it had working. So the file goes only where it
    // asks for something the source no longer yields.
    // The two unknowns pull opposite ways, and they are not in conflict once said together: a **source** that cannot
    // be read says nothing about what to install, so the installed role is left alone (roleOf); an **installed file**
    // whose own permissions cannot be read back says nothing about what it already grants, so it is removed. Each
    // time, the thing that cannot be read is the thing not trusted. A role whose source could not be read is
    // `refused`, never `out-of-sync`, so it never reaches this branch at all.
    for (const role of roles.filter((each) => each.state === 'out-of-sync' && typeof each.current === 'string')) {
      if (!grantsMoreThan(role.current, role.permissions)) continue;
      removals.push({ id: role.id, target: role.target, current: role.current, why: 'budget' });
    }
    return { stop: null, roles: roles.map((role) => (writable(role) ? { ...role, state: 'refused', reason: over, text: null } : role)), removals, scan };
  }
  return { stop: null, roles, removals, scan };
}

// The conflict a generated definition whose source is gone is in when a config entry claims its ID: there is no source
// to name, so the definition itself is this role's `file`, and its `target` is that same file, which nothing writes.
const claimedOrphan = (entry, config) => ({
  id: shownValue(entry.stem),
  file: entry.file,
  target: entry.file,
  state: 'conflict',
  reason: `also defined in ${config.ids.get(entry.stem)}, and ${shownValue(entry.file)} defines it here too, generated for a source that is gone; remove one of the two, then run again`,
  warnings: [],
  text: null,
  bytes: 0,
});

// Whether a sync would write this role's own file.
const writable = (role) => ['unregistered', 'out-of-sync'].includes(role.state);

// Whether a definition already there is one this command generated at `target`, and so its own to rewrite or retire.
const owned = (entry, target) => Boolean(entry?.generated) && entry.file === target;

// One source's state. A definition already there under the same ID is never overwritten, whichever of the folders the
// host reads holds it, and a config entry claiming the ID leaves that role to the project rather than guessing which
// layer wins.
function roleOf(source, existing, config, names) {
  const configured = config.ids;
  const target = `${TARGET_FOLDER}/${source.id}.md`;
  const role = { id: shownValue(source.id), file: source.file, target, warnings: [], reason: '', text: null, bytes: source.bytes ?? 0 };
  const ours = owned(existing, target);
  if (configured.has(source.id)) {
    // Which layer OpenCode gives the role is proven by nothing here, so a config entry alone leaves the ID to the
    // project. Where a Markdown definition stands under the same ID as well, generated here or written by hand, two
    // layers claim the role: that is a conflict, nothing is written, rewritten or retired for it, the file is left
    // exactly as it is, and `--check` fails on it like any other drift.
    if (existing) {
      return { ...role, state: 'conflict', reason: `also defined in ${configured.get(source.id)}, and ${shownValue(existing.file)} defines it here too; remove one of the two, then run again` };
    }
    return { ...role, state: 'also-in-config', reason: `also defined in ${configured.get(source.id)}: review which definition should win` };
  }
  if (existing && !ours) return { ...role, state: 'hand-written', reason: `kept, not regenerated: ${existing.file}` };
  const built = translate(source, names, config.servers);
  if (built.problem) {
    // A source that was read and can no longer be carried over retires the definition an earlier sync wrote from it,
    // since the rules in that file are rules this translation would not write now. A source that could not be read
    // retires nothing: what it grants is unknown, so the installed role is left exactly as it stands, for a run that
    // can read the source to judge. `discover` answers the same failure on a definition it finds with a whole-run
    // `stop`, and the two differ on purpose: a source speaks for its own role alone, while a definition already there
    // claims an ID, so a file whose claim cannot be read leaves every role's state unknown, not just its own.
    const retire = ours && !built.unread ? { retire: existing.text } : {};
    return { ...role, state: 'refused', reason: built.problem, warnings: built.warnings ?? [], ...retire };
  }
  // The actions the role would be asked for, so a caller can say what a session dispatching it must know, such as that
  // OpenCode does not sandbox a shell.
  const actions = built.permissions.filter((rule) => rule.effect === 'ask').map((rule) => rule.action);
  if (names) return { ...role, state: existing ? 'registered' : 'unregistered', warnings: built.warnings, actions };
  // `permissions` is the table the source yields now, which a run that cannot write compares against the table the
  // installed file carries before it retires anything. No output of either command prints it.
  return { ...role, state: stateOf(existing, built.text), text: built.text, warnings: built.warnings, actions, permissions: built.permissions, current: existing?.text };
}

// Whether the generated definition at the target is what this source makes now, read with its line endings normalized:
// the docs tell a project to commit these files, and a checkout that gives them CRLF would otherwise match nothing.
function stateOf(existing, text) {
  if (!existing) return 'unregistered';
  return existing.normal === text ? 'registered' : 'out-of-sync';
}

// The OpenCode definition one source becomes: { text, permissions, warnings }, or { problem } naming why the role
// carries nothing over. Every refusal is this role's alone. With `names` the text is not rendered: the caller asked
// only what state the role is in, and the render is the one part of this no reader of that answer uses.
// `mcpServers` is the MCP servers the project's own OpenCode config declares (configAgents): an MCP tool's rule carries
// whatever that set holds, and a server missing from it is what the role's warnings then name. A caller with no project
// to read, such as the equivalence table, passes none, which warns for every server a source names.
// Exported for the equivalence table that holds this reader against the checkout exporter's YAML one
// (test/opencode-agent-files.test.mjs): a table that rebuilt these steps itself could not catch them drifting.
export function translate({ id, file, text, kept }, names = false, mcpServers = new Set()) {
  // A source this scan did not read: an entry that is not an unlinked regular file (`kept`), or one it could not read
  // at all -- unreadable, or larger than the cap. Both are refused like any other role, and both carry `unread`,
  // because neither says anything whatever about what the source grants. Nothing may be retired on either (roleOf):
  // a definition an earlier sync wrote from a source that was a readable regular file then is working state, and
  // removing it on a read that did not happen would destroy that state on no evidence.
  if (kept) return { problem: `${file}: ${kept}`, unread: true };
  if (text === null) return { problem: `${file}: not a readable regular file of at most ${DEFINITION_CAP} bytes`, unread: true };
  if (!projectSpecialistId(id) || reservedSpecialist(id)) return { problem: 'its file name is no usable OpenCode agent ID, or names a reserved role' };
  const source = text.replaceAll('\r\n', '\n');
  const { fields, ignored, problem } = definitionFields(source, { needed: MAPPED_KEYS });
  if (problem) return { problem };
  const body = frontmatterBody(source);
  const refused = acceptDefinition({ fields, ignored, body, id });
  if (refused) return { problem: refused };
  try {
    const skills = fields.skills ?? [];
    const { mapped, warnings: unresolved } = declaredSkills(skills, id, projectSkillId);
    const { permissions, warnings: restricted, unmapped } = permissionsFor({ tools: fields.tools, disallowedTools: fields.disallowedTools, skills: mapped, mcpServers });
    const { system, warnings: preload } = systemPrompt({ body, skills, mapped: [...mapped], permissions });
    const warnings = [...ignored.map((key) => `ignored: ${shownValue(key)}`), ...unresolved, ...restricted, ...preload];
    if (names) return { text: null, permissions, warnings };
    const description = fields.description.trim();
    const rendered = renderDefinition({ id, description, permissions, prompt: system, lostTools: unmapped, lostSettings: ignored });
    // The render adds its marker, its fields and its preamble to a source that passed the input cap on its own, so a
    // source just under the cap can become a target just over it. The next discovery scan reads no file that large and
    // stops there, which would leave every other role unchecked, so the role is refused here instead and its own file,
    // if an earlier sync wrote one, is retired with it.
    const bytes = checkoutBytes(rendered);
    if (bytes > DEFINITION_CAP) {
      return { problem: `its definition would be ${bytes} bytes, over the ${DEFINITION_CAP} a scan reads; shorten its instructions`, warnings };
    }
    return { text: rendered, permissions, warnings };
  } catch (error) {
    return { problem: error.message };
  }
}

// Every definition the host would load for this project, by the ID it would carry: { byId, folders, problem }. Both
// spellings of the agents folder, their subfolders, and the mode folders are walked, because a definition in any of them
// claims the ID and a source whose ID is already taken is not unregistered (lib/hosts/opencode-agent-files.mjs).
// `folders` carries what the next such scan would face: the entries each folder listed, and the bytes and the count of
// the definitions read.
function discover(root) {
  const byId = new Map();
  const folders = new Map();
  let left = SCAN_BUDGET.bytes;
  let files = 0;
  for (const { folder, recursive } of DISCOVERY_FOLDERS) {
    const linked = blockingSegment(root, folder);
    if (linked.problem) return { problem: linked.problem };
    if (linked.segment) return { problem: `${folder}: ${linked.segment} is not a regular directory; nothing is read through a link where a folder belongs` };
    const base = path.join(root, folder);
    if (!isDirectory(base)) continue;
    let entries;
    try {
      entries = readdirSync(base, { recursive, withFileTypes: true });
    } catch (error) {
      return { problem: `${folder}: cannot be listed (${error.code ?? 'unreadable'})` };
    }
    if (entries.length > SCAN_BUDGET.entries) return { problem: overBudget(folder, `${entries.length} entries, over ${SCAN_BUDGET.entries}`) };
    folders.set(folder, { entries: entries.length });
    // A link is refused here by the same rule as a source, and the refusal stops the whole run rather than one role:
    // a link can claim any ID through its own frontmatter `name`, and learning which would mean reading through it,
    // which this feature does not do, so no refusal could be scoped to an ID at all.
    // A directory whose name ends `.md` is passed over instead, on the host's own behaviour rather than on anything
    // here: its scan is a file glob, so such a directory is loaded as no definition and claims no role. A test of its
    // own holds that (test/agents-cli.test.mjs), since the two write-failure cases that would also break are about
    // the failed write and not about this rule.
    const link = entries.find((each) => each.isSymbolicLink() && each.name.endsWith('.md'));
    if (link) {
      const file = `${folder}/${path.relative(base, path.join(link.parentPath, link.name)).split(path.sep).join('/')}`;
      return { problem: `${file}: a link, where an unlinked regular file is expected, so which role it defines is unknown; replace it with a regular file, then run again` };
    }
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
      if (taken) return { problem: `${taken.file} and ${file} both define the role ${shownValue(claim.id)}; keep one, then run again` };
      // `normal` is what ownership and drift are judged by, `text` what the file holds: a write re-reads the file and
      // compares it byte for byte, so the raw text is the only text that may answer for a concurrent writer.
      const normal = read.text.replaceAll('\r\n', '\n');
      byId.set(claim.id, { file, folder, stem: claim.stem, claimed: claim.claimed, text: read.text, normal, bytes: read.bytes, generated: generatedByUs(normal) });
    }
  }
  return { byId, folders, files, bytes: SCAN_BUDGET.bytes - left, problem: null };
}

// The ID the host gives a definition: its path stem below the folder, unless a string `name` in its frontmatter
// overrides it, which an `id` is read as too. A frontmatter this reader cannot read whole stops the run: which ID the
// file claims is then unknown, and a definition claiming another role's ID makes discovery ambiguous for every role.
// It is read with the same parser as a source (lib/definition-fields.mjs), so every spelling of the key and of its
// value the host reads -- a quoted `"name"`, an explicit `? name`, a folded, aliased or flow-mapped value -- claims its
// role here too rather than falling back to the file name.
function claimedId(text, stem, file) {
  const { fields, problem } = definitionFields(text, { needed: IDENTITY });
  // Every key is read, not only the identity ones: a document the parser refuses is one whose `name` was never
  // established, so a file holding one really does leave its claim unknown. It stops the whole run, like an ambiguous
  // `name`, so the line ends with what clears it: the fix is the frontmatter at the line the refusal names, and no
  // longer "put the value on one line", which was advice about a reader that folded nothing.
  if (problem) return { problem: `${file}: ${problem}, so which role it defines is unknown; fix its frontmatter at that line, then run again` };
  for (const key of IDENTITY) {
    const value = fields[key];
    if (typeof value === 'string' && value !== '') return { id: value, stem, claimed: value };
    if (key === 'name' && value !== undefined) return { problem: `${file}: its \`name\` is no plain string, so which role it defines is unknown` };
  }
  return { id: stem, stem, claimed: null };
}

// Whether any definition claims an ID that is not its own file name, which makes discovery ambiguous for every role:
// the one line that stops the run, or null.
export function ambiguousDefinition(byId) {
  for (const entry of byId.values()) {
    if (entry.claimed !== null && entry.claimed !== entry.stem) {
      return `${entry.file}: its frontmatter claims the role ${quotedValue(entry.claimed)}, not "${entry.stem}", its file name, so discovery is ambiguous for every role; rename or move it, then run again`;
    }
  }
  return null;
}

// A value this output puts in quotes of its own: `shownValue` quotes only what is not a plain name, so a message whose
// own wording supplies the quotes asks for them here.
const quotedValue = (value) => (shownValue(value) === String(value) ? `"${value}"` : shownValue(value));

// What the next discovery scan would face once this run has written and removed what it plans, against the budget that
// scan holds: the one line that stops the run, or null. A render adds its metadata, its permissions and its prompt to
// a source that passed the input cap on its own, so a sync that only checked its input could leave a folder the next
// run refuses to read, and then no later check, update or retirement of any role happens at all.
function inventoryProblem({ folders = new Map(), files = 0, bytes = 0 }, roles, removals) {
  const written = roles.filter((role) => writable(role) && (typeof role.text === 'string' || role.bytes > 0));
  if (!written.length) return null;
  const added = written.filter((role) => role.state === 'unregistered');
  const removed = removals.filter((each) => typeof each.current === 'string');
  const plannedFiles = files + added.length - removed.length;
  const plannedBytes = bytes
    + written.reduce((total, role) => total + plannedSize(role), 0)
    - written.filter((role) => role.state === 'out-of-sync').reduce((total, role) => total + Buffer.byteLength(role.current ?? '', 'utf8'), 0)
    - removed.reduce((total, each) => total + Buffer.byteLength(each.current, 'utf8'), 0);
  const inTarget = (folders.get(TARGET_FOLDER)?.entries ?? 0) + added.length
    - removed.filter((each) => each.target.startsWith(`${TARGET_FOLDER}/`)).length;
  const over = plannedBytes > SCAN_BUDGET.bytes ? `${plannedBytes} bytes, over the ${SCAN_BUDGET.bytes} a scan reads`
    : plannedFiles > SCAN_BUDGET.files ? `${plannedFiles} definitions, over the ${SCAN_BUDGET.files} a scan reads`
    : inTarget > SCAN_BUDGET.entries ? `${inTarget} entries in ${TARGET_FOLDER}, over ${SCAN_BUDGET.entries}`
    : null;
  return over === null ? null
    : `writing them would leave the folders OpenCode reads at ${over}, which the next run could not read whole; nothing is written, so split or shorten the sources first`;
}

// What a role's generated definition would take, in bytes: its own render where the caller asked for one, and its
// source's own size where it did not (`names`). Both are the size a checkout gives the file, which is the only size
// the next scan measures (checkoutBytes); the source's size is the bytes its own read returned, already whatever its
// checkout gave it. The source is a sound floor for the render, which adds its marker, its
// fields and its preamble to the body and never takes anything away.
// The floor an answer by name alone gives is short, and by more than that addition: with no render there is nothing to
// compare a generated file against, so every role already registered reads as `registered` rather than `out-of-sync`
// and is projected as unchanged. A projection by name can therefore be short by the whole growth of every registered
// source, not merely by what each render adds. It is short in one direction only, which is why it stands: it names a
// budget it is sure of and is silent where it cannot be, so `aidrian check` may say nothing of a run the sync refuses,
// and never the reverse.
const plannedSize = (role) => (typeof role.text === 'string' ? checkoutBytes(role.text) : role.bytes);

// What the folders OpenCode reads hold **as this run has left them so far**, against the budget the next scan holds:
// the one ledger a run checks each write against, before it writes it.
//
// `inventoryProblem` above projects the *plan* -- every retirement succeeding and every write happening -- and refuses
// the whole run where that projection passes the budget. A run is not its plan: a retirement can fail, on a file
// another writer changed or a folder that is not writable, and the plan has already counted the space that retirement
// would free. Every write after it then went ahead against a budget the run no longer had, and left the folders larger
// than the next scan reads -- which stops that scan, so no later check, update or retirement of any role happens at
// all. So each write is held against what the run has **completed**: the retirements run first, because they are the
// writes that free room, and each one credits what it actually freed only once it has happened.
//
// `remove` and `wrote` are called after the filesystem call returned, never before it. `roomFor` answers with the one
// line naming what the write would leave behind, or null.
export function syncLedger({ folders = new Map(), files = 0, bytes = 0 } = {}) {
  let count = files;
  let total = bytes;
  let entries = folders.get(TARGET_FOLDER)?.entries ?? 0;
  const inTarget = (target) => String(target).startsWith(`${TARGET_FOLDER}/`);
  // What this write adds to each of the three counts, given what the file it replaces holds now.
  const change = (role) => ({
    files: typeof role.current === 'string' ? 0 : 1,
    bytes: checkoutBytes(role.text ?? '') - (typeof role.current === 'string' ? Buffer.byteLength(role.current, 'utf8') : 0),
    entries: typeof role.current === 'string' || !inTarget(role.target) ? 0 : 1,
  });
  return {
    remove({ target, current }) {
      if (typeof current !== 'string') return;
      count -= 1;
      total -= Buffer.byteLength(current, 'utf8');
      if (inTarget(target)) entries -= 1;
    },
    roomFor(role) {
      const add = change(role);
      if (total + add.bytes > SCAN_BUDGET.bytes) return `${total + add.bytes} bytes, over the ${SCAN_BUDGET.bytes} a scan reads`;
      if (count + add.files > SCAN_BUDGET.files) return `${count + add.files} definitions, over the ${SCAN_BUDGET.files} a scan reads`;
      if (entries + add.entries > SCAN_BUDGET.entries) return `${entries + add.entries} entries in ${TARGET_FOLDER}, over ${SCAN_BUDGET.entries}`;
      return null;
    },
    wrote(role) {
      const add = change(role);
      count += add.files;
      total += add.bytes;
      entries += add.entries;
    },
  };
}

// The IDs the project's OpenCode config files already define, each with the file that defines it, and the MCP servers
// those files declare: { ids, servers, problem }.
// A config file that exists and cannot be read stops the run: it could be the one that claims a role's ID. A read that
// fails for any other reason, such as a `.opencode` that is a regular file, is that same refusal and never an
// exception: `aidrian check` reports this whole inventory as a warning, and a warning never fails the check.
// `servers` is what decides whether an MCP rule a role carries can reach its server here, so a malformed `mcp` block
// declares nothing rather than passing for a declaration: the role then warns, which is the safe direction, and
// `aidrian mcp` is the command that reports the block itself. It maps the namespace OpenCode's tool registry gives a
// server (`mcpNamespace`) to every config key that declares it, rather than keeping the keys as written: a server
// configured as `team.docs` is the `team_docs` a rule names, and comparing raw keys would warn that a configured server
// is not configured. The keys are kept, not folded away, because two of them can give one namespace -- `team.docs` and
// `team docs` are both `team_docs` -- and then which server a rule for that namespace reaches is unknown, which refuses
// the rule (lib/hosts/opencode-agent-files.mjs ambiguousAction) rather than passing for one declaration.
// It sees this project's own four files alone: a server declared in a user or global config, or in the file
// `OPENCODE_CONFIG` names, is invisible here, which the warning's own wording states (MISSING_SERVER).
// Nothing is read through a link where a folder belongs, the rule every other read of this feature keeps: a `.opencode`
// that is a link to a personal configuration folder would otherwise decide, through this reader, whether a project's
// role warns about its server. The registration path reaches this only after discovery has checked those folders; the
// checkout exporter and the comparison call it directly, so the check belongs here, where both get it.
// Exported for the checkout exporter, which reads the same files for the same answer
// (scripts/opencode-specialist-source.mjs): the two readers must not differ on which servers a project declares.
export function configAgents(root) {
  const ids = new Map();
  const servers = new Map();
  for (const file of CONFIG_FILES) {
    const folder = path.posix.dirname(file);
    if (folder !== '.') {
      const linked = blockingSegment(root, folder);
      if (linked.problem) return { problem: linked.problem };
      if (linked.segment) return { problem: `${file}: ${linked.segment} is not a regular directory; nothing is read through a link where a folder belongs` };
    }
    let info;
    try {
      info = stat(path.join(root, file));
    } catch (error) {
      return { problem: `${file}: cannot be read (${error.code ?? 'unreadable'})` };
    }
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
    if (isObject(config.mcp) && (config.mcp.servers === undefined || isObject(config.mcp.servers))) {
      for (const name of Object.keys(opencodeMcpServers(config))) {
        const namespace = mcpNamespace(name);
        const keys = servers.get(namespace) ?? [];
        if (!keys.includes(name)) servers.set(namespace, [...keys, name]);
      }
    }
  }
  return { ids, servers, problem: null };
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
