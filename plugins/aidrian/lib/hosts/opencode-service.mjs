// The running OpenCode service, reached the way a plain process of the same account can: its record in `service.json`,
// one HTTP Basic header, and one request. This is the one copy of that transport. The service-route proof
// (scripts/opencode-service-route-proof.mjs) and the standalone history reader (opencode-history.mjs) read the message
// route through it. The handoff gate's two continue routes make their writes through serviceCall, run as this file's
// command line in a process of its own, so the credential stays in that process: the compact route its one compaction
// (opencode.mjs compactSession), and the background route its session calls (opencode-background.mjs). The calls and
// their checks share this file with the read because they are one trust boundary: every use of the service-wide header
// is here.
//
// It starts no process. Reaching a service that is already running is a file read and a request, and never
// `opencode api`, whose bare form starts a background service when none records itself.
// test/opencode-service-client.test.mjs holds this with test/launch-spy.mjs.
//
// The header is the credential: one decode recovers the password from it. readService and serviceRoute return it, by
// design, for the caller to hold and hand back to requestPage or serviceClient. A JSON dump or an inspection of the
// route shows its origin alone: its `toJSON` and its inspector, both non-enumerable, leave the header out. The header
// itself stays an ordinary property, which test/opencode-service-route.test.mjs reads as one. Past those two, it goes into the request and nowhere else: no usage
// result, thrown error or diagnostic output of this module carries it, and neither does Node's debug output for
// http, https, net or tls.
//
// The request is node:http's (node:https for an https origin) with an agent of its own, never `fetch` or the global
// agent. Node routes both of those through HTTP_PROXY and HTTPS_PROXY when NODE_USE_ENV_PROXY=1 or --use-env-proxy is
// set, and exempts no loopback address, so a service-wide header would reach whatever proxy the environment names.
// A request of its own follows no redirect either, by construction.

import { readFileSync, realpathSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { GRANT_ENV, GRANT_FOLDER_ENV, takeGrant } from '../write-grant.mjs';
import { grantKey, WRITES } from './opencode-grants.mjs';
import { readFirstCall, readTranscript } from './opencode-transcript.mjs';

// One read's bound, and the whole usage read's deadline. The deadline is raised from visitMessages' 1-second
// default, which is sized for an in-process read, to what this route needs.
export const READ_MS = 10000;
// The whole read's byte budget. It mirrors MAX_BYTES in opencode-transcript.mjs, which keeps it private: a body is
// read only while it fits in what is left of this, so no page past the budget is buffered or decoded whole.
export const MAX_BYTES = 8 * 1024 * 1024;
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096;

// Where the running service records itself, from a command's own environment alone.
export const serviceFile = (env = process.env, home = homedir()) =>
  path.join(text(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local', 'state'), 'opencode', 'service.json');

// The service's address and the one header that reaches it, or which of two things went wrong:
// `absent` when no record is there, and `unreadable` when one is there but this reader cannot use it.
// The password is a machine-local credential of the account that already owns the file, so reading it adds no
// privilege. It is service-wide, though, not scoped to one session: it authorizes every session and write route.
export function readService(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    return { failure: error?.code === 'ENOENT' ? 'absent' : 'unreadable' };
  }
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return { failure: 'unreadable' };
  }
  const { url, password } = record ?? {};
  if (!text(url) || !text(password)) return { failure: 'unreadable' };
  let origin;
  try {
    origin = new URL(url);
  } catch {
    return { failure: 'unreadable' };
  }
  // The service listens on loopback, so a record naming anything else is not this machine's own service. The check is
  // on the parsed hostname with an IPv6 address's brackets removed, which `URL` keeps there.
  const hostname = origin.hostname.replace(/^\[(?<address>.*)\]$/u, '$<address>');
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) return { failure: 'unreadable' };
  const route = { origin: origin.origin, authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
  const shown = () => ({ origin: route.origin });
  Object.defineProperties(route, { toJSON: { value: shown }, [inspect.custom]: { value: shown } });
  return { route };
}

// The route alone, or null for any record this reader cannot use.
export const serviceRoute = (file) => readService(file).route ?? null;

// The message route's path and query. The query goes through as given, in its own order: this module adds no
// parameter and drops none.
export const messagePath = (sessionID, query = {}) =>
  `/api/session/${encodeURIComponent(sessionID)}/message?${new URLSearchParams(query)}`;

// The transport: one request, a GET unless `method` says otherwise, on a connection of its own, through no proxy,
// answered in the part of fetch's shape that requestPage reads, `{ ok, status, body }`, where `body` is the response
// stream. `agent: false` is what keeps the environment's proxy off it: the global agent is the one Node gives the proxy
// to. `payload`, a string, is the request's body.
// The headers are set on the request after it is built, never passed in its options: Node's debug logger prints
// those options, the header among them, even when the connection fails. Read with the old options, NODE_DEBUG=http
// printed it on Node 22.18.0 and 24.3.0, and NODE_DEBUG=net on 24.21.0 and 26.13.0, where http alone did not.
export const send = (url, { method = 'GET', headers = {}, signal, payload }) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const request = (target.protocol === 'https:' ? https : http).request(target,
    { method, signal, agent: false },
    (response) => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
      body: response }));
  request.on('error', reject);
  for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
  request.end(payload);
});

// A body left unread is closed, not drained: a refusal's body is never read, and neither is the rest of one too large.
const discard = (body) => {
  if (typeof body?.destroy === 'function') body.destroy();
  else body?.cancel?.().catch(() => {});
};

// The body as text, or `null` the moment it passes `limit` bytes, with the stream closed there and nothing decoded.
// The stream is either Node's or a web one, so a test's `fetch` answers the same way; both are async iterables.
async function bounded(body, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) {
      discard(body);
      return null;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

// One authenticated GET, bounded by `ms`, by the caller's signal and by `limit` bytes of body. It never throws. It
// answers `{ status, page, bytes }` with the decoded body and its length in bytes, or `{ status, page: null }`: the HTTP
// status when the service refused, `too-large` when the body passed `limit`, which is never a part of the page, and
// `unreachable` when nothing usable came back. The host's error is dropped, because its message can name the address
// and the session. `call` is the transport, `send` unless a test hands it another in the same shape. `method` and
// `json`, an object sent as the JSON body, make it a write; a read sends neither.
export async function requestPage(route, pathAndQuery, { ms = READ_MS, signal, limit = MAX_BYTES, method, json } = {}, call = send) {
  const bound = AbortSignal.timeout(ms);
  const write = json === undefined ? {} : { payload: JSON.stringify(json) };
  const type = json === undefined ? {} : { 'content-type': 'application/json' };
  let response;
  try {
    response = await call(`${route.origin}${pathAndQuery}`,
      { ...(method ? { method } : {}), ...write, headers: { authorization: route.authorization, ...type }, signal: signal ? AbortSignal.any([signal, bound]) : bound });
  } catch {
    return { status: 'unreachable', page: null };
  }
  if (!response.ok) {
    discard(response.body);
    return { status: response.status, page: null };
  }
  if (!response.body) return { status: 'unreachable', page: null };
  try {
    const body = await bounded(response.body, limit);
    if (body === null) return { status: 'too-large', page: null };
    return { status: response.status, page: JSON.parse(body), bytes: Buffer.byteLength(body) };
  } catch {
    return { status: 'unreachable', page: null };
  }
}

// Why a read failed. Each is distinct from an empty history, which is a read that succeeded and found nothing.
const STATUS = { 401: 'unauthorized', 404: 'not-found' };
const failureOf = (status) => STATUS[status] ?? (['unreachable', 'too-large'].includes(status) ? status : 'refused');

// A V2 message client over the service, in the shape readClientUsage calls: `message.list(query, { signal })`.
// The reader's query reaches the route verbatim, so its ascending first page and bare-cursor pages after are the
// requests made, and a cursor never travels beside an order, which the route refuses with 400 InvalidCursorError.
// A failed request throws an Error whose message is only the reason. `failure` keeps the first reason, and
// `pages` and `bytes` say how far the read got. `bytes` is the length of the bodies as they came, which is the
// measure visitMessages spends its budget in for a body sent as compact JSON, as the service sends it. Each request
// may read only what is left of MAX_BYTES, so a page that would overspend the budget fails as `too-large` unread.
// A body that decoded is returned whatever it holds, `null` or `0` included, for the reader to judge: a failed request
// is told from it by having no byte count, never by the page's truthiness. Each call stands alone, reading nothing an
// earlier call returned, and the client keeps no page: its own state is those three counts and the first failure, so a
// dump of it carries no prompt or tool result.
export function serviceClient(route, { ms = READ_MS, call = send } = {}) {
  const client = {
    failure: null, pages: 0, bytes: 0,
    message: {
      async list({ sessionID, ...query } = {}, { signal } = {}) {
        const { status, page, bytes } = await requestPage(route, messagePath(sessionID, query),
          { ms, signal, limit: MAX_BYTES - client.bytes }, call);
        if (bytes === undefined) {
          client.failure ??= failureOf(status);
          throw new Error(failureOf(status));
        }
        client.pages += 1;
        client.bytes += bytes;
        return page;
      },
    },
  };
  return client;
}

// The reader's own stop reasons in this module's names, where they differ. A request that failed takes the client's
// reason for it; a session id the reader refused before any request is `rejected`, as a refused row is.
const STOPS = { 'session-id': 'rejected', 'page-bound': 'incomplete' };

// The session's usage as the JSON Lines session-length.mjs reads, through the shared reader, with this route's
// deadline. The budget is visitMessages' own: 20 pages and 8 MiB.
// `{ status: 'read', lines }` is a complete read, and `lines` is '' for a history with no usage in it.
// `{ status: 'failed', reason }` is every other outcome, and never zero usage. The reason is the one the reader
// reports from its own pass, through `onStop`, so nothing here replays or re-measures a page:
// - `absent` or `unreadable`: no service record this reader can use.
// - `unauthorized`, `not-found`, `refused`, `unreachable`: the request failed, as a 401, a 404, another status,
//   or no usable answer.
// - `too-large`: a page's body passed what was left of the 8 MiB budget, and was closed there unread, or the pages
//   that came passed it as the reader measures them, by serialising each again.
// - `deadline`: the read ran out of time. `aborted`: the caller's signal ended it.
// - `malformed`: a page came back without a `data` array, or with more than the 100 entries asked for, a decoded
//   `null`, `false`, `0` or `""` among them.
// - `rejected`: the reader refused a row it cannot project, such as an errored reply, on any page, with history
//   left or not, or a row whose id an earlier page already carried. With no page asked for, the session id itself.
// - `cursor-missing`: a page ended with no next cursor and no `null` for the end, so the rest cannot be asked for.
// - `cursor-repeated`: a page named a cursor an earlier page did, so the history loops.
// - `incomplete`: the reader reached its 20-page bound with a cursor left. The page that cursor names was never
//   checked, and may hold no rows at all: the route answers a cursor on a final page too, so a cursor left is a page
//   that could not be checked, not proof that history remains.
// - `error`: the reader's own name, passed on unchanged, for a throw inside its pass that none of the above names.
// `pages` and `bytes` say how far the read got.
export async function readServiceUsage(sessionID, { env = process.env, home = homedir(), ms = READ_MS, call = send,
  signal } = {}) {
  const service = readService(serviceFile(env, home));
  if (!service.route) return { status: 'failed', reason: service.failure, pages: 0, bytes: 0 };
  const client = serviceClient(service.route, { ms, call });
  let stopped;
  const lines = await readTranscript({ sessionID, ms, onStop: (reason) => { stopped = reason; }, readPage: (query, inner) =>
    client.message.list(query, { signal: signal ? AbortSignal.any([signal, inner]) : inner }) });
  const { pages, bytes } = client;
  if (lines !== null) return { status: 'read', lines, pages, bytes };
  let reason;
  if (signal?.aborted) reason = 'aborted';
  else if (stopped === 'request-failed') reason = client.failure ?? 'unreachable';
  else reason = STOPS[stopped] ?? stopped;
  return { status: 'failed', reason, pages, bytes };
}

// The session's first call's context from the first page alone (opencode-transcript.mjs readFirstCall), through the
// same service record, client, deadline and byte budget as readServiceUsage, or null on any failed read.
export async function readServiceFirst(sessionID, { env = process.env, home = homedir(), ms = READ_MS, call = send } = {}) {
  const service = readService(serviceFile(env, home));
  if (!service.route) return null;
  const client = serviceClient(service.route, { ms, call });
  return readFirstCall({ sessionID, ms, readPage: (query, signal) => client.message.list(query, { signal }) });
}

// The session calls of the handoff gate's two continue routes, by name, each checked before anything is sent. Their
// routes and bodies were read from the service's own /openapi.json on OpenCode 2.7.0 (docs/providers/opencode.md,
// § Automatic continuation and § The background route). A session id starts with `ses` and a message id with `msg_`, as
// that schema says, and both stay within the id shape every host's ids keep (fs.mjs SESSION_ID), so the gate's store can
// file them. Each shape is checked on a string alone: RegExp's test turns any other value into text first, so
// `undefined` would pass as "undefined" and a one-element array as its element.
const SESSION = /^ses[\w-]{1,125}$/u;
const MESSAGE = /^msg_[\w-]{1,124}$/u;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const TITLE = /^[\w .@:\u00b7-]{1,100}$/u;
const AGENT = /^[A-Za-z0-9][\w.:-]{0,127}$/u;
const WORD = /^[\w.:/@-]{1,128}$/u;
// The most a prompt may hold: the gate's first message is a few lines, so this bounds a request, not the brief.
const TEXT_CAP = 64 * 1024;
// The most of an answer read: every answer these calls read is one session, one message or one queued item.
const ANSWER_CAP = 1024 * 1024;
// The answers that say the service took no write: it refused the caller (401) or holds no such session (404).
const REFUSED = new Set(['unauthorized', 'not-found']);
const is = (shape, value) => typeof value === 'string' && shape.test(value);
const isFolder = (value) => typeof value === 'string' && value.length <= 4096 && path.isAbsolute(value) && !CONTROL.test(value);
const isModel = (value) => value !== null && typeof value === 'object' && is(WORD, value.id) && is(WORD, value.providerID)
  && (value.variant === undefined || is(WORD, value.variant));
// A model reference with its three fields alone, or undefined for one out of shape.
function modelOf(value) {
  if (!isModel(value)) return undefined;
  const variant = value.variant === undefined ? {} : { variant: value.variant };
  return { id: value.id, providerID: value.providerID, ...variant };
}
const timeOf = (value) => (Number.isFinite(value) ? value : null);

// What the `session` call keeps of a session: its id and folder, its agent and model when they have the shape the
// create takes, and the times its agent last started and stopped, or null.
function sessionOf(data) {
  if (!isFolder(data?.location?.directory) || !is(SESSION, data?.id)) return null;
  const model = modelOf(data.model);
  const agent = is(AGENT, data.agent) ? { agent: data.agent } : {};
  const named = model ? { model } : {};
  return { id: data.id, directory: data.location.directory, ...agent, ...named, busy: timeOf(data.time?.busy), idle: timeOf(data.time?.idle) };
}

// Each call: its check of the request, the request it makes, and what of the answer it keeps (`keep(data, request,
// page)`). Nothing else of an answer leaves this file, so a session's prompt, title or tool output never reaches the
// caller. A write, one opencode-grants.mjs names, runs only with the gate's grant for the session and key it names
// there (lib/write-grant.mjs); the two reads, `session` and `active`, need none.
const CALLS = {
  // The session as the service records it: its folder, its agent and model, and when its agent last ran and stopped.
  session: {
    valid: ({ session }) => is(SESSION, session),
    request: ({ session }) => ({ path: `/api/session/${session}` }),
    keep: sessionOf,
  },
  // The sessions whose agent runs now: every other is idle.
  active: {
    valid: () => true,
    request: () => ({ path: '/api/session/active' }),
    keep: (data) => (data !== null && typeof data === 'object' && !Array.isArray(data) ? { ids: Object.keys(data).filter((id) => is(SESSION, id)) } : null),
  },
  // The compaction of the session that runs the handoff gate. It starts no session and sends no message: `delivery:
  // "queue"` has the service compact once the session's agent finishes its current work, so the turn that ran the gate
  // ends first. The message id names the compaction, so a retry of the same request names the same one.
  compact: {
    valid: ({ session, message }) => is(SESSION, session) && is(MESSAGE, message),
    request: ({ session, message }) => ({ method: 'POST', path: `/api/session/${session}/compact`, json: { id: message, delivery: 'queue' } }),
    // The queued compaction is this session's: anything else of the answer stays here.
    keep: (data, { session }) => (is(MESSAGE, data?.id) && data.sessionID === session && data.type === 'compaction'
      ? { id: data.id, session } : null),
  },
  // A root session in `directory` under the id `id`. The service returns a session that already has that id unchanged,
  // so a retry makes no second one; the caller compares the folder it answers with the one it asked for, and reads
  // `busy`, when its agent last started, or null, to tell a session just created from one whose agent already ran.
  create: {
    valid: ({ id, directory, title, agent, model }) => is(SESSION, id) && isFolder(directory) && is(TITLE, title)
      && (agent === undefined || is(AGENT, agent)) && (model === undefined || isModel(model)),
    request: ({ id, directory, title, agent, model }) => ({ method: 'POST', path: '/api/session',
      json: { id, title, location: { directory }, ...(agent ? { agent } : {}), ...(model ? { model: modelOf(model) } : {}) } }),
    keep: (data) => (is(SESSION, data?.id) && isFolder(data?.location?.directory)
      ? { id: data.id, directory: data.location.directory, busy: timeOf(data.time?.busy) } : null),
  },
  // The first message of `session`, under the message id `message`, which starts its agent. Sending the same id again
  // returns the first message and adds none. An answer that names another session or message is out of shape.
  prompt: {
    valid: ({ session, message, text }) => is(SESSION, session) && is(MESSAGE, message) && typeof text === 'string'
      && text.length > 0 && text.length <= TEXT_CAP,
    request: ({ session, message, text }) => ({ method: 'POST', path: `/api/session/${session}/prompt`, json: { id: message, text } }),
    keep: (data, { session, message }) => (data?.id === message && data?.sessionID === session ? { id: message, session } : null),
  },
  // Stops the agent of `session` if it runs: `interrupted` is false when nothing ran.
  interrupt: {
    valid: ({ session }) => is(SESSION, session),
    request: ({ session }) => ({ method: 'POST', path: `/api/session/${session}/interrupt` }),
    keep: (data, request, page) => (typeof page?.interrupted === 'boolean' ? { interrupted: page.interrupted } : null),
  },
};

// The writes serviceCall makes, each only with a grant, and the reads, which need none.
export { WRITES };
export const READS = Object.freeze(Object.keys(CALLS).filter((op) => !WRITES.includes(op)));

// One call, `op` with `request`: `{ ok: true, ...kept }`, or `{ ok: false, reason, sent }` with the reason as
// readServiceUsage names a failed read (`absent`, `unreadable`, `unauthorized`, `not-found`, `refused`, `unreachable`,
// `too-large`), `invalid` for a call or request this file does not make, `ungranted` for a write no grant allows, and
// `malformed` for an answer out of shape. `sent` is false only when the service cannot have acted on the request:
// nothing reached it, or it answered 401 or 404 (REFUSED), refusing the caller or the session before it acts. Any other
// failed answer, a 500 or a timeout among them, may follow a write the service took, so it stays `sent: true`. Every op
// but the six in CALLS is `invalid` before the service record is read. A write needs `grant`, `{ token, folder }` of the
// single-use grant the handoff gate issued, once its checks passed, for the session and key that write names
// (lib/write-grant.mjs), and takes it before it reads the record: with none, or one used, expired or issued for another
// session, key or write, nothing is read or sent. It never throws, and nothing it returns holds the header, any part of
// the service record, or the token.
export async function serviceCall(op, request = {}, { env = process.env, home = homedir(), ms = READ_MS, call = send, grant } = {}) {
  const spec = Object.hasOwn(CALLS, op) ? CALLS[op] : null;
  if (!spec || request === null || typeof request !== 'object' || !spec.valid(request)) return { ok: false, reason: 'invalid', sent: false };
  const key = grantKey(op, request);
  if (key && !takeGrant(grant?.token, { ...key, folder: grant?.folder })) return { ok: false, reason: 'ungranted', sent: false };
  const service = readService(serviceFile(env, home));
  if (!service.route) return { ok: false, reason: service.failure, sent: false };
  const { path: route, method, json } = spec.request(request);
  const { status, page } = await requestPage(service.route, route, { ms, limit: ANSWER_CAP, method, json }, call);
  if (page === null) {
    const reason = failureOf(status);
    return { ok: false, reason, sent: !REFUSED.has(reason) };
  }
  const kept = spec.keep(page?.data, request, page);
  return kept ? { ok: true, ...kept } : { ok: false, reason: 'malformed', sent: true };
}

// The command line both routes run this file as: `node opencode-service.mjs <op> <request JSON>`, which prints
// serviceCall's answer as one line of JSON and exits 0, whatever the answer. Only the call's name and its checked
// request travel as arguments; a write's grant token and folder come in the environment (GRANT_ENV, GRANT_FOLDER_ENV),
// which this process drops before the call, and the credential is read here, from the record, and never leaves this process.
async function main([op, given]) {
  const grant = { token: process.env[GRANT_ENV], folder: process.env[GRANT_FOLDER_ENV] };
  delete process.env[GRANT_ENV];
  delete process.env[GRANT_FOLDER_ENV];
  let request;
  try {
    request = JSON.parse(given ?? '');
  } catch {
    request = null;
  }
  let answer;
  try {
    answer = await serviceCall(op, request, { grant });
  } catch {
    answer = { ok: false, reason: 'unreachable', sent: true };
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

const started = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (started) await main(process.argv.slice(2));
