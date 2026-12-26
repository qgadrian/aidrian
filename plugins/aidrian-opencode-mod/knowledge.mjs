// The project's knowledge docs, for the sidebar's Knowledge row. Asking the plugin's own command
// keeps one reader of the index format, including a project's local sources and a folder its
// `.aidrian.json` moved, which reading the index files here would have to repeat.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';

const run = promisify(execFile);

// What `lib/project.mjs` prints when a directory has no project folder at or above it. That is the
// one refusal which means this project has no knowledge to count, as against a read that failed and
// leaves the total unknown, which the cockpit says rather than counting those reads as ordinary ones.
const ABSENT = 'no project folder at or above';

// `{ root, docs }` as `aidrian-knowledge index --json` prints them: the project root, and each doc's
// path numbered from it. `unavailable` marks a read that could not answer, such as a missing command,
// a timeout, or an index the command refused.
export async function knowledgePaths(binary, directory, exec = run) {
  const command = join(dirname(binary), 'aidrian-knowledge');
  try {
    const { stdout } = await exec(command, ['index', '--json', '--project', directory], { cwd: directory, timeout: 10000 });
    const { root, docs } = JSON.parse(stdout);
    if (typeof root !== 'string' || !root || !Array.isArray(docs)) return { docs: [], unavailable: true };
    return { root, docs: [...new Set(docs.filter(doc => typeof doc === 'string' && doc))] };
  } catch (error) {
    if (String(error?.stderr ?? '').startsWith(ABSENT)) return { docs: [] };
    return { docs: [], unavailable: true };
  }
}

// One read per project and refresh, since the index changes only when the project does.
// SHORTCUT: a doc added during a session is missed until the next **Refresh cockpit**, which is in
// the key. Watching the index would cost a watcher per directory for a row that moves by a few hundred
// tokens; a reader who just wrote a doc can refresh.
const reads = new Map();

export function knowledgeDocs(binary, directory, revision, read = knowledgePaths) {
  if (!binary || !directory) return Promise.resolve({ docs: [] });
  const key = `${revision}\n${binary}\n${directory}`;
  if (!reads.has(key)) reads.set(key, read(binary, directory).catch(() => ({ docs: [], unavailable: true })));
  return reads.get(key);
}
