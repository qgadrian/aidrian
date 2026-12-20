import { visitMessages } from './opencode-transcript.mjs';

// The caller selects a previously recorded root. No result authorizes a retry.
export async function firstTurnStatus(client, sessionID, prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return 'unknown';
  let count = 0;
  const complete = await visitMessages({ sessionID, readPage: (query, signal) =>
    client.message.list(query, { signal }) }, message => {
    count++;
    if (count === 1) return message.type === 'user' && message.text === prompt;
    if (count === 2) return message.type === 'assistant' && message.finish === 'stop' &&
      message.error == null && Array.isArray(message.content) && message.content.length > 0 &&
      message.content.every(part => part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0);
    return count === 3 && message.type === 'idle' && message.outcome === 'succeeded' && message.error == null;
  });
  if (!complete) return 'unknown';
  if (count === 1) return 'prompt-only';
  return count === 3 ? 'succeeded' : 'unknown';
}
