import { realpathSync } from 'node:fs';
import { ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { declaredServers, sources, specialist } from './opencode-specialist-source.mjs';

// `read` is the inventory reader, a parameter so a test can count what it cannot otherwise observe: an ESM named import
// of `node:fs` cannot be patched from outside, so "read once per run" is a claim only a seam can hold.
export function projectSpecialists(project, ids, warn, read = declaredServers) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Specify a project and distinct agent IDs.');
  const folder = sources(project);
  // Read once for the run: every role is judged against the same inventory, and N roles no longer stat and parse the
  // same four config files N times. A role carrying no MCP rule still reads nothing, since the mapping only asks for
  // the Map when a rule needs it.
  let servers;
  const once = () => (servers ??= read(folder.project));
  const agents = Object.fromEntries(ids.map(id => {
    const { definition, warnings } = specialist(folder, id, once);
    if (warnings.length) warn(`${id}: ${warnings.join('; ')}`);
    return [id, definition];
  }));
  // Every caveat `aidrian agents` prints: whoever exports definitions by hand and pastes them into a config is exactly
  // the reader who needs the precedence risk and the pointer, not the review line alone. The guide said this reader
  // already got them; only the first was printed.
  warn(PERMISSION_CAVEAT);
  warn(EXTERNAL_CAVEAT);
  warn(PRECEDENCE_CAVEAT);
  warn(ATTENDED_CAVEAT);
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
