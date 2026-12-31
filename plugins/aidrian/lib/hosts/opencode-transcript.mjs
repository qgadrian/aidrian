// OpenCode V2 GET /api/session/{sessionID}/message, projected to just the JSON Lines that
// session-length.mjs reads. session.context alone loses requests before the last compaction.
// Never copy prompts, summaries, tool inputs or results, reasoning, or provider metadata.
const PAGE = 100;
const MAX_PAGES = 20;
const MAX_BYTES = 8 * 1024 * 1024;
const name = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512;
const count = (value) => Number.isSafeInteger(value) && value >= 0;

// Session.Info is cumulative, unlike context after compaction. Reasoning is separate from output.
export function sessionTokenTotal(tokens) {
  const parts = [tokens?.input, tokens?.output, tokens?.reasoning, tokens?.cache?.read, tokens?.cache?.write];
  if (!parts.every(count)) return null;
  const total = parts.reduce((sum, n) => sum + n, 0);
  return count(total) ? total : null;
}

// Supplied V2 message client only. The caller owns the session selection.
export function readClientUsage(client, sessionID) {
  return readTranscript({ sessionID, readPage: (query, signal) =>
    client.message.list(query, { signal }) });
}

// Context can start at the last compaction. Only its completed tail measures current input size.
// `model` is the reply's `providerID/id`, by append's checks, or null, which the cost model prices at its default.
export function contextSample(messages) {
  const last = messages?.at(-1);
  if (last?.type !== 'assistant' || last.finish !== 'stop' || !name(last.id)) return null;
  const usage = last.tokens;
  const parts = [usage?.input, usage?.cache?.read, usage?.cache?.write];
  if (!parts.every(count)) return null;
  const tokens = parts.reduce((sum, n) => sum + n, 0);
  const mark = messages.findLast(m => m?.type === 'compaction' && m.status === 'completed');
  if (!count(tokens) || !tokens || (mark && !name(mark.id))) return null;
  const model = name(last.model?.providerID) && name(last.model.id) ? `${last.model.providerID}/${last.model.id}` : null;
  return { tokens, boundary: mark?.id ?? null, model };
}

function append(lines, message) {
  if (message.type === 'compaction') {
    if (!['running', 'failed', 'completed'].includes(message.status)) return false;
    if (message.status === 'completed') lines.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', boundary: message.id }));
  }
  if (message.type !== 'assistant') return true;
  // Only a pending reply can lack usage without making the previous context stale.
  if (message.tokens === undefined) return message.finish == null;
  const { id, model, tokens } = message;
  if (!name(model?.providerID) || !name(model.id) || !tokens ||
      ![tokens.input, tokens.output, tokens.cache?.read, tokens.cache?.write].every(count)) return false;
  // V2 reports reasoning separately but bills it at the output rate.
  const { reasoning = 0 } = tokens;
  if (!count(reasoning) || !count(tokens.output + reasoning)) return false;
  // TokenUsage.Info does not distinguish cache write lifetimes. Keep the unsplit total.
  const usage = {
    input_tokens: tokens.input, output_tokens: tokens.output + reasoning,
    cache_read_input_tokens: tokens.cache.read, cache_creation_input_tokens: tokens.cache.write,
  };
  lines.push(JSON.stringify({ type: 'assistant', message: { id, model: `${model.providerID}/${model.id}`, usage } }));
  return true;
}

// readPage({ sessionID, limit, order | cursor }, signal) returns the decoded SessionMessagesResponse.
// Use a single deadline across pages. Return null on an incomplete read: a suffix would give the
// reminder a false first request, and a prefix would give it a stale context size.
export async function readTranscript(options) {
  const lines = [];
  if (!await visitMessages(options, message => append(lines, message))) return null;
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// The context of the session's first call, from the first page alone, or null: the first projected call's input and
// cache total. Every row of that page must pass the whole read's checks, an errored reply included; a cursor left is no
// failure. A page with no call, or a first call measuring 0, is null too, never a guess. `options` are readTranscript's.
export async function readFirstCall(options) {
  const lines = [];
  if (!await visitMessages({ ...options, firstPage: true }, message => append(lines, message))) return null;
  return firstCallOf(lines.length ? `${lines.join('\n')}\n` : '');
}

// The context of the first call in readTranscript's lines, the input and cache total session-length.mjs reads as a
// whole read's `first`, or null when they hold no call or it measures 0.
export function firstCallOf(text) {
  const row = text.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(each => each.type === 'assistant');
  const usage = row?.message.usage;
  const first = usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : 0;
  return Number.isSafeInteger(first) && first > 0 ? first : null;
}

// readFirstCall through a supplied V2 message client, as readClientUsage reads.
export function readClientFirst(client, sessionID) {
  return readFirstCall({ sessionID, readPage: (query, signal) => client.message.list(query, { signal }) });
}

// Only a true result permits using the projection. Discard partial observations on failure.
// A paginated projection may request one fresh visitor under the original limits.
// `onStop(reason)`, when given, hears why a read that returns null stopped, once, from this pass itself:
// `session-id`, `request-failed` (readPage threw or rejected), `deadline`, `malformed` (no `data` array, or more rows
// than asked), `too-large` (the pages as measured here passed MAX_BYTES), `rejected` (a row without an id or type, an
// id an earlier page carried, or one the visitor refused), `cursor-missing`, `cursor-repeated`, and `page-bound`
// (MAX_PAGES read with a cursor left, whose page was never checked, or a recheck requested on the last page, which
// no budget is left to start), and `error` for any other throw inside the read.
// It changes no outcome: a throw or a rejected promise from it is ignored, and the read never waits for it.
// `firstPage` ends a read that passed its first page's checks there, with or without a cursor left.
export async function visitMessages({ sessionID, readPage, ms = 1000, onStop, firstPage = false }, visit, recheck) {
  const stop = (reason) => {
    try {
      // A listener's failure is not the read's: a returned promise is neither awaited nor left to reject unhandled.
      const heard = onStop?.(reason);
      if (typeof heard?.then === 'function') heard.then(undefined, () => {});
    } catch {
      // Ignored, as above.
    }
    return null;
  };
  if (!name(sessionID) || !/^ses_[a-zA-Z0-9]+$/u.test(sessionID)) return stop('session-id');
  const controller = new AbortController();
  const deadline = performance.now() + ms;
  const LATE = Symbol('late');
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  try {
    const ids = new Set();
    const cursors = new Set();
    let remaining = MAX_BYTES;
    let page = { order: 'asc' };
    for (let i = 0; i < MAX_PAGES; i += 1) {
      let response;
      try {
        // Inside the guard, so a source that throws reports what one that rejects does.
        response = await Promise.race([readPage({ sessionID, limit: PAGE, ...page }, controller.signal), late]);
      } catch {
        return stop('request-failed');
      }
      if (response === LATE) return stop('deadline');
      if (!Array.isArray(response?.data) || response.data.length > PAGE) return stop('malformed');
      remaining -= Buffer.byteLength(JSON.stringify(response));
      if (remaining < 0) return stop('too-large');
      for (const message of response.data) {
        if (!name(message?.id) || !name(message.type) || ids.has(message.id)) return stop('rejected');
        ids.add(message.id);
        if (!visit(message)) return stop('rejected');
      }
      if (performance.now() >= deadline) return stop('deadline');
      if (firstPage) return true;
      const cursor = response.cursor?.next;
      if (cursor === null) {
        if (!recheck || !cursors.size) return true;
        visit = recheck();
        if (!visit) return stop('rejected');
        recheck = null;
        ids.clear();
        cursors.clear();
        page = { order: 'asc' };
        continue;
      }
      if (typeof cursor !== 'string' || !cursor) return stop('cursor-missing');
      if (cursors.has(cursor)) return stop('cursor-repeated');
      cursors.add(cursor);
      page = { cursor };
    }
    return stop('page-bound');
  } catch {
    return stop('error');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
