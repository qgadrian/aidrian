// The environment a reviewer, a plan command, or a test runs in: none of the variables that change what the code
// they read does. scripts/test-state.mjs uses the same list for the test suite.
// - IDENTITY_VARS of lib/hosts/: the running session's identity, whether a Human attends it, and its host process,
//   as each host names them.
// - AIDRIAN_ALLOW_*: the escape hatches that switch a rule off; a reviewer never runs with one.
// - AIDRIAN_GUARD_BUDGET_MS: a lower time budget for the agent gate hook's guards, which refuses more.
// - AIDRIAN_SHELL_PID: the shell whose function started the session (lib/terminal-replace.mjs), which lets a session end itself.
// - AIDRIAN_GUARD_SETUP and AIDRIAN_GUARD_CLAIM: what a bridge publishes about the setup its guards run under
//   (lib/guard-receipt.mjs). With one set, a receipt read and the merge-delivery wording keyed on it answer for the
//   session whose shell this is rather than for the code under read, so a reviewer or a test would see a session's own
//   configuration as the subject's. Dropping them reads as no setup, which refuses, so the isolation fails closed.
// - GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and the others git sets in a hook: with one set, a `git` call acts on
//   another repository than the one in its folder.

import { IDENTITY_VARS } from '../hosts/index.mjs';

export const SESSION_VARS = IDENTITY_VARS;
// The variables git reads to find a repository, as `git rev-parse --local-env-vars` lists them.
export const GIT_VARS = Object.freeze([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_CONFIG', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS',
  'GIT_DIR', 'GIT_GRAFT_FILE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE', 'GIT_WORK_TREE',
]);

// What a running session's guards are configured as: the lowered guard budget and the two a bridge publishes its setup
// by. Named here rather than imported from lib/guard-receipt.mjs, which this module's callers must not load to isolate
// an environment.
export const GUARD_VARS = Object.freeze(['AIDRIAN_GUARD_BUDGET_MS', 'AIDRIAN_GUARD_SETUP', 'AIDRIAN_GUARD_CLAIM']);

// `env` without those variables, changed in place and returned.
export function isolate(env) {
  for (const key of Object.keys(env)) {
    if (SESSION_VARS.includes(key) || GIT_VARS.includes(key) || key.startsWith('AIDRIAN_ALLOW_') || GUARD_VARS.includes(key) || key === 'AIDRIAN_SHELL_PID') delete env[key];
  }
  return env;
}
