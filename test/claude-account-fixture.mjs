// A signed-in Claude account for the tests of the limits exchange: the ids and email a profile's .claude.json holds,
// none of which may ever reach a file the exchange writes, and the key the exchange files that account's readings under.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { accountKey } from '../plugins/aidrian/lib/hosts/claude-code-account.mjs';

export const ACCOUNT = Object.freeze({
  accountUuid: '0f0e0d0c-0b0a-4909-8807-060504030201',
  organizationUuid: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  emailAddress: 'fixture@example.invalid',
});
export const OTHER_ACCOUNT = Object.freeze({ ...ACCOUNT, accountUuid: '11111111-2222-4333-8444-555555555555' });

// Writes `<folder>/.claude.json` signed in to `account`, and answers the key its readings are filed under.
export function signIn(folder, account = ACCOUNT) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.claude.json'), JSON.stringify({ oauthAccount: account, projects: {} }));
  const { key, problem } = accountKey({ CLAUDE_CONFIG_DIR: folder });
  if (!key) throw new Error(problem);
  return key;
}
