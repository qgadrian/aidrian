// What a Claude Code agent's definition says: the values config.json overrides (agentOverrides), and the effort a subagent
// runs at, as its start can tell it, for the `Agent-Effort:` hint the SubagentStart hook
// gives it (scripts/hook-session-start.mjs effortLine). The hint only saves a commit's first try: the attribution rule
// (lib/rules/attribution.mjs) reads the effort from the subagent's own transcript at commit time, and stays the authority.

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

// What identifies a definition's bytes, for a reader that has to recognise the very same file later.
export const fileDigest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// This plugin's generated Claude Code agents (scripts/build.mjs), and the project folder the host reads agents from.
const PLUGIN_AGENTS = path.resolve(import.meta.dirname, '../../agents');
export const PROJECT_AGENTS = '.claude/agents';
const PREFIX = 'aidrian:';
const NAME = /^[\w-]{1,64}$/u;
// The largest definition read: a longer file is skipped, as is anything but a regular file.
export const DEFINITION_CAP = 64 * 1024;
const NO_BLOCK = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
// The most a project scan reads: folder entries listed, Markdown files read, and their bytes in all. A scan that would
// pass one gives no hint.
export const SCAN_BUDGET = Object.freeze({ entries: 200, files: 64, bytes: 1024 * 1024 });
// CLAUDE_CODE_EFFORT_LEVEL values that leave the effort to the launcher: no hint names one then.
const AUTOMATIC = new Set(['auto', 'unset']);

// A YAML scalar as written after `key:`: a quoted one up to its closing quote, a plain one up to a ` #` comment.
function scalar(raw) {
  const quote = raw[0];
  if (quote === '"') {
    const found = /^"((?:[^"\\]|\\.)*)"/u.exec(raw);
    if (!found) return null;
    try {
      return JSON.parse(`"${found[1]}"`);
    } catch {
      return null;
    }
  }
  if (quote === '\'') {
    const found = /^'((?:[^']|'')*)'/u.exec(raw);
    return found ? found[1].replaceAll('\'\'', '\'') : null;
  }
  return raw.replace(/(?:^|[ \t])#.*$/u, '').trim();
}

// The `key:` value of the frontmatter of `text` (scalar), or null.
function frontmatterValue(text, key) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1];
  const found = block === undefined ? null : new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'mu').exec(block);
  return found ? scalar(found[1]) : null;
}

// `file` read when it is a regular file, or a link to one, opened so a FIFO or a device never blocks: { text, bytes },
// `bytes` the count readSync returned, at most the lower of DEFINITION_CAP and `allowance`. { over: true }, with nothing
// read, for a regular file it opened of at most DEFINITION_CAP bytes past `allowance`; null for any other file, and for
// one it cannot open.
export function readDefinition(file, allowance = DEFINITION_CAP, { digest = false } = {}) {
  let fd;
  const most = Math.min(DEFINITION_CAP, allowance);
  try {
    const entry = lstatSync(file);
    const target = entry.isSymbolicLink() ? statSync(file) : entry;
    if (!target.isFile() || target.size > DEFINITION_CAP) return null;
    // The allowance is judged on the opened file alone: one the hook cannot open is skipped, and spends nothing.
    fd = openSync(file, NO_BLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size > DEFINITION_CAP) return null;
    if (opened.size > most) return { over: true };
    const buffer = Buffer.alloc(opened.size);
    const bytes = readSync(fd, buffer, 0, opened.size, 0);
    const read = buffer.subarray(0, bytes);
    // `digest` is asked for only where the bytes themselves have to be identified again later, such as before a file is
    // removed: decoded text cannot tell two byte sequences apart that decode to the same replacement character. Every
    // other reader pays nothing for it, including the hooks that scan a project's definitions on every dispatch.
    return { text: read.toString('utf8'), bytes, ...(digest ? { digest: fileDigest(read) } : {}) };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The first of `folders` that is a folder, or null: a linked worktree with no agents folder reads the main checkout's.
function agentsFolder(folders) {
  for (const folder of folders) {
    try {
      if (statSync(folder).isDirectory()) return folder;
    } catch {
      // Not there: the next one.
    }
  }
  return null;
}

// The text of the definition of the agent `type` names: this plugin's own for `aidrian:<name>`, else the `*.md` of the
// first of `folders` there is whose frontmatter `name` is `type`, as Claude Code names a custom subagent; null for
// another plugin's agent, a built-in one, or one no file defines.
function definitionOf(type, folders) {
  if (type.startsWith(PREFIX)) {
    const name = type.slice(PREFIX.length);
    return NAME.test(name) ? readDefinition(path.join(PLUGIN_AGENTS, `${name}.md`))?.text ?? null : null;
  }
  const folder = NAME.test(type) ? agentsFolder(folders) : null;
  const files = folder === null ? null : listed(folder);
  if (files === null) return null;
  // Past SCAN_BUDGET.files files, or a file larger than what is left of SCAN_BUDGET.bytes, the scan stops with no
  // definition: each read is held to that allowance, and counts the bytes it read.
  let left = SCAN_BUDGET.bytes;
  for (const file of files.slice(0, SCAN_BUDGET.files)) {
    const read = readDefinition(path.join(folder, file), left);
    if (read?.over) return null;
    if (!read) continue;
    left -= read.bytes;
    if (frontmatterValue(read.text, 'name') === type) return read.text;
  }
  return null;
}

// The `*.md` names of `folder`, sorted, or null when it cannot be listed or holds more than SCAN_BUDGET.entries entries:
// the scan then names no definition, whichever of them would match.
function listed(folder) {
  let dir;
  const names = [];
  try {
    dir = opendirSync(folder);
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (names.length === SCAN_BUDGET.entries) return null;
      names.push(entry.name);
    }
  } catch {
    return null;
  } finally {
    dir?.closeSync();
  }
  return names.filter((name) => name.endsWith('.md')).sort();
}

// The model and effort the project's config.json `models` gives this plugin's agent `name`, each only when it differs from
// the one in the agent's own file: the rest already applies, so a call needs none of it. A file it cannot read differs.
// No model while CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1, under which a call passes none. The Agent hook and the start line
// both read it, so the hook adds nothing to a main session's call that the line left out.
export function agentOverrides(models, name, env = {}) {
  const chosen = Object.hasOwn(models.claude.agents, name) ? Object.entries(models.claude.agents[name]) : [];
  const text = chosen.length ? definitionOf(`${PREFIX}${name}`, []) ?? '' : '';
  const forced = env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE === '1';
  return Object.fromEntries(chosen.filter(([field, value]) => !(forced && field === 'model') && frontmatterValue(text, field) !== value));
}

// The effort the subagent of the SubagentStart payload `input` runs at, one of `efforts`, or null, the first of:
//   1. the level the payload carries (`effort.level`);
//   2. `override`, the level the host's environment sets for every agent (CLAUDE_CODE_EFFORT_LEVEL); `auto` or `unset`
//      there leaves the effort to the launcher, and then no hint names one;
//   3. the effort the project's config.json `models` gives this plugin's agent, as the Agent tool's PreToolUse hook adds
//      it to the dispatch (agentOverrides);
//   4. its definition's `effort:` frontmatter, from this plugin's agents or the first of `folders` there is.
// A dispatch that sets its own effort may still differ, which the commit check names.
export function subagentEffort({ input, folders = [], efforts, models, override = null }) {
  const given = input?.effort?.level;
  if (efforts.includes(given)) return given;
  if (AUTOMATIC.has(override)) return null;
  if (efforts.includes(override)) return override;
  const type = typeof input?.agent_type === 'string' ? input.agent_type : '';
  const configured = type.startsWith(PREFIX) && models ? agentOverrides(models, type.slice(PREFIX.length)).effort : undefined;
  if (efforts.includes(configured)) return configured;
  const text = type ? definitionOf(type, folders) : null;
  const declared = text === null ? null : frontmatterValue(text, 'effort');
  return efforts.includes(declared) ? declared : null;
}
