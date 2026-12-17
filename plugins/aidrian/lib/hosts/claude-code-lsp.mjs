// The TypeScript language servers Claude Code would run for a project: the official typescript-lsp plugin, whose server
// runs tsserver under Node's default heap, and this marketplace's aidrian-typescript-lsp, which caps it
// (docs/providers/claude-code.md#typescript-language-server). When both are enabled, the first registered takes the
// .ts and .js files and the other is not used for them (code.claude.com/docs/en/plugins/components, LSP servers), so
// the cap may never apply, and `aidrian check` warns. It writes nothing and reads only the settings files.

import path from 'node:path';

import { configDir } from './claude-code-config.mjs';
import { isObject, projectFiles, readSettings } from './claude-code-settings.mjs';

const OFFICIAL = /^typescript-lsp@/u;
const CAPPED = /^aidrian-typescript-lsp@/u;

// The settings files that may enable a plugin for a session in `root`, lowest precedence first, as Claude Code ranks
// them: the user's, then the project's shared file, then its local files.
function settingsFiles(root, env) {
  const project = projectFiles(root);
  const local = project.filter((file) => path.basename(file) === 'settings.local.json');
  return [path.join(configDir(env), 'settings.json'), ...project.filter((file) => !local.includes(file)), ...local];
}

// The warning when both servers are enabled for a session in `root`, as a one-entry list, or none. A file that is not
// there or cannot be read enables nothing.
export function lspWarnings({ root, env = process.env }) {
  const flags = {};
  // The file whose value wins for each plugin: the last one that names it.
  const winner = {};
  for (const file of settingsFiles(root, env)) {
    const settings = readSettings(file);
    if (!isObject(settings) || !isObject(settings.enabledPlugins)) continue;
    for (const [id, on] of Object.entries(settings.enabledPlugins)) {
      flags[id] = on;
      winner[id] = file;
    }
  }
  const on = (pattern) => Object.keys(flags).filter((id) => pattern.test(id) && flags[id] === true).sort();
  const official = on(OFFICIAL);
  const capped = on(CAPPED);
  if (!official.length || !capped.length) return [];
  // An installed plugin with no entry follows its own default, which is on, so the fix sets it false, never removes it.
  const fixes = official.map((id) => `"${id}": false in the enabledPlugins of ${winner[id]}`).join(', and ');
  return [`Claude Code has both ${official.join(', ')} and ${capped[0]} enabled, and only the first registered server runs for .ts and .js files, so the memory-capped TypeScript server may never run: set ${fixes} (docs/providers/claude-code.md#typescript-language-server)`];
}
