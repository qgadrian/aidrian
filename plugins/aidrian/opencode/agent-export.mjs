import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCatalog } from './agents.mjs';

export function setupRoot(env = process.env) {
  const { XDG_CONFIG_HOME, OPENCODE_CONFIG, OPENCODE_CONFIG_DIR, OPENCODE_CONFIG_CONTENT } = env;
  if (OPENCODE_CONFIG || OPENCODE_CONFIG_DIR || OPENCODE_CONFIG_CONTENT ||
      (XDG_CONFIG_HOME && !isAbsolute(XDG_CONFIG_HOME))) {
    throw new Error('Custom configuration detected; use manual export.');
  }
  return join(XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
}

// A snapshot for manual merging. Only the packaged catalog supplies settings.
export function agentSnippet(ids) {
  if (!Array.isArray(ids) || !ids.length) {
    throw new Error('Specify at least one full agent ID, for example aidrian-explorer.');
  }
  const catalog = readCatalog();
  const agents = {};
  for (const id of ids) {
    if (typeof id === 'string' && id.startsWith('-')) {
      throw new Error(`${id} is a flag, not an agent ID. This command only prints JSON for full agent IDs, `
        + 'such as aidrian-explorer. Role selections such as --review-team belong to opencode-agent-setup.mjs, '
        + 'which installs them.');
    }
    if (typeof id !== 'string' || !Object.hasOwn(catalog, id)) {
      throw new Error(`Unknown agent ID: ${id}`);
    }
    if (Object.hasOwn(agents, id)) throw new Error(`Duplicate agent ID: ${id}`);
    agents[id] = catalog[id];
  }
  return { agents };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(agentSnippet(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
