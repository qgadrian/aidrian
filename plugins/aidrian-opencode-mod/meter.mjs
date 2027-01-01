import { resolve } from 'node:path';
import { usage } from './profile-outcomes.mjs';
import { cacheWords } from '../aidrian-claude-mod/lib/cache-clock.mjs';

function* replies(messages, boundary, stopAtCompaction = true) {
  const end = boundary ? messages.findIndex(m => m.id === boundary) : messages.length;
  for (let i = end - 1; i >= 0; i--) {
    const message = messages[i];
    if (stopAtCompaction && message.type === 'compaction' && message.status === 'completed') return;
    if (message.type === 'assistant') yield message;
  }
}

export function agentModel(messages, session) {
  return replies(messages, session?.revert?.messageID, false).next().value?.model ?? session?.model;
}

// A Claude session ID names a file, so only a plain ID is looked up: nothing in it can leave `projects/`.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

// The transcript row a reply names: the last content part whose `native` has a Claude session and row, else the
// reply's own. Returns `<session> <row>` as one key, or null for a reply that names none. In the TUI's live store only
// tool and reasoning parts carry `native`: OpenCode 2.7.0's `session.text.ended` handler returns for a text part before
// it copies `native`, and the reply's own `native` from `session.step.ended` holds only the provider's rate limit. The
// stored reply, read back from the server, has it on its text parts too.
export function transcriptKey(reply) {
  const parts = Array.isArray(reply?.content) ? reply.content : [];
  for (const native of [...parts.map(part => part?.native).reverse(), reply?.native]) {
    const { sessionID, messageID } = native ?? {};
    if (typeof sessionID === 'string' && SESSION_ID.test(sessionID) && typeof messageID === 'string' && messageID && !/\s/u.test(messageID)) {
      return `${sessionID} ${messageID}`;
    }
  }
  return null;
}

// The reply the cache countdown runs from: the newest measured one that hit or wrote the cache, before the revert
// boundary and after the last compaction, or none when a newer reply of another model has not been measured yet.
export function cacheReply(messages, session) {
  const active = replies(messages, session?.revert?.messageID);
  const newest = active.next().value;
  let reply = newest;
  for (const older of active) {
    if (reply?.tokens) break;
    if (older.model?.providerID !== newest.model?.providerID || older.model?.id !== newest.model?.id) return;
    reply = older;
  }
  const usage = reply?.tokens?.cache;
  if (!usage?.read && !usage?.write) return;
  return reply;
}

// OpenCode's provider whose replies a local Claude transcript holds. A reply from any other provider reads nothing.
export const CLAUDE_AGENT = 'claude-agent';

// What a view reads the countdown's reply by: the transcript row it names, `<session> <row>`; else, for a Claude reply
// whose live copy names no row, as a text-only reply does, `stored <message>`, its OpenCode message ID, which the reader
// resolves through the stored reply; else null, when nothing can be read for it. A view reads the lifetime when this
// key changes, never on the clock.
function readKey(reply) {
  const row = transcriptKey(reply);
  if (row !== null) return row;
  if (reply?.model?.providerID !== CLAUDE_AGENT || typeof reply.id !== 'string' || !SESSION_ID.test(reply.id)) return null;
  return `stored ${reply.id}`;
}

export function cacheReadKey(messages, session) {
  return readKey(cacheReply(messages, session));
}

// OpenCode reports cache tokens without their lifetime. In order: the lifetime `measured` for this very reply, read
// from the Claude transcript (`{ key, ttl }`), then the `cacheTtlSeconds` estimate for this provider and kind of
// session, then the failed read named (`{ failure }`). An answer owed to another reply is never used, so a reply
// still being read shows the estimate or nothing, never the lifetime of the reply before it.
export function promptCache(messages, session, lifetimes, now, measured) {
  const reply = cacheReply(messages, session);
  if (!reply) return;
  const key = readKey(reply);
  const reading = key !== null && measured?.key === key ? measured : undefined;
  const at = reply.time?.created;
  const timed = Number.isFinite(at) && at <= now;
  const clock = (ttl, isMeasured) => ({ ttl, left: ttl - (now - at), measured: isMeasured });
  if (timed && Number.isFinite(reading?.ttl) && reading.ttl > 0) return clock(reading.ttl, true);
  const scope = session?.parentID ? 'child' : 'root';
  const seconds = lifetimes?.[scope]?.[reply.model?.providerID];
  if (timed && Number.isFinite(seconds) && seconds > 0) return clock(seconds * 1000, false);
  if (typeof reading?.failure === 'string') return { failure: reading.failure };
}

// The clock's words: a measured lifetime as it is, an estimate marked `est.`, and no lifetime as `TTL unknown`, with
// the read that failed when one did.
export function cacheClockLabel(cache) {
  if (cache?.ttl) return `${cache.measured ? '' : 'est. '}${cacheWords(cache.left, '', ' left')}`;
  return cache?.failure ? `TTL unknown · ${cache.failure}` : 'TTL unknown';
}

// Whether this model's resolved window matches a figure OpenCode's built-in context caps write: a `claude` family at
// exactly 432,000, or an OpenAI-capped model at one of Codex's own input ceilings with the context no higher than that
// input plus the output. The plugin writes that context as `min(existing context, input + output)`, and as
// `input + output` where the catalog gives no context at all, which OpenCode reads as unbounded.
//
// This is a value match and not provenance. OpenCode records none: each plugin writes numbers into `limit` and nothing
// else (`limit={...p.limit,context:Nx}`, `limit={...U.limit,input:T,context:F}` in the 2.6.7 binary), and a model's
// `limit` takes only `context`, `input` and `output`, so there is nowhere for an origin to live. A match therefore also
// holds for a model whose own catalog window is already exactly 432,000, which the plugin skips, and for an operator
// override that happens to use these figures with the plugin removed. The label says "matches" for that reason.
//
// A cap OpenCode took from a cost tier writes that tier's size, which matches only where the tier lands on one of the
// two ceilings. docs/providers/opencode.md#built-in-context-caps.
//
// Returns null for no match, or { input }: the input ceiling the match is on, or null when the match is on the context
// figure the row already shows. The caller names that figure, because for an OpenAI cap it is not the one on display.
export const CLAUDE_CONTEXT_CAP = 432_000;
export const OPENAI_INPUT_CAPS = [272_000, 500_000];
// The identifiers OpenCode itself tests for a GPT model, so a listing it caps by ID with no family still matches:
// its family regex and, for both the local and the upstream model ID, its ID regex.
const GPT_FAMILY = /^gpt(?:-|$)/;
const GPT_ID = /(^|[/.])gpt-/;
const gptModel = (model) =>
  GPT_FAMILY.test(model?.family ?? '') || GPT_ID.test(model?.id ?? '') || GPT_ID.test(model?.modelID ?? '');

export function matchesContextCap(model) {
  const { context, input = 0, output = 0 } = model?.limit ?? {};
  const family = model?.family;
  if (typeof family === 'string' && family.startsWith('claude') && context === CLAUDE_CONTEXT_CAP) return { input: null };
  // OpenCode picks the Codex ceiling from the provider and the credential alone, so neither a missing family nor a
  // `claude` one rules an OpenAI listing out. A Claude non-match falls through to here rather than ending the check.
  const openai = model?.providerID === 'openai' || gptModel(model);
  if (openai && OPENAI_INPUT_CAPS.includes(input) && context > 0 && context <= input + output) return { input };
  return null;
}

// Match OpenCode's current turn, including completed compactions and reverts.
export function contextUsage(messages, models, boundary) {
  for (const message of replies(messages, boundary)) {
    if (!message.tokens) continue;
    const model = models?.find(m => m.providerID === message.model?.providerID && m.id === message.model?.id);
    const { input, output, reasoning, cache } = message.tokens;
    const prompt = input + cache.read + cache.write;
    const tokens = prompt + output + reasoning;
    if (tokens <= 0) return;
    const capacity = model?.limit.context;
    const percent = capacity ? tokens * 100 / capacity : undefined;
    const supportsCache = cache.read || cache.write ||
      model?.cost?.some(tier => tier.cache.read || tier.cache.write) ||
      messages.some(m => m.type === 'assistant' && (m.tokens?.cache.read || m.tokens?.cache.write));
    let cached;
    if (supportsCache && prompt) {
      const rate = cache.read * 100 / prompt;
      cached = rate >= 99 ? Math.floor(rate * 10) / 10 : Math.round(rate);
    }
    return { id: message.id, tokens, capacity, percent, cached, cold: cached === 0 && cache.read === 0, capMatch: matchesContextCap(model) };
  }
}

// The sidebar's rows, each a group of OpenCode's own context buckets, in a fixed order that runs
// from what every session starts with to what this one put there. `Memory` is the instruction
// documents a host loads, the global and project `AGENTS.md` and `CLAUDE.md`. A project's knowledge
// docs are not among them: they arrive as file reads and count under `Work`, since the reading
// buckets content by how it entered the context and nothing in it marks a read as harness-driven.
const detailGroups = [
  ['System', ['baseline']],
  ['Tools', ['cm_catalog']],
  ['MCP', ['mcp']],
  ['Skills', ['skills']],
  ['Memory', ['agents_global', 'agents_local']],
  ['Knowledge', ['knowledge']],
  ['Work', ['files', 'shell', 'codemode']],
  ['Chat', ['chat', 'reasoning', 'agents']],
  ['Summary', ['compaction']],
];

// What the cockpit calls each bucket on its own. An id with no name here is shown as it comes, so a
// bucket a later OpenCode adds still appears, and still counts in the sidebar's `Other` row.
const bucketNames = {
  baseline: 'System prompt', cm_catalog: 'Tool definitions', mcp: 'MCP guidance', skills: 'Skills',
  agents_global: 'Global memory', agents_local: 'Project memory', knowledge: 'Project knowledge',
  files: 'File reads', shell: 'Shell output', codemode: 'Code mode', chat: 'Messages',
  reasoning: 'Thinking', agents: 'Subagents', compaction: 'Compaction summary', notices: 'Notices',
  media: 'Media',
};

// The file tools whose part names one file and carries that file's own text. An edit or a write of
// an indexed doc is no read of it, a glob's title is a pattern and its result a list of names, and a
// part whose tool the reading does not name could be anything: each of those stays in `Work`.
const readTools = new Set(['read', 'grep']);

// Whether a part is a read of one of this project's knowledge docs, and its result rather than the
// call that asked for it: the call carries the path, the result carries the doc. A file part's title
// is the path the tool was given, so both sides are resolved to absolute paths, the title against the
// session's directory and each doc against the root the index numbered it from. Nothing is matched by
// suffix, so a copy of the same doc in a nested checkout or a parent project is not this one's.
function knowledgeRead(part, directory, docs) {
  if (part.category !== 'files' || part.role !== 'tool' || !readTools.has(part.ref?.toolName)) return false;
  const { title } = part;
  if (typeof title !== 'string' || !title) return false;
  return docs.has(resolve(directory, title));
}

// The index's docs as absolute paths, resolved once for the whole reading rather than once a part:
// a project of a few hundred docs and a session of a few hundred reads multiply.
function knowledgePaths({ docs = [], directory, root } = {}) {
  if (!directory || !root) return;
  const resolved = docs.filter(doc => typeof doc === 'string' && doc).map(doc => resolve(root, doc));
  return resolved.length ? new Set(resolved) : undefined;
}

// The index a view counts against: the answer `from` the session's current directory, or no index
// while that directory's answer is still on its way. A view that moved keeps the last answer until
// the next arrives, and pairing it with the new directory would show the old project's Knowledge row,
// and its unread notice, for a directory that may have no index at all.
export function knowledgeIndex(answer, directory) {
  if (!answer || answer.from !== directory) return { docs: [], directory };
  return { docs: answer.docs ?? [], directory, root: answer.root, unavailable: answer.unavailable };
}

// Every part of the reading, counted once, with each knowledge doc moved out of `files` into its own
// bucket so the two never double-count. `/context/raw` lists them all; the bucketed reading reports
// only the largest few items of each bucket, which cannot be matched against anything.
function bucketTokens(raw, index) {
  const parts = Array.isArray(raw?.parts) ? raw.parts : [];
  const counted = parts.filter(part => Number.isFinite(part?.tokens) && part.tokens > 0);
  // With nothing counted there is nothing to explain, and no remainder to call `Other` either.
  if (!counted.length) return;
  const docs = knowledgePaths(index);
  const tokens = new Map();
  let total = 0;
  for (const part of counted) {
    const id = docs && knowledgeRead(part, index.directory, docs) ? 'knowledge' : part.category;
    tokens.set(id, (tokens.get(id) ?? 0) + part.tokens);
    total += part.tokens;
  }
  return { total, tokens, indexed: docs !== undefined };
}

// Share of the context in use that each group fills, from the experimental raw context reading. Its
// parts are OpenCode's own estimate and add up to the estimate of the whole prompt, which the
// last measured turn of the Context gauge does not match, so a row is a share of that estimate and never
// of the model window: free space belongs to the window and is on the token line instead. `Other` is
// the remainder, so the rows always account for the whole estimate. A group with nothing in the
// context is left out, except Knowledge where the project has an index, which shows 0%. `index` is { docs, directory, root }: the project's knowledge docs, the
// session's directory and the root the index numbered them from, counted apart from the file reads. Returns undefined when the reading holds no counted part.
export function contextBreakdown(info, index) {
  const counted = bucketTokens(info, index);
  if (!counted) return;
  const { total, tokens, indexed } = counted;
  const rows = [];
  let named = 0;
  for (const [label, ids] of detailGroups) {
    const sum = ids.reduce((count, id) => count + (tokens.get(id) ?? 0), 0);
    named += sum;
    // A project with a knowledge index always shows its Knowledge row, at 0% before any doc is read:
    // a missing row would read as a broken count rather than as a session that read no doc yet.
    if (sum > 0 || (label === 'Knowledge' && indexed)) rows.push({ label, tokens: sum, percent: sum * 100 / total });
  }
  const other = total - named;
  if (other > 0) rows.push({ label: 'Other', tokens: other, percent: other * 100 / total });
  return rows.length ? rows : undefined;
}

// What a view would read the breakdown at, or null when it must not read at all: the breakdown is
// off, a revert is staged, or no reply has been measured. The key names the measured reply and its
// total, because two replies can hold the same tokens and a view asking at the later one gets
// different sources. A caller reads when the key changes and keeps no answer owed to an older one.
export function contextRequestKey(usage, { enabled, reverted }) {
  if (!enabled || reverted || usage?.tokens === undefined) return null;
  return `${usage.id ?? ''}:${usage.tokens}`;
}

// One owner per mounted view, as `limitRefresh` is for account limits. The view hands over the
// session, the key above and the explicit refresh; the same three again read nothing, and anything
// else starts one read. A read takes a ticket and its answer counts only while that ticket is the
// newest, so every later start, including the one a stopped read takes and the one disposal takes,
// abandons the answer owed before it: a reading that arrives after the breakdown was switched off,
// after a revert, or after the view went away can never show up. `read` is absent on a server
// without the experimental reading, which stops the view exactly as a null key does.
export function contextReader(show, read) {
  let newest = 0;
  let previous;
  function update(sessionID, key, revision) {
    const inputs = `${revision}\n${sessionID}\n${key}`;
    if (previous === inputs) return;
    previous = inputs;
    const ticket = ++newest;
    const keep = () => ticket === newest;
    if (!key || !read) return show(undefined);
    // One chain, so a refused read and a reading the view cannot apply both end at the plain meter
    // rather than as an unhandled rejection. The key and the refresh go along for a read that answers for the key and
    // keeps answers: a newer refresh asks it to read again.
    read(sessionID, key, revision).then(info => {
      if (keep()) show(info);
    }).catch(() => {
      if (keep()) show(undefined);
    });
  }
  return { update, dispose: () => { newest++; } };
}

// The knowledge index both views count against, read once per directory and refresh. `read` takes a
// directory and answers its index; each answer is stamped with that directory, and `show` only ever
// receives `knowledgeIndex` of the newest answer and the current directory. A view that moved
// therefore sees an empty, unread-free index until the destination's own answer arrives, and never
// the previous directory's Knowledge row or unread notice. A refresh in the same directory keeps the
// answer it has until the next one lands.
export function knowledgeReader(show, read) {
  let answer;
  let current;
  const view = () => show(knowledgeIndex(answer, current));
  const reader = contextReader(next => {
    answer = next;
    view();
  }, read && (dir => read(dir).then(index => ({ ...index, from: dir }))));
  function update(directory, revision) {
    current = directory;
    reader.update(directory ?? '', directory ?? null, revision);
    view();
  }
  return { update, dispose: reader.dispose };
}

// Every bucket the reading names, largest first, for the cockpit panel, which has the room the
// sidebar does not. The shares are the sidebar's, so both views divide the one estimate.
export function contextBuckets(info, index) {
  const counted = bucketTokens(info, index);
  if (!counted) return [];
  return [...counted.tokens].map(([id, value]) => ({
    id, label: bucketNames[id] ?? id, tokens: value, percent: value * 100 / counted.total,
    text: `${compact.format(value)} · ${Math.round(value * 100 / counted.total)}%`,
  })).sort((left, right) => right.tokens - left.tokens);
}

export function meter(percent, thresholds = [20, 40, 70]) {
  const cells = Math.min(16, Math.max(0, Math.round(percent * 16 / 100)));
  const level = thresholds.filter(limit => percent >= limit).length;
  return { filled: '━'.repeat(cells), empty: '─'.repeat(16 - cells), level, label: `${Math.round(percent)}%` };
}

// Colour states utilization; the provider row's age label states freshness separately.
export function meterTones(level) {
  const tone = ['success', 'warning', 'orange', 'error'][level];
  return { filled: tone, label: level ? tone : 'base', empty: 'muted' };
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export function sessionTokenLabel(session) {
  if (!session || session.fork != null || session.revert != null) return;
  const { tokens } = usage(session);
  if (tokens !== null) return `Session tokens: ${compact.format(tokens)}`;
}

export function meterVisible(context, sessionTokens, cost) {
  return Boolean(context || sessionTokens || cost > 0);
}

// A window matching one of OpenCode's context caps says so, rather than passing for the model's own. It states the
// match and not the cause, since nothing in the catalog says which window a cap plugin actually rewrote.
// It also names the figure that matched whenever that is not the capacity on display: an OpenAI cap matches on
// `limit.input`, which the row never shows, so the badge carries it and the capacity stays as it is.
// It also names the room left in that window, the one figure the gauges leave out: every share the
// breakdown shows divides the context in use, so free space has no row there.
export function tokenLabel({ tokens, capacity, capMatch }) {
  const total = capacity ? ` / ${compact.format(capacity)}` : '';
  const which = capMatch?.input ? `${compact.format(capMatch.input)} input ` : '';
  const cap = capacity && capMatch ? ` · matches OpenCode's ${which}cap` : '';
  // A full or overrun window is the reading to show, not to drop, so it says `0 free`.
  const free = capacity ? ` · ${compact.format(Math.max(0, capacity - tokens))} free` : '';
  return `${compact.format(tokens)}${total} tokens${free}${cap}`;
}
