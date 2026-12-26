// Read personal preferences only on explicit local inspection, never in the team export or server RPC.
import { findProject, projectId } from '../aidrian/lib/project.mjs';
import { DEFAULTS, loadConfig } from '../aidrian/lib/config.mjs';
import { quorumRoles } from '../aidrian/lib/quorum.mjs';
import { readCatalog } from '../aidrian/opencode/agents.mjs';
import { projectRoles } from '../aidrian/opencode/orchestration.mjs';

try {
  const project = findProject(process.cwd());
  const loaded = project && loadConfig(project);
  // A preference file that is there but unread must refuse, never fall back to the team or host default. The identity
  // a project default is saved under answers for the whole project, so it refuses on the same unread files: a default
  // the cockpit shows or writes for settings that are not in force is no project default.
  if (project?.errors.length || loaded?.errors.length) throw new Error();
  const identity = project ? projectId(project) : process.cwd();
  if (process.argv[2] === '--identity') console.log(JSON.stringify({ identity }));
  else {
    const roles = projectRoles(JSON.parse(process.argv[2]), loaded?.config.models.opencode.agents, project?.localModels?.opencode?.agents);
    const product = quorumRoles('product', (loaded?.config ?? DEFAULTS).quorum);
    const catalog = readCatalog();
    const missingProductRoles = [];
    const projectProductRoles = [];
    for (const agent of new Set(Object.values(product.roles).map(role => role.agent))) {
      const id = `aidrian-${agent}`;
      if (!Object.hasOwn(catalog, id)) projectProductRoles.push(agent);
      else if (!roles.some(role => role.id === id)) missingProductRoles.push(id);
    }
    const review = loaded?.config.review.engine ?? loaded?.config.reviewEngine ?? 'auto';
    console.log(JSON.stringify({ roles, identity, missingProductRoles, projectProductRoles, review }));
  }
} catch {
  process.exitCode = 1;
}
