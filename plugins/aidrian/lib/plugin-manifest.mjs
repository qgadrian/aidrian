// This plugin copy's manifest, read from its own folder. A leaf of node: built-ins alone, so a module a host adapter
// loads can ask for the version without pulling the config schema, and the registry, into its own import cycle.
// lib/config-version.mjs re-exports both readers, which is where the rest of the plugin asks for them.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const manifest = () => JSON.parse(readFileSync(path.join(import.meta.dirname, '../plugin.json'), 'utf8'));

// The version of this plugin copy, from its manifest.
export const pluginVersion = () => manifest().version;

// The repository the plugin's manifest names, such as `https://github.com/<owner>/<repo>`, or null.
export const pluginRepository = () => {
  const { repository } = manifest();
  return typeof repository === 'string' && repository.trim() ? repository.trim() : null;
};
