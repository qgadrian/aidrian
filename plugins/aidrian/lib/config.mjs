// Loads config.json from the project folder: the folder version and the project's settings for this plugin.
// docs/config.md lists the keys; docs/project-folder.md gives the version rule.
// No dependencies: this file runs from the installed plugin, which has no node_modules.
// The public entry: every config name is importable from here. The rest of the loader is in eight modules beside it:
// config-schema.mjs, the keys and their types; config-types.mjs, each type's check; config-defaults.mjs, the defaults;
// config-merge.mjs, one file's values over the defaults; config-tracker.mjs, the checks of the `tracker` key;
// config-committed.mjs, the config a commit holds; config-local.mjs, the local settings a team's value caps; and
// config-version.mjs, the plugin's manifest and the folder version. config-guard.mjs is not part of the loader: it is a
// separate guard that keeps a gated subagent from changing the config files.

import path from 'node:path';

import { DEFAULTS, deepFreeze } from './config-defaults.mjs';
import { localDecisions, splitUnknownKeys } from './config-local.mjs';
import { checkAgents, checkModels, handoffContinueDefault, legacyHandoff, merge } from './config-merge.mjs';
import { NO_CHECKS, NO_REVIEWER, SCHEMA } from './config-schema.mjs';
import { older, pluginVersion, versionProblem } from './config-version.mjs';
import { isFile, readJson } from './fs.mjs';
import { checkLocalReview, checkLocalVisual } from './review/config.mjs';

export { baseBranchTip, committedAuthority, committedConfig, committedDecisions, committedQuorumProduct, configFromText, firstTip, originDefaultTip, stateDirProblem, strictConfigFromText } from './config-committed.mjs';
export { DEFAULTS } from './config-defaults.mjs';
export { localDecisions, machineSwitch, resolveAutoMerge, resolveUnattendedWaiver } from './config-local.mjs';
export { handoffModelErrors } from './config-merge.mjs';
export { AUDIT_LABEL_FIELDS, COMMIT_FIELDS, MAX_PLAN_OBJECTIONS, NO_CHECKS, NO_REVIEWER, PR_FIELDS, VERSION } from './config-schema.mjs';
export { pluginRepository, pluginVersion, versionProblem } from './config-version.mjs';

// Returns { config, errors, warnings, gateErrors, current }. `warnings` names each key of the local file the plugin does
// not read, which is ignored; it is empty when `current` is false. `config` is frozen and always complete: the file's values over DEFAULTS, one
// group at a time, with the default kept for any value that is missing or invalid. The local file's `models`, `names`,
// `telemetry`, and `agents` (`project.localModels`, `project.localNames`, `project.localTelemetry`, `project.localAgents`) then
// go over the file's. A hook can use it even when `errors` is not empty. `current` is false when the file is missing,
// unreadable, or of another version: then nothing in the folder
// can be trusted to have the shape this plugin reads. `gateErrors` holds the errors of `errors` that dropped a gate,
// as { file, problem }: see checkAgents.
export function loadConfig(project) {
  const errors = [];
  const gateErrors = [];
  const file = project.paths.config;
  const raw = readJson(project.root, file, errors);
  if (!raw) return { config: DEFAULTS, errors, warnings: [], gateErrors, current: false };
  const problem = versionProblem(file, raw.version);
  if (problem) return { config: DEFAULTS, errors: [problem], warnings: [], gateErrors, current: false };
  const { version, ...rest } = raw;
  const values = legacyHandoff(rest, file, errors);
  const config = merge(SCHEMA, DEFAULTS, values, '', file, errors, gateErrors);
  config.session = { ...config.session, handoff: handoffContinueDefault(config.session.handoff, values) };
  if (config.github.reviewer === NO_REVIEWER) config.github = { ...config.github, reviewer: null };
  // The two `github` keys about checks that can contradict each other: a repository that declares it runs no check on
  // the forge has no check that must pass there, so the pair is an error rather than a precedence to settle. Left to
  // precedence, whichever won would be wrong half the time: honouring the declaration would read a required check that
  // never reported as a declared absence, and honouring the list would leave the declaration doing nothing at all.
  if (config.github.checks === NO_CHECKS && config.github.requiredChecks.length) {
    const entries = config.github.requiredChecks.length === 1 ? 'entry' : 'entries';
    errors.push(`${file}: github.checks is "none" while github.requiredChecks has ${config.github.requiredChecks.length} ${entries}: `
      + 'a repository that runs no check on the forge has no check that must pass there, so clear one of the two');
  }
  const local = [];
  if (project.localModels !== undefined) config.models = checkModels(project.localModels, project.paths.local, local, config.models);
  for (const [key, value] of [['names', project.localNames], ['telemetry', project.localTelemetry]]) {
    if (value !== undefined) config[key] = merge({ [key]: SCHEMA[key] }, config, { [key]: value }, '', project.paths.local, local)[key];
  }
  // The machine's review engine, from the local file; config.json `review.engine`, when set, wins (lib/review/reviewers.mjs).
  config.reviewEngine = project.localReview === undefined ? 'auto' : checkLocalReview(project.localReview, project.paths.local, local);
  config.reviewVisual = checkLocalVisual(project.localReview, project.paths.local, local);
  if (project.localAgents !== undefined) config.agents = checkAgents(project.localAgents, project.paths.local, local, config.agents, gateErrors);
  config.decisions = localDecisions(config.decisions, project, local);
  // An unknown key in the local file is a warning, and ignored, but one in an agent's gates stays an error: a misspelt
  // `deny` would lift a gate.
  const gates = new Set(gateErrors.map(({ file: at, problem: why }) => `${at}: ${why}`));
  const split = splitUnknownKeys(local, project.paths.local, gates);
  errors.push(...split.errors);
  return { config: deepFreeze(config), errors, warnings: split.warnings, gateErrors, current: true };
}

// The `code` of the error commandConfig throws; cli.mjs prints its message and exits with its `exitCode`.
export const CONFIG_ERROR = 'ERR_AIDRIAN_CONFIG';

// The config an `aidrian` command acts on. When loadConfig reports errors, the command must not run on defaults the
// project did not choose, so this throws: the message lists the errors, and `exitCode` is the command's error code.
// A project with no config.json yet runs on DEFAULTS. Hooks call loadConfig instead: a broken config never stops a session.
export function commandConfig(project, { exitCode = 1 } = {}) {
  const { config, errors } = loadConfig(project);
  if (!errors.length || !isFile(path.join(project.root, project.paths.config))) return config;
  throw Object.assign(new Error(errors.join('\n')), { code: CONFIG_ERROR, exitCode });
}

// The problem when this plugin copy is older than the version the project requires (`requires` in config.json), or null. It names the copy that
// runs, because a session can load an older install than the one the project was set up with.
export function versionFloorProblem(config, running = pluginVersion()) {
  const { aidrian: floor } = config.requires ?? {};
  if (!floor || !older(running, floor)) return null;
  const root = path.resolve(import.meta.dirname, '..');
  return `this project requires aidrian ${floor} or later, and this session runs ${running} from ${root}: update the plugin, then start a new session`;
}

// The first of loadConfig's `gateErrors`, as { file, problem }, or null. Without that gate the hook treats the file
// as one it cannot read.
export function malformedGates(gateErrors) {
  return gateErrors[0] ?? null;
}
