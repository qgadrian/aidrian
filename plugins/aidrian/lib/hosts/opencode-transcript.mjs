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
export function contextSample(messages) {
  const last = messages?.at(-1);
  if (last?.type !== 'assistant' || last.finish !== 'stop' || !name(last.id)) return null;
  const usage = last.tokens;
  const parts = [usage?.input, usage?.cache?.read, usage?.cache?.write];
  if (!parts.every(count)) return null;
  const tokens = parts.reduce((sum, n) => sum + n, 0);
  const mark = messages.findLast(m => m?.type === 'compaction' && m.status === 'completed');
  if (!count(tokens) || !tokens || (mark && !name(mark.id))) return null;
  return { tokens, boundary: mark?.id ?? null };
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

// Only a true result permits using the projection. Discard partial observations on failure.
// A paginated projection may request one fresh visitor under the original limits.
export async function visitMessages({ sessionID, readPage, ms = 1000 }, visit, recheck) {
  if (!name(sessionID) || !/^ses_[a-zA-Z0-9]+$/u.test(sessionID)) return null;
  const controller = new AbortController();
  const deadline = performance.now() + ms;
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const ids = new Set();
    const cursors = new Set();
    let remaining = MAX_BYTES;
    let page = { order: 'asc' };
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const request = readPage({ sessionID, limit: PAGE, ...page }, controller.signal);
      const response = await Promise.race([request, late]);
      if (!Array.isArray(response?.data) || response.data.length > PAGE) return null;
      remaining -= Buffer.byteLength(JSON.stringify(response));
      if (remaining < 0) return null;
      for (const message of response.data) {
        if (!name(message?.id) || !name(message.type) || ids.has(message.id)) return null;
        ids.add(message.id);
        if (!visit(message)) return null;
      }
      if (performance.now() >= deadline) return null;
      const cursor = response.cursor?.next;
      if (cursor === null) {
        if (!recheck || !cursors.size) return true;
        visit = recheck();
        if (!visit) return null;
        recheck = null;
        ids.clear();
        cursors.clear();
        page = { order: 'asc' };
        continue;
      }
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) return null;
      cursors.add(cursor);
      page = { cursor };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
