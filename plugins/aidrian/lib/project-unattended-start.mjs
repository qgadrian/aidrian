// Whether full autonomy lets a background continuation, which no Human attends, start a project run with `aidrian project
// init` (docs/config.md#the-continuation-start-floor). The command asks it, through project-run.mjs starterOf, only for
// such a session. Apart from project-run.mjs and project-run-guard.mjs, which the hooks load, since it reads the forge.

import { resolveFullAutonomy } from './full-autonomy.mjs';
import { knownPrefix } from './git.mjs';
import { branchPolicies } from './pr-auto-merge.mjs';
import { localStartProblem } from './project-run-guard.mjs';
import { originOf } from './solo.mjs';

// Why full autonomy does not let a background continuation start a run of `project`, or null: what the hook reads from
// this checkout first (localStartProblem), then the default branch's config as the forge has it now, read once for both
// full autonomy (full-autonomy.mjs resolveFullAutonomy) and `session.handoff.mode`. Both reads must allow it, as the
// team's other projectRun switches count (project-run-gate.mjs teamPolicy), and a read that fails refuses.
export function unattendedStartProblem({ project, forge }) {
  const local = localStartProblem(project);
  if (local) return local;
  let policies;
  try {
    const where = originOf(project);
    const prefix = knownPrefix(project.root);
    if (!where || prefix === null) return 'the repository, or the project\'s folder in it, could not be read';
    policies = branchPolicies(forge, where, prefix);
  } catch (error) {
    return `the forge's copy of the team's config could not be read (${String(error?.message ?? error).split('\n')[0]})`;
  }
  const full = resolveFullAutonomy({ project, policies });
  if (!full.on) return full.why;
  return policies.policy.session?.handoff?.mode === 'auto' ? null : `${policies.main} on the forge does not set session.handoff.mode to "auto"`;
}
