import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { readTranscript } from './opencode-transcript.mjs';

// Only for an explicitly managed, quiescent private home. Never discover a running service.
export async function readStandalone({ directory, sessionID }, run = promisify(execFile)) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return null;
  const env = { HOME: directory, TMPDIR: directory, PATH: process.env.PATH,
    XDG_STATE_HOME: path.join(directory, 'state'), XDG_DATA_HOME: path.join(directory, 'data'),
    XDG_CACHE_HOME: path.join(directory, 'cache'), XDG_CONFIG_HOME: path.join(directory, 'config') };
  return readTranscript({ sessionID, ms: 10000, async readPage({ sessionID: id, ...query }, signal) {
    const route = `/api/session/${id}/message?${new URLSearchParams(query)}`;
    const { stdout } = await run('opencode', ['api', '--standalone', 'get', route], {
      cwd: directory, env, signal, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL',
    });
    return JSON.parse(stdout);
  } });
}
