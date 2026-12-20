import { pathToFileURL } from 'node:url';
import { readCatalog } from './agents.mjs';

// A snapshot for manual merging. Only the packaged catalog supplies settings.
export function agentSnippet(ids) {
  if (!Array.isArray(ids) || !ids.length) {
    throw new Error('Specify at least one full agent ID, for example aidrian-explorer.');
  }
  const catalog = readCatalog();
  const agents = {};
  for (const id of ids) {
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
