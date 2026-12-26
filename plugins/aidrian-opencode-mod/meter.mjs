import { usage } from './profile-outcomes.mjs';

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

// OpenCode reports cache tokens without their lifetime. Only estimate against
// an explicit provider lifetime for this kind of session.
export function promptCache(messages, session, lifetimes, now) {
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
  const scope = session?.parentID ? 'child' : 'root';
  const seconds = lifetimes?.[scope]?.[reply.model?.providerID];
  const at = reply.time?.created;
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(at) || at > now) return;
  const ttl = seconds * 1000;
  return { ttl, left: ttl - (now - at) };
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
    return { tokens, capacity, percent, cached, cold: cached === 0 && cache.read === 0, capMatch: matchesContextCap(model) };
  }
}

// The sources the detailed Context rows name, each from OpenCode's own context buckets.
// `harness` is every instruction document a host loads for the session: the global and project
// `AGENTS.md` and `CLAUDE.md`, and whatever a project adds through `instructions`, such as its
// knowledge docs. Skills and MCP cover their guidance and definitions.
const detailSources = [
  { label: 'Skills', buckets: ['skills'] },
  { label: 'MCP', buckets: ['mcp'] },
  { label: 'Harness', buckets: ['agents_global', 'agents_local'] },
];

// Share of the context in use that each source fills, from the experimental context-usage reading.
// Those buckets are OpenCode's own estimate and add up to `estimatedTotal`, which the measured
// prompt of the Context gauge does not match, so a row is a share of that estimate and never of the
// model window. A source with nothing in the context is left out. Returns undefined when the
// reading has no estimate to divide by, or when every source is empty.
export function contextBreakdown(info) {
  const total = info?.estimatedTotal;
  if (!Number.isFinite(total) || total <= 0) return;
  const tokens = new Map((info.buckets ?? []).map(bucket => [bucket.id, bucket.tokens]));
  const rows = detailSources.map(({ label, buckets }) => {
    const sum = buckets.reduce((count, id) => count + (tokens.get(id) ?? 0), 0);
    return { label, tokens: sum, percent: sum * 100 / total };
  }).filter(row => row.tokens > 0);
  return rows.length ? rows : undefined;
}

export function meter(percent, thresholds = [20, 40, 70]) {
  const cells = Math.min(16, Math.max(0, Math.round(percent * 16 / 100)));
  const level = thresholds.filter(limit => percent >= limit).length;
  return { filled: '━'.repeat(cells), empty: '─'.repeat(16 - cells), level, label: `${Math.round(percent)}%` };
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
export function tokenLabel({ tokens, capacity, capMatch }) {
  const total = capacity ? ` / ${compact.format(capacity)}` : '';
  const which = capMatch?.input ? `${compact.format(capMatch.input)} input ` : '';
  const cap = capacity && capMatch ? ` · matches OpenCode's ${which}cap` : '';
  return `${compact.format(tokens)}${total} tokens${cap}`;
}
