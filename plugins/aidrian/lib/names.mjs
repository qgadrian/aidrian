// The names rule: agents name the human and the AI instead of saying "I", "me", "my", "you", or "your". Finds the
// words that break it in a question (hook-ask.mjs) or the last chat reply (hook-prompt.mjs), and the reply in a
// Claude Code transcript, which the stop hook's announce check reads too (stop-announce.mjs). Text in code or quotes is
// left alone, since it may quote a command, a UI string, or the human.
// Word edges are Unicode letters and marks, so "problème" or "Uděláme" does not read as "me". "mine" is left out on
// purpose: it is also a verb.

import { isPrompt, promptEntry } from './transcript-prompts.mjs';
import { parseLine as parse, textLines } from './transcript-lines.mjs';
export { isPrompt };

const APOSTROPHE = "['’]";
const START = '(?<![\\p{L}\\p{M}\\p{N}_])';
const END = '(?![\\p{L}\\p{M}\\p{N}_])';
// "I" alone, or a contraction of it; never the "I" of "I/O" or "I-beam".
const FIRST = new RegExp(`${START}I(?:${APOSTROPHE}(?:m|ll|ve|d))?${END}(?![/-])`, 'gu');
const OTHER = new RegExp(`${START}(?:me|my|myself|you(?:${APOSTROPHE}(?:re|ll|ve|d))?|your|yours|yourself|yourselves)${END}(?!-)`, 'giu');
// A single-quoted run, which may hold an apostrophe between two letters, as in 'Don't show me again'.
const SINGLE = /(^|[^\p{L}\p{N}])['‘](?:[^'‘’\n]|(?<=\p{L})['’](?=\p{L}))*['’](?![\p{L}\p{N}])/gu;

// The words that break the names rule in `text`, outside code and quotes, in the order they appear.
export function personalWords(text) {
  const bare = text
    .replace(/`[^`]*`/g, ' ')
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(SINGLE, '$1 ');
  return [...bare.matchAll(FIRST), ...bare.matchAll(OTHER)].sort((a, b) => a.index - b.index).map((m) => m[0]);
}

// personalWords for a Markdown reply: fenced code blocks and quoted lines (`> …`) are left out too.
export function replyWords(markdown) {
  const prose = markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, ' ')
    .split('\n')
    .filter((line) => !/^ {0,3}>/.test(line))
    .join('\n');
  return personalWords(prose);
}

// The text of the main session's last reply in a Claude Code transcript (JSON Lines): every text block the assistant
// wrote after the human's last prompt, or after the prompt before it when the newest prompt is already written.
// Subagent entries, tool output, and the host's own error entries are skipped. '' when there is none, and for a Codex
// rollout, whose entries never match.
export function lastReply(transcript) {
  return replyLines(textLines(transcript, { reverse: true }), textLines(transcript).next().value.line);
}

export function lastReplyFile(reader) {
  return replyLines(reader.reverse(), reader.forward().next().value.line);
}

function replyLines(lines, first) {
  if (parse(first)?.type === 'session_meta') return '';
  const parts = [];
  let turn = false;
  for (const { line } of lines) {
    const entry = parse(line);
    if (!entry || entry.isSidechain) continue;
    const content = entry.message?.content;
    if (promptEntry(entry, 'reply')) {
      if (turn) break;
      continue;
    }
    if (entry.type !== 'assistant' || !Array.isArray(content)) continue;
    turn = true;
    if (entry.isApiErrorMessage || entry.message?.model === '<synthetic>') continue;
    parts.unshift(...content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text));
  }
  return parts.join('\n\n');
}
