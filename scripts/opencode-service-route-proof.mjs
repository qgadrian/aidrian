// Whether a plain child process of an OpenCode session — the environment the bridge gives its hook scripts
// (opencode/output.mjs run, `env: runner.env`) — can read the host's own message route, and so whether a transcript
// reader is reachable where the Stop hook runs. It answers that question and declares no adapter field.
//
// The route is the background service's `GET /api/session/{id}/message`. The service records itself in
// `<XDG_STATE_HOME>/opencode/service.json`, so the only thing a reader needs from its environment is a home folder.
// Three things this proof does NOT do, all three deliberate:
//
// - It never runs `opencode api`. That command starts a background service when the state folder records none
//   (`opencode serve --service`), so a hook that shelled out to it could start a server as a side effect of a read.
//   A plain `fetch` reads the service that is there and nothing else.
// - It never pages. One read of a bounded tail answers the question it asks, and following the cursor would both make
//   every request one the route refuses beside an order and cost more than a hook can spend (ROWS, and messageRoute).
// - It never keeps a message's text. `projectRows` carries the type, the id and the time of each entry and drops
//   every other field, because the route returns the Human's typed prompt and every tool result with it
//   (lib/hosts/opencode-transcript.mjs holds the same rule for the shared reader).
//
// What a `type` of `user` is NOT: a person. A dispatch prompt arrives as a `user` entry too — a live read of a
// subagent session nobody typed into held a `synthetic` entry and then a `user` entry 1.6 seconds before the first
// assistant row. The entry type separates the bridge's own send-back from a prompt; it does not say how the prompt was
// submitted, and nothing on the row does. A reader that took a `user` entry for attendance would mark an
// agent-dispatched session attended.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// The rows one read asks for, and the whole of what bounds its size: this proof reads a bounded tail of a session and
// never pages. On 2.7.0 a read asking for 100 entries answered 196 KB for the 26 one session had, and about 885 KB
// where 100 were there, so a long session runs past the shared reader's own bounds
// (lib/hosts/opencode-transcript.mjs: 20 pages, 8 MB) inside one conversation, while this tail answered 5 to 17 KB.
// Reachability is the question here, and a tail answers it: the newest entries are also what a reader of attendance
// would want, since `typedSince` asks what happened last.
export const ROWS = 3;
// One read, bounded as the shared reader's pages are (lib/hosts/opencode-history.mjs reads with ms: 10000). A service
// that recorded itself and then stopped leaves the record behind, so a read of it must end rather than hang.
export const READ_MS = 10000;
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096;

// Where the running service records itself, from a command's own environment alone.
export const serviceFile = (env = process.env, home = homedir()) =>
  path.join(text(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local', 'state'), 'opencode', 'service.json');

// The service's address and the one header that reaches it, or null when no service records itself or its record is
// not one this reader understands. The password is a machine-local credential of the account that already owns the
// file, so reading it adds no privilege to a process already running as that account — but it does leave this function
// inside the header, recoverable from it by one decode, so **the header is the credential** and every caller holds one.
// What the probe keeps is the narrower property: no output path of this script carries either form, which
// test/opencode-service-route.test.mjs holds by watching the console across a whole run.
// The credential is also service-wide, not session-scoped: it authorizes every session the service holds, and its
// write routes, not the one session a caller names ([the route's section](../docs/providers/opencode.md)).
export function serviceRoute(file) {
  let record;
  try {
    record = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const { url, password } = record ?? {};
  if (!text(url) || !text(password)) return null;
  let origin;
  try {
    origin = new URL(url);
  } catch {
    return null;
  }
  // The service listens on loopback. A record naming anything else is not this machine's own service. The comparison
  // is against the parsed `hostname` — the host without its port — with an IPv6 address's brackets removed, which
  // `URL` keeps there. Splitting `host` on a colon cannot match `[::1]`, and neither can the bracketed form of a
  // list written for the unbracketed one, so either way an IPv6 record read as no service at all: a false absence of
  // a service that is there, rather than a refusal of one that is not.
  const hostname = origin.hostname.replace(/^\[(?<address>.*)\]$/u, '$<address>');
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) return null;
  return { origin: origin.origin, authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
}

// The entry types the route filters by, as `@opencode/client` declares them in `MessageListInput`. Asking for `user`
// alone is what a reader of the Human's typed prompts wants: no other entry's text is in the response at all.
export const TYPES = Object.freeze(['agent-switched', 'model-switched', 'location-switched', 'user', 'synthetic',
  'system', 'skill', 'shell', 'assistant', 'compaction', 'idle']);

// The tail of a session's messages, newest first, of one entry type when `type` names one. A type the route does not
// know is refused with 400 rather than ignored, so an unknown one is left out here.
// It takes no cursor and no size, and a caller that passes either gets this request anyway. Both are deliberate:
// - The route refuses a cursor beside an order, `400 InvalidCursorError: Cursor cannot be combined with order`.
//   Asking for both is therefore not a read this proof can make at all, and a cursor here would make every read one.
//   A reader that must have every entry drops the order on the pages after the first instead — that is the shape
//   lib/hosts/opencode-transcript.mjs visitMessages uses — and this proof is not that reader.
// - The size is the bound, so it is not the caller's to raise. The route caps `limit` at 200
//   (`400 InvalidRequestError: Expected a value less than or equal to 200`), which is no bound a hook can afford.
export function messageRoute(origin, sessionID, { type } = {}) {
  const query = new URLSearchParams({ limit: String(ROWS), order: 'desc' });
  if (TYPES.includes(type)) query.set('type', type);
  return `${origin}/api/session/${encodeURIComponent(sessionID)}/message?${query}`;
}

// Each entry as type, id and time in epoch milliseconds, and nothing else. A row the route returns carries the
// Human's `text`, an assistant's `content` parts, its model and its snapshot; none of them survive this.
export function projectRows(page) {
  const list = Array.isArray(page?.data) ? page.data : null;
  if (!list) return null;
  return list.map((entry) => ({
    type: text(entry?.type) ? entry.type : null,
    id: text(entry?.id) ? entry.id : null,
    time: Number.isSafeInteger(entry?.time?.created) ? entry.time.created : null,
  }));
}

// What the run reports: how many entries of each type the read held, the oldest and newest time in it, and whether the
// session holds more than the tail asked for. No text. The two times are the smallest and largest, not the first and
// last row, so they say the same thing whichever order the route was asked for — the read above asks for the newest
// first, where a row's position is the reverse of its age.
// `rows: null` is the shape of a read that gave no page — a refusal, a status the reader cannot use, or a service that
// did not answer — and is never a page of none: an empty page reports `count: 0`. A caller that collapsed the two
// would read a session the service refused or never answered for as a session nobody has typed into.
export function describe(rows, { status, cursor } = {}) {
  if (!rows) return { status, rows: null };
  const types = {};
  for (const row of rows) types[row.type ?? 'unknown'] = (types[row.type ?? 'unknown'] ?? 0) + 1;
  const times = rows.map((row) => row.time).filter((time) => time !== null);
  return { status, count: rows.length, types, oldest: times.length ? Math.min(...times) : null,
    newest: times.length ? Math.max(...times) : null, more: text(cursor) };
}

// One authenticated read of one bounded tail, with no child process, no retry and no second request. The cursor the
// route answers with is reported and never sent back: following it is what the order this read asks for refuses, and
// what the size of a page makes unaffordable. A caller reads it as "the session holds more than this", nothing else.
// A service that recorded itself and then stopped, a read that outruns its bound, and a body that is not a page each
// answer `status: 'unreachable'` with no
// rows, which is a failed read and not an absence of entries. Nothing here throws, so no caller is left with a
// rejection in place of the shape it branches on. The bound on time is `ms`, READ_MS unless a caller shortens it, which is
// what lets a test hold it against a service that accepts a connection and then answers nothing: a stopped service is
// refused at once and never reaches the bound, so that case alone leaves it unexercised.
export async function readPage(route, sessionID, { ms = READ_MS, ...query } = {}, call = fetch) {
  let response;
  try {
    response = await call(messageRoute(route.origin, sessionID, query),
      { headers: { authorization: route.authorization }, signal: AbortSignal.timeout(ms) });
  } catch {
    // The reason is the host's, and its message can name the address and the session. The status says which read
    // failed; it carries nothing the caller did not already pass in.
    return { status: 'unreachable', rows: null, cursor: undefined };
  }
  if (!response.ok) return { status: response.status, rows: null, cursor: undefined };
  let page;
  try {
    page = await response.json();
  } catch {
    return { status: 'unreachable', rows: null, cursor: undefined };
  }
  return { status: response.status, rows: projectRows(page), cursor: page?.cursor?.next };
}

// `node scripts/opencode-service-route-proof.mjs <sessionID> [type]` from any process of the account that runs
// OpenCode. It reads the tail of that session, of one entry type when a known one is named, and prints the shape alone.
// Its four refusals are distinct on purpose: no session id, no such entry type, no record to read, and a record whose
// service did not answer are four different things, and only the last is a failed read of a service that is there.
export async function main(argv = process.argv.slice(2), env = process.env) {
  const [sessionID, type] = argv;
  if (!text(sessionID)) return { status: 'no session id given' };
  if (type !== undefined && !TYPES.includes(type)) return { status: 'no such entry type' };
  const route = serviceRoute(serviceFile(env));
  if (!route) return { status: 'no service records itself where this command can read it' };
  const page = await readPage(route, sessionID, { type });
  return describe(page.rows, { status: page.status, cursor: page.cursor });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  console.log(JSON.stringify(await main(), null, 1));
}
