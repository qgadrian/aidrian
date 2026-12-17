// The TypeScript language servers Claude Code would run for a project: the official typescript-lsp plugin, whose server
// runs tsserver under Node's default heap, and this marketplace's aidrian-typescript-lsp, which caps its V8 heap
// (docs/providers/claude-code.md#typescript-language-server). When both are enabled, the first registered takes the
// .ts and .js files and the other is not used for them (code.claude.com/docs/en/plugins/components, LSP servers), so
// the cap may never apply, and `aidrian check` warns. It writes nothing and reads only settings files.

import path from 'node:path';

import { escapeHidden } from '../hidden-text.mjs';
import { configDir } from './claude-code-config.mjs';
import { managedSettings, userName } from './claude-code-sandbox.mjs';
import { isObject, projectFiles, readSettings } from './claude-code-settings.mjs';

// The two plugins by their full ids: a project's checked-in settings choose the keys, so nothing else counts.
const OFFICIAL = 'typescript-lsp@claude-plugins-official';
const CAPPED = 'aidrian-typescript-lsp@aidrian-harness';

// The settings that may enable a plugin for a session in `root`, lowest precedence first, as Claude Code ranks them:
// the user's, then the project's shared file, then its local files, then the organization's managed settings, each
// { source, settings, managed }. A managed source that cannot be read is left out, as a file that cannot be read.
function settingsSources(root, env, platform, managed) {
  const project = projectFiles(root);
  const local = project.filter((file) => path.basename(file) === 'settings.local.json');
  const files = [path.join(configDir(env), 'settings.json'), ...project.filter((file) => !local.includes(file)), ...local];
  const policy = managedSettings({ platform, managed, user: userName() }).documents ?? [];
  return [
    ...files.map((file) => ({ source: file, settings: readSettings(file), managed: false })),
    ...policy.map(({ source, value }) => ({ source, settings: value, managed: true })),
  ];
}

// The warning when both servers are enabled for a session in `root`, as a one-entry list, or none. A plugin is enabled
// by its highest-ranked enabledPlugins entry; with none at any scope a marketplace plugin stays off, whatever its
// install record says (code.claude.com/docs/en/settings-reference#enabledplugins), and a file that is not there or
// cannot be read enables nothing. `platform` and `managed` ({ dir, plists }) are a test's. Every path it shows has its
// control characters escaped.
export function lspWarnings({ root, env = process.env, platform = process.platform, managed = null }) {
  // The source whose value wins for each plugin: the highest-ranked one that names it.
  const winner = {};
  for (const { source, settings, managed: policy } of settingsSources(root, env, platform, managed)) {
    if (!isObject(settings) || !isObject(settings.enabledPlugins)) continue;
    for (const id of [OFFICIAL, CAPPED]) {
      if (Object.hasOwn(settings.enabledPlugins, id)) winner[id] = { source, policy, on: settings.enabledPlugins[id] === true };
    }
  }
  const official = winner[OFFICIAL];
  if (!official?.on || !winner[CAPPED]?.on) return [];
  const both = `Claude Code has both ${OFFICIAL} and ${CAPPED} enabled, and only the first registered server runs for .ts and .js files, so the memory-capped TypeScript server may never run`;
  const fix = official.policy
    ? `${OFFICIAL} is set true by the organization's managed settings ${escapeHidden(official.source)}, which no local setting overrides: ask the organization to set it false, or turn ${CAPPED} off`
    : `set "${OFFICIAL}": false in the enabledPlugins of ${escapeHidden(official.source)}`;
  return [`${both}: ${fix} (docs/providers/claude-code.md#typescript-language-server)`];
}
