// Attended only: trusted checkout, Git configuration, hooks and transport, exclusive
// operator on both branches. A plain push cannot lock the remote across inspection.
// On failure leave the real index, refs and hook effects for operator inspection.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { checkoutEnv } from './workspace.mjs';

function requireMatch(ok, subject) {
  if (!ok) throw new Error(`Publication refused: ${subject}`);
}

function oid(value) {
  requireMatch(typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value), 'full object ID required');
  return value;
}

function checkout({ cwd, branch, paths, base, remote }, index) {
  oid(base);
  requireMatch(realpathSync(cwd) === cwd, 'real worktree root required');
  requireMatch(typeof branch === 'string' && branch && !['main', 'master', 'HEAD', '(detached)'].includes(branch)
    && !branch.startsWith('refs/'), 'nondefault short branch required');
  requireMatch(typeof remote === 'string' && isAbsolute(remote) && !/[\r\n]/.test(remote)
    && realpathSync(remote) === remote && statSync(remote).isDirectory(), 'expected an absolute local receiver');
  requireMatch(Array.isArray(paths) && paths.length && new Set(paths).size === paths.length, 'expected unique paths');
  for (const path of paths) {
    const file = `${cwd}/${path}`;
    requireMatch(typeof path === 'string' && realpathSync(file) === file && statSync(file).isFile(), 'regular file required');
  }
  const env = checkoutEnv();
  env.GIT_ALLOW_PROTOCOL = 'file';
  if (index) env.GIT_INDEX_FILE = index;
  return (...args) => execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\n$/, '');
}

function inspect(run, { cwd, branch, paths }, head, state) {
  const [root, gitDir] = run('rev-parse', '--show-toplevel', '--absolute-git-dir').split('\n');
  requireMatch(root === cwd, 'wrong root');
  const operations = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  requireMatch(!operations.some(name => existsSync(join(gitDir, name))), 'Git operation in progress');
  const records = run('--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z',
    '--untracked-files=all', '--ignore-submodules=none').split('\0');
  requireMatch(records.shift() === `# branch.oid ${head}` && records.shift() === `# branch.head ${branch}`, 'branch or HEAD drift');
  const remaining = new Set(state ? paths : []);
  for (const record of records) {
    if (!record || record.startsWith('# ')) continue;
    const match = /^1 (\S+) N\.\.\. (100644|100755) \2 \2 \w+ \w+ (.*)$/s.exec(record);
    requireMatch(match && match[1] === state && remaining.delete(match[3]), 'unexpected worktree or index change');
  }
  requireMatch(!remaining.size, 'approved changes missing');
}

function predecessor(run, { branch, remote }) {
  requireMatch(run('remote', 'get-url', '--push', '--all', 'origin') === remote
    && run('ls-remote', '--get-url', '--', remote) === remote, 'origin destination changed');
  // -C can discover a parent repository. Require the exact bare root before transport.
  requireMatch(run('-C', remote, 'rev-parse', '--is-bare-repository', '--absolute-git-dir') === `true\n${remote}`,
    'expected a local bare receiver root');
  const ref = `refs/heads/${branch}`;
  const rows = run('ls-remote', '--symref', '--', remote, 'HEAD', ref).split('\n');
  requireMatch(!rows.includes(`ref: ${ref}\tHEAD`), 'remote default branch');
  const hasDefault = rows.some(row => row.endsWith('\tHEAD'));
  requireMatch(!hasDefault || rows.some(row => row.startsWith('ref: refs/heads/') && row.endsWith('\tHEAD')),
    'unknown remote default branch');
  const hits = rows.filter(row => row.endsWith(`\t${ref}`));
  requireMatch(hits.length === 1, 'remote branch missing');
  return oid(hits[0].split('\t')[0]);
}

export function reviewTree(input) {
  const run = checkout(input);
  inspect(run, input, input.base, '.M');
  const remoteHead = predecessor(run, input);
  requireMatch(remoteHead === input.base, 'unpublished commits or changed remote');
  const dir = mkdtempSync(join(tmpdir(), 'locale-review-'));
  try {
    const preview = checkout(input, join(dir, 'index'));
    preview('read-tree', input.base);
    preview('add', '--', ...input.paths);
    return { tree: oid(preview('write-tree')), remoteHead };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verifyCommit(run, input, commit) {
  inspect(run, input, oid(commit), null);
  requireMatch(run('show', '-s', '--format=%T %P', commit) === `${oid(input.tree)} ${input.base}`, 'wrong tree or parent');
  const raw = run('cat-file', 'commit', commit);
  requireMatch(raw.slice(raw.indexOf('\n\n') + 2) === input.message.replace(/\n$/, ''), 'commit message changed');
  const changed = run('diff-tree', '--no-commit-id', '-r', '-z', '--name-only', input.base, commit).split('\0');
  requireMatch(changed.length === input.paths.length + 1 && input.paths.every(path => changed.includes(path)), 'wrong committed paths');
}

export function commitReviewed(input) {
  const { tree, remoteHead, message } = input;
  requireMatch(typeof message === 'string' && message.trim() && message.isWellFormed() && !message.includes('\0'),
    'valid message required');
  const preview = reviewTree(input);
  requireMatch(preview.tree === tree && preview.remoteHead === remoteHead, 'review drift');
  const run = checkout(input);
  inspect(run, input, input.base, '.M');
  run('add', '--', ...input.paths);
  inspect(run, input, input.base, 'M.');
  requireMatch(run('write-tree') === tree && predecessor(run, input) === remoteHead, 'staging drift');
  run('commit', '--cleanup=verbatim', '-m', message);
  const commit = run('rev-parse', 'HEAD');
  verifyCommit(run, input, commit);
  return commit;
}

export function pushReviewed(input) {
  const { branch, commit, base, remoteHead } = input;
  const run = checkout(input);
  verifyCommit(run, input, commit);
  requireMatch(oid(remoteHead) === base, 'unpublished commits or changed remote');
  const current = predecessor(run, input);
  if (current === commit) return 'already-pushed';
  requireMatch(current === remoteHead, 'remote predecessor changed');
  run('-c', 'remote.origin.mirror=false', 'push', '--no-follow-tags', '--recurse-submodules=no',
    'origin', `${commit}:refs/heads/${branch}`);
  requireMatch(predecessor(run, input) === commit, 'remote update unconfirmed');
  return 'pushed';
}
