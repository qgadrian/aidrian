// Whether a plain child process of an OpenCode session — the environment the bridge gives its hook scripts
// (opencode/output.mjs run, `env: runner.env`) — can read the host's own message route, and so whether a transcript
// reader is reachable where the Stop hook runs. It answers that question and declares no adapter field.
//
// The route is the background service's `GET /api/session/{id}/message`. The service records itself in
// `<XDG_STATE_HOME>/opencode/service.json`, so the only thing a reader needs from its environment is a home folder.
// Two things this proof does NOT do, both deliberate:
//
// - It never runs `opencode api`. That command starts a background service when the state folder records none
//   (`opencode serve --service`), so a hook that shelled out to it could start a server as a side effect of a read.
//   A plain `fetch` reads the service that is there and nothing else.
// - It never keeps a message's text. `projectRows` carries the type, the id and the time of each entry and drops
//   every other field, because the route returns the Human's typed prompt and every tool result with it
//   (lib/hosts/opencode-transcript.mjs holds the same rule for the shared reader).

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const PAGE = 100;
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096;

// Where the running service records itself, from a command's own environment alone.
export const serviceFile = (env = process.env, home = homedir()) =>
  path.join(text(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local', 'state'), 'opencode', 'service.json');

// The service's address and the one header that reaches it, or null when no service records itself or its record is
// not one this reader understands. The password is a machine-local credential of the account that already owns the
// file: it goes into the Authorization header and nowhere else, and no caller of this function receives it.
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
  // The service listens on loopback. A record naming anything else is not this machine's own service.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(origin.host.split(':')[0])) return null;
  return { origin: origin.origin, authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
}

// The entry types the route filters by, as `@opencode/client` declares them in `MessageListInput`. Asking for `user`
// alone is what a reader of the Human's typed prompts wants: no other entry's text is in the response at all.
export const TYPES = Object.freeze(['agent-switched', 'model-switched', 'location-switched', 'user', 'synthetic',
  'system', 'skill', 'shell', 'assistant', 'compaction', 'idle']);

// One page of a session's messages, oldest first, or the page after `cursor`, of one entry type when `type` names one.
// A type the route does not know is refused with 400 rather than ignored, so an unknown one is left out here.
export function messageRoute(origin, sessionID, { limit = PAGE, cursor, type } = {}) {
  const query = new URLSearchParams(cursor === undefined ? { limit: String(limit), order: 'asc' } : { limit: String(limit), cursor });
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

// What the run reports: how many entries of each type the page held, and the first and last time in it. No text.
export function describe(rows, { status, cursor } = {}) {
  if (!rows) return { status, rows: null };
  const types = {};
  for (const row of rows) types[row.type ?? 'unknown'] = (types[row.type ?? 'unknown'] ?? 0) + 1;
  const times = rows.map((row) => row.time).filter((time) => time !== null);
  return { status, count: rows.length, types, first: times.at(0) ?? null, last: times.at(-1) ?? null, more: text(cursor) };
}

// One authenticated read of one page, with no child process and no retry.
export async function readPage(route, sessionID, options = {}, call = fetch) {
  const response = await call(messageRoute(route.origin, sessionID, options), { headers: { authorization: route.authorization } });
  if (!response.ok) return { status: response.status, rows: null, cursor: undefined };
  const page = await response.json();
  return { status: response.status, rows: projectRows(page), cursor: page?.cursor?.next };
}

// `node scripts/opencode-service-route-proof.mjs <sessionID> [type]` from any process of the account that runs
// OpenCode. It reads one page of that session, of one entry type when a known one is named, and prints the shape alone.
export async function main(argv = process.argv.slice(2), env = process.env) {
  const [sessionID, type] = argv;
  if (!text(sessionID)) return { status: 'no session id given' };
  if (type !== undefined && !TYPES.includes(type)) return { status: 'no such entry type' };
  const file = serviceFile(env);
  const route = serviceRoute(file);
  if (!route) return { status: 'no service records itself where this command can read it' };
  const page = await readPage(route, sessionID, { type });
  return describe(page.rows, { status: page.status, cursor: page.cursor });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  console.log(JSON.stringify(await main(), null, 1));
}
