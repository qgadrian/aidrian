import { loadConfig } from './config.mjs';
import { replyWords } from './names.mjs';

// One line for the next turn, or nothing when the reply needs no correction.
export function namesReminder(reply, project, host) {
  if (typeof reply !== 'string') return '';
  const words = [...new Set(replyWords(reply))];
  if (!words.length) return '';
  const { names } = loadConfig(project).config;
  const ai = names.ai ?? host.ai;
  return `Names: the last reply said ${words.map((w) => JSON.stringify(w)).join(', ')}. In this reply, call the human ` +
    `${JSON.stringify(names.human)} and yourself ${JSON.stringify(ai)}; a word that quotes someone goes in quotes or backticks.`;
}
