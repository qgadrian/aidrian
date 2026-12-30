// The running OpenCode service, read the way a plain process of the same account can: its record in `service.json`,
// one HTTP Basic header, and a `fetch` of the message route. This is the one copy of that read. The service-route proof
// (scripts/opencode-service-route-proof.mjs) and the standalone history reader (opencode-history.mjs) are its callers.
//
// It starts no process. Reading a service that is already running is a file read and a request, and never
// `opencode api`, whose bare form starts a background service when none records itself.
// test/opencode-service-client.test.mjs holds this with test/launch-spy.mjs.
//
// The header is the credential: one decode recovers the password from it. It goes into the request and nowhere
// else, so no value this module returns, throws or writes carries it.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { readTranscript } from './opencode-transcript.mjs';

// One read's bound, and the whole usage read's deadline. The deadline is raised from visitMessages' 1-second
// default, which is sized for an in-process read, to what this route needs.
export const READ_MS = 10000;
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
  return { route: { origin: origin.origin,
    authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` } };
}

// The route alone, or null for any record this reader cannot use.
export const serviceRoute = (file) => readService(file).route ?? null;

// The message route's path and query. The query goes through as given, in its own order: this module adds no
// parameter and drops none.
export const messagePath = (sessionID, query = {}) =>
  `/api/session/${encodeURIComponent(sessionID)}/message?${new URLSearchParams(query)}`;

// One authenticated GET, bounded by `ms` and by the caller's signal. It never throws. It answers
// `{ status, page }` with the decoded body, or `{ status, page: null }`: the HTTP status when the service refused,
// and `unreachable` when nothing usable came back. The host's error is dropped, because its message can name the
// address and the session.
export async function requestPage(route, pathAndQuery, { ms = READ_MS, signal } = {}, call = fetch) {
  const bound = AbortSignal.timeout(ms);
  let response;
  try {
    response = await call(`${route.origin}${pathAndQuery}`,
      { headers: { authorization: route.authorization }, signal: signal ? AbortSignal.any([signal, bound]) : bound });
  } catch {
    return { status: 'unreachable', page: null };
  }
  if (!response.ok) return { status: response.status, page: null };
  try {
    return { status: response.status, page: await response.json() };
  } catch {
    return { status: 'unreachable', page: null };
  }
}

// Why a read failed. Each is distinct from an empty history, which is a read that succeeded and found nothing.
const STATUS = { 401: 'unauthorized', 404: 'not-found' };
const failureOf = (status) => STATUS[status] ?? (status === 'unreachable' ? 'unreachable' : 'refused');

// A V2 message client over the service, in the shape readClientUsage calls: `message.list(query, { signal })`.
// The reader's query reaches the route verbatim, so its ascending first page and bare-cursor pages after are the
// requests made, and a cursor never travels beside an order, which the route refuses with 400 InvalidCursorError.
// A failed request throws an Error whose message is only the reason. `failure` keeps the first reason, and
// `pages`, `bytes` and `more` say how far the read got. `bytes` is the length of the decoded body as JSON, the same
// measure visitMessages spends its budget in.
export function serviceClient(route, { ms = READ_MS, call = fetch } = {}) {
  const client = {
    failure: null, pages: 0, bytes: 0, more: false,
    message: {
      async list({ sessionID, ...query } = {}, { signal } = {}) {
        const { status, page } = await requestPage(route, messagePath(sessionID, query), { ms, signal }, call);
        if (!page) {
          client.failure ??= failureOf(status);
          throw new Error(failureOf(status));
        }
        client.pages += 1;
        client.bytes += Buffer.byteLength(JSON.stringify(page));
        client.more = page?.cursor?.next !== null;
        return page;
      },
    },
  };
  return client;
}

// The session's usage as the JSON Lines session-length.mjs reads, through the shared reader, with this route's
// deadline. The budget is visitMessages' own: 20 pages and 8 MiB.
// `{ status: 'read', lines }` is a complete read, and `lines` is '' for a history with no usage in it.
// `{ status: 'failed', reason }` is every other outcome, and never zero usage:
// - `absent` or `unreadable`: no service record this reader can use.
// - `unauthorized`, `not-found`, `refused`, `unreachable`: the request failed, as a 401, a 404, another status,
//   or no usable answer.
// - `deadline`: the read ran out of time. `aborted`: the caller's signal ended it.
// - `incomplete`: the reader stopped with more history left, which is its page or byte budget, or a page it refused.
//   `pages` and `bytes` say how far it got.
// - `rejected`: every page came back and the reader still refused the history, for a row it cannot project.
export async function readServiceUsage(sessionID, { env = process.env, home = homedir(), ms = READ_MS, call = fetch,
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
  else reason = client.failure ?? (client.more ? 'incomplete' : 'rejected');
  return { status: 'failed', reason, pages, bytes };
}
