// Full autonomy (docs/config.md#full-autonomy): one opt-in, two switches. The team's `autonomy.full.allow` in config.json,
// read from the forge on the default branch and on a pull request's base, never from the working copy, as the unattended
// waiver's `allow` is (review/waiver.mjs waiverGate); and this machine's `autonomy.full` in the main checkout's local
// file (project.mjs localFullAutonomy), which, left unset, follows the team's `solo` (config-local.mjs machineSwitch).
// With both on, a recorded check stands in for the Human at a floor that reads it. Two floors read it so far: the policy
// file's, where review/weakens-nothing.mjs lets the reviewer sign the harness-config flow of a config change that only
// adds review.visual targets or review.flows entries; and the round cap's, where review/round-cap-filed.mjs lets a review
// stopped at its round limit merge once its open findings, each medium or lower and none a security finding, are filed
// as one follow-up issue. Later releases cover the other floors (docs/config.md#full-autonomy).
// Deterministic: the verdict comes from config and git, no model.

import { machineSwitch } from './config-local.mjs';
import { forgeFor } from './forges/index.mjs';
import { knownPrefix } from './git.mjs';
import { branchPolicies, soloOn } from './pr-auto-merge.mjs';
import { strictConfigPathIn, trailPaths } from './project.mjs';
import { localRefSolo, originOf } from './solo.mjs';

// The pointer file's name at the top of the project (project.mjs names the project folder).
const POINTER = trailPaths('').pointer;

// The branches whose config does not commit `autonomy.full.allow` true, the default branch first, each once: empty when
// both allow it. `policies` is branchPolicies' answer, and `base` the pull request's base, or its default branch.
export const refusingAutonomy = ({ main, policy, basePolicy }, base) =>
  [...new Set([[main, policy], [base, basePolicy]].filter(([, config]) => config?.autonomy?.full?.allow !== true).map(([name]) => name))];

// Why the team's config on the default branch or on `base`, as branchPolicies read it into `policies`, may not be the one
// the project names, or null. branchPolicies locates config.json by configPathIn, which falls back to the default folder
// when a branch's pointer file does not parse or names no usable folder, so a stale config there could
// read as the team's. This opt-in replays each branch's kept reads (`policies.texts`) through strictConfigPathIn: such a
// pointer, or one that names a folder with no config.json, is a problem, and so is a branch whose reads were not kept.
// It reads nothing from the forge, so a caller's reads serve it as they are.
export function pointerProblem({ main, texts }, base = main) {
  if (!Array.isArray(texts)) return 'the reads of the team\'s config were not kept';
  for (const branch of new Set([main, base])) {
    const read = texts.filter((each) => each?.branch === branch);
    // branchConfig reads the pointer file first.
    const pointer = read[0]?.file;
    if (typeof pointer !== 'string' || !pointer.endsWith(POINTER)) return `the reads of ${branch} were not kept`;
    const prefix = pointer.slice(0, -POINTER.length);
    try {
      strictConfigPathIn((name) => {
        const hit = read.find((each) => each.file === `${prefix}${name}`);
        if (!hit) throw new Error(`${prefix}${name} was not read`);
        return hit.text;
      });
    } catch (error) {
      return `${String(error?.message ?? error).split('\n')[0]}, on ${branch}`;
    }
  }
  return null;
}

// Whether full autonomy is on for `project`: { on, reason, why }. `reason` names the side that keeps it off: "local",
// this machine's switch, read first, so a machine that turned it off reads nothing from the forge; "team", a branch
// that does not allow it; or "unread", a read of the team's value that failed, or a branch whose pointer file does not
// parse or names no usable folder (pointerProblem), which keeps it off. It is null when on.
// `why` says which, or, when on, how each switch reads. The team's value is read through `forge` (forgeFor's at the
// project root unless given) at `repo` on `host`, at the default branch and at `base`, a pull request's base; with no
// `repo`, at the repository the origin remote names, and with no `base`, at the default branch alone. `prefix` is the
// project's folder from the top of the repository, which git gives when unset. `policies`, branchPolicies' answer the
// caller read already, with its `texts`, is taken as it is, and then nothing is read from the forge, so one read serves
// both, as `aidrian project preflight`'s auto-merge check and its note share one. `localSolo` is the local half of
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
  const pointer = pointerProblem(read, branch);
  if (pointer) return { on: false, reason: 'unread', why: `the team's autonomy.full could not be read (${pointer})` };
  const refusing = refusingAutonomy(read, branch);
  if (refusing.length) return { on: false, reason: 'team', why: `the team does not allow it (autonomy.full.allow on ${refusing.join(' and ')})` };
  const machine = machineSwitch(local, () => soloOn(read) && (localSolo ?? localRefSolo(project)), project, localSolo ?? undefined);
  if (machine !== 'on') return notIn;
  const how = local === 'on' ? `this machine's autonomy.full is on in ${project.paths.local}` : 'this machine leaves autonomy.full unset, and the team runs the project solo';
  const where = branch === read.main ? read.main : `${read.main} and ${branch}`;
  return { on: true, reason: null, why: `the team allows it (autonomy.full.allow on ${where}), and ${how}` };
}

// The line `aidrian project preflight` prints while full autonomy is on for `project` (resolveFullAutonomy, with the
// same arguments), and none while it is off: what the switch says, and which floor reads it.
export function fullAutonomyLines(args) {
  const resolved = resolveFullAutonomy(args);
  if (!resolved.on) return [];
  return [`note full-autonomy: full autonomy is on: ${resolved.why}; the policy-file floor reads it, so a config change that only adds review.visual targets or review.flows entries needs no sign-off of the Human, and so does the round cap, where open findings of medium severity or lower, none a security finding, filed as one follow-up issue with aidrian pr file-findings, need no answer of the Human; every other floor that waits on the Human still does`];
}
