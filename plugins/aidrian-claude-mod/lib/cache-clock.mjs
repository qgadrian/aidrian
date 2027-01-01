// The prompt cache lifetime a Claude transcript records, and the words and tone a countdown to its end takes. The Claude
// mod's pane and the OpenCode cockpit both read the lifetime here, so there is one reader of the transcript's cache
// fields. A mod module has no Node: this file imports nothing and reads text it is handed.

const ONE_HOUR_MS = 3_600_000;
const FIVE_MINUTES_MS = 300_000;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const parseRow = (line) => {
  try {
    const value = JSON.parse(line);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};

// The lifetime a reply's cache write went to, by the bucket that holds tokens: what the server did. One hour wins when
// both hold some. Null when neither does, as for a reply that only read the cache.
function writtenTtl(usage) {
  const buckets = usage?.cache_creation;
  if (!isObject(buckets)) return null;
  if (Number(buckets.ephemeral_1h_input_tokens ?? 0) > 0) return ONE_HOUR_MS;
  if (Number(buckets.ephemeral_5m_input_tokens ?? 0) > 0) return FIVE_MINUTES_MS;
  return null;
}

// The lifetime the client asked for, `promptCacheRequested` on the row: `1h` or `5m`, else null.
function requestedTtl(value) {
  if (value === '1h') return ONE_HOUR_MS;
  if (value === '5m') return FIVE_MINUTES_MS;
  return null;
}

// The prompt cache lifetime of the last main-chain reply in `tail`, the end of the transcript: one hour or five minutes,
// by the bucket it wrote to, or null when the last 20 lines that name a cache write hold no main-chain reply that wrote
// one (both buckets 0), so the lifetime read before stands.
export function cacheTtlOf(tail) {
  const lines = String(tail).split('\n').filter((line) => line.includes('"cache_creation"')).slice(-20);
  const written = lines.reverse().map(parseRow).find((entry) => {
    const isMain = entry?.type === 'assistant' && entry.isSidechain !== true;
    return isMain && isObject(entry.message?.usage?.cache_creation);
  });
  return writtenTtl(written?.message?.usage);
}

// The prompt cache lifetime of one reply in `tail`, the row whose `uuid` is `replyID`, never the last row. One API
// request is written as several rows that share `message.id` and `requestId`, and the named row may be any of them, so
// the lifetime is read from every row of that request: the bucket that wrote tokens first, else `promptCacheRequested`.
// `source` says which: `written` for a bucket, `requested` for the value asked for. A caller that read only part of the
// transcript can tell the two apart, since the write may sit in an earlier row of the same request that its part cut.
// Returns `{ found: false, ttl: null, source: null }` when no row in `tail` has that uuid, and
// `{ found: true, ttl: null, source: null }` when the request records neither, so a caller can name which read failed
// rather than show an older value.
export function replyCacheTtl(tail, replyID) {
  const none = (found) => ({ found, ttl: null, source: null });
  if (typeof replyID !== 'string' || !replyID) return none(false);
  const rows = String(tail).split('\n').filter((line) => line.includes(replyID) || line.includes('"assistant"')).map(parseRow).filter(Boolean);
  const reply = rows.find((row) => row.uuid === replyID);
  if (!reply) return none(false);
  const messageID = reply.message?.id;
  const requestID = reply.requestId;
  const sameRequest = (row) => row === reply || (row.type === 'assistant' &&
    ((messageID !== undefined && row.message?.id === messageID) || (requestID !== undefined && row.requestId === requestID)));
  const request = rows.filter(sameRequest);
  for (const row of request) {
    const ttl = writtenTtl(row.message?.usage);
    if (ttl !== null) return { found: true, ttl, source: 'written' };
  }
  for (const row of request) {
    const ttl = requestedTtl(row.promptCacheRequested);
    if (ttl !== null) return { found: true, ttl, source: 'requested' };
  }
  return none(true);
}

export function cacheWords(left, none, suffix) {
  if (left === null) return none;
  if (left <= 0) return 'cold';
  return `${Math.ceil(left / 60_000)}m${suffix}`;
}

export function cacheTone(left, ttl) {
  if (left === null || left <= 0) return 'cold';
  if (left <= ttl * 0.1) return 'error';
  if (left <= ttl * 0.25) return 'warning';
  return 'warm';
}
