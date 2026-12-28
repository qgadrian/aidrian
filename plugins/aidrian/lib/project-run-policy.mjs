// Shared read-only policy and active-time rules for the driver and checkpoint hooks.
import { DEFAULTS } from './config-defaults.mjs';
import { ISSUE_HOURS_MIN, ISSUE_HOURS_MAX } from './config-schema.mjs';
import { knownPrefix } from './git.mjs';
import { baseBranchConfig } from './handoff-continue.mjs';
import { branchPolicies, soloOn } from './pr-auto-merge.mjs';
import { pausedTime } from './project-pause.mjs';
import { timeOf } from './project-run-guard.mjs';
import { safely } from './session-start-gate.mjs';

// The caps in code: no config, wherever it is read, starts more sessions than these.
export const PROJECT_STARTS = 1000;
export const PROJECT_PARALLEL = 4;
// The highest value of each projectRun key a read keeps, whatever the config read says.
export const CEILINGS = Object.freeze({ maxParallel: PROJECT_PARALLEL, maxStarts: PROJECT_STARTS, issueHours: ISSUE_HOURS_MAX });
const HOUR = 60 * 60 * 1000;

// The team's projectRun for `project`, as the base branch commits it: through this checkout's git, which only refuses,
// and through the forge at the repository init pinned, `repository`. { maxParallel, maxStarts, issueHours, solo,
// unverifiedHosts, workflowSecretsAccepted, forgeProtectionAccepted, outsideSandbox, mcpServers, registries, localBinding,
// recordedDecisions, fullAuto, reviewer, includeGuardedPaths, includePolicyFiles, requiredChecks } with each number the lowest of the two reads and its
// CEILINGS value, each switch, recordedDecisions and fullAuto among them, true only when both reads set it, outsideSandbox and
// registries the names both reads list, mcpServers the servers both reads define alike, `reviewer` the forge's github.reviewer
// when both reads name the same, else null, `includeGuardedPaths` github.autoMerge.includeGuardedPaths as a switch, and
// `includePolicyFiles` github.autoMerge.includePolicyFiles as a switch that is on only while `includeGuardedPaths` is,
// `requiredChecks` the local read's github.requiredChecks strings, of the commit whose workflow files the runner check reads (project-runners.mjs), or
// { problem }: with `transient` when the forge could not answer now, and with issueHours when it answered and
// withdrew projectRun.allow. A forge read that fails refuses. With `tip`, the local half is read at that commit, the
// base the start pinned, and never at the base ref, which may move after the pin.
export function teamPolicy(project, repository, forge, { tip = null, requireReadable = false } = {}) {
  const local = baseBranchConfig(project, 'projectRun', undefined, tip);
  if (local.why) return { problem: local.why, unread: true };
  if (local.config.projectRun.allow !== true) return { problem: 'the base branch\'s config.json does not set projectRun.allow to true, and a working copy cannot turn project runs on' };
  const prefix = knownPrefix(project.root);
  if (prefix === null) return { problem: 'git cannot say where the project folder is in the repository, so the forge\'s config cannot be read', unread: true };
  let policies;
  try {
    policies = branchPolicies(forge, { repo: `${repository.owner}/${repository.name}`, host: repository.host, base: null }, prefix);
  } catch (error) {
    return { problem: `the forge's copy of the default branch's config.json cannot be read (${String(error.message).split('\n')[0]}), so project runs stay off for now`, transient: true };
  }
  if (requireReadable && (policies.unread || policies.policyErrors?.length)) throw new Error('checkpoint policy could not be read');
  const pick = (key) => Math.min(local.config.projectRun[key], policies.policy.projectRun[key], CEILINGS[key]);
  // A refusal the forge answers still carries the hours both reads hold, which wait's settlePolicy never exceeds.
  if (policies.policy.projectRun?.allow !== true) return { problem: `the default branch ${policies.main} on the forge does not set projectRun.allow to true`, issueHours: pick('issueHours') };
  const guardedPaths = local.config.github?.autoMerge?.includeGuardedPaths === true && policies.policy.github?.autoMerge?.includeGuardedPaths === true;
  return {
    maxParallel: pick('maxParallel'), maxStarts: pick('maxStarts'), issueHours: pick('issueHours'), solo: local.config.solo === true && soloOn(policies),
    unverifiedHosts: local.config.projectRun.unverifiedHosts === true && policies.policy.projectRun.unverifiedHosts === true,
    workflowSecretsAccepted: local.config.projectRun.workflowSecretsAccepted === true && policies.policy.projectRun.workflowSecretsAccepted === true,
    forgeProtectionAccepted: local.config.projectRun.forgeProtectionAccepted === true && policies.policy.projectRun.forgeProtectionAccepted === true,
    outsideSandbox: bothList(local.config.projectRun.outsideSandbox, policies.policy.projectRun.outsideSandbox),
    mcpServers: bothAlike(local.config.projectRun.mcpServers, policies.policy.projectRun.mcpServers),
    registries: bothList(local.config.projectRun.registries, policies.policy.projectRun.registries),
    localBinding: local.config.projectRun.localBinding === true && policies.policy.projectRun.localBinding === true,
    recordedDecisions: local.config.projectRun.recordedDecisions === true && policies.policy.projectRun.recordedDecisions === true,
    fullAuto: local.config.projectRun.fullAuto === true && policies.policy.projectRun.fullAuto === true,
    reviewer: sameReviewer(local.config.github?.reviewer, policies.policy.github?.reviewer),
    includeGuardedPaths: guardedPaths,
    includePolicyFiles: guardedPaths && local.config.github?.autoMerge?.includePolicyFiles === true && policies.policy.github?.autoMerge?.includePolicyFiles === true,
    // Of the commit `tip` names, the forge's head at a start, so the checks and the workflow files are one commit's.
    requiredChecks: Array.isArray(local.config.github?.requiredChecks) ? local.config.github.requiredChecks.filter((each) => typeof each === 'string') : [],
  };
}

// The review bot both reads name, `forge`'s, or null when either names none or they differ.
const sameReviewer = (local, forge) => (typeof forge === 'string' && forge !== '' && local === forge ? forge : null);

// The names both lists hold: what a working copy or a forge read alone lists widens nothing.
const bothList = (one, other) => (Array.isArray(one) && Array.isArray(other) ? one.filter((each) => typeof each === 'string' && other.includes(each)) : []);

// The entries both objects define, each with the same value by its JSON, such as MCP servers or recorded decisions, so
// neither read alone adds or changes one.
function bothAlike(one, other) {
  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(one) || !isObject(other)) return {};
  return Object.fromEntries(Object.entries(one).filter(([name, server]) => Object.hasOwn(other, name) && JSON.stringify(server) === JSON.stringify(other[name])));
}

// The policy `wait` settles a run's issues under, from the team's policy `team` (teamPolicy): { policy, note }, where
// `note` holds the line to print first, if any. A policy the forge confirms stands. One it no longer confirms, or cannot
// answer now, leaves only issueHours, which every running session is held to (hoursOf):
//   - a refusal, the forge answering and withdrawing projectRun.allow, `note policy:`: the lowest of the default, the
//     CEILINGS value, the base branch's own as this checkout's git holds it, and the hours both reads held when the forge
//     answered, so a bound the forge no longer confirms never loosens past the one it last did or the default;
//   - a read the forge cannot answer now, through an outage or a rate limit, `note outage:`: for each session, the lowest
//     of the hours its start row recorded as the team confirmed them, the CEILINGS value, and the base branch's own, or
//     the default for a start row that recorded none, so one failed read stops no session the team gave longer.
// Nothing here lets a session start: start reads teamPolicy itself.
export function settlePolicy(project, team, { requireReadable = false } = {}) {
  if (!team.problem) return { policy: team, note: [] };
  const local = safely(() => baseBranchConfig(project, 'projectRun'));
  const read = local?.config?.projectRun?.issueHours;
  if (requireReadable && (team.unread || local?.why || !Number.isFinite(read) || read <= 0)) throw new Error('attempt timing policy unavailable');
  const lowest = (...hours) => Math.min(...hours.filter((each) => Number.isFinite(each) && each > 0));
  if (team.transient) {
    const cap = lowest(CEILINGS.issueHours, read);
    const issueHours = lowest(DEFAULTS.projectRun.issueHours, cap);
    const hoursOf = (start) => (Number.isFinite(start?.issueHours) && start.issueHours > 0 ? lowest(start.issueHours, cap) : issueHours);
    return { policy: { issueHours, hoursOf }, note: [`note outage: ${team.problem}; wait starts nothing and settles the issues that run, stopping any past the projectRun.issueHours its start recorded, at most ${cap}${issueHours === cap ? '' : `, or ${issueHours} for a start that recorded none`}`] };
  }
  const issueHours = lowest(DEFAULTS.projectRun.issueHours, CEILINGS.issueHours, read, team.issueHours);
  return { policy: { issueHours }, note: [`note policy: ${team.problem}; wait starts nothing and settles the issues that run, stopping any past projectRun.issueHours, ${issueHours}`] };
}

// The hours `policy` (settlePolicy) holds the session of the start row `start` to.
export const hoursOf = (policy, start) => (typeof policy.hoursOf === 'function' ? policy.hoursOf(start) : policy.issueHours);

// Shared by enforcement and the advisory: paused time never spends an attempt's effective limit.
export function attemptTiming(policy, start, found, now) {
  const limit = hoursOf(policy, start) * HOUR;
  const active = now - timeOf(start) - pausedTime(found, timeOf(start), now);
  return { limit, active, remaining: limit - active, overdue: active > limit };
}

export const warningWindow = (limit) => Math.min(15 * 60 * 1000, limit / 10);

// Only a necessary condition, never policy authority. Every current whole-hour limit and every
// legacy/default outage candidate is considered; no policy or result persists between invocations.
export function possibleCheckpoint(start, found, now, remainingPreparationMs) {
  const { active } = attemptTiming({ issueHours: ISSUE_HOURS_MIN }, start, found, now);
  if (!Number.isFinite(active) || !Number.isFinite(remainingPreparationMs) || remainingPreparationMs < 0) return false;
  const candidates = new Set();
  for (let hours = ISSUE_HOURS_MIN; hours <= ISSUE_HOURS_MAX; hours += 1) candidates.add(hours);
  for (const hours of [start?.issueHours, DEFAULTS.projectRun.issueHours]) {
    if (Number.isFinite(hours) && hours > 0) candidates.add(Math.min(hours, CEILINGS.issueHours));
  }
  for (const hours of candidates) {
    const limit = hours * HOUR;
    if (active < limit && active + remainingPreparationMs >= limit - warningWindow(limit)) return true;
  }
  return false;
}
