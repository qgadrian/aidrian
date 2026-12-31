import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { SESSION_ID } from '../aidrian/lib/fs.mjs';
import { MAX_MEMBERS } from '../aidrian/lib/session-family.mjs';
import { rows } from './rows.mjs';

const run = promisify(execFile);

// One per mounted view. Effect cleanup stops polling but a manual refresh keeps compatible rows.
export function snapshotRefresh(publish, read = readSnapshot) {
  let key;
  let data;
  return (target, config) => {
    const { ticketPrefixes, worktrees, tickets, prs, maximum, lessons, decisions, audits, handoff } = config;
    const next = target && JSON.stringify([target.binary, target.directory, target.session,
      ticketPrefixes, worktrees, tickets, prs, maximum, lessons, decisions, audits, handoff]);
    if (key !== next) data = undefined;
    key = next;
    if (!target) {
      publish(undefined, 'Local snapshot unavailable');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    function current() {
      if (signal.aborted) return false;
      if (atLaunchDirectory(target.directory)) return true;
      data = undefined;
      publish(undefined, 'Local snapshot unavailable');
      return false;
    }
    async function update() {
      if (!current()) return;
      try {
        const value = await read(target, signal, ticketPrefixes, config);
        if (!current()) return;
        data = value;
        publish(data, '');
      } catch {
        if (!current()) return;
        publish(data, data ? 'Snapshot stale' : 'Snapshot unavailable');
      }
      timer = setTimeout(update, config.seconds * 1000);
    }
    publish(data, 'Loading…');
    void update();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  };
}

export function atLaunchDirectory(directory, workspaceID) {
  if (workspaceID !== undefined || typeof directory !== 'string') return false;
  try {
    if (!isAbsolute(directory) || resolve(directory) !== process.cwd()) return false;
    // A cached cwd can name a replacement checkout after the original was removed.
    const cwd = statSync('.', { bigint: true });
    const named = statSync(directory, { bigint: true });
    return cwd.dev === named.dev && cwd.ino === named.ino;
  } catch {
    return false;
  }
}

const SESSION = /^ses_[a-zA-Z0-9]+$/u;
// A member id: an OpenCode id that the CLI's `--member` check, SESSION_ID, also takes, since one id the CLI refuses
// makes the whole snapshot exit 1 and blanks the cockpit.
const member = (id) => typeof id === 'string' && SESSION.test(id) && SESSION_ID.test(id);

export function localTarget(binary, directory, session, workspaceID) {
  if (typeof binary !== 'string' || !isAbsolute(binary)) return;
  if (!SESSION.test(session) || !atLaunchDirectory(directory, workspaceID)) return;
  return { binary, directory, session };
}

// The sessions of the family `family`, the ids the TUI has loaded for the root `root`, that the snapshot reads plan
// marks of: each once, the root left out, ids `member` takes alone, at most MAX_MEMBERS, the most recently created
// first by `createdOf(id)`, the session's created time, and those with none after them in the family's order. The
// family lists sessions in the order the TUI remembered them, so neither end is the newest. A child records its marks
// under its own id, so the root's row shows a plan a child marked only through these (docs/providers/opencode.md).
export function memberIds(family, root, createdOf = () => undefined) {
  const ids = family && typeof family[Symbol.iterator] === 'function' ? [...new Set(family)] : [];
  const created = (id) => {
    const at = createdOf(id);
    return Number.isFinite(at) ? at : -Infinity;
  };
  return ids.filter((id) => id !== root && member(id)).toSorted((a, b) => created(b) - created(a) || 0).slice(0, MAX_MEMBERS);
}

// `members`, when the target has it, is read at each call, so a family that grows between polls reaches the next read
// without changing the target snapshotRefresh keys on.
export async function readSnapshot({ binary, directory, session, members }, signal, ticketPrefixes = '', settings = {}) {
  const args = ['session', 'snapshot', '--session', session, '--json', '--deadline-ms', '4000'];
  for (const id of members?.() ?? []) args.push('--member', id);
  if (typeof ticketPrefixes === 'string' && ticketPrefixes) args.push(`--ticket-prefixes=${ticketPrefixes}`);
  const { stdout } = await run(binary, args, { cwd: directory, timeout: 10000, signal });
  const snapshot = JSON.parse(stdout);
  if (snapshot.session?.id !== session) throw new Error('Unexpected snapshot session');
  return { summary: rows(snapshot, false, settings), details: rows(snapshot, true, settings) };
}
