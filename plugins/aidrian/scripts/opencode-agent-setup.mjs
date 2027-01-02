import { createHash, randomUUID } from 'node:crypto';
import { closeSync, linkSync, lstatSync, readFileSync, readdirSync, mkdirSync, openSync, renameSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentSnippet, setupRoot } from '../opencode/agent-export.mjs';
import { readCatalog } from '../opencode/agents.mjs';
import { coordinator } from '../opencode/orchestration.mjs';
import { DEFAULTS } from '../lib/config-defaults.mjs';
import { quorumRoles } from '../lib/quorum.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
// Every stat here is asked for `{ bigint: true }`, because an inode is a 64-bit identifier and a `Number` holds 53 bits
// of one exactly: on a filesystem that hands out large inode numbers two different files of one device round to the same
// `Number`, and stagedLink answers a removal with. The link count comes back a `BigInt` with it, so the counts it is
// held against are written as `BigInt` too.
const stat = path => lstatSync(path, { bigint: true, throwIfNoEntry: false });

function directory(path) {
  const entry = stat(path);
  if (entry && !entry.isDirectory()) throw new Error(`Expected a real directory: ${path}`);
  return Boolean(entry);
}

function render(id, { description, mode, permissions, system }) {
  if (permissions.some(rule => rule.effect !== 'deny')) throw new Error(`Review permissions for ${id}.`);
  const body = `description: ${JSON.stringify(description)}
mode: ${mode}
permissions: ${JSON.stringify(permissions)}
---

${system}
`;
  return `---\n# aidrian-managed ${id} ${digest(body)}\n${body}`;
}

const staging = /^\.agent-stage-([1-9]\d{0,8})-[a-f0-9-]{36}\.tmp$/u;

// An interrupted install can leave the staging name linked to the published file.
function stagedLink(folder, entry) {
  if (entry.nlink !== 2n) return false;
  return readdirSync(folder).find(name => {
    if (!staging.test(name)) return false;
    const other = stat(join(folder, name));
    return other?.dev === entry.dev && other.ino === entry.ino;
  });
}

function snapshot(path, id) {
  const entry = stat(path);
  if (!entry) return null;
  if (!entry.isFile() || (entry.nlink !== 1n && !stagedLink(dirname(path), entry))) return false;
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  const body = text.slice(text.indexOf('\n', 4) + 1);
  const expected = `---\n# aidrian-managed ${id} ${digest(body)}\n${body}`;
  if (!bytes.equals(Buffer.from(expected))) return false;
  return text;
}

// An explicit Markdown name can override the filename. Only generated files
// have a known ID. A foreign file makes discovery ambiguous for every role, so it
// stops the whole run and names itself. An edited generated file still carries its
// own ID in its name, so it only preserves that one role.
function reserved(root, folder, installed) {
  for (const name of ['opencode.jsonc', 'agent']) {
    if (stat(join(root, name))) throw new Error(`Review ${name} manually before setup.`);
  }
  if (directory(folder)) {
    const foreign = [];
    for (const name of readdirSync(folder)) {
      if (staging.test(name) && stat(join(folder, name))?.isFile()) continue;
      if (!/^aidrian-[a-z0-9-]+\.md$/u.test(name)) {
        foreign.push(join(folder, name));
        continue;
      }
      const id = name.slice(0, -3);
      installed?.set(id, snapshot(join(folder, name), id));
    }
    if (foreign.length) {
      throw new Error('Unmanaged global agent files stop every role deliberately, because a Markdown name ' +
        `can override another role's ID. Review, move or delete them, or use manual export: ${foreign.sort().join(', ')}`);
    }
  }
  const path = join(root, 'opencode.json');
  if (!stat(path)) return new Set();
  if (!stat(path).isFile()) throw new Error('Expected a regular opencode.json.');
  const text = readFileSync(path, 'utf8');
  try {
    const config = JSON.parse(text);
    if (!config || typeof config !== 'object' || Array.isArray(config) || /\{(?:env|file):/u.test(text)) {
      throw new Error();
    }
    // Include duplicate keys, legacy entries and escaped names conservatively.
    return new Set(Array.from(text.matchAll(/"(?:[^"\\]|\\.)*"\s*:/gu), match =>
      JSON.parse(match[0].slice(0, -1))));
  } catch {
    throw new Error('Cannot verify global opencode.json; use manual export.');
  }
}

// Reclaim only a complete managed definition for a selected role after its writer exited.
// Incomplete bytes cannot prove ownership and stay outside Markdown discovery.
function recover(folder, ids) {
  if (!directory(folder)) return;
  for (const name of readdirSync(folder)) {
    const match = staging.exec(name);
    if (!match) continue;
    try {
      process.kill(Number(match[1]), 0);
      continue;
    } catch (error) {
      if (error.code !== 'ESRCH') continue;
    }
    const path = join(folder, name);
    const entry = stat(path);
    if (!entry?.isFile()) continue;
    for (const id of ids) {
      const role = join(folder, `${id}.md`);
      if (entry.nlink === 1n && snapshot(path, id)) unlinkSync(path);
      else if (entry.nlink === 2n && snapshot(role, id) && stagedLink(folder, stat(role)) === name) unlinkSync(path);
      else continue;
      break;
    }
  }
}

function change(folder, { path, id, before, after }, managed) {
  if (!directory(folder)) mkdirSync(folder, { mode: 0o700 });
  if (snapshot(path, id) !== before) throw new Error(`Agent changed during setup: ${id}`);
  if (!after) return unlinkSync(path);
  // Keep incomplete writes outside discovery. Install must never replace a new arrival.
  const temp = join(folder, `.agent-stage-${process.pid}-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, after);
    } finally {
      closeSync(fd);
    }
    if (!before) return linkSync(temp, path);
    if ((managed && reserved(dirname(folder), folder).has(id)) || snapshot(path, id) !== before) {
      throw new Error(`Agent changed during sync: ${id}`);
    }
    renameSync(temp, path);
  } finally {
    if (stat(temp)) unlinkSync(temp);
  }
}

function definitions(ids, managed) {
  const orchestrator = 'aidrian-orchestrator';
  const sources = new Set(ids);
  if (sources.delete(coordinator)) sources.add(orchestrator);
  const agents = managed ? readCatalog() : agentSnippet([...sources]).agents;
  if (ids.includes(coordinator)) agents[coordinator] = { ...agents[orchestrator], mode: 'primary' };
  return agents;
}

function reviewTeam() {
  const { roles, judge } = quorumRoles('product', DEFAULTS.quorum);
  const ids = new Set([coordinator]);
  for (const role of [...Object.values(roles), judge]) ids.add(`aidrian-${role.agent}`);
  return [...ids];
}

// A role that may dispatch is told that a named agent the host does not offer is a blocker, so installing it alone
// leaves it stalled on the first role it routes to. Every packaged role such a role names by its OpenCode ID comes with
// it, and so on for each role that adds. A role denied delegation names others only as the next owner its caller
// dispatches, so its names add nothing. The coordinator carries the orchestrator's text.
export function dispatchClosure(ids, catalog = readCatalog()) {
  const roles = new Set(ids);
  const delegates = id => !catalog[id].permissions.some(rule => rule.action === 'subagent' && rule.effect === 'deny');
  for (const id of roles) {
    const source = id === coordinator ? 'aidrian-orchestrator' : id;
    if (!Object.hasOwn(catalog, source) || !delegates(source)) continue;
    for (const other of Object.keys(catalog)) {
      if (other !== source && catalog[source].system.includes(`\`${other}\``)) roles.add(other);
    }
  }
  return [...roles];
}

function frontMatter(text) {
  const end = text.indexOf('\n---\n\n');
  return end < 0 ? null : text.slice(text.indexOf('\n', 4), end);
}

function selectionIds(selection) {
  if (selection.length === 1 && selection[0] === '--review-team') return reviewTeam();
  if (!selection.length || selection.some(id => !/^aidrian-[a-z0-9-]+$/u.test(id)) ||
      new Set(selection).size !== selection.length) {
    throw new Error('Usage: [--apply] install|sync|remove (--review-team | aidrian-<role> ...) or [--apply] sync --managed');
  }
  return selection;
}

// Every refusal to touch a role says why, and an edited file says which file to review:
// a bare "preserve" left a manual delete as the only recovery anyone found.
function roleItem(id, path, before, after, { managed, taken, operation }) {
  if (before === false) return { id, action: 'preserve', reason: 'edited', path };
  if (taken.has(id)) return { id, action: 'preserve', reason: 'config' };
  if (managed && !after) return { id, action: 'preserve', reason: 'retired' };
  // Only the checksum and prompt may change. Compare the entire generated front matter byte for byte.
  if (managed && frontMatter(before) !== frontMatter(after)) return { id, action: 'preserve', reason: 'metadata' };
  if (before === after) return { id, path, before, after, action: 'unchanged' };
  if (before && operation === 'install') return { id, action: 'preserve', reason: 'installed' };
  if (!before && operation === 'sync') return { id, path, before, after, action: 'missing' };
  return { id, path, before, after, action: operation };
}

export function setup(root, operation, selection, apply = false) {
  if (!['install', 'sync', 'remove'].includes(operation)) throw new Error('Usage: install, sync or remove');
  const managed = operation === 'sync' && selection.length === 1 && selection[0] === '--managed';
  const installed = managed ? new Map() : undefined;
  // Install and sync bring the roles a selected role dispatches; removal takes only the roles it names, so it never
  // deletes one another selection may have brought.
  const named = managed ? [] : selectionIds(selection);
  const selected = operation === 'remove' ? named : dispatchClosure(named);
  if (!directory(root)) throw new Error('Expected an existing global OpenCode directory.');
  const folder = join(root, 'agents');
  directory(folder);
  const removing = operation === 'remove';
  const taken = removing ? new Set() : reserved(root, folder, installed);
  const ids = managed ? [...installed.keys()].sort() : selected;
  const agents = removing ? {} : definitions(ids, managed);
  const plan = ids.map(id => {
    const path = join(folder, `${id}.md`);
    const before = managed ? installed.get(id) : snapshot(path, id);
    const after = removing || !Object.hasOwn(agents, id) ? null : render(id, agents[id]);
    return roleItem(id, path, before, after, { managed, taken, operation });
  });
  if (apply) {
    const updates = plan.filter(item => item.action === operation);
    const recoveryIds = managed
      ? plan.filter(item => item.action === 'sync' || item.action === 'unchanged').map(item => item.id)
      : ids;
    recover(folder, recoveryIds);
    for (const item of updates) change(folder, item, managed);
  }
  return plan.map(({ id, action, reason, path }) =>
    action === 'preserve' ? { id, action, reason, ...(reason === 'edited' ? { path } : {}) } : { id, action });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const apply = args[0] === '--apply';
    if (apply) args.shift();
    const [operation, ...ids] = args;
    const root = setupRoot();
    const roles = setup(root, operation, ids, apply);
    console.log(JSON.stringify({ root, apply, roles }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
