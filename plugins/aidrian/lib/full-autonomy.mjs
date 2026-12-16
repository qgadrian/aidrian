// Full autonomy (docs/config.md#full-autonomy): one opt-in, two switches. The team's `autonomy.full.allow` in config.json,
// read from the forge on the default branch and on a pull request's base, never from the working copy, as the unattended
// waiver's `allow` is (review/waiver.mjs waiverGate); and this machine's `autonomy.full` in the main checkout's local
// file (project.mjs localFullAutonomy), which, left unset, follows the team's `solo` (config-local.mjs machineSwitch).
// With both on, a later release lets a recorded agent verdict or a filed issue stand in for the Human at each floor it
// names. This one only reads the switch: no floor reads it yet. Deterministic: the verdict comes from config and git, no model.

import { machineSwitch } from './config-local.mjs';
import { forgeFor } from './forges/index.mjs';
import { knownPrefix } from './git.mjs';
import { branchPolicies, soloOn } from './pr-auto-merge.mjs';
import { localRefSolo, originOf } from './solo.mjs';

// The branches whose config does not commit `autonomy.full.allow` true, the default branch first, each once: empty when
// both allow it. `policies` is branchPolicies' answer, and `base` the pull request's base, or its default branch.
export const refusingAutonomy = ({ main, policy, basePolicy }, base) =>
  [...new Set([[main, policy], [base, basePolicy]].filter(([, config]) => config?.autonomy?.full?.allow !== true).map(([name]) => name))];

// Whether full autonomy is on for `project`: { on, reason, why }. `reason` names the side that keeps it off: "local",
// this machine's switch, read first, so a machine that turned it off reads nothing from the forge; "team", a branch
// that does not allow it; or "unread", a read of the team's value that failed, which keeps it off. It is null when on.
// `why` says which, or, when on, how each switch reads. The team's value is read through `forge` (forgeFor's at the
// project root unless given) at `repo` on `host`, at the default branch and at `base`, a pull request's base; with no
// `repo`, at the repository the origin remote names, and with no `base`, at the default branch alone. `prefix` is the
// project's folder from the top of the repository, which git gives when unset. `policies`, branchPolicies' answer the
// caller read already, is taken as it is, and then nothing is read from the forge. `localSolo` is the local half of
// solo when the caller read it already: the default branch's local ref commits it and git tracks no local file.
export function resolveFullAutonomy({ project, forge = null, repo = null, host = null, base = null, prefix, policies = null, localSolo = null }) {
  const local = project.localFullAutonomy;
  const notIn = { on: false, reason: 'local', why: `this machine has not opted in (autonomy.full in ${project.paths.local})` };
  if (local !== 'on' && local !== 'unset') return notIn;
  let read = policies;
  try {
    if (!read) {
      const where = repo ? { repo, host } : originOf(project);
      const at = prefix === undefined ? knownPrefix(project.root) : prefix;
      if (!where?.repo || !where.host || at === null) return { on: false, reason: 'unread', why: 'the repository, its host, or the project\'s folder in it could not be read' };
      read = branchPolicies(forge ?? forgeFor(project.root), { ...where, base }, at);
    }
  } catch (error) {
    return { on: false, reason: 'unread', why: `the team's autonomy.full could not be read (${String(error?.message ?? error).split('\n')[0]})` };
  }
  const branch = base ?? read.main;
  const refusing = refusingAutonomy(read, branch);
  if (refusing.length) return { on: false, reason: 'team', why: `the team does not allow it (autonomy.full.allow on ${refusing.join(' and ')})` };
  const machine = machineSwitch(local, () => soloOn(read) && (localSolo ?? localRefSolo(project)), project, localSolo ?? undefined);
  if (machine !== 'on') return notIn;
  const how = local === 'on' ? `this machine's autonomy.full is on in ${project.paths.local}` : 'this machine leaves autonomy.full unset, and the team runs the project solo';
  const where = branch === read.main ? read.main : `${read.main} and ${branch}`;
  return { on: true, reason: null, why: `the team allows it (autonomy.full.allow on ${where}), and ${how}` };
}

// The line `aidrian project preflight` prints while full autonomy is on for `project` (resolveFullAutonomy, with the
// same arguments), and none while it is off: what the switch says, and that no floor reads it yet.
export function fullAutonomyLines(args) {
  const resolved = resolveFullAutonomy(args);
  if (!resolved.on) return [];
  return [`note full-autonomy: full autonomy is on: ${resolved.why}; no floor reads it in this release, so each one that waits on the Human still does`];
}
