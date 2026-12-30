// The guard receipt: the one piece of evidence a tool guard leaves behind that it judged a call in this session.
// A guard writes `<state root>/guard-receipts/<root session id>.json` on each call it judged, and `readGuardReceipt`
// says which of five states that session is in. It names no host, forge, or tracker: any host whose guards are
// conditional publishes the setup claim below, and only a host adapter with nothing stronger to say reads the receipt
// (`capabilities.mergeGuardReceipt`). A host whose guards are unconditional publishes nothing, writes no receipt, and
// says so with an affirmative capability instead.
//
// What it can honestly claim, and nothing beyond it: a guard of this installed copy, registered by the setup now
// running, judged a call of this session or of a descendant whose ancestry walk finished, within LIVE_MS. It does not
// claim the guards are still registered, that they will fire on the next call, or that every call of this session went
// through one. A descendant's judged call refreshes the root's record, because a bridge files a call under the root
// session; a call whose ancestry walk did not finish files under the calling session, where no reader of the root's
// receipt looks, which is fail-closed and must stay that way.
//
// THE SETUP BINDING, which is what makes this more than a session-lifetime sticker. A bridge mints an identifier for
// each setup and publishes it, with the claim only it can make, to the processes it runs the guards as and to the
// shells the session itself runs commands in, and only after both the blocking tool hook and the shell callback
// registered. A reader
// accepts a record only when the identifier the record carries equals the one its own environment carries. So:
//   - a setup where the plugin never loaded, or whose blocking hook or shell callback was refused, publishes nothing,
//     writes no receipt, and matches none;
//   - a host restart into such a setup leaves the resumed session its id and its old record, and the record no longer
//     matches. Keyed by the session alone, the record would have outlived the setup it attests and read `live` with no
//     guard registered anywhere, which is the one state in which this mechanism would assert something false rather
//     than something weak.
// THE IDENTIFIER IS NOT A SECRET, and must never be described as one. Its only job is telling one setup from another.
// A reader that takes a match for integrity has misread it: see NO TOKEN and CONTAINMENT below.
//
// THE CLAIM is the bridge's, never the guard's. It carries the host's own version and the sha256 of each merge-guard
// script as the bridge read it at setup, and it reaches a guard's process through an environment only the host process
// writes. A guard child never hashes itself: a script attesting to its own bytes proves nothing. The reader re-hashes
// each named script on disk and demands equality, which closes a guard downgraded or edited inside one session.
//
// The reader fails closed, and every state but `live` refuses. That is the mirror of the unattended mark, which fails
// open into "unattended" because that is its refusing answer; both fail toward the answer that refuses the merge, and
// that symmetry is why neither can be made unsound by a read that goes wrong. On OpenCode the symmetry is also
// host-local rather than structural: "unattended" is stricter there only because `capabilities.judgeDispatch` is
// absent, which is what keeps a forged receipt from composing with the round-cap, residual and security stand-ins. No
// host may declare `judgeDispatch` beside a receipt without a fresh security pass.
//
// The five states stay distinguishable, because they are different facts and a caller words them differently:
//   - `absent`: no record, or one whose claim does not name every merge-guard script. Nothing attested.
//   - `foreign`: a record this setup does not back. Its `cause` says which of four, and must be said, or a restart, a
//     shell created before the plugin's setup, and an edited guard are indistinguishable to whoever must fix it:
//     `no-setup`, the asking process carries no identifier at all, which is the restart-without-the-plugin case and
//     the pre-setup shell, and which is read before the file, so a process with no identifier of its own is told that
//     rather than told about a record it would have refused anyway; `other-setup`, another setup's identifier; `install`, another installed copy or another
//     plugin version, which is also what a legitimate mid-session plugin upgrade reads until the next setup rewrites
//     the record, and that will look like a bug the first time someone meets it; `digest`, a named guard script whose
//     bytes on disk are no longer the ones the setup read.
//   - `stale`: a record of this setup, outside the window. The guards fired, and have not fired lately.
//   - `unreadable`: a record is there and this reader refuses it. Never to be worded as "guards are off on this host":
//     that would report the layer below in words, and it is the one state that says nothing about the guards at all.
//   - `live`: a guard of this setup judged a call within LIVE_MS.
// EVERY STATE BUT `live` IS UNEXEMPTABLE. No caller may carve out a legitimately refusing receipt, however good the
// reason. The candidate is already in this repository: `opencode/environment.mjs` records that a shell on another
// machine reaches the create callback with no PATH of its own, so such a shell gets no identifier, reads `foreign`
// with cause `no-setup`, and must stay refused. The first carve-out is exactly the defect that closed #1205, where a
// key had to stay permissive for a degraded reader and so told a failed read from no evidence at all by guessing.
// Here every refusing state costs only availability, and the cost falls on the agent, so collapsing them onto refuse
// is free and must stay free.
//
// The guard never reads a receipt. A guard that read one to decide whether to enforce would be a self-referential off
// switch: plant a record, and the guard that would have refused the call stands down. The guards write; nothing in the
// write path reads.
//
// NO TOKEN, and the reason is structural rather than a fact about any one operating system. The party that verifies a
// receipt is the `aidrian` command running in a shell of the session it judges, so any secret sufficient to verify is one
// the model can read: an HMAC is self-defeating, and a signature the model cannot forge would need a public key pinned
// where the model cannot write, which a machine where the host service and the shell tool share one uid does not
// provide. The environment of a sibling process is not the reason: on darwin 25.6.0 `ps -E` prints no environment for
// a same-uid sibling, and a guard's child is spawned with piped stdio, which no sibling shell reads on either system.
// An argument resting on that fact would be reopened on the fact.
//
// NOTHING PREVENTS THE SESSION FROM WRITING THIS FILE, and no write guard is registered over the folder. No write rule
// covers the state root at all, and the route that would enforce one is the very route whose registration this record
// is evidence of, so a guard here would read as a protection that one shared uid cannot provide. The store discipline
// below is for accidents and for other users, not for the model: see CONTAINMENT beside the write.
//
// HOW MERGE DELIVERY IS WORDED, beside that containment note because it is the same subject read the other way round.
// `mergeGuardDelivery` below is THE ONE PLACE the vocabulary `unconditional` | `configured` | `none` lives, and every
// text a session receives about merging on its host keys on it, so one host cannot be told two different things by two
// surfaces. It SELECTS TEXT AND PERMITS NOTHING: it reads no record, no state and no digest, only whether this process
// carries a setup identifier at all, which the paragraph above already calls not a secret and granting nothing. A
// session that forges the identifier in its own environment changes which sentence it is shown and gains not one row of
// the merge gate, which still asks the reader above for a state. Permission stays where it is: `pr-auto-merge.mjs`
// reads a state from `hostGuardReceipt`, and no caller may take a word from here for one.

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { pluginVersion } from './plugin-manifest.mjs';
import { processUid, readOwnFile, SESSION_ID } from './fs.mjs';
import { stateRoot } from './state-root.mjs';

export const RECEIPT_FOLDER = 'guard-receipts';
// The variables a bridge publishes its setup by: the identifier, which also reaches every shell of the session, and
// the claim, `{ host, scripts }`, as JSON, which reaches the guards' processes alone. Both are the plugin's own and
// name no host, so a second bridge host publishes the same two. `plugins/aidrian/opencode/environment.mjs` holds the
// same names and the same script list, because the bridge imports no module that is not a leaf of built-ins;
// `test/guard-receipt-bridge.test.mjs` holds the two sides in step.
export const GUARD_SETUP_VAR = 'AIDRIAN_GUARD_SETUP';
export const GUARD_CLAIM_VAR = 'AIDRIAN_GUARD_CLAIM';
// The guard scripts a merge passes through, which a setup's claim must name both of: the Bash rules, which hold the
// merge guard for a shell command, and the GitHub hook, which holds it for a connector's merge call. A setup that
// registered one and not the other judges only half the ways to merge, so its receipt attests nothing.
export const MERGE_GUARD_SCRIPTS = Object.freeze(['hook-bash.mjs', 'hook-mcp-github.mjs']);
// How long a fired guard vouches for a session. The merge command is itself a judged Bash call, so on a healthy setup
// the record a reader finds is seconds old; this window governs only the cases where no guard judged that call, and in
// those the record is absent or stale by far more than ten minutes. Narrowing it buys nothing against a forger, and
// costs refusals in a session that spent a while reading. The restart case is closed by the setup binding, not here.
export const LIVE_MS = 10 * 60 * 1000;
// A record past this age goes when a session's first judged call writes one. Shorter than the origins' 30 days: a
// receipt older than the window is worthless to every reader, and the folder takes one record a session.
const STALE_DAYS = 7;
export const MAX_BYTES = 4 * 1024;
// This installed copy of the plugin, which `base` records: a receipt a checkout's copy wrote is not read as the
// installed one's, and the other way round.
export const INSTALL_BASE = path.resolve(import.meta.dirname, '..');

// The receipts folder under the state root `env` names.
export const receiptFolder = (env = process.env) => path.join(stateRoot(env), RECEIPT_FOLDER);

const recordName = (session) => (typeof session === 'string' && SESSION_ID.test(session) ? `${session}.json` : null);

// The setup identifier `env` carries, or null for an environment that carries none, which matches no record.
const setupOf = (env) => (typeof env?.[GUARD_SETUP_VAR] === 'string' && env[GUARD_SETUP_VAR] !== '' ? env[GUARD_SETUP_VAR] : null);

// The setup's claim as `env` carries it, `{ host, scripts }`, or null for one that carries none it can read. A guard
// copies it into the record as it came: it is the bridge's statement, and the guard adds nothing of its own to it.
function claimOf(env) {
  try {
    const { host, scripts } = JSON.parse(env?.[GUARD_CLAIM_VAR] ?? 'null') ?? {};
    const named = scripts !== null && typeof scripts === 'object' && !Array.isArray(scripts);
    const version = typeof host === 'string' ? host : 'unknown';
    return named ? { host: version, scripts } : null;
  } catch {
    return null;
  }
}

// This copy's version, read once: a process cannot outlive its own manifest, and the read is on the path of every
// judged call. Null when the manifest cannot be read, which no record then matches.
let ownVersion;
function version() {
  if (ownVersion === undefined) {
    try {
      ownVersion = pluginVersion();
    } catch {
      ownVersion = null;
    }
  }
  return ownVersion;
}

// The sha256 of `file`, hex, or null when it cannot be read.
function digestOf(file) {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

// Whether no file is at `file`: false when the disk cannot say, so a record the reader cannot even stat reads as
// present and therefore unreadable, never as absent.
function absent(file) {
  try {
    lstatSync(file);
    return false;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

const verdict = (state, cause = null, at = null) => ({ state, cause, at });

// The state of the claim `scripts` the record carries, read against the scripts on disk now, in the order the states
// are defined in: a named script whose bytes changed is `foreign` with cause `digest`, and a claim that does not name
// both merge-guard scripts is `absent`, since such a setup judged only part of the ways to merge. Null when it holds.
function claimProblem(scripts) {
  for (const [name, digest] of Object.entries(scripts)) {
    const file = path.join(INSTALL_BASE, 'scripts', path.basename(name));
    if (typeof digest !== 'string' || digestOf(file) !== digest) return verdict('foreign', 'digest');
  }
  return MERGE_GUARD_SCRIPTS.every((name) => typeof scripts[name] === 'string') ? null : verdict('absent');
}

// The state of the record `name` in `folder`, as the marker store reads its own files (handoff-markers.mjs
// readOwnFile): opened no-follow and non-blocking, a regular file owned by `uid`, within MAX_BYTES, and mode 0600. A
// link, a named pipe, another user's file, one others may read or write, junk, or a record with no time is
// `unreadable`.
function receiptIn(folder, name, { now, uid, setup }) {
  // The asking process's own identifier is read before the file, because when both facts hold the process's is the
  // actionable one: a shell carrying no identifier that also meets junk, or a record others may read, is a shell
  // opened before the plugin's setup or a session resumed after a restart, and `unreadable` would send whoever must
  // fix it to the file. Both answers refuse, so only the diagnosis turns on this order. It also spares the common
  // path - an install that routes no guard, where nothing publishes an identifier - an untrusted file read.
  if (setup === null) return verdict('foreign', 'no-setup');
  const file = path.join(folder, name);
  const read = readOwnFile(file, { cap: MAX_BYTES, uid });
  if (read === null) return verdict(absent(file) ? 'absent' : 'unreadable');
  if (Number.isInteger(uid) && (read.stat.mode & 0o077) !== 0) return verdict('unreadable');
  let value;
  try {
    value = JSON.parse(read.text);
  } catch {
    return verdict('unreadable');
  }
  if (!Number.isFinite(value?.at)) return verdict('unreadable');
  if (value.setup !== setup) return verdict('foreign', 'other-setup');
  if (value.version !== version() || value.base !== INSTALL_BASE) return verdict('foreign', 'install');
  const scripts = value.scripts !== null && typeof value.scripts === 'object' && !Array.isArray(value.scripts) ? value.scripts : {};
  const problem = claimProblem(scripts);
  if (problem) return problem;
  // The window has one edge, not two. A guard writes its own time and a reader runs after it, so on one clock no
  // healthy record is ever ahead of `now`; a record that is, is a sign of a clock nobody can read, and `stale` is the
  // refusing answer for it. Admitting LIVE_MS ahead as well would make the effective window twice as wide wherever a
  // clock runs fast, which is width a forger gets for free and a healthy setup never needs.
  const live = value.at <= now && now - value.at <= LIVE_MS;
  return verdict(live ? 'live' : 'stale', null, value.at);
}

// The state of `session`'s receipt, `{ state, cause, at }`, where `state` is `live`, `stale`, `foreign`, `absent`, or
// `unreadable`, `cause` names which of the four `foreign` cases applies and is null otherwise, and `at` is null for
// every state but `live` and `stale`. Never throws: every failure it cannot read through is a state that refuses.
export function readGuardReceipt(session, { env = process.env, now = Date.now(), uid = processUid() } = {}) {
  try {
    const name = recordName(session);
    return name === null ? verdict('absent') : receiptIn(receiptFolder(env), name, { now, uid, setup: setupOf(env) });
  } catch {
    return verdict('unreadable');
  }
}

// The state of `session`'s receipt under `host`, by `capabilities.mergeGuardReceipt`: the host declares whether its
// guards write one, and the read is here, because a host adapter may import only leaf modules of Node's built-ins
// (test/host-coupling.test.mjs) and a store that finds the state root is no leaf. A host that declares none has none,
// which is `absent`: a refusing state, so this wrapper permits nothing for a host whose guards are unconditional and
// whose adapter says so with `mergeGuard` instead.
export function hostGuardReceipt(host, { env = process.env, session, now = Date.now() } = {}) {
  if (!writesGuardReceipt(host)) return verdict('absent');
  return readGuardReceipt(session, { env, now });
}

// Whether `host`'s guards write a guard receipt at all, which is the whole of what `capabilities.mergeGuardReceipt`
// declares. It is a predicate here rather than a capability read at each call site for the reason the declaration's own
// name makes necessary: `mergeGuardReceipt: true` reads like "a receipt exists", and a caller writing
// `capabilities.mergeGuardReceipt === true` for itself would be one line away from taking that weak declaration for the
// strong claim, which is exactly the misreading that kept `mergeGuard` from being flipped. So the declaration is read
// in this module and nowhere else, and a caller that needs to know asks this and reads a state from the wrapper above.
// `test/merge-receipt-row.test.mjs` holds the rule.
export const writesGuardReceipt = (host) => host?.capabilities?.mergeGuardReceipt === true;

// How `host` delivers the merge guard, as the one word every text a session receives about merging keys on
// (HOW MERGE DELIVERY IS WORDED, at the head of this file):
//   - `unconditional`: the host declares `capabilities.mergeGuard`, so every session of it runs the guard.
//   - `configured`: a receipt host whose bridge published a setup to this process, so the merge gate's host row is
//     answerable here and a configuration, not this function, decides what it answers.
//   - `none`: everything else, which is the fail-closed answer and the one an unknown host gets.
// The unconditional capability is checked first, so a host that declares it is never described by the weaker claim.
// It reads no record, no state and no digest: a `configured` answer says a setup published an identifier to this
// environment, nothing about any guard having judged anything, and it permits nothing at all. Whether a merge may
// happen is `hostGuardReceipt`'s state, read at the gate and nowhere else.
export function mergeGuardDelivery(host, { env = process.env } = {}) {
  if (host?.capabilities?.mergeGuard === true) return 'unconditional';
  if (writesGuardReceipt(host) && setupOf(env) !== null) return 'configured';
  return 'none';
}


// The receipts folder, made the user's alone, swept of records past their age when `sweep`, or null when it is a
// symlink, not a folder, or another user's, as lib/session-origins.mjs ownFolder makes the origins folder. Throws when
// it cannot be made.
function ownFolder(env, now, sweep) {
  const folder = receiptFolder(env);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  const uid = processUid();
  if (!stat.isDirectory() || (Number.isInteger(uid) && stat.uid !== uid)) return null;
  if ((stat.mode & 0o077) !== 0) chmodSync(folder, 0o700);
  if (sweep) pruneStale(folder, now);
  return folder;
}

// Records that a guard judged a call of `session` at `now`, under the setup `env` names, with that setup's claim as it
// came. Returns the record's file, or null when nothing was written: a bad id, an environment that names no setup or
// no claim, a folder that is a link or another user's, or a write the disk refuses. Never throws, because this runs
// inside a hook, and a hook never breaks a session. An environment with no setup writes nothing at all, so a host
// whose guards are unconditional pays not one syscall for a record nothing reads.
//
// CONTAINMENT, recorded here rather than in a doc nobody reads beside the write: nothing makes this record unforgeable
// by the model whose calls it authorizes. A host service and its shell tool run as one uid, so a session that can run
// a command can write this file. It is a discipline boundary, not a security boundary. It earns its place on two
// grounds, and loses it if either stops holding: it only ever permits, never refuses, so a receipt that cannot be
// written costs a caller nothing but a refusal it would have had anyway; and a forged receipt buys exactly one row of
// the auto-merge gate, while the team `allow` at the base branch, the per-machine switch in the project's git-ignored
// local config, merge trust, the review record, the paths gate and `fromProjects` all still stand on their own.
export function noteGuardFiring(session, { env = process.env, now = Date.now() } = {}) {
  try {
    const name = recordName(session);
    const setup = setupOf(env);
    const claim = claimOf(env);
    if (name === null || setup === null || claim === null) return null;
    const folder = ownFolder(env, now, absent(path.join(receiptFolder(env), name)));
    if (!folder) return null;
    return writeRecord(folder, name, { at: now, setup, version: version(), base: INSTALL_BASE, host: claim.host, scripts: claim.scripts });
  } catch {
    return null;
  }
}

// Writes `value` to `<folder>/<name>`, owner-only, through a random temporary file created only where nothing is, then
// a rename; a failed rename deletes the temporary file. As lib/session-origins.mjs writeRecord. The record is written
// whole every time and holds no accumulated state, so two writers of one session need no reservation between them: the
// rename makes each write atomic, and a reader sees one writer's whole record, never a torn one.
function writeRecord(folder, name, value) {
  const file = path.join(folder, name);
  const temporary = path.join(folder, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The sweep removes it later.
    }
    throw error;
  }
  return file;
}

// Deletes what in `folder` was last changed more than STALE_DAYS before `now`: records and temporary files left behind.
// Never throws.
function pruneStale(folder, now) {
  for (const name of readdirSync(folder)) {
    try {
      const file = path.join(folder, name);
      if (now - lstatSync(file).mtimeMs > STALE_DAYS * 24 * 60 * 60 * 1000) unlinkSync(file);
    } catch {
      // Gone already.
    }
  }
}
