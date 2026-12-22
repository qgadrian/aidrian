import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { rows } from './rows.mjs';

const run = promisify(execFile);

// One per mounted view. Effect cleanup stops polling but a manual refresh keeps compatible rows.
export function snapshotRefresh(publish, read = readSnapshot) {
  let key;
  let data;
  return (target, config) => {
    const { ticketPrefixes, worktrees, tickets, prs, maximum, lessons, decisions, audits } = config;
    const next = target && JSON.stringify([target.binary, target.directory, target.session,
      ticketPrefixes, worktrees, tickets, prs, maximum, lessons, decisions, audits]);
    if (key !== next) data = undefined;
    key = next;
    if (!target) {
      publish(undefined, 'Local snapshot unavailable');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function update() {
      try {
        const value = await read(target, signal, ticketPrefixes, config);
        if (signal.aborted) return;
        data = value;
        publish(data, '');
      } catch {
        if (signal.aborted) return;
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

export function localTarget(binary, directory, session) {
  if (typeof binary !== 'string' || !isAbsolute(binary)) return;
  if (!directory || resolve(directory) !== process.cwd() || !/^ses_[a-zA-Z0-9]+$/u.test(session)) return;
  return { binary, directory, session };
}

export async function readSnapshot({ binary, directory, session }, signal, ticketPrefixes = '', settings = {}) {
  const args = ['session', 'snapshot', '--session', session, '--json', '--deadline-ms', '4000'];
  if (typeof ticketPrefixes === 'string' && ticketPrefixes) args.push(`--ticket-prefixes=${ticketPrefixes}`);
  const { stdout } = await run(binary, args, { cwd: directory, timeout: 10000, signal });
  const snapshot = JSON.parse(stdout);
  if (snapshot.session?.id !== session) throw new Error('Unexpected snapshot session');
  return { summary: rows(snapshot, false, settings), details: rows(snapshot, true, settings) };
}
