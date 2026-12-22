import { execFileSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

export function readStandalone(path, directory) {
  const file = name => join(directory, name);
  const env = { PATH: '/usr/bin:/bin', HOME: directory, TMPDIR: directory, SHELL: '/bin/sh',
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
  const args = ['-p', policy, binary, 'api', '--standalone', 'get', path];
  const stdout = execFileSync('/usr/bin/sandbox-exec', args, {
    cwd: directory, env, timeout: 10000, stdio: 'pipe', maxBuffer: 256 * 1024,
  });
  return JSON.parse(stdout);
}

function requireValid(condition) {
  if (!condition) throw new Error('Invalid OpenCode proposal');
}

function checkSession(info, id, parent, directory) {
  requireValid(info.id === id && info.parentID === parent && info.location?.directory === directory &&
    info.fork === undefined && info.revert === undefined);
}

function decode(message, messageID, owner, request) {
  requireValid(message.id === messageID && message.type === 'assistant' && message.agent === owner &&
    message.finish === 'stop' && message.error === undefined && message.retry === undefined &&
    Number.isSafeInteger(message.time?.created) &&
    Number.isSafeInteger(message.time?.completed) && message.time.completed > 0 &&
    message.time.completed >= message.time.created &&
    Array.isArray(message.content) && message.content.length === 1);
  const [part] = message.content;
  requireValid(part.type === 'text' && typeof part.text === 'string' && Buffer.byteLength(part.text) <= 65536);
  const value = JSON.parse(part.text);
  // Count object members before and after parsing: duplicate keys disappear in JSON.parse.
  const members = text => [...text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/gu)].filter(match => match[1]).length;
  requireValid(members(part.text) === members(JSON.stringify(value)));
  requireValid(Object.keys(value).length === 3 && value.request === request &&
    ['new-key', 'sync'].includes(value.phase) && Array.isArray(value.entries) && value.entries.length);
  for (const entry of value.entries) {
    requireValid(Object.keys(entry).length === 3 &&
      typeof entry.namespace === 'string' && Array.isArray(entry.key) && entry.key.every(k => typeof k === 'string') &&
      entry.values && typeof entry.values === 'object' && !Array.isArray(entry.values) &&
      Object.values(entry.values).every(v => typeof v === 'string'));
  }
  return { phase: value.phase, entries: value.entries };
}

// The operator pins the translator, root and child. Never discover them from the answer.
export async function readProposal(spec, messageID, transport = readStandalone) {
  try {
    const { owner, session, parent, directory, request } = spec;
    requireValid([session, parent].every(id => typeof id === 'string' && /^ses_[a-zA-Z0-9]+$/u.test(id)) &&
      parent !== session && typeof messageID === 'string' && /^msg_[a-zA-Z0-9]+$/u.test(messageID) &&
      isAbsolute(directory) && typeof owner === 'string' && owner.trim() && typeof request === 'string' && request.trim());
    const { data: root } = await transport(`/api/session/${parent}`, directory);
    checkSession(root, parent, undefined, directory);
    const path = `/api/session/${session}`;
    const { data: child } = await transport(path, directory);
    checkSession(child, session, parent, directory);
    requireValid(child.agent === owner && typeof root.projectID === 'string' && child.projectID === root.projectID);
    const { data: message } = await transport(`${path}/message/${messageID}`, directory);
    return decode(message, messageID, owner, request);
  } catch {
    // Both JSON and CLI errors can quote private output.
    throw new Error('Cannot verify OpenCode locale proposal');
  }
}
