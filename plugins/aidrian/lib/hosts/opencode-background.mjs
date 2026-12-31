// OpenCode's background handoff route (docs/handoff.md#the-background-route): the start, stop and listing calls the
// gate's `capabilities.handoffContinue` makes, over the running service's session routes. The gate (lib/handoff-continue.mjs)
// and its held start (lib/session-start-gate.mjs) are synchronous, as Claude Code's `claude --bg` is, so each service
// call runs as opencode-service.mjs's command line through `run`, spawnSync's shape, and its answer is the one line of
// JSON that prints. The credential is read in that process from the service's record and never comes back: what
// travels here is the call's name, its checked request and the fields serviceCall keeps of the answer.
//
// The new session's id and its first message's id are derived from the handing-off session, the first message the
// gate wrote, which holds the brief's sha256, and the claim the gate's hold took for this attempt, which is random and
// new for each, so a retry of either call within one attempt names the same ones, and the service, which returns an
// existing session or message unchanged, makes no second session and sends no second message, while each attempt the
// gate allows names new ones. A session the service already holds under that id in another folder, or whose agent
// already ran, is refused, never used.

import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GRANT_ENV, GRANT_FOLDER_ENV } from '../write-grant.mjs';
import { grantKey } from './opencode-grants.mjs';
import { runCommand } from './process.mjs';

const SERVICE = fileURLToPath(new URL('./opencode-service.mjs', import.meta.url));
// One call's bound: the service call's own 10 seconds, and the start of a node process.
const CALL_TIMEOUT = 20_000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const SESSION = /^ses[\w-]{1,125}$/u;
const TITLE = /^[\w .@:\u00b7-]{1,100}$/u;
// The longest title the service is given: the name's slug is cut to fit beside its chain, and the slug itself is kept
// whole wherever else the gate records it.
const TITLE_CAP = 100;
// A claim's id, as the gate's hold takes it (handoff-markers.mjs isStartClaimId).
const CLAIM = /^[a-f0-9]{32}$/u;
// A session id of the service's shape, checked on a string alone, since RegExp's test turns any other value into text.
const isSession = (value) => typeof value === 'string' && SESSION.test(value);
const NOT_SESSION = 'this session\'s id is not one the service names a session by';
// A service answer's reason a line may carry: a short word such as `absent` or `no-answer`.
const PLAIN_REASON = /^[a-z][a-z-]{0,39}$/u;
const isFolder = (folder) => {
  try {
    return typeof folder === 'string' && path.isAbsolute(folder) && !CONTROL.test(folder) && statSync(folder).isDirectory();
  } catch {
    return false;
  }
};
// One service call, `op` with `request`, in a process of its own: serviceCall's answer, or `{ ok: false, reason:
// 'no-answer', sent: true }` when the process gave none, since it may have sent the request before it ended. A write
// (opencode-grants.mjs) first asks the gate's `authorize(message, session)` for a single-use grant under the key that
// write names, and runs nothing without one: `{ ok: false, reason: 'ungranted', sent: false }`. The grant's token and
// folder go to that process in its environment alone (lib/write-grant.mjs), and each try of a write asks for its own.
export function serviceCallSync(op, request, { env, run = runCommand, authorize }) {
  const key = grantKey(op, request);
  let granted = {};
  if (key) {
    const grant = typeof authorize === 'function' ? authorize(key.message, key.session) : null;
    if (typeof grant?.token !== 'string' || typeof grant.folder !== 'string') return { ok: false, reason: 'ungranted', sent: false };
    granted = { [GRANT_ENV]: grant.token, [GRANT_FOLDER_ENV]: grant.folder };
  }
  const result = run(process.execPath, [SERVICE, op, JSON.stringify(request)], { timeout: CALL_TIMEOUT, env: { ...(env ?? process.env), ...granted } });
  const line = String(result?.stdout ?? '').trim().split('\n').at(-1) ?? '';
  try {
    const answer = JSON.parse(line);
    if (answer !== null && typeof answer === 'object' && typeof answer.ok === 'boolean') return answer;
  } catch {
    // No answer it can read: the process may have sent the request before it ended.
  }
  return { ok: false, reason: 'no-answer', sent: true };
}

// Whether a failed write surely did not happen: the service client says nothing it sent can have been acted on, as for
// a 401 or a 404 (opencode-service.mjs serviceCall). Any other failure, a 500, an answer too large, a timeout, a lost
// connection or an answer out of shape, may follow a write the service took.
const surelyNot = (answer) => answer.sent === false;

// The ids the start uses for the new session and its first message, from the handing-off session, the first message,
// and `claim`, the id of the claim the gate's hold took for this attempt.
function startIds(session, prompt, claim) {
  const digest = createHash('sha256').update(`aidrian background start\u0000${session}\u0000${prompt}\u0000${claim}`).digest('hex');
  return { id: `ses_aidrian${digest.slice(0, 24)}`, message: `msg_aidrian${digest.slice(24, 48)}` };
}

// The folder the service records the session `session` in, where the new session starts, and the agent and model it
// runs, which the new one starts under: { cwd, own: { agent, model } }, or { problem } naming which read failed: the
// service did not answer, or named no absolute folder of plain text. The gate's push preflight judges that folder and
// hands this answer back as `start`, or a `problem` as `unjudged`, the reason the start reports.
export function startFolder({ session, env, run = runCommand }) {
  if (!isSession(session)) return { problem: NOT_SESSION };
  const read = serviceCallSync('session', { session }, { env, run });
  if (!read.ok) return { problem: `the service did not answer which folder it records this session in${PLAIN_REASON.test(read.reason ?? '') ? ` (${read.reason})` : ''}` };
  if (typeof read.directory !== 'string' || !path.isAbsolute(read.directory) || CONTROL.test(read.directory)) return { problem: 'the service records no absolute folder of plain text for this session' };
  return { cwd: read.directory, own: { ...(read.agent ? { agent: read.agent } : {}), ...(read.model ? { model: read.model } : {}) } };
}

// Starts the session that resumes a brief, through the service: { id, session, name, cwd }, or { problem, uncertain }.
// `start` is startFolder's answer, which the gate judged; without it nothing starts, since no other folder was judged.
// `hold({ cwd, known })`, the gate's, files the pending mark that holds every session the service did not list as
// running, `known`, until the new session's own mark is written: the session is created only after it, and created
// idle, so nothing runs before its first message. `attempt()`, the gate's, answers after the hold the id of the claim
// it took, which the ids are derived from; with none, nothing is created. Then the first message, `prompt`, starts its
// agent. A create that failed starts nothing, as no message reached the session, and so does one that returns a session
// whose agent already ran. Before the first message, `identify({ id, session })`, the gate's, files the new session's
// chain floor and unattended mark; when it cannot, no message is sent. A message that failed in a way that may still
// have reached it is sent once more under the same id, and the start is uncertain unless the last try worked or both surely reached nothing. The session is named
// `<slug> · <chain>`, its slug cut so the name fits the service's 100 characters.
export function startBackground({ session, slug, chain, env, prompt, hold, identify, attempt, start, unjudged, run = runCommand, authorize }) {
  if (!isSession(session)) return { problem: NOT_SESSION };
  const place = start;
  if (!place) return { problem: typeof unjudged === 'string' && unjudged !== '' ? unjudged : 'the gate passed no folder its push preflight judged, so no folder is known to start the new one in' };
  // The service creates a session in a folder that is not there, so the start checks it first.
  if (!isFolder(place.cwd)) return { problem: `the folder ${JSON.stringify(place.cwd)} is not a folder on this machine, so no session was started in it` };
  // The gate's slug and chain always fit the title's shape; a caller that passes others starts nothing.
  const suffix = ` · ${chain}`;
  const name = `${String(slug).slice(0, Math.max(0, TITLE_CAP - suffix.length))}${suffix}`;
  if (!TITLE.test(name)) return { problem: `the session name ${JSON.stringify(name)} is not one the service is given` };
  const active = serviceCallSync('active', {}, { env, run });
  const known = active.ok ? active.ids : undefined;
  if (typeof hold !== 'function' || !hold({ cwd: place.cwd, known })) {
    return { problem: 'the gate could not record the pending mark that holds the new session as unattended until its own mark is written' };
  }
  const claim = typeof attempt === 'function' ? attempt() : null;
  if (typeof claim !== 'string' || !CLAIM.test(claim)) {
    return { problem: 'the gate named no claim of this attempt to derive the new session\'s id from, so none was created', uncertain: false };
  }
  const { id, message } = startIds(session, prompt, claim);
  const ask = { id, directory: place.cwd, title: name, ...(place.own ?? {}) };
  const created = retried(() => serviceCallSync('create', ask, { env, run, authorize }));
  if (!created.ok) return { problem: `the service did not create the new session (${created.reason})`, uncertain: false };
  if (created.id !== id || created.directory !== place.cwd) {
    return { problem: `the service already holds a session under the id ${id} in another folder, so none was started`, uncertain: false };
  }
  // A session created now is idle and never ran: one whose agent ran is an earlier start's, and a message to it starts nothing new.
  if (created.busy !== null && created.busy !== undefined) {
    return { problem: `the service already holds a session under the id ${id} whose agent already ran, so none was started`, uncertain: false };
  }
  // The new session's floor and mark, filed while the pending mark holds it and before its agent can run: a first
  // message whose answer is lost then leaves a session that reads its chain floor and is held as unattended.
  if (typeof identify !== 'function' || !identify({ id, session: id })) {
    return { problem: `the gate could not record the chain floor and unattended mark of the new session ${id}, so no message was sent to it`, uncertain: false };
  }
  const sent = retried(() => serviceCallSync('prompt', { session: id, message, text: prompt }, { env, run, authorize }));
  // Residual (PR #1450): uncertain keeps no start record, so custody, which needs the parent's start record naming the
  // session (project-run-guard.mjs custody), never moves to it. The floor and mark already filed under id hold the
  // session for their 30 days each, since no humanPrompt reader lifts the mark when someone types into it, and the kept
  // launch claim never expires: the Human removes it by hand (docs/handoff.md, Recovering an unresolved start).
  if (!sent.ok) return { problem: `the service did not take the new session's first message (${sent.reason})`, uncertain: !surelyNot(sent) };
  return { id, session: id, name, cwd: place.cwd };
}

// A write, and the same write once more when its answer leaves open whether it happened: both name the same ids. A
// second try that fails keeps the first's doubt, even when it surely sent nothing itself, as when no grant was issued.
function retried(write) {
  const first = write();
  if (first.ok || surelyNot(first)) return first;
  const second = write();
  return second.ok ? second : { ...second, sent: true };
}

// Stops the agent of the started session `id`: whether the service answered, whether or not anything ran.
export function stopBackground({ id, env, run = runCommand, authorize }) {
  return isSession(id) && serviceCallSync('interrupt', { session: id }, { env, run, authorize }).ok;
}

// Whether the session a start record names runs no more: true when the service no longer holds it, or holds it idle
// after its agent ran, its last stop after its last start; false while it runs or before its agent first ran; null
// when the service gives no answer. Only true lets the gate start another session for the same handing-off session.
export function sessionEnded({ id, session, env, run = runCommand }) {
  const own = isSession(session) ? session : id;
  if (!isSession(own)) return null;
  const read = serviceCallSync('session', { session: own }, { env, run });
  if (!read.ok) return read.reason === 'not-found' ? true : null;
  const active = serviceCallSync('active', {}, { env, run });
  if (!active.ok) return null;
  if (active.ids.includes(own)) return false;
  return Number.isFinite(read.busy) && Number.isFinite(read.idle) && read.idle >= read.busy;
}

// How the Human opens the session `id`: OpenCode's `--session` flag continues a session by its id (read from
// `opencode --help` on 2.7.0).
export const attachCommand = ({ id }) => `opencode --session ${id}`;
export const attachLine = ({ id }) => `\`${attachCommand({ id })}\` opens it`;
// How the Human stops a session the gate could not stop: this host has no command that stops one.
export const stopLine = ({ id }) => `\`${attachCommand({ id })}\` opens it, where its work can be stopped`;
// How the Human finds a session a start may have made, when the gate cannot name it.
export const findLine = () => '`opencode session list` lists the sessions of this project, newest first, and `opencode --session <id>` opens one';
