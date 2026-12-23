// The scratch folder Claude Code gives a background session: `tmp/` in the job folder it keeps for it,
// `~/.claude/jobs/<id>/`, beside the job's records. For the write guard of a session no Human attends
// (lib/unattended-write.mjs), which passes that folder and refuses the rest of the jobs folder.
// docs/providers/claude-code.md#the-job-scratch-folder says what was seen.

import { realpathSync } from 'node:fs';
import path from 'node:path';

import { readOwnText } from '../fs.mjs';

// A background session's id. The host names its job folder by the first part, so one folder is looked at however many
// there are, and no id names a path.
const SESSION = /^([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
// The most of a job's state file that is read, so a larger one is cut short and parses as nothing. The largest of 397
// was 32 KB.
const STATE_CAP = 256 * 1024;

// The jobs folder under the account's home folder `home`, never where CLAUDE_CONFIG_DIR says, as ownTranscript
// (claude-code.mjs) reads transcripts: a config folder an unattended session can write would hold a job of its own making.
const under = (home) => path.join(home, '.claude', 'jobs');

// The first part of a background session's id, which names its job folder, or null for any other.
const jobId = (session) => (typeof session === 'string' ? SESSION.exec(session)?.[1] ?? null : null);

// The variable the host names a session's job folder in, in its shell, and that folder by the id of `session` alone,
// never by the environment, or null when the id names none. It grants nothing: the guard reads a command by it.
const variable = Object.freeze({
  name: 'CLAUDE_JOB_DIR',
  folder({ session, home }) {
    const id = jobId(session);
    return id === null ? null : path.join(under(home), id);
  },
});

// The scratch folder of `session`, whether or not it is there yet, or none: only when the job's own `state.json`, a plain
// file of this user's, names exactly that session in `sessionId`. The host writes that record, and no unattended session
// may. The guard drops a folder reached through a link, at any part of its path.
function folders({ session, home }) {
  const id = jobId(session);
  if (id === null) return [];
  try {
    const job = path.join(under(realpathSync(home)), id);
    const state = JSON.parse(readOwnText(path.join(job, 'state.json'), STATE_CAP));
    return state?.sessionId === session ? [path.join(job, 'tmp')] : [];
  } catch {
    return [];
  }
}

export const sessionScratch = Object.freeze({ under, folders, variable });
