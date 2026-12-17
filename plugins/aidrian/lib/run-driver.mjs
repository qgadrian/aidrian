// Which project run a session drives, from its driver mark alone (unattended-mark.mjs markDriver), for the hooks: the agent
// gate hook holds a run's driver as a session no Human attends for writes to the runs folder, the marks, and the
// sign-off store; the review-signoff rule refuses it a sign-off; and the merge guard and `aidrian pr auto-merge` count it
// as unattended. Kept apart, with only file and path imports, so a hook rule that asks loads nothing that runs gh.
//
// It is a HOLD predicate: it says a session must be held, never that it may write a run's ledger. A driver's write rights
// need the ledger's current driver too (project-run-guard.mjs currentDriver).

import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { findProject } from './project.mjs';
import { readDriverMark, readDriverMarkCopy, readUnattendedMark, RUN_TAG } from './unattended-mark.mjs';

// The folder of a state folder that holds the runs, as project-run.mjs runsFolder names it.
const RUNS = 'runs';
// The largest ledger read, as project-run.mjs reads one.
const LEDGER_CAP = 8 * 1024 * 1024;
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// The rows of the ledger file `file`, read bounded without following a link, or null when it cannot be read whole.
function ledgerRows(file) {
  let fd;
  try {
    fd = openSync(file, NO_FOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > LEDGER_CAP) return null;
    const buffer = Buffer.alloc(stat.size);
    const text = buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8');
    return text.split('\n').filter((line) => line.trim() !== '').map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const SESSION = /^[\w-]{1,128}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const isSession = (value) => typeof value === 'string' && SESSION.test(value);
// The time of a row's `at`, or NaN when it is not a timestamp as toISOString writes it.
const timeOf = (row) => (typeof row?.at === 'string' && ISO.test(row.at) ? Date.parse(row.at) : Number.NaN);

// Whether `row` moves custody from `driver`, { session, since }: a `driver` row that names a session, moves it from
// the driver, carries the sha256 of the handed-over brief, and is dated no earlier than the row that made the driver.
const movesCustody = (row, driver) => row?.event === 'driver' && isSession(row.session) && row.from === driver.session && SHA256.test(row.sha256 ?? '')
  && Number.isFinite(timeOf(row)) && timeOf(row) >= driver.since;

// The driver of a run, read through its ledger: { session, since }, the session the init row `init` names, then each
// one a `driver` row of `rows`, the ledger's rows after init, moved custody to, with when the row that made it driver
// was written. project-run-guard.mjs driverOf reads custody through it.
export function driverAfter(init, rows) {
  let driver = { session: init?.session, since: Date.parse(init?.at) };
  for (const row of rows) if (movesCustody(row, driver)) driver = { session: row.session, since: timeOf(row) };
  return driver;
}

// Whether the run `found`, { init, rows } with `rows` the ledger's rows after its init row, has ended: an `end` row
// `aidrian project end` wrote, naming the session that was the run's driver, by custody, when the row was written. An
// end row any other session wrote, as one a confined session planted, ends nothing.
export function endedIn({ init, rows }) {
  let driver = { session: init?.session, since: Date.parse(init?.at) };
  for (const row of rows) {
    if (movesCustody(row, driver)) driver = { session: row.session, since: timeOf(row) };
    else if (row?.event === 'end' && isSession(row.session) && row.session === driver.session) return true;
  }
  return false;
}

// The project run `session` drives, as { run, project, root, state }, or null: from its driver mark alone, never from
// the folder a call runs in, so a nested git folder or a folder outside the project changes nothing. `root` is the run's
// main checkout and `project` its project, null when it does not resolve; `state` is the state folder the mark names,
// whose ledger alone is read. The session is held until that ledger records the run's end (endedIn): a run whose every
// issue is done or parked still owes the Human's sign-offs. A mark it cannot read whole, a missing state folder, and a
// ledger it cannot read hold the session, with `run`, `project`, `root`, or `state` null for what is unknown: a caller
// authorizes nothing on such an answer. `home` is a test's, as in unattended-mark.mjs markFolders.
// A mark `aidrian project end` released while its run's folder did not exist holds the session still: the release lifts
// the tracker hold alone (trackerReleased), so the runs folder and the continuation store stay guarded from it.
export function runDriver(session, { env = process.env, home } = {}) {
  const mark = readDriverMark(session, { env, home });
  if (!mark) return null;
  const project = mark.root ? findProject(mark.root) : null;
  const held = { run: mark.run, project, root: mark.root, state: mark.state };
  if (!mark.run || !mark.state) return held;
  const rows = ledgerRows(path.join(mark.state, RUNS, mark.run, 'ledger.jsonl'));
  if (rows !== null && rows[0]?.event === 'init' && endedIn({ init: rows[0], rows: rows.slice(1) })) return null;
  return held;
}

// The run `run`'s folder in the state folder `state`, `<state>/runs/<run>`, when it does not exist at all: { folder,
// target }, with `target` the target of the first symbolic link on its path that points at nothing, such as a link into
// a volume that is not mounted, or null when no link dangles. Null when the folder exists, or when any read fails another
// way than ENOENT, such as EACCES or EIO, the reads of the walk for the dangling link too: a folder that cannot be read
// is not a missing one, nor is one whose path changes while it is read: a walk that finds every part there, the folder
// itself too, as once a volume mounts again between the first read and the walk, finds it there, and a dangling link
// that resolves once its target is read is no dangling link. `probe`, { stat, lstat,
// readlink }, is a test's stand-in for those reads.
export function missingRunFolder(state, run, probe = {}) {
  if (typeof state !== 'string' || !path.isAbsolute(state) || typeof run !== 'string' || !RUN_TAG.test(run)) return null;
  const { stat = statSync, lstat = lstatSync, readlink = readlinkSync } = probe;
  const folder = path.join(state, RUNS, run);
  try {
    stat(folder);
    return null;
  } catch (error) {
    if (error?.code !== 'ENOENT') return null;
  }
  // The first link on the way that dangles, from the root down; a part that is not there ends the walk.
  const { root } = path.parse(folder);
  let at = root;
  let gone = false;
  for (const part of folder.slice(root.length).split(path.sep).filter(Boolean)) {
    at = path.join(at, part);
    let link;
    try {
      link = lstat(at);
    } catch (error) {
      if (error?.code !== 'ENOENT') return null;
      gone = true;
      break;
    }
    if (!link.isSymbolicLink()) continue;
    try {
      stat(at);
      continue;
    } catch (error) {
      if (error?.code !== 'ENOENT') return null;
    }
    let target;
    try {
      target = path.resolve(path.dirname(at), readlink(at));
    } catch {
      return null;
    }
    // A link reads the same whether its target is there or not: once it resolves after its read, as a volume that mounts
    // meanwhile, the folder is not missing.
    try {
      stat(at);
      return null;
    } catch (error) {
      if (error?.code !== 'ENOENT') return null;
    }
    return { folder, target, link: at };
  }
  // Every part was there, the folder too: it appeared after the first read, and is not missing.
  return gone ? { folder, target: null, link: null } : null;
}

// Why the run `run`'s folder in `state` does not exist, as missingRunFolder found it, for a refusal or a release.
export function missingWhy({ folder, target, link }) {
  return target ? `the run's folder ${folder} does not exist: ${link} links to ${target}, which does not exist` : `the run's folder ${folder} does not exist`;
}

// Whether the ledger rows `rows` of the run `run`, after its init row, record the start record `earlier` as a session
// the run's driver started for one of its issues: a start row that held it (`outcome: 'started'`), with the record's id,
// issue, and attempt. The run's caps count such a session until the host lists it ended or `wait` stops it
// (project-linger.mjs), so it holds back no other start of the driver's, nor the driver's handoff.
export function recordsStart(rows, run, earlier) {
  const own = earlier?.project;
  if (!own || own.run !== run || typeof earlier.id !== 'string') return false;
  return rows.some((row) => row?.event === 'start' && row.outcome === 'started' && row.id === earlier.id && row.key === own.issue && row.attempt === own.attempt);
}

// Whether `session` is the current driver, by custody, of the live run its driver mark names, and that run's ledger
// records the start record `earlier` as one of its issues' sessions (recordsStart): the background handoff route's
// read of a driver's last start record (lib/handoff-continue.mjs). Any other session, a mark it cannot read whole, a
// ledger it cannot read, or a run that ended: false, so the host's own listing decides, as for every session.
export function drivenRunStart(session, earlier, options = {}) {
  const mark = readDriverMark(session, options);
  if (!mark?.run || !mark.state) return false;
  const rows = ledgerRows(path.join(mark.state, RUNS, mark.run, 'ledger.jsonl'));
  const init = rows?.[0];
  if (init?.event !== 'init' || init.run !== mark.run) return false;
  const rest = rows.slice(1).filter((row) => row !== null && typeof row === 'object');
  if (endedIn({ init, rows: rest }) || driverAfter(init, rest).session !== session) return false;
  return recordsStart(rest, mark.run, earlier);
}

// Why the session `session` may not act as a project run's driver, from its unattended mark, or null: a pending mark,
// a mark that names an issue, or one that cannot be read.
export function markProblem(session, { env = process.env, home } = {}) {
  let mark;
  try {
    mark = readUnattendedMark(session, { env, ...(home ? { home } : {}) });
  } catch {
    mark = { root: null };
  }
  if (!mark) return null;
  if (mark.pending) return 'another session\'s gate is starting a session, and until the host lists its id this session cannot be told apart from it; run this again in a few minutes';
  if (mark.root === null) return 'this session\'s unattended mark cannot be read, so whether it works an issue of a project run cannot be told';
  if (mark.issue !== undefined) return `this session works the issue ${mark.issue ?? 'its mark names'} of a project run, and an issue's session starts no other; only the run's driver does`;
  return null;
}

// The release `aidrian project end RUN` makes for `session` with no ledger, or null: { mark, copy, missing } when the
// session's own driver mark, the copy readDriverMarkCopy reads, names the run `run` and a state folder where the run's
// folder does not exist (missingRunFolder). The command releases that copy (project-run-gate.mjs endMissingRun).
export function missingRunRelease(session, run, { env = process.env, home, probe } = {}) {
  let read;
  try {
    read = readDriverMarkCopy(session, { env, ...(home ? { home } : {}) });
  } catch {
    return null;
  }
  const { mark, copy } = read ?? {};
  if (!mark || !copy || mark.run !== run || !mark.state) return null;
  const missing = missingRunFolder(mark.state, run, probe);
  return missing ? { mark, copy, missing } : null;
}

// Whether `aidrian project end RUN`, run by `session`, takes the release of missingRunRelease: no unattended mark
// refuses the session a driver's command (markProblem), and that release holds. The command asks exactly this
// (project-run-gate.mjs endMissingRun), and the agent gate hook lets such an `end` run for a session the run's ledger,
// or a readable run of the same name the call's project opens, does not name the driver (project-run-guard.mjs
// projectCommandDenial): the release rewrites the session's own mark alone, and needs no ledger's authority.
export function endReleasesMissing(session, run, options = {}) {
  return markProblem(session, options) === null && missingRunRelease(session, run, options) !== null;
}

// Whether the driver mark of `session` was released by `aidrian project end` while its run's folder did not exist
// (project-run-gate.mjs endRun), and that folder still does not exist (missingRunFolder): the tracker guard then lets the
// session write the tracker as one no driver mark names (project-report.mjs runWriter). Every other hold of a driver
// stays (runDriver, drivesRun, driverHold): its ledger and continuation store come back with the folder, and the session
// is trusted there again. Once the folder is there again, its ledger decides, as for any mark. `probe` is a test's.
export function trackerReleased(session, { env = process.env, home, probe } = {}) {
  const mark = readDriverMark(session, { env, home });
  return mark?.released === true && missingRunFolder(mark.state, mark.run, probe) !== null;
}

// Whether `session` is held as a project run's driver (runDriver).
export const drivesRun = (session, options = {}) => runDriver(session, options) !== null;

// Whether `session` has driven a project run at any time: it holds a driver mark, whether or not the run has ended. The
// sign-off hold stays on such a session for the rest of it: `aidrian project end` ends the run and custody, and the
// run's sign-offs still come from a session the Human attends.
export const droveRun = (session, options = {}) => readDriverMark(session, options) !== null;

// The unattended mark a driver stands for, for a reader that takes one (the merge guard, `aidrian pr auto-merge`):
// { root, cwd: null, driving, state } with the run's main checkout, `root` null when it is unknown, which such a reader
// refuses on, `driving` the run, null when its mark cannot name it, so the merge guard holds the driver's merges to that
// run's budget of waived merges (waiver.mjs runOf), and `state` the state folder whose ledger pins the run's repository
// (merge-review.mjs pinnedFor), null when unknown; or null when `session` drives no run.
export function driverHold(session, options = {}) {
  const driver = runDriver(session, options);
  if (!driver) return null;
  const driving = typeof driver.run === 'string' ? driver.run : null;
  return { root: driver.project ? driver.root : null, cwd: null, driving, state: typeof driver.state === 'string' ? driver.state : null };
}
