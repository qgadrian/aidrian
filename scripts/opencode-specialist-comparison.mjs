import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { nativeRoles, permissionAction, projectSpecialistId } from '../plugins/aidrian/opencode/orchestration.mjs';
import { MISSING_SERVER, RuleRefusal, WIDENED_SKILLS, shownLine } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { withoutParserLogging } from '../plugins/aidrian/lib/yaml.mjs';
import { capabilities, declaredServers, sources, specialist, unlinkedText } from './opencode-specialist-source.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Presentation and model choice only. Any other dropped setting, such as hooks, can restrict the role.
const cosmetic = ['model', 'effort', 'color'];
// A native entry's action beside the one the generated policy writes. Only Claude Code's own spellings need one: an MCP
// tool's rule is written under OpenCode's own action name for it, `<server>_<tool>`, which is the very name a native
// entry has to carry too, so `granted` and `permissions` already meet there and no alias maps an `mcp__` name.
const aliases = { bash: 'shell', write: 'edit' };
const fields = ['description', 'mode', 'system', 'permissions', 'hidden', 'disabled'];

function config(project) {
  const text = unlinkedText(join(project, 'opencode.json'), 'config');
  if (text.includes('\uFFFD')) throw new Error();
  const { agents } = JSON.parse(text);
  // JSON.parse checks syntax but drops duplicate keys. Check decoded keys before using the result.
  // **Through the same guard the readers of a definition use** (lib/yaml.mjs withoutParserLogging): an inherited
  // `LOG_TOKENS` or `LOG_STREAM`, either of which counts `0` as on, makes this parser print every token of what it is
  // handed to stdout, and what it is handed here is the **whole** of a project's root `opencode.json` -- an MCP
  // server's environment among it, which can hold a credential. `logLevel` holds the parser's warnings; it says
  // nothing about those switches, and they print whatever it is set to. That text would land in this command's own
  // stdout, which a caller parses as the JSON report, including on a run that then refuses the selected role (R2-7).
  withoutParserLogging(() => parse(text, { schema: 'json', logLevel: 'error' }));
  if (!record(agents)) throw new Error();
  return agents;
}

function rule(value) {
  if (!record(value) || Object.keys(value).length !== 3) return false;
  const { action, effect, resource } = value;
  return typeof action === 'string' && ['allow', 'ask', 'deny'].includes(effect) &&
    typeof resource === 'string' && resource.trim().length > 0;
}

// The first tool a rule opens that the source does not grant. external_directory bounds paths and is left to review.
// The effect decides as much as the action does, for every action and not for skills alone: the generated policy asks
// for everything it grants and allows nothing, so a native `allow` carries more than that policy ever writes, whatever
// the host resolves either effect to. This compares the two definitions and nothing else: how a call resolves is the
// host's (https://opencode.ai/docs/permissions), and neither this gate nor its report claims anything about it. It
// holds whatever the action and however narrow the resource. A declared skill is the one widening that policy permits,
// and it permits it as `ask` too.
function wider(permissions, granted, excluded, mapped) {
  for (const { action, effect, resource } of permissions) {
    const name = aliases[action] ?? action;
    if (effect === 'deny' || name === 'external_directory') continue;
    if (effect === 'ask' && granted.has(name)) continue;
    if (name === 'skill' && effect === 'ask' && !excluded.includes('Skill') && mapped.includes(resource)) continue;
    return name;
  }
}

// Only a whole prompt that names the role's own source file. Its text is then the source digest's.
function ownSource(system, project, file) {
  const match = typeof system === 'string' && /^\{file:([^{}]+)\}$/.exec(system);
  return Boolean(match) && resolve(project, match[1]) === file;
}

function compare(folder, agents, catalog, id, servers) {
  const { definition, warnings, ignored, file, text, meta, skills, mapped } = specialist(folder, id, servers);
  const notCarried = ignored.filter(key => cosmetic.includes(key));
  const notExported = warnings.flatMap(message => /^not mapped: ([\w-]+)/.exec(message)?.[1] ?? []);
  // The skills a declared list widens the source's own tools by: a fact about the mapping, as `not mapped:` is, and so
  // no reason to stop the comparison — but it is carried into the report rather than dropped, since a reader of that
  // report is deciding whether to install rules the source's own tool list did not ask for.
  const widened = warnings.filter(message => message.startsWith(WIDENED_SKILLS)).map(message => message.slice(WIDENED_SKILLS.length));
  // The MCP servers this project does not declare for OpenCode: a fact about what the rules can reach here, as
  // `not mapped:` is a fact about what carried, and so no reason to stop the comparison — but carried into the report,
  // since a reader of it is deciding whether a role's MCP rules reach any tool at all in this project.
  const unconfigured = warnings.filter(message => message.startsWith(MISSING_SERVER))
    .map(message => message.slice(MISSING_SERVER.length).split(';')[0]);
  const problems = warnings.filter(message => message !== 'no skill preload' && !message.startsWith('not mapped: ') &&
    !message.startsWith(WIDENED_SKILLS) && !message.startsWith(MISSING_SERVER) && !notCarried.some(key => message === `ignored: ${key}`));
  if (problems.length) return problems.join('; ');
  // The same inventory the export was judged under: the table depends on it (capabilitiesOf), so reading it twice --
  // or here not at all -- would compute this gate's input under one inventory and the export under another. The
  // memoised **callback** is passed, never its value: `permissionsFor` asks for it only where a surviving MCP grant
  // needs the answer, so a role granting `Read` alone still compares without reading a config file beyond root
  // `opencode.json`, as the exporter does and as this page promises. Resolving it here made an unreadable extra config
  // fail a role that never touched it.
  const { requested, excluded, granted } = capabilities(meta, servers);
  if (text.includes('\uFFFD') || !requested.length || mapped.length !== skills.length ||
      new Set([...requested, ...excluded]).size !== requested.length + excluded.length) return 'invalid source or conflicting declarations';
  if ([...folder.files].filter(name => name.toLowerCase() === `${id}.md`).length !== 1) return 'ambiguous source';
  const entry = agents[id];
  if (!Object.hasOwn(agents, id) || !record(entry) ||
      Object.keys(agents).filter(key => key.toLowerCase() === id).length !== 1) return 'missing or ambiguous native entry';
  // Scan decoded keys and values, including nested rule resources, without loading host config.
  const serialized = JSON.stringify(entry);
  const referenced = ownSource(entry.system, folder.project, file);
  const literal = referenced ? JSON.stringify({ ...entry, system: text }) : serialized;
  if (/\{(?:env|file):/i.test(literal)) return 'dynamic substitutions are unsupported';
  if (Object.keys(entry).some(key => !fields.includes(key))) return 'unsupported native field';
  const { hidden = false, disabled = false, mode, permissions, system } = entry;
  if (hidden !== false || disabled !== false || mode !== 'subagent') return 'expected visible enabled subagent';
  if (entry.description !== definition.description || typeof system !== 'string' ||
      (!referenced && system.replaceAll('\r\n', '\n') !== definition.system)) return 'description or system mismatch';
  if (!Array.isArray(permissions) || !permissions.length || !permissions.every(rule)) return 'invalid permissions';
  // Use the profile's ID and catalog checks and its redacted rendering, not its consent fingerprint.
  const [role] = nativeRoles([{ id, hidden, mode, permissions }], catalog);
  if (!role) return 'ineligible or packaged ID';
  // An action this plugin cannot name is unsupported, except where the source itself grants a tool of that very name:
  // an MCP tool's rule carries under OpenCode's own `<server>_<tool>` action, which no list here names, so a native
  // entry copied from the export would otherwise read as unsupported. Its effect still decides below (wider).
  if (permissions.some(({ action }) => permissionAction(action) === 'other' && !granted.has(action))) {
    return 'unsupported permission action';
  }
  const extra = wider(permissions, granted, excluded, mapped);
  if (extra) return `permission wider than the source: ${extra}`;
  // Which MCP rules the native entry actually kept. `nativeRoles` renders every action it cannot name as `other`, so
  // two MCP tools granted and one rule retained read the same there, and neither `requested` (the source's tools) nor
  // `notExported` (what the export left out) says which. Named here by action alone, with the resource redacted as the
  // rendered rules redact it, since a resource can hold a private path.
  const mcp = permissions.filter(({ action }) => permissionAction(action) === 'other')
    .map(({ effect, action, resource }) => `${effect} ${action}${resource === '*' ? '' : ' (scoped)'}`);
  return { id, source: digest(text), native: digest(serialized), prompt: referenced ? 'source file' : 'exported text',
    notCarried, notExported, widened, unconfigured, mcp, requested, excluded, skills, mapped, permissions: role.permissions };
}

function main(project, ...ids) {
  if (!ids.length || new Set(ids).size !== ids.length || !ids.every(projectSpecialistId)) {
    return 'Specify a trusted project and distinct project agent IDs.';
  }
  let folder, agents, catalog;
  try {
    folder = sources(project);
    agents = config(project);
    catalog = readCatalog();
  } catch {
    return `${ids.join(', ')}: check source directory, catalog and unlinked strict opencode.json (no duplicate keys)`;
  }
  // Read once for the run, like the exporter's own: every role is judged against one inventory, and the four config
  // files are statted and parsed once rather than once per role.
  let read;
  const servers = () => (read ??= declaredServers(folder.project));
  const reports = [];
  for (const id of ids) {
    try {
      const report = compare(folder, agents, catalog, id, servers);
      if (typeof report === 'string') return `${id}: ${report}`;
      reports.push(report);
    } catch (error) {
      // A rule this mapping refuses, and a config file it could not read, say which: both carry their reason as a
      // `RuleRefusal`, built from `shownValue` and escaped to one line here, so an operator with a valid source is not
      // left reading "invalid, reserved or missing source" when a second declared server or an unreadable
      // `opencode.jsonc` is what stopped it. Sync and export already name both. Every other failure stays generalized:
      // its message is not one this boundary can vouch for.
      if (error instanceof RuleRefusal) return `${id}: ${shownLine(error.message)}`;
      // Both readers are the same parser now (lib/definition-fields.mjs carries it), and both judge a document sound
      // by the same four faults -- a warning, a dangling alias, a doubled key at any depth, a key that is no scalar --
      // asked of the whole document rather than of one key, so over a corpus of 3,803 generated documents neither
      // accepts one the other refuses. What is left between them is **mapping policy**, which refuses at the read
      // there and after it here: a key the mapping reads whose value is a nested map or a scalar that is no text is
      // refused by this command too, by the shared mapping or the shared validator rather than by its reader, so the
      // source does not export either way (docs/providers/opencode.md).
      //
      // One shape outside that corpus is **known** to part the two readers, in the other direction: a root key YAML
      // resolves to something other than text -- `5: note`, `true: note` -- is an ignored key to the reader here and a
      // refusal at the read there, so such a source exports from this command while the sync will not keep the role.
      // For the nine spellings of `true`, `false` and `null` the sync **retires** a role it generated before the
      // plugin carried this parser, which read those as ordinary ignored keys; for a number, a timestamp or `~` the
      // earlier reader refused the source too, so there is no role to retire, only this divergence.
      // It never reaches this line, which is why this report cannot say so: a role missing from a sync is
      // not something a comparison of exported definitions sees. That is the mapping-policy question
      // `docs/adr/0001-carry-the-pinned-yaml-parser.md` routes to the slice that owns what the sync does with a read
      // value.
      //
      // This line itself is for the direction above -- this reader refusing a source the sync read -- which no shape
      // anyone has produced reaches, and it says to compare the role by hand rather than leaving a reader of this
      // report to take a missing comparison for a missing role.
      if (error.message === 'Invalid project agent frontmatter') {
        return `${id}: this reader cannot read its frontmatter, and aidrian agents sync may have registered it all the same; compare that role by hand`;
      }
      return `${id}: invalid, reserved or missing source; check name, tools, skills and permissionMode`;
    }
  }
  return { result: 'Structural match only; permission and skill review required', reports };
}

export function compareProject(project, ...ids) {
  const result = main(project, ...ids);
  if (typeof result === 'string') return { status: 1, stdout: '', stderr: `${result}\n` };
  return { status: 0, stdout: `${JSON.stringify(result, null, 2)}\n`, stderr: '' };
}
