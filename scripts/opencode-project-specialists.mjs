import { realpathSync } from 'node:fs';
import { PERMISSION_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { sources, specialist } from './opencode-specialist-source.mjs';

export function projectSpecialists(project, ids, warn) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Specify a project and distinct agent IDs.');
  const folder = sources(project);
  const agents = Object.fromEntries(ids.map(id => {
    const { definition, warnings } = specialist(folder, id);
    if (warnings.length) warn(`${id}: ${warnings.join('; ')}`);
    return [id, definition];
  }));
  warn(PERMISSION_CAVEAT);
  return { agents };
}

// Match isProofEntry before Node 22.18 without importing the live probes and their argument handling.
function legacyEntry() {
  const entry = process.argv[1];
  if (!entry || process.execArgv.some(arg => /^(?:-[ep]+$|--(?:eval|print)(?:=|$))/.test(arg))) return false;
  try {
    return realpathSync(entry) === realpathSync(import.meta.filename);
  } catch {
    return false;
  }
}

if (import.meta.main ?? legacyEntry()) {
  try {
    const [project, ...ids] = process.argv.slice(2);
    const result = projectSpecialists(project, ids, console.error);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    const message = error.code ? 'Cannot read project agent sources' : error.message;
    console.error(message);
    process.exitCode = 1;
  }
}
