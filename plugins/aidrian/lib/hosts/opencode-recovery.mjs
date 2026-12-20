import { visitMessages } from './opencode-transcript.mjs';

// The caller selects a previously recorded root. No result authorizes a retry.
export async function firstTurnStatus(client, sessionID, prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return 'unknown';
  const evidence = [];
  let matched = null;
  const complete = await visitMessages({ sessionID, readPage: (query, signal) =>
    client.message.list(query, { signal }) }, message => {
    // The client may reuse and mutate records while fetching the next page.
    const count = evidence.push(JSON.stringify(message));
    if (count === 1) return message.type === 'user' && message.text === prompt;
    if (count === 2) return message.type === 'assistant' && message.finish === 'stop' &&
      message.error == null && Array.isArray(message.content) && message.content.length > 0 &&
      message.content.every(part => part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0);
    return count === 3 && message.type === 'idle' && message.outcome === 'succeeded' && message.error == null;
  }, () => {
    if (evidence.length !== 1 && evidence.length !== 3) return null;
    matched = 0;
    return message => JSON.stringify(message) === evidence[matched++];
  });
  const count = evidence.length;
  if (!complete || (matched !== null && matched !== count)) return 'unknown';
  if (count === 1) return 'prompt-only';
  return count === 3 ? 'succeeded' : 'unknown';
}
