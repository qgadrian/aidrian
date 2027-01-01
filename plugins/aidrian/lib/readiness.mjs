// What a session can establish before it starts work: the project's knowledge, the specialists it can call, the skills
// it can load, and the models the project pins for them. `aidrian check` reports all four (lib/check.mjs), and the
// session start hook names only what the copy cannot establish (scripts/hook-session-start.mjs), so a healthy project
// pays no tokens for the report.
// A folder this copy cannot read is reported as unread, never as an empty catalog: an empty answer from a failed read
// would say "this copy ships no specialists", which is the layer below the real answer, not the answer.
// A pin is checked against the catalog of its own host: config.json validates an agent name against one host's folder
// (lib/config-merge.mjs pluginAgents), so a name another host's folder lacks passes the config check and would
// otherwise be dropped from that host's dispatches without a word.
// No dependencies: this file runs from the installed plugin.

import { readdirSync } from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(import.meta.dirname, '..');
// Each host's generated agent folder in this plugin copy and the extension its definitions carry (scripts/build.mjs),
// by the `modelsKey` the project's `models` names that host by (docs/config.md#models).
const CATALOGS = Object.freeze({
  claude: Object.freeze({ dir: 'agents', ext: '.md' }),
  codex: Object.freeze({ dir: 'codex/agents', ext: '.toml' }),
  opencode: Object.freeze({ dir: 'opencode/agents', ext: '.md' }),
});
// The folder of the skills every host reads as they are.
const SKILLS = 'skills';

// The catalog folders of this plugin copy, as absolute paths: one of specialists a host key, and the skills folder.
// A test passes its own fixture here; nothing else overrides it.
export function catalogDirs(plugin = PLUGIN) {
  const agents = Object.fromEntries(Object.entries(CATALOGS).map(([key, { dir, ext }]) => [key, { dir: path.join(plugin, dir), ext }]));
  return { agents, skills: path.join(plugin, SKILLS) };
}

// The names a catalog folder holds, as { names, unread }: definitions by `ext` for a host's specialists, folders for
// skills. `unread` is true when the folder could not be listed, and `names` is then empty and says nothing.
function catalogNames(dir, ext) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { names: [], unread: true };
  }
  const names = entries
    .filter((entry) => (ext === null ? entry.isDirectory() : entry.isFile() && entry.name.endsWith(ext)))
    .map((entry) => (ext === null ? entry.name : entry.name.slice(0, -ext.length)))
    // A host whose definitions carry its agent prefix, such as `aidrian-explorer.md`, names the agent after it.
    .map((name) => (name.startsWith('aidrian-') ? name.slice('aidrian-'.length) : name))
    .sort();
  return { names, unread: false };
}

// This plugin copy's own agents, by their names without a host's prefix, from every host's catalog that could be read.
export const pluginAgentNames = (dirs = catalogDirs()) =>
  new Set(Object.values(dirs.agents).flatMap(({ dir, ext }) => catalogNames(dir, ext).names));

// The readiness of this plugin copy for the project's checked `models`, as
// { specialists: { <host key>: { names, unread } }, skills: { names, unread }, pins: [{ host, agent, state }] },
// where a pin's `state` is `ready`, `missing` when that host's catalog does not ship the agent, or `unknown` when the
// catalog could not be read. Only a read catalog can say an agent is absent.
export function readiness(models, dirs = catalogDirs()) {
  const specialists = Object.fromEntries(Object.entries(dirs.agents).map(([key, { dir, ext }]) => [key, catalogNames(dir, ext)]));
  const pins = [];
  for (const [host, own] of Object.entries(specialists)) {
    for (const agent of Object.keys(models?.[host]?.agents ?? {}).sort()) {
      pins.push({ host, agent, state: own.unread ? 'unknown' : own.names.includes(agent) ? 'ready' : 'missing' });
    }
  }
  return { specialists, skills: catalogNames(dirs.skills, null), pins };
}

// The one line `aidrian check` prints for the four things a session needs, counting only what it read. An unread
// catalog is named as unread beside the counts, never as a zero.
export function readinessLine(report) {
  const parts = Object.entries(report.specialists).map(([host, { names, unread }]) => `${host} ${unread ? 'unread' : names.length}`);
  const skills = report.skills.unread ? 'unread' : `${report.skills.names.length}`;
  const ready = report.pins.filter(({ state }) => state === 'ready').length;
  return `readiness: specialists ${parts.join(', ')}; skills ${skills}; model pins ${ready} of ${report.pins.length}`;
}

// What a session must name instead of proceeding past it: a catalog this copy cannot read, and a pinned model for an
// agent its host's catalog does not ship, which that host would otherwise drop from every dispatch without a word.
export function readinessProblems(report) {
  const problems = [];
  for (const [host, { unread }] of Object.entries(report.specialists)) {
    if (!unread) continue;
    const pins = report.pins.filter((pin) => pin.host === host).length;
    const held = pins ? `, and leaves ${pins} model pin${pins === 1 ? '' : 's'} unconfirmed` : '';
    problems.push(`the ${host} specialists of this plugin copy cannot be read, so it cannot say which specialists a session may call${held}`);
  }
  if (report.skills.unread) problems.push('the skills of this plugin copy cannot be read, so it cannot say which skills a session may load');
  for (const { host, agent, state } of report.pins) {
    if (state === 'missing') problems.push(`models.${host}.agents.${agent} pins a model, but this plugin copy ships no ${host} definition for "${agent}", so that host drops the pin from every dispatch`);
  }
  return problems;
}
