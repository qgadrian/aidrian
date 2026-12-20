import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { rows } from './rows.mjs';

const run = promisify(execFile);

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
