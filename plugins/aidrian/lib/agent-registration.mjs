// What a project's own agents are, and what each one's state on OpenCode is: the data `aidrian agents`
// (lib/agents-cli.mjs) and `aidrian check` (lib/agent-check.mjs projectAgentWarnings) both read. The mapping to an
// OpenCode role, the verdict on a source, and every fact about the folders that host reads, live in
// lib/hosts/opencode-agent-files.mjs; this file reads the checkout and holds no wording of either command.
// A read that fails never passes off an empty value as the answer: `stop` carries the read that failed, and the whole
// run then registers nothing, because a folder this scan cannot read whole may hold the definition that decides.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { blockingSegment, stat } from './checkout-writes.mjs';
import { claimedRole, definitionFields } from './definition-fields.mjs';
import { frontmatterBody } from './frontmatter.mjs';
import { isDirectory, isObject } from './fs.mjs';
import { DEFINITION_CAP, PROJECT_AGENTS, SCAN_BUDGET, readDefinition } from './hosts/claude-code-agents.mjs';
import {
  DISCOVERY_FOLDERS, MAPPED_KEYS, TARGET_FOLDER, acceptDefinition, askedPairs, carriedPermissions, declaredSkills,
  definitionBytes, generatedByUs, grantsMoreThan, permissionsFor, renderDefinition, shownValue, systemPrompt,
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

// The state of every project agent on OpenCode: { stop, roles, removals, inventory }.
//   stop      the one read or ambiguity that stops the whole run, or null: nothing is written while it stands
//   roles     [{ id, file, target, state, reason, warnings, text }], one per source, in file-name order, with `state`
//             one of registered, out-of-sync, unregistered, hand-written, also-in-config, conflict, refused
//   removals  [{ id, target, current, why }], the generated definitions a sync retires: `gone`, their source removed,
//             `refused`, their source no longer one this mapping carries over, and `budget`, their source narrowed a
//             grant in a run this projection refuses to write. Each one's old rules must not stay available
//             (`aidrian agents sync --opencode` removes all three; the other three modes only say so)
//   inventory what the next discovery scan starts from, as the counts a write is held against (inventoryState)
// `names` leaves out what only a write needs: every role's `text` is null, and so is the text of the generated file it
// would replace. Everything else, the render that decides whether a role is out of sync and what the folders would hold
// included, is the same answer either way, so a reader by name is never told a budget the writing run does not reach.
// `aidrian check` asks that way, since it reports only the unregistered, the refused, the retired, and the ambiguous.
export function registration(root, { names = false } = {}) {
  const empty = { roles: [], removals: [], inventory: inventoryState({}) };
  const { sources, problem } = agentSources(root);
  if (problem) return { stop: problem, ...empty };
  const found = discover(root);
  if (found.problem) return { stop: found.problem, ...empty };
  const ambiguous = ambiguousDefinition(found.byId);
  if (ambiguous) return { stop: ambiguous, ...empty };
  const config = configAgents(root);
  if (config.problem) return { stop: config.problem, ...empty };
  const ids = new Set(sources.map((source) => source.id));
  const inventory = inventoryState(found);
  const roles = sources.map((source) => roleOf(source, found.byId.get(source.id), config));
  // Every definition the host would load whose ID no source claims: a config entry for one of them is the second claim
  // on that role whatever wrote the file, so the conflict is reported for a hand-written definition as much as for a
  // generated one. Only a generated one at this command's own target is ever retired.
  const sourceless = [...found.byId.values()].filter((entry) => !ids.has(entry.stem));
  roles.push(...sourceless.filter((entry) => config.ids.has(entry.stem)).map((entry) => claimedTwice(entry, config.ids)));
  // A definition no source and no config entry claims is nobody's business but the project's -- unless this reader
  // could not read it. Then the run says so: the read that failed is reported wherever the file is, since a run that
  // printed "No project agents found" over a definition it could not read reports absence where there is a file.
  roles.push(...sourceless
    .filter((entry) => entry.unread && !config.ids.has(entry.stem) && !owned(entry, `${TARGET_FOLDER}/${entry.stem}.md`))
    .map((entry) => ({
      id: shownValue(entry.stem), file: null, target: entry.file, state: 'hand-written', warnings: [], text: null,
      bytes: 0, reason: keptUnread(entry),
    })));
  const removals = sourceless
    .filter((entry) => owned(entry, `${TARGET_FOLDER}/${entry.stem}.md`) && !config.ids.has(entry.stem))
    .map((entry) => ({ id: shownValue(entry.stem), target: entry.file, current: entry.text, bytes: entry.sized, digest: entry.digest, why: 'gone' }));
  // A source this mapping no longer carries over leaves rules of an earlier sync in place, so its generated file is
  // retired with the same mechanism: the role itself reports the refusal, and the removal reports the file.
  for (const role of roles.filter((each) => each.state === 'refused' && each.retire)) {
    removals.push({ id: role.id, target: role.target, current: role.retire, bytes: role.currentBytes, digest: role.currentDigest, why: role.retireWhy });
  }
  // A definition the host may load under a role this reader could not read holds back every role that is **not**
  // installed yet, which is the only way this run could add a second file for a role the host already loads
  // (claimedId: the installed OpenCode recovers some documents a strict parser refuses and takes their `name`).
  // Everything already installed is still checked, rewritten and retired, so a revocation reaches the host regardless.
  const unresolved = [...found.byId.values()].filter((entry) => entry.unresolved);
  if (unresolved.length) {
    const claimant = shownValue(unresolved[0].file);
    for (const [at, role] of roles.entries()) {
      if (role.state !== 'unregistered') continue;
      roles[at] = { ...role, state: 'refused', text: null, reason: `${claimant} is a definition this reader could not parse, and OpenCode may still load it under a \`name\` it recovers, so no definition is written for a role that is not installed yet while it stands -- fix that file's frontmatter, or remove it` };
    }
  }
  const blocked = blockedWrites(found, roles, removals);
  if (blocked.size) return { stop: null, ...budgetAnswer(roles, removals, blocked, names), inventory };
  return { stop: null, roles: names ? roles.map(unrendered) : roles, removals, inventory };
}

// What a run holding a write the folders cannot take answers: { roles, removals }.
// **Only the writes that cannot land are refused.** Returning one verdict for the whole plan threw away every write
// the simulation had already approved, so a rewrite that shrinks the folders -- and revokes a shell while it is at it
// -- lost its role because a different role grew past the cap: its write was refused, and a refused write whose file
// grants what the source no longer yields retires that file. The approved writes stay in the plan, each blocked one is
// reported by name with its own reason, and the simulation that decides which is which is the one the run itself runs.
// Writing is refused; retiring is not. A stale grant must go whatever else the run cannot do, and removing a file
// only makes the folders smaller, so a blocked write retires the definition an earlier sync left behind it. An
// out-of-sync role is out of sync because its source changed, and a source that narrowed a grant is the whole reason
// this mechanism exists: leaving its old file in place would keep the wider rules installed in the one state that also
// refuses to replace them. An unregistered role has no file of its own to retire.
// A stale **grant** goes whatever else the run cannot do; a stale definition does not. `out-of-sync` covers a
// changed description, a reordered tool list and a new lost-tool line as much as it covers a narrowed grant, and
// retiring those buys no safety while costing a project a role it had working. So the file goes only where it
// asks for something the source no longer yields.
// The unknowns, said together: a source whose **bytes** cannot be read says nothing about what to install, so the
// installed role is left alone (roleOf, `unread`); a source this **reader** could not establish leaves the
// installed grant standing on the reader's say-so, so that grant goes (`unestablished`); and an installed file
// whose own permissions cannot be read back says nothing about what it already grants, so it is removed. Each
// time it is what could not be read that decides, and a role whose source could not be read either way is
// `refused`, never `out-of-sync`, so it never reaches this branch at all.
function budgetAnswer(roles, removals, blocked, names) {
  for (const role of roles.filter((each) => blocked.has(each) && each.state === 'out-of-sync' && typeof each.current === 'string')) {
    if (!grantsMoreThan(role.current, role.permissions)) continue;
    removals.push({ id: role.id, target: role.target, current: role.current, bytes: role.currentBytes, digest: role.currentDigest, why: 'budget' });
  }
  const refused = roles.map((role) => (blocked.has(role) ? { ...role, state: 'refused', reason: blocked.get(role), text: null } : role));
  return { roles: names ? refused.map(unrendered) : refused, removals };
}

// A generated definition whose source is gone and whose ID a config file claims: two layers claim the role, and the
// documented answer is the conflict with the file left exactly as it is, not the retirement a source removed on its own
// earns (docs/project-folder.md). Config claims read for the IDs that still had a source retired the file of a role
// whose source a project removed in the same change that moved it into config -- the very move this rule covers.
const claimedTwice = (entry, configured) => ({
  id: shownValue(entry.stem), file: null, target: entry.file, state: 'conflict', warnings: [], text: null, bytes: 0,
  reason: `also defined in ${configured.get(entry.stem)}, and ${shownValue(entry.file)} defines it here too${unreadNote(entry)}; remove one of the two, then run again`,
});

// What a definition kept under its own stem reads as, with the read that failed named: the one wording every surface
// uses for it (docs/project-folder.md).
const keptUnread = (entry) => `kept, not regenerated: ${entry.file}${unreadNote(entry)}`;
// A file whose frontmatter could not be read carries no fields here, and its role is its own file name: the line says
// so, since there is nothing for a project to resolve, only a file it may want to fix.
const unreadNote = (entry) => {
  if (!entry.unread) return '';
  // Which of the two an unreadable file is: one the host ignores as well, or one it may load under a name this reader
  // could not read, which is the case that holds back a role (claimedId).
  const claims = entry.unresolved
    ? 'and OpenCode may still load it under a `name` this reader could not read, so the role it claims may not be its file name'
    : 'so it carries no fields here and its role is its file name';
  return `; its frontmatter could not be read (${entry.unread}), ${claims}`;
};

// A role as a reader that asked by name receives it: the render is what the projection and the drift needed, and no
// line of either command prints it, so neither it nor the text of the file it would replace is handed on.
const unrendered = (role) => ({ ...role, text: null, current: role.current === undefined ? undefined : null });

// Whether a sync would write this role's own file.
const writable = (role) => ['unregistered', 'out-of-sync'].includes(role.state);

// Whether a definition already there is one this command generated at `target`, and so its own to rewrite or retire.
const owned = (entry, target) => Boolean(entry?.generated) && entry.file === target;

// One source's state. A definition already there under the same ID is never overwritten, whichever of the folders the
// host reads holds it, and a config entry claiming the ID leaves that role to the project rather than guessing which
// layer wins.
function roleOf(source, existing, config) {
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
      return { ...role, state: 'conflict', reason: `also defined in ${configured.get(source.id)}, and ${shownValue(existing.file)} defines it here too${unreadNote(existing)}; remove one of the two, then run again` };
    }
    return { ...role, state: 'also-in-config', reason: `also defined in ${configured.get(source.id)}: review which definition should win` };
  }
  if (existing && !ours) {
    // A definition already there that this reader could not read is kept like any other: its ID is its own stem, since
    // identity is the file name (claimedId), and the reason says the reading failed so a person can fix the file.
    return { ...role, state: 'hand-written', reason: keptUnread(existing) };
  }
  const built = translate(source, config.servers);
  if (built.problem) {
    const why = ours ? retirement(built, existing) : null;
    const retire = why ? { retire: existing.text, retireWhy: why, currentBytes: existing.sized, currentDigest: existing.digest } : {};
    return { ...role, state: 'refused', reason: built.problem, warnings: built.warnings ?? [], ...retire };
  }
  // The actions the role would be asked for, so a caller can say what a session dispatching it must know, such as that
  // OpenCode does not sandbox a shell.
  const actions = built.permissions.filter((rule) => rule.effect === 'ask').map((rule) => rule.action);
  // `permissions` is the table the source yields now, which a run that cannot write compares against the table the
  // installed file carries before it retires anything. No output of either command prints it.
  return { ...role, state: stateOf(existing, built.text), text: built.text, warnings: built.warnings, actions,
    permissions: built.permissions, current: existing?.text, currentBytes: existing?.sized, currentDigest: existing?.digest };
}

// Which refusal retires the definition an earlier sync generated, and which leaves it where it stands: `'refused'`,
// `'unestablished'`, or null. **What cannot be read decides it, and the two unreadables are not the same thing.**
//   understood     the source was read and genuinely does not carry over: no name, a name that is not the file's own,
//                  no description, no instructions, a mapped key with nothing after it, an unsupported
//                  `permissionMode`, a scoped tool rule, a render past the cap. The installed file holds rules this
//                  mapping would not write now, so it goes.
//   unread         the **bytes** are unavailable: unreadable, a link, not a regular file, larger than the cap. The
//                  source is what cannot be read, nothing says its content changed, and the installed file was
//                  generated from a source that was readable when it was written. It stands. Retiring here would hand
//                  anyone with write access to the checkout a one-symlink denial of every role in the project.
//   unestablished  the bytes **were** read and the source's content is in hand; what could not read it is **this
//                  reader**. So the installed grant stands on an untrusted reader's say-so, and it is the installed
//                  grant that goes. A source that narrows a shell to a read-only role, rewritten in frontmatter this
//                  reader cannot establish, must not keep the shell: the reader's own limit is no reason to leave a
//                  revoked grant installed. Its partial fields are no help either -- in one measured case the reader
//                  refuses four lines above `tools` and holds nothing about tools at all, and in another it holds
//                  `tools` and holds it wrong, `''` where YAML reads `[Read]` -- so there is nothing to compare.
// `discover` answers the same failure on a definition it finds by keying it on its file name and reporting the read
// that failed, because a definition's role is its file name and nothing about its identity is read from its fields.
function retirement(built, existing) {
  if (!built.unread && !built.unestablished) return 'refused';
  if (built.unread) return null;
  // The one thing worth asking before taking the file: an installed table that demonstrably grants nothing past the
  // deny-all has no grant to revoke, so it is kept. A table this reader cannot read back is unknown, which is not
  // nothing, and it goes with the rest.
  const asked = askedPairs(carriedPermissions(existing.text));
  return asked === null || asked.size > 0 ? 'unestablished' : null;
}

// Whether the generated definition at the target is what this source makes now, read with its line endings normalized:
// the docs tell a project to commit these files, and a checkout that gives them CRLF would otherwise match nothing.
function stateOf(existing, text) {
  if (!existing) return 'unregistered';
  return existing.normal === text ? 'registered' : 'out-of-sync';
}

// The OpenCode definition one source becomes: { text, permissions, warnings }, or { problem } naming why the role
// carries nothing over. Every refusal is this role's alone. The render runs for every caller, by name or not: it is
// what says whether a generated file is still what its source makes, and what the folder budget is projected from, and
// a projection without it is no lower bound on either (a source whose ignored block scalar is dropped renders smaller
// than it is, and a registered source that grew reads as unchanged).
// `mcpServers` is the MCP servers the project's own OpenCode config declares (configAgents): an MCP tool's rule carries
// whatever that set holds, and a server missing from it is what the role's warnings then name. A caller with no project
// to read, such as the equivalence table, passes none, which warns for every server a source names.
// Exported for the equivalence table that holds this reader against the checkout exporter's YAML one
// (test/opencode-agent-files.test.mjs): a table that rebuilt these steps itself could not catch them drifting.
export function translate({ id, file, text, kept }, mcpServers = new Set()) {
  // A source this scan did not read: an entry that is not an unlinked regular file (`kept`), or one it could not read
  // at all -- unreadable, or larger than the cap. Both are refused like any other role, and both carry `unread`,
  // because neither says anything whatever about what the source grants. Nothing may be retired on either (roleOf):
  // a definition an earlier sync wrote from a source that was a readable regular file then is working state, and
  // removing it on a read that did not happen would destroy that state on no evidence.
  if (kept) return { problem: `${file}: ${kept}`, unread: true };
  if (text === null) return { problem: `${file}: not a readable regular file of at most ${DEFINITION_CAP} bytes`, unread: true };
  if (!projectSpecialistId(id) || reservedSpecialist(id)) return { problem: 'its file name is no usable OpenCode agent ID, or names a reserved role' };
  const source = text.replaceAll('\r\n', '\n');
  // `spans`: this reader is the one that reads the source's keys, and a mapped key below a value that does not end on
  // its own line is a line YAML reads as part of that value, not as the field this mapping would grant from.
  const { fields, ignored, problem } = definitionFields(source, { needed: MAPPED_KEYS });
  // A frontmatter this reader cannot establish is this reader failing, not the source: the bytes are in hand. The role
  // is refused and its installed definition goes with it, since that grant would otherwise stand on an untrusted
  // reader's say-so (roleOf, `retirement`). Every refusal below this line is a verdict on a source that was read.
  if (problem) return { problem, unestablished: true };
  const body = frontmatterBody(source);
  const refused = acceptDefinition({ fields, ignored, body, id });
  if (refused) return { problem: refused };
  try {
    const skills = fields.skills ?? [];
    const { mapped, warnings: unresolved } = declaredSkills(skills, id, projectSkillId);
    const { permissions, warnings: restricted, unmapped } = permissionsFor({ tools: fields.tools, disallowedTools: fields.disallowedTools, skills: mapped, mcpServers });
    const { system, warnings: preload } = systemPrompt({ body, skills, mapped: [...mapped], permissions });
    const warnings = [...ignored.map((key) => `ignored: ${shownValue(key)}`), ...unresolved, ...restricted, ...preload];
    const description = fields.description.trim();
    const rendered = renderDefinition({ id, description, permissions, prompt: system, lostTools: unmapped, lostSettings: ignored });
    // The render adds its marker, its fields and its preamble to a source that passed the input cap on its own, so a
    // source just under the cap can become a target just over it. The next discovery scan reads no file that large and
    // stops there, which would leave every other role unchecked, so the role is refused here instead and its own file,
    // if an earlier sync wrote one, is retired with it. It is measured at the size a CRLF checkout gives it
    // (definitionBytes): the scan that reads it back reads the file as the checkout holds it, not as the write left it.
    const bytes = definitionBytes(rendered);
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
      const read = readDefinition(full, left, { digest: true });
      if (read?.over) return { problem: overBudget(file, `more bytes than the ${SCAN_BUDGET.bytes}-byte scan leaves`) };
      if (!read) return { problem: `${file}: cannot be read, so which role it defines is unknown` };
      left -= read.bytes;
      const claim = claimedId(read.text, file.replace(/\.md$/u, '').slice(folder.length + 1));
      if (claim.problem) return { problem: claim.problem };
      const taken = byId.get(claim.id);
      if (taken) return { problem: `${taken.file} and ${file} both define the role ${shownValue(claim.id)}; keep one, then run again` };
      // `normal` is what ownership and drift are judged by, `text` what the file holds: a write re-reads the file and
      // compares it byte for byte, so the raw text is the only text that may answer for a concurrent writer.
      const normal = read.text.replaceAll('\r\n', '\n');
      const generated = generatedByUs(normal);
      byId.set(claim.id, { file, folder, stem: claim.stem, claimed: claim.claimed, unread: claim.unread ?? null, unresolved: claim.unresolved ?? false, text: read.text, normal,
        bytes: read.bytes, digest: read.digest, generated, sized: sizedAt(read, normal, generated) });
    }
  }
  // The projection's baseline is what the next scan would read, every definition at the one size the budget holds it
  // to (`sized`), not what this scan happened to read off this checkout.
  const bytes = [...byId.values()].reduce((total, entry) => total + entry.sized, 0);
  return { byId, folders, files, bytes, problem: null };
}

// The one number every budget question uses for a definition already in those folders: what it takes in the largest
// checkout it can be read in. A definition this command generated is held to the CRLF size of its own text, whichever
// line endings this checkout gave it, so a file it keeps carries the same allowance as one it writes and a run of LF
// syncs cannot leave the folders over the cap a CRLF checkout then reads them at. Everything else is the size the scan
// measured, never a re-encoding of it: decoding a byte no encoding claims yields a replacement character three bytes
// wide, and a projection that credited that on removal would free bytes the file never took.
const sizedAt = (read, normal, generated) => (generated ? Math.max(read.bytes, definitionBytes(normal)) : read.bytes);

// **A definition's role is its file name, until its frontmatter says otherwise.** Discovery keys every definition by
// its path stem, and everything else the sync needs of a file asks no YAML: ownership is the marker on its first line,
// drift is a byte comparison against the render, its size is measured, and a permission table this reader cannot read
// back counts as wider (carriedPermissions).
//
// What the host does with such a file was read on 2026-12-28 from the **installed** OpenCode 2.6.7, by listing
// `opencode debug agents` in a disposable project holding one `theirs.md` per shape:
//
//   - a string `name` is the role's ID, so `theirs.md` holding `name: reviewer` loads as `reviewer`; `name: 42`, a
//     document with no mapping and a file with no frontmatter all load under the stem;
//   - `id` is **not** an identity field: `id: reviewer` in `theirs.md` loads as `theirs`, so reading it as one stopped
//     a whole project for a collision the host does not have (claimedRole);
//   - a value problem on another key costs the name nothing: `name: reviewer` beside `id: 42` loads as `reviewer`,
//     which is why identity is read on its own and not from the mapped-field pass;
//   - **the host recovers some documents a strict parser refuses**, and then takes the name from them: it reads
//     Markdown frontmatter with `gray-matter` and retries a failed parse with recoverable values rewritten as block
//     scalars, so `description: Review: carefully` and a tab in the indentation each load as `reviewer`;
//   - a file whose fence never closes loads nothing at all, and an unterminated quote, an unclosed flow collection,
//     an invalid escape and a second document in the block are each dropped entirely.
//
// So a document this reader cannot parse is **not** a document that claims nothing, which is what was claimed here
// before this was measured. Where such a document stands in those folders, the role the host gives it is unknown to
// this command, so no **new** definition is written while it stands: that is the only way one run could add a second
// file for a role the host already loads. What is installed keeps being maintained -- a rewrite replaces one file and
// adds no claimant, a retirement takes one away -- so a revocation still lands. The hold is narrow where the predicate
// that used to stand here was not: it fires on a parse failure inside a framed block alone, never on a valid key that
// merely looks like a name, never on a `name:` written in a prompt, and never on a fence the host ignores as well.
// The residual is a file whose **bytes** this run never read, over the cap or unreadable: the host reads such a file
// whole and takes a `name` from it -- proved with a definition of 80 KB, which loads as its `name` -- and nothing here
// can know what it says. It is stated in docs/project-folder.md.
function claimedId(text, stem) {
  const { claimed, framed, problem } = claimedRole(text);
  // The read that failed is carried, never a refusal: the file keeps its stem, and `unresolved` says the host may give
  // it another role this reader could not read.
  if (problem) return { id: stem, stem, claimed: null, unread: problem, unresolved: framed };
  // `claimed` is read for one purpose only, the cross-check below (ambiguousDefinition), and never as the role's ID.
  return { id: stem, stem, claimed };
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
// Whether this plan has a write the run would refuse, in the one phrase such a refusal carries, or null.
//
// **It asks exactly what the run asks, in the order the run asks it.** The run applies the removals, then writes the
// updates smallest change first, and holds each write to the limits it would leave **worse than it found them**
// (worseCapacity): a folder already past a limit comes back under it through these writes, so one that brings it
// closer is never refused, whatever excess is left. Holding the plan to its net change instead let the two disagree:
// a plan whose net was a reduction passed here while a growing write inside it was still refused at its turn, so a
// dry run promised a rewrite the run then would not make -- and where that rewrite revoked a permission, the role was
// deleted instead, because a write the run cannot make still retires a file that grants what its source no longer
// yields. The simulation below is the same ledger, the same order and the same question, so what a dry run says is
// what the run does.
function blockedWrites(found, roles, removals) {
  const blocked = new Map();
  const written = roles.filter((role) => writable(role) && typeof role.text === 'string');
  if (!written.length) return blocked;
  const folders = ledger(inventoryState(found));
  for (const removal of removals.filter((each) => typeof each.current === 'string')) folders.apply(removalChange(removal));
  for (const role of [...written].sort((a, b) => writeChange(a).bytes - writeChange(b).bytes)) {
    const change = writeChange(role);
    const over = folders.worse(change);
    if (over) {
      blocked.set(role, `writing it would leave the folders OpenCode reads at ${over}, which the next run could not read whole; it is not written, so split or shorten that source first`);
      continue;
    }
    folders.apply(change);
  }
  return blocked;
}

// The folders' measured state a run starts from, as the counts every capacity question is asked of: what discovery
// read, and the entries the folder a sync writes into already holds.
export const inventoryState = ({ folders = new Map(), files = 0, bytes = 0 } = {}) => ({
  files, bytes, entries: folders.get(TARGET_FOLDER)?.entries ?? 0,
});

// What one write does to those counts, and what one retirement does. Every generated file, written now or kept from
// before, counts at the size a CRLF checkout gives it (definitionBytes), the largest the scan that reads it back can
// find; the file a write replaces and the file a retirement removes each give back the very number discovery charged
// them (`sized`), so no operation credits a byte the folder never held.
export const writeChange = (role) => ({
  files: role.state === 'unregistered' ? 1 : 0,
  bytes: definitionBytes(role.text) - (role.currentBytes ?? 0),
  entries: role.state === 'unregistered' && inTarget(role.target) ? 1 : 0,
});

export const removalChange = (removal) => ({
  files: -1,
  bytes: -(removal.bytes ?? 0),
  entries: inTarget(removal.target) ? -1 : 0,
});

const inTarget = (target) => String(target).startsWith(`${TARGET_FOLDER}/`);
const sum = (state, change) => ({
  files: state.files + change.files, bytes: state.bytes + change.bytes, entries: state.entries + change.entries,
});

// How a folder state is past what one scan reads, in the phrase every refusal carries, or null. The whole plan is held
// to this: a run whose writes would leave the folders unreadable writes nothing.
export function overCapacity(state, change = { files: 0, bytes: 0, entries: 0 }) {
  const planned = sum(state, change);
  if (planned.bytes > SCAN_BUDGET.bytes) return `${planned.bytes} bytes, over the ${SCAN_BUDGET.bytes} a scan reads`;
  if (planned.files > SCAN_BUDGET.files) return `${planned.files} definitions, over the ${SCAN_BUDGET.files} a scan reads`;
  if (planned.entries > SCAN_BUDGET.entries) return `${planned.entries} entries in ${TARGET_FOLDER}, over ${SCAN_BUDGET.entries}`;
  return null;
}

// How one write would leave a limit worse than it found it, or null. A run that writes file by file asks this of what
// it has **completed**, since a removal or a shrink it counted on can fail: crediting the whole plan let a later
// addition pass the very limit the plan was projected against.
// It asks about the limits this write makes worse, not about the limits it finds broken. The folders can already be
// past a limit before this run touches anything -- a checkout written under an earlier sizing policy is -- and the
// only way back under it is the writes that shrink them. Refusing every write while a limit stands broken wedged
// exactly that project: each rewrite that frees bytes was refused for the budget the other rewrites would clear, every
// rerun refused the same way, and the stale-grant rule then retired a role whose rewrite would have fitted.
export function worseCapacity(state, change) {
  const after = sum(state, change);
  const worse = (key) => after[key] > LIMITS[key] && after[key] > state[key];
  if (worse('bytes')) return `${after.bytes} bytes, over the ${LIMITS.bytes} a scan reads`;
  if (worse('files')) return `${after.files} definitions, over the ${LIMITS.files} a scan reads`;
  if (worse('entries')) return `${after.entries} entries in ${TARGET_FOLDER}, over ${LIMITS.entries}`;
  return null;
}

const LIMITS = Object.freeze({ bytes: SCAN_BUDGET.bytes, files: SCAN_BUDGET.files, entries: SCAN_BUDGET.entries });

// What this run has already done to the folders, which the next write is held against (worseCapacity): `apply` records
// an operation that completed, never one that was planned.
export function ledger(state) {
  const counts = { ...state };
  return {
    worse: (change) => worseCapacity(counts, change),
    apply: (change) => Object.assign(counts, sum(counts, change)),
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
