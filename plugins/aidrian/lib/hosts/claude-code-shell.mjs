// The aliases of the shell Claude Code's Bash tool runs commands in. Claude Code writes the user's functions, options, and
// aliases to `shell-snapshots/snapshot-<shell>-….sh` in its config folder, and sources that file before each command.
// Nothing says which snapshot is a session's own, so the newest is read: it may belong to another session of the same user.
// docs/providers/claude-code.md#shell-aliases.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { configDir } from './claude-code-config.mjs';

const SNAPSHOT = /^snapshot-.*\.sh$/u;
const MAX_BYTES = 8 * 1024 * 1024;
// `alias name=value` or `alias -- name=value` at the start of a line. Another option, such as zsh's `-g`, makes no match.
const ALIAS_LINE = /^alias (?:-- )?([^\s=]+)=(.*)$/gmu;
// The values read: one pair of single quotes with no quote inside, or a bare run of plain characters.
const ALIAS_VALUE = /^(?:'([^']*)'|([A-Za-z0-9_@%+=:,./-]+))$/u;

// The aliases among `names` in the newest snapshot, as [{ name, value }]: empty when it holds none of them, and null when
// nothing says, as with no snapshot, one too large, or one it cannot read. A name's last line wins, as in the shell, and a
// value in any other spelling leaves its name out.
export function shellAliases({ env = process.env, names }) {
  try {
    const folder = path.join(configDir(env), 'shell-snapshots');
    const snapshots = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && SNAPSHOT.test(entry.name))
      .map(({ name }) => {
        const file = path.join(folder, name);
        const { mtimeMs, size } = statSync(file);
        return { file, mtimeMs, size };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const [newest] = snapshots;
    if (!newest || newest.size > MAX_BYTES) return null;
    const found = new Map();
    for (const [, name, written] of readFileSync(newest.file, 'utf8').matchAll(ALIAS_LINE)) {
      if (!names.includes(name)) continue;
      const value = ALIAS_VALUE.exec(written);
      if (value) found.set(name, value[1] ?? value[2]);
      else found.delete(name);
    }
    return [...found].map(([name, value]) => ({ name, value }));
  } catch {
    return null;
  }
}
