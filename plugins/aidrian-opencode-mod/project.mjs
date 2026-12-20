// Read personal preferences only on explicit local inspection, never in the team export or server RPC.
import { findProject, projectId } from '../aidrian/lib/project.mjs';
import { loadConfig } from '../aidrian/lib/config.mjs';
import { projectRoles } from '../aidrian/opencode/orchestration.mjs';

try {
  const project = findProject(process.cwd());
  const identity = project ? projectId(project) : process.cwd();
  if (process.argv[2] === '--identity') console.log(JSON.stringify({ identity }));
  else {
    const loaded = project && loadConfig(project);
    if (loaded?.errors.length) throw new Error();
    const roles = projectRoles(JSON.parse(process.argv[2]), loaded?.config.models.opencode.agents, project?.localModels?.opencode?.agents);
    console.log(JSON.stringify({ roles, identity, review: loaded?.config.review.engine ?? loaded?.config.reviewEngine ?? 'auto' }));
  }
} catch {
  process.exitCode = 1;
}
