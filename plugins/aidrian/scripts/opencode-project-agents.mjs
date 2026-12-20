import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentCall } from '../lib/agent-models.mjs';
import { strictConfigFromText } from '../lib/config.mjs';
import opencode from '../lib/hosts/opencode.mjs';
import { strictConfigPathIn } from '../lib/project.mjs';
import { agentSnippet } from '../opencode/agent-export.mjs';

// Project discovery also loads machine settings. Read only the explicit root's
// team pointer and config, refusing links even when they stay in the project.
function teamModels(root) {
  const files = new Map();
  function read(file) {
    if (files.has(file)) return files.get(file);
    let target = root;
    let stat;
    for (const part of file.split('/')) {
      target = path.join(target, part);
      stat = lstatSync(target, { throwIfNoEntry: false });
      if (!stat) return null;
      if (stat.isSymbolicLink()) throw new Error('Unexpected config link');
    }
    if (!stat.isFile()) throw new Error('Expected a config file');
    const text = readFileSync(target, 'utf8');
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
  throw new Error('Missing or invalid team project configuration. Check the project root, .aidrian.json and config.json.');
}

export function projectAgentSnippet(root, ids) {
  if (!root || !ids.length) throw new Error('Usage: opencode-project-agents.mjs <project-root> <agent-id> ...');
  const snippet = agentSnippet(ids);
  const models = teamModels(path.resolve(root));
  for (const [id, role] of Object.entries(snippet.agents)) {
    const name = id.slice(opencode.pluginAgentPrefix.length);
    const choice = models.opencode.agents[name];
    if (!choice) continue;
    const resolved = agentCall({ subagent_type: id }, models, {}, opencode);
    if (!resolved?.model || choice.effort !== undefined) {
      throw new Error(`Unsupported default for ${id}: expected provider/model without a variant or effort.`);
    }
    role.model = resolved.model;
  }
  return snippet;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(projectAgentSnippet(process.argv[2], process.argv.slice(3)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
