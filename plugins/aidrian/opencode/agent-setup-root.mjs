import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export function setupRoot(env = process.env) {
  const { XDG_CONFIG_HOME, OPENCODE_CONFIG, OPENCODE_CONFIG_DIR, OPENCODE_CONFIG_CONTENT } = env;
  if (OPENCODE_CONFIG || OPENCODE_CONFIG_DIR || OPENCODE_CONFIG_CONTENT ||
      (XDG_CONFIG_HOME && !isAbsolute(XDG_CONFIG_HOME))) {
    throw new Error('Custom configuration detected; use manual export.');
  }
  return join(XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
}
