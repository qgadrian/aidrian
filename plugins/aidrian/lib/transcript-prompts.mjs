// Classification only. Stop boundaries, reply boundaries and typed grants deliberately have different trust policies.
// Attendance remains the host adapter's separate responsibility.
export function isPrompt(content) {
  if (typeof content === 'string') return true;
  if (!Array.isArray(content) || !content.length) return false;
  return content.every((block) => block?.type !== 'tool_result') &&
    !content.some((block) => block?.type === 'text' && String(block.text).startsWith('[Request interrupted'));
}

export function promptEntry(entry, policy = 'stop') {
  if (!entry) return false;
  const sidechain = entry.isSidechain === true;
  if (policy === 'strict') {
    if (entry.type !== 'user' || entry.origin?.kind !== 'human' || Object.hasOwn(entry, 'toolUseResult')) return false;
    if (entry.isMeta === true || sidechain || entry.isCompactSummary === true) return false;
    const content = entry.message?.content;
    return typeof content === 'string' || (Array.isArray(content) && content.every((block) => block?.type === 'text' || block?.type === 'image'));
  }
  if (policy === 'reply') return entry.type === 'user' && !entry.isMeta && isPrompt(entry.message?.content);
  if (entry.type === 'attachment') return entry.attachment?.type === 'queued_command' && (entry.attachment.origin?.kind ?? 'human') === 'human';
  return entry.type === 'user' && entry.isMeta !== true && !sidechain && entry.isCompactSummary !== true
    && (entry.origin?.kind ?? 'human') === 'human' && isPrompt(entry.message?.content);
}
