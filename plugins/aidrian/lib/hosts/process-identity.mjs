import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { runCommand } from './process.mjs';

export const PS_TIMEOUT = 10_000;
// The most output a process table listing may print: every process's whole command line, which on a busy machine is
// past spawnSync's 1 MiB default, so a listing cut there would find no process.
export const PS_BUFFER = 64 * 1024 * 1024;
const PROCESS_ID = /^pid-([1-9][0-9]{0,9})-([0-9a-f]{16})$/u;
// The process table read the same in every environment: its start time in English, in UTC.
export const PS_ENV = () => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC' });

// The process table's program, by its absolute path, so no folder on PATH can stand in for it; null where there is none,
// as on Windows. Looked for on first use: hooks load every adapter, which reads no file when loaded.
let ps;
export const psProgram = () => (ps ??= ['/bin/ps', '/usr/bin/ps'].find((file) => existsSync(file)) ?? null);

// The state and start of process `pid` as the process table gives them: { gone: true } when it lists no such process,
// { digest, zombie } with the digest of its start time, or null when the table cannot be read.
export function processState(pid, run = runCommand) {
  const program = psProgram();
  if (!program || !Number.isInteger(pid) || pid < 1) return null;
  const result = run(program, ['-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], { cwd: undefined, timeout: PS_TIMEOUT, env: PS_ENV(), maxBuffer: PS_BUFFER });
  if (result.error) return null;
  const text = String(result.stdout ?? '').trim();
  if (text === '') return result.status === 0 ? null : { gone: true };
  const [stat, ...start] = text.split(/\s+/u);
  if (start.length === 0) return null;
  return { digest: createHash('sha256').update(start.join(' ')).digest('hex').slice(0, 16), zombie: stat.startsWith('Z') };
}

// The pid and start digest a start's id names, or null.
export function processOf(id) {
  const match = PROCESS_ID.exec(String(id ?? ''));
  return match ? { pid: Number(match[1]), digest: match[2] } : null;
}

// Whether the process a start's id names runs no more: true when the table lists no such pid, a zombie, or a process
// that started at another time, which took the pid over; false while it runs; null when the table cannot be read or the
// id names no process.
export function processEnded({ id, run = runCommand }) {
  const own = processOf(id);
  if (!own) return null;
  const state = processState(own.pid, run);
  if (!state) return null;
  return Boolean(state.gone || state.zombie || state.digest !== own.digest);
}
