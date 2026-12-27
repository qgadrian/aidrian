import { execFileSync } from 'node:child_process';

export function macAcl(dir, run = execFileSync, platform = process.platform) {
  if (platform !== 'darwin') return false;
  // macOS prints each ACL entry on a separate line, even when extended attributes mask the "+" marker.
  // Inspection failures propagate: an unreadable ACL is not evidence of privacy.
  const listing = run('/bin/ls', ['-lde', dir], { encoding: 'utf8', env: { LC_ALL: 'C' } });
  return !/^[^\n]+\n$/u.test(listing);
}
