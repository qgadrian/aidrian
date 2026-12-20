import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentCall } from '../lib/agent-models.mjs';
import { strictConfigFromText } from '../lib/config.mjs';
import opencode from '../lib/hosts/opencode.mjs';
import { strictConfigPathIn } from '../lib/project.mjs';
import { agentSnippet } from '../opencode/agent-export.mjs';
import { coordinator, nativeName, reference } from '../opencode/orchestration.mjs';

// Check the opened file and its path before consuming bytes. Keep the same
// descriptor through the read, then reject a changed path before returning.
function checkedText(root, file) {
  const entries = [];
  let target = root;
  for (const part of file.split('/')) {
    target = path.join(target, part);
    const stat = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) throw new Error('Unexpected config link');
    entries.push({ target, stat });
  }
  const expected = entries.at(-1).stat;
  if (!expected.isFile()) throw new Error('Expected a config file');
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode;
  const checkPath = () => {
    for (const entry of entries) {
      if (!same(entry.stat, lstatSync(entry.target, { bigint: true }))) throw new Error('Changed config path');
    }
  };
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd, { bigint: true });
    if (!actual.isFile() || !same(expected, actual)) throw new Error('Changed config file');
    checkPath();
    const text = readFileSync(fd, 'utf8');
    checkPath();
    return text;
  } finally {
    closeSync(fd);
  }
}

// Project discovery also loads machine settings. Read only the explicit root's team files.
function teamModels(root) {
  const files = new Map();
  function read(file) {
    if (files.has(file)) return files.get(file);
    const text = checkedText(root, file);
    files.set(file, text);
    return text;
  }
  try {
    const file = strictConfigPathIn(read);
    const text = read(file);
    if (text !== null) return strictConfigFromText(text, file, () => true).models;
  } catch {
    // Parser diagnostics may include private file contents.
  }
  throw new Error('Missing or invalid team project configuration. Check the project root, folder pointer and team settings.');
}

export function projectAgentSnippet(root, ids, profile = false) {
  if (!root || !ids.length) throw new Error('Usage: opencode-project-agents.mjs <project-root> <agent-id> ...');
  const selected = profile ? ['aidrian-orchestrator', ...ids] : ids;
  const snippet = agentSnippet(selected);
  const models = teamModels(path.resolve(root));
  for (const [id, role] of Object.entries(snippet.agents)) {
    const name = id.slice(opencode.pluginAgentPrefix.length);
    const choice = models.opencode.agents[name];
    if (!choice) continue;
    if (profile) {
      // An effort alone needs the live parent model at coordinated launch.
      if (choice.model === undefined) continue;
      role.model = nativeName(reference(choice, id));
      continue;
    }
    const resolved = agentCall({ subagent_type: id }, models, {}, opencode);
    if (!resolved?.model || choice.effort !== undefined) {
      throw new Error(`Unsupported default for ${id}: expected provider/model without a variant or effort.`);
    }
    role.model = resolved.model;
  }
  if (profile) {
    const role = snippet.agents['aidrian-orchestrator'];
    delete snippet.agents['aidrian-orchestrator'];
    snippet.agents[coordinator] = { ...role, mode: 'primary' };
  }
  return snippet;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const profile = process.argv[3] === '--profile';
    const ids = process.argv.slice(profile ? 4 : 3);
    console.log(JSON.stringify(projectAgentSnippet(process.argv[2], ids, profile), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
