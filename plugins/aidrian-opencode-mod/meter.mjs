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

// Whether OpenCode's built-in context caps resolved this model's window, by the figures each plugin writes: a `claude`
// family held at exactly 432,000, or a `gpt` family at one of Codex's own ceilings with the context narrowed to that
// input plus the output. The equation alone is not enough, since an uncapped GPT catalog window satisfies it too
// (922,000 input + 128,000 output = 1,050,000 context), so only these ceilings count, and a `gpt` model the plugin
// capped to a smaller cost tier instead goes unlabelled. Neither plugin keeps the original window, so a capped figure
// can only be labelled, never read past. docs/providers/opencode.md#built-in-context-caps.
export const CLAUDE_CONTEXT_CAP = 432_000;
export const OPENAI_INPUT_CAPS = [272_000, 500_000];
export function cappedWindow(model) {
  const { context, input = 0, output = 0 } = model?.limit ?? {};
  const family = model?.family;
  if (typeof family !== 'string') return false;
  if (family.startsWith('claude')) return context === CLAUDE_CONTEXT_CAP;
  return family.startsWith('gpt') && OPENAI_INPUT_CAPS.includes(input) && context === input + output;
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
    return { tokens, capacity, percent, cached, cold: cached === 0 && cache.read === 0, capped: cappedWindow(model) };
  }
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

// The capacity is OpenCode's resolved window, so a capped one says so rather than passing for the model's own.
export function tokenLabel({ tokens, capacity, capped }) {
  const total = capacity ? ` / ${compact.format(capacity)}` : '';
  const cap = capacity && capped ? ' · OpenCode cap' : '';
  return `${compact.format(tokens)}${total} tokens${cap}`;
}
