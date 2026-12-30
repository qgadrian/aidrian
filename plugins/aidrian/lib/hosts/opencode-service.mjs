// The running OpenCode service, read the way a plain process of the same account can: its record in `service.json`,
// one HTTP Basic header, and one GET of the message route. This is the one copy of that read. The service-route proof
// (scripts/opencode-service-route-proof.mjs) and the standalone history reader (opencode-history.mjs) are its callers.
//
// It starts no process. Reading a service that is already running is a file read and a request, and never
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

import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { readTranscript } from './opencode-transcript.mjs';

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

// The transport: one GET on a connection of its own, through no proxy, answered in the part of fetch's shape that
// requestPage reads, `{ ok, status, body }`, where `body` is the response stream. `agent: false` is what keeps the
// environment's proxy off it: the global agent is the one Node gives the proxy to.
// The headers are set on the request after it is built, never passed in its options: Node's debug logger prints
// those options, the header among them, even when the connection fails. Read with the old options, NODE_DEBUG=http
// printed it on Node 22.18.0 and 24.3.0, and NODE_DEBUG=net on 24.21.0 and 26.13.0, where http alone did not.
export const send = (url, { headers = {}, signal }) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const request = (target.protocol === 'https:' ? https : http).request(target,
    { method: 'GET', signal, agent: false },
    (response) => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
      body: response }));
  request.on('error', reject);
  for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
  request.end();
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
// and the session. `call` is the transport, `send` unless a test hands it another in the same shape.
export async function requestPage(route, pathAndQuery, { ms = READ_MS, signal, limit = MAX_BYTES } = {}, call = send) {
  const bound = AbortSignal.timeout(ms);
  let response;
  try {
    response = await call(`${route.origin}${pathAndQuery}`,
      { headers: { authorization: route.authorization }, signal: signal ? AbortSignal.any([signal, bound]) : bound });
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
// The client also keeps what stopReason needs to say why the reader stopped on a page that came back: the last page,
// and the ids and cursors of the pages before it.
export function serviceClient(route, { ms = READ_MS, call = send } = {}) {
  const client = {
    failure: null, pages: 0, bytes: 0, last: null, measured: 0, ids: new Set(), cursors: new Set(),
    message: {
      async list({ sessionID, ...query } = {}, { signal } = {}) {
        const { status, page, bytes } = await requestPage(route, messagePath(sessionID, query),
          { ms, signal, limit: MAX_BYTES - client.bytes }, call);
        if (!page) {
          client.failure ??= failureOf(status);
          throw new Error(failureOf(status));
        }
        // The reader asked again, so it took every row and the cursor of the page before.
        if (client.last) {
          for (const message of client.last.data) client.ids.add(message.id);
          client.cursors.add(client.last.cursor.next);
        }
        client.pages += 1;
        client.bytes += bytes;
        client.measured += Buffer.byteLength(JSON.stringify(page));
        client.last = page;
        return page;
      },
    },
  };
  return client;
}

// visitMessages' page size, which opencode-transcript.mjs keeps private, as it does MAX_BYTES.
const PAGE = 100;

// Why the reader stopped on a page the client served, in the order visitMessages checks it: the page's shape, the byte
// budget as it measures it, each row, and then the cursor. A row is checked by handing that page alone, as the last
// one, to the same reader, and by the ids of the pages before it, so the rule it applies is its own.
// A cursor that is a fresh non-empty string, on a page whose rows it took, leaves only the page bound as the stop: the
// deadline, the one other, is settled before this is asked. No page at all is a session id the reader refused.
async function stopReason(client, sessionID) {
  const { last } = client;
  if (!last) return 'rejected';
  if (!Array.isArray(last.data) || last.data.length > PAGE) return 'malformed';
  if (client.measured > MAX_BYTES) return 'too-large';
  if (last.data.some(message => client.ids.has(message?.id))) return 'rejected';
  const alone = await readTranscript({ sessionID, readPage: async () => ({ data: last.data, cursor: { next: null } }) });
  if (alone === null) return 'rejected';
  const cursor = last.cursor?.next;
  if (typeof cursor !== 'string' || !cursor) return 'cursor-missing';
  if (client.cursors.has(cursor)) return 'cursor-repeated';
  return 'incomplete';
}

// The session's usage as the JSON Lines session-length.mjs reads, through the shared reader, with this route's
// deadline. The budget is visitMessages' own: 20 pages and 8 MiB.
// `{ status: 'read', lines }` is a complete read, and `lines` is '' for a history with no usage in it.
// `{ status: 'failed', reason }` is every other outcome, and never zero usage:
// - `absent` or `unreadable`: no service record this reader can use.
// - `unauthorized`, `not-found`, `refused`, `unreachable`: the request failed, as a 401, a 404, another status,
//   or no usable answer.
// - `too-large`: a page's body passed what was left of the 8 MiB budget, and was closed there unread, or the pages
//   that came passed it as the reader measures them, by serialising each again.
// - `deadline`: the read ran out of time. `aborted`: the caller's signal ended it.
// - `malformed`: a page came back without a `data` array, or with more than the 100 entries asked for.
// - `rejected`: the reader refused a row it cannot project, such as an errored reply, on any page, with history
//   left or not, or a row whose id an earlier page already carried. With no page asked for, the session id itself.
// - `cursor-missing`: a page ended with no next cursor and no `null` for the end, so the rest cannot be asked for.
// - `cursor-repeated`: a page named a cursor an earlier page did, so the history loops.
// - `incomplete`: the reader reached its 20-page bound with a cursor left, so history remains.
// `pages` and `bytes` say how far the read got.
export async function readServiceUsage(sessionID, { env = process.env, home = homedir(), ms = READ_MS, call = send,
  signal } = {}) {
  const service = readService(serviceFile(env, home));
  if (!service.route) return { status: 'failed', reason: service.failure, pages: 0, bytes: 0 };
  const client = serviceClient(service.route, { ms, call });
  const started = performance.now();
  const lines = await readTranscript({ sessionID, ms, readPage: (query, inner) =>
    client.message.list(query, { signal: signal ? AbortSignal.any([signal, inner]) : inner }) });
  const { pages, bytes } = client;
  if (lines !== null) return { status: 'read', lines, pages, bytes };
  // Time first: a request the reader abandons at its deadline fails after this point, so its reason is no cause.
  let reason;
  if (signal?.aborted) reason = 'aborted';
  else if (performance.now() - started >= ms) reason = 'deadline';
  else reason = client.failure ?? await stopReason(client, sessionID);
  return { status: 'failed', reason, pages, bytes };
}
