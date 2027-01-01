// The agent IDs a project defines itself, read from the places each adapter's `projectAgentFiles` declares:
// { folders: [{ folder, recursive }], configs: [file] }. A definition's IDs are its path stem and its frontmatter `name`;
// a config file's are the keys of its `agent` and `agents` maps.
//
// It answers one question, whether a packaged agent ID is the project's own (lesson-signals.mjs agentOwner), for hooks
// that run under the host's timeout, so it reads with Node's built-ins and the framing reader alone, never the carried
// YAML parser. A frontmatter `name` is read only where it is one top-level plain or quoted scalar line; a block that
// could spell a name any other way, or that this reader will not frame and a wider host reader may, is a read that
// failed. So is a link where a folder or a definition belongs, an unreadable file, a config file that is no JSON object,
// and a scan past SCAN_BUDGET. A read that failed makes `ids` unknown, never empty: the caller takes the project's side.

import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { decodeScalar, frontmatterBlock, lenientFence } from '../frontmatter.mjs';
import { readDefinition, SCAN_BUDGET } from './claude-code-agents.mjs';
import { jsoncValue } from './opencode-setup.mjs';

// A top-level `name:` line, the one spelling read here.
const NAME_LINE = /^name:[ \t]*(.*?)[ \t]*$/u;
// Any other line that could give the mapping a `name`: a quoted key, an explicit key, a flow mapping, or an indented key.
const OTHER_NAME = /^(?:\s*["']name["']\s*:|\s*\?\s*["']?name\b|.*[{,]\s*["']?name["']?\s*:|\s+name\s*:)/u;

// { ids, problem } for the project at `root`, over every declared place of `places`, an array of projectAgentFiles.
export function readAgentIds(root, places) {
  const ids = new Set();
  const budget = { left: SCAN_BUDGET.bytes, files: 0 };
  for (const { folders = [], configs = [] } of places) {
    for (const { folder, recursive } of folders) {
      const problem = readFolder(root, folder, recursive, ids, budget);
      if (problem) return { ids: new Set(), problem };
    }
    for (const file of configs) {
      const problem = readConfig(root, file, ids);
      if (problem) return { ids: new Set(), problem };
    }
  }
  return { ids, problem: null };
}

// The `lstat` of `full`, null when nothing is there; it throws for any other failure.
function entryAt(full) {
  try {
    return lstatSync(full);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// Whether a part of `relative` under `root` is a link, or a file where a folder belongs.
function linkedOnTheWay(root, relative) {
  let at = root;
  for (const part of relative.split('/').slice(0, -1)) {
    at = path.join(at, part);
    const entry = entryAt(at);
    if (entry === null) return false;
    if (!entry.isDirectory()) return true;
  }
  return false;
}

function readFolder(root, folder, recursive, ids, budget) {
  let entries;
  try {
    if (linkedOnTheWay(root, `${folder}/`)) return `${folder}: a link or a file where a folder belongs, so which agents it defines is unknown`;
    const base = path.join(root, folder);
    const entry = entryAt(base);
    if (entry === null) return null;
    if (!entry.isDirectory()) return `${folder}: not a regular directory, so which agents it defines is unknown`;
    entries = readdirSync(base, { recursive, withFileTypes: true });
  } catch (error) {
    return `${folder}: cannot be listed (${error.code ?? 'unreadable'})`;
  }
  if (entries.length > SCAN_BUDGET.entries) return `${folder}: ${entries.length} entries, over ${SCAN_BUDGET.entries}`;
  for (const entry of entries.filter((each) => each.name.endsWith('.md'))) {
    const full = path.join(entry.parentPath, entry.name);
    const file = `${folder}/${path.relative(path.join(root, folder), full).split(path.sep).join('/')}`;
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) return `${file}: not an unlinked regular file, so which agent it defines is unknown`;
    if ((budget.files += 1) > SCAN_BUDGET.files) return `${folder}: more definitions than the scan's ${SCAN_BUDGET.files}`;
    const read = readDefinition(full, budget.left);
    if (!read || read.over) return `${file}: cannot be read whole, so which agent it defines is unknown`;
    budget.left -= read.bytes;
    ids.add(file.slice(folder.length + 1, -'.md'.length));
    const named = definedName(read.text);
    if (named.problem) return `${file}: ${named.problem}, so which agent it defines is unknown`;
    if (named.name) ids.add(named.name);
  }
  return null;
}

// The frontmatter `name` of `text`: { name } (null for none) or { problem }.
function definedName(text) {
  const block = frontmatterBlock(text);
  if (block === null) {
    const unframed = lenientFence(text);
    return unframed ? { problem: unframed } : { name: null };
  }
  const lines = block.split(/\r?\n/u);
  if (lines.some((line) => OTHER_NAME.test(line))) return { problem: 'its frontmatter may give a name in a form this reader does not read' };
  const named = lines.map((line) => NAME_LINE.exec(line)).filter(Boolean);
  if (named.length > 1) return { problem: 'its frontmatter gives `name` twice' };
  if (!named.length) return { name: null };
  const raw = named[0][1].replace(/[ \t]+#.*$/u, '');
  if (raw === '') return { problem: 'its frontmatter `name` is not one scalar on its line' };
  const value = decodeScalar(raw);
  return value.problem ? { problem: `its frontmatter \`name\` is not read here: ${value.problem}` } : { name: value.value };
}

function readConfig(root, file, ids) {
  let text;
  try {
    if (linkedOnTheWay(root, file)) return `${file}: a link or a file where a folder belongs, so which agents it defines is unknown`;
    const entry = entryAt(path.join(root, file));
    if (entry === null) return null;
    if (!entry.isFile()) return `${file}: expected a regular file`;
    text = readFileSync(path.join(root, file), 'utf8');
  } catch (error) {
    return `${file}: cannot be read (${error.code ?? 'unreadable'})`;
  }
  const config = jsoncValue(text);
  if (config === undefined || config === null || typeof config !== 'object' || Array.isArray(config)) return `${file}: not a JSON object, so which agents it defines is unknown`;
  for (const key of ['agent', 'agents']) {
    const map = config[key];
    if (map === undefined) continue;
    if (map === null || typeof map !== 'object' || Array.isArray(map)) return `${file}: expected an object under "${key}"`;
    for (const id of Object.keys(map)) ids.add(id);
  }
  return null;
}
