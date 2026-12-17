// The TypeScript language servers Claude Code would run for a project: the official typescript-lsp plugin, whose server
// runs tsserver under Node's default heap, and this marketplace's aidrian-typescript-lsp, which caps its V8 heap
// (docs/providers/claude-code.md#typescript-language-server). When both are enabled, the first registered takes the
// .ts and .js files and the other is not used for them (code.claude.com/docs/en/plugins/components, LSP servers), so
// the cap may never apply, and `aidrian check` warns. It writes nothing and reads only the settings files and the
// record of installed plugins.

import path from 'node:path';

import { escapeHidden } from '../hidden-text.mjs';
import { configDir } from './claude-code-config.mjs';
import { isObject, projectFiles, readSettings } from './claude-code-settings.mjs';

// The two plugins by their full ids: a project's checked-in settings choose the keys, so nothing else counts.
const OFFICIAL = 'typescript-lsp@claude-plugins-official';
const CAPPED = 'aidrian-typescript-lsp@aidrian-harness';

// The settings files that may enable a plugin for a session in `root`, lowest precedence first, as Claude Code ranks
// them: the user's, then the project's shared file, then its local files.
function settingsFiles(root, env) {
  const project = projectFiles(root);
  const local = project.filter((file) => path.basename(file) === 'settings.local.json');
  return [path.join(configDir(env), 'settings.json'), ...project.filter((file) => !local.includes(file)), ...local];
}

// The file to turn plugin `id` off in when no settings file names it but Claude Code records it installed for a
// session in `root`, which turns it on: the user's settings for a user-scope install, else the project's local
// settings for a project or local install of this folder; null when no install applies.
function installedIn(id, root, env) {
  const record = readSettings(path.join(configDir(env), 'plugins', 'installed_plugins.json'));
  const list = isObject(record) && isObject(record.plugins) && Array.isArray(record.plugins[id]) ? record.plugins[id].filter(isObject) : [];
  if (list.some((each) => each.scope === 'user')) return path.join(configDir(env), 'settings.json');
  const here = list.some((each) => ['project', 'local'].includes(each.scope) && typeof each.projectPath === 'string' && path.resolve(each.projectPath) === path.resolve(root));
  return here ? path.join(root, '.claude', 'settings.local.json') : null;
}

// The warning when both servers are enabled for a session in `root`, as a one-entry list, or none. A plugin is enabled
// by its last settings entry, or with none by an install that applies; a file that is not there or cannot be read
// enables nothing. Every path it shows has its control characters escaped.
export function lspWarnings({ root, env = process.env }) {
  const flags = {};
  // The file whose value wins for each plugin: the last one that names it.
  const winner = {};
  for (const file of settingsFiles(root, env)) {
    const settings = readSettings(file);
    if (!isObject(settings) || !isObject(settings.enabledPlugins)) continue;
    for (const id of [OFFICIAL, CAPPED]) {
      if (!Object.hasOwn(settings.enabledPlugins, id)) continue;
      flags[id] = settings.enabledPlugins[id];
      winner[id] = file;
    }
  }
  // The file that turns `id` off, when it is enabled, or null.
  const enabled = (id) => {
    if (!(id in flags)) return installedIn(id, root, env);
    return flags[id] === true ? winner[id] : null;
  };
  const official = enabled(OFFICIAL);
  if (!official || !enabled(CAPPED)) return [];
  // An installed plugin with no entry follows its own default, which is on, so the fix sets it false, never removes it.
  return [`Claude Code has both ${OFFICIAL} and ${CAPPED} enabled, and only the first registered server runs for .ts and .js files, so the memory-capped TypeScript server may never run: set "${OFFICIAL}": false in the enabledPlugins of ${escapeHidden(official)} (docs/providers/claude-code.md#typescript-language-server)`];
}
