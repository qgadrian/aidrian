// Match OpenCode's current turn, including completed compactions and reverts.
export function contextUsage(messages, models, boundary) {
  const end = boundary ? messages.findIndex(m => m.id === boundary) : messages.length;
  for (let i = end - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.type === 'compaction' && message.status === 'completed') return;
    if (message.type !== 'assistant' || !message.tokens) continue;
    const model = models?.find(m => m.providerID === message.model.providerID && m.id === message.model.id);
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
    return { tokens, capacity, percent, cached, cold: cached === 0 && cache.read === 0 };
  }
}

export function meter(percent, thresholds = [20, 40, 70]) {
  const cells = Math.min(16, Math.max(0, Math.round(percent * 16 / 100)));
  const level = thresholds.filter(limit => percent >= limit).length;
  return { filled: '━'.repeat(cells), empty: '─'.repeat(16 - cells), level, label: `${Math.round(percent)}%` };
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export function tokenLabel({ tokens, capacity }) {
  const total = capacity ? ` / ${compact.format(capacity)}` : '';
  return `${compact.format(tokens)}${total} tokens`;
}
