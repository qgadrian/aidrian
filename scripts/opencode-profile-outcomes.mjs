import { readFileSync } from 'node:fs';
import { profileOutcomes } from '../plugins/aidrian-opencode-mod/profile-outcomes.mjs';

try {
  if (process.stdin.isTTY) throw new Error();
  const records = JSON.parse(readFileSync(0, 'utf8'));
  if (!Array.isArray(records)) throw new Error();
  console.log(JSON.stringify(profileOutcomes(records), null, 2));
} catch {
  console.error('Supply a JSON array of {session, messages} snapshots with unique session IDs on stdin.');
  process.exitCode = 1;
}
