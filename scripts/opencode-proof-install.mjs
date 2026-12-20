import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
const sandbox = '/usr/bin/sandbox-exec';

export function install(source, env) {
  mkdirSync(source);
  const run = (...args) => execFileSync(sandbox, ['-p', policy, ...args], { cwd: source, env, timeout: 15000 });
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', path.join(source, 'plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  run('git', 'init', '-q', '-b', 'main');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  return `git+${pathToFileURL(source).href}#main::path:plugins/aidrian`;
}
