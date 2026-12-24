// Answers the plugin's own plain git reads in process for quick-git.mjs: where a repository is, what a ref names, what a
// commit holds, a setting, a remote, and how two commits are related.
//
// Each takes the call and the words after the subcommand, and gives [exit status, output]. It answers at the top of a
// plain repository, from loose objects alone, and hands every other call to git: one git answers with a message, a ref
// that points at a ref, a packed or missing object, history with a merge, and any option or name not matched below.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { head, ID, need, NONE, object, open, readRef, REF, textOf, treeOf } from './quick-repository.mjs';

// The repository at the call's folder with its real place and HEAD: { dir, git, config, top, at }.
function plain(call) {
  const repository = open(call.dir);
  const { git } = repository;
  need(existsSync(path.join(git, 'objects')) && existsSync(path.join(git, 'refs')) && !existsSync(path.join(git, 'info/grafts')));
  return { ...repository, top: realpathSync.native(call.dir), at: head(git) };
}

// The id the full ref name `name` holds, or null when no ref answers to it, in the other places git looks too.
function refId(git, name) {
  need(name.startsWith('refs/') && REF.test(name) && !name.endsWith('.lock') && !/-g[0-9a-f]+$/iu.test(name));
  const id = readRef(git, name);
  if (id === null) need(['refs', 'refs/tags', 'refs/heads', 'refs/remotes'].every((at) => readRef(git, `${at}/${name}`) === null && !existsSync(path.join(git, at, name, 'HEAD'))));
  return id;
}

// The id of a full commit id, `HEAD`, or a full ref name, with `^{commit}` or `^{tree}` followed, or null for no such ref.
function resolve({ git, at }, revision) {
  const [, name, peel] = /^(.*?)(?:\^\{(commit|tree)\})?$/u.exec(revision);
  if (name === 'HEAD') need(at.id);
  const id = ID.test(name) ? name : name === 'HEAD' ? at.id : refId(git, name);
  if (!id || !peel) return id;
  const tree = treeOf(git, id);
  return peel === 'tree' ? tree : id;
}

// The entries of the tree `id`, in git's order: [{ name, mode, id }].
function entriesOf(git, id) {
  const { type, body } = object(git, id);
  need(type === 'tree');
  const entries = [];
  for (let at = 0; at < body.length;) {
    const space = body.indexOf(0x20, at);
    const end = body.indexOf(0, space);
    entries.push({ mode: body.toString('latin1', at, space), name: body.toString('utf8', space + 1, end), id: body.toString('hex', end + 1, end + 21) });
    at = end + 21;
  }
  return entries;
}

// The tree of the revision `name`, a commit.
function rootOf(repository, name) {
  const id = resolve(repository, name);
  need(id);
  return treeOf(repository.git, id);
}

// The entry at `file` in the tree `id`, or null. A name git would read as a pattern, a folder, or a place from here is git's.
function entryAt(git, id, file) {
  need(/^[A-Za-z0-9._][A-Za-z0-9._/ -]*$/u.test(file) && path.posix.normalize(file) === file && !file.endsWith('/') && !/^\.\.?(?:\/|$)/u.test(file));
  let found = { mode: '40000', id };
  for (const part of file.split('/')) {
    found = found?.mode === '40000' ? entriesOf(git, found.id).find(({ name }) => name === part) : null;
    if (!found) return null;
  }
  return found;
}

// The object `<revision>:<path>` names, as object() gives it. One that is not there is git's to refuse.
function objectAt(repository, name) {
  const colon = name.indexOf(':');
  need(colon > 0);
  // A `./` starts at the call's folder, here the top.
  const entry = entryAt(repository.git, rootOf(repository, name.slice(0, colon)), name.slice(colon + 1).replace(/^\.\//u, ''));
  need(entry && entry.mode !== '160000');
  return object(repository.git, entry.id);
}

function revParse(call, args) {
  const repository = plain(call);
  if (args[0] === '--verify') {
    need(args[1] === '--quiet' && args.length === 3);
    const id = resolve(repository, args[2]);
    return id ? [0, `${id}\n`] : [1, ''];
  }
  const { top } = repository;
  const absolute = args[0] === '--path-format=absolute';
  const folders = { '--show-toplevel': top, '--show-prefix': '', ...(absolute && { '--git-common-dir': path.join(top, '.git'), '--git-dir': path.join(top, '.git') }) };
  const asked = absolute ? args.slice(1) : args;
  need(asked.length > 0 && asked.every((arg) => Object.hasOwn(folders, arg)));
  return [0, asked.map((arg) => `${folders[arg]}\n`).join('')];
}

function show(call, args) {
  need(args.length === 2 && args[1] === '--');
  const { type, body } = objectAt(plain(call), args[0]);
  need(type === 'blob');
  return [0, body];
}

function catFile(call, args) {
  need(args.length === 2 && ['-e', '-p', '-t'].includes(args[0]));
  const { type, body } = objectAt(plain(call), args[1]);
  need(args[0] !== '-p' || type === 'blob');
  return [0, { '-e': '', '-p': body, '-t': `${type}\n` }[args[0]]];
}

// Every file of the tree `id`, in git's order: [{ name, mode, id }], each name from the top.
function filesOf(git, id, folder = '') {
  return entriesOf(git, id).flatMap(({ name, mode, id: inner }) => (mode === '40000' ? filesOf(git, inner, `${folder}${name}/`) : [{ name: `${folder}${name}`, mode, id: inner }]));
}

function lsTree(call, args) {
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  const flags = args.slice(0, end).filter((arg) => arg.startsWith('-'));
  const named = args.slice(0, end).filter((arg) => !arg.startsWith('-'));
  const paths = args.slice(end + 1);
  need(named.length === 1 && flags.includes('-z') && flags.includes('--name-only') && flags.every((flag) => ['-r', '-z', '--name-only', '--full-tree'].includes(flag)));
  const repository = plain(call);
  const root = rootOf(repository, named[0]);
  if (!flags.includes('-r')) {
    need(paths.length === 1);
    return [0, entryAt(repository.git, root, paths[0]) ? `${paths[0]}\0` : ''];
  }
  need(paths.length === 0);
  return [0, filesOf(repository.git, root).map(({ name }) => `${name}\0`).join('')];
}

// The files of a commit, of one ending, that hold a text (lib/git.mjs filesHolding).
function grep(call, args) {
  const [, , , text, revision, , pattern] = args;
  need(args.length === 7 && args.slice(0, 3).join(' ') === '-l -z -F' && args[5] === '--' && /^[\w:-]+$/u.test(text) && /^\*\.[a-z]+$/u.test(pattern));
  const repository = plain(call);
  const files = filesOf(repository.git, rootOf(repository, revision)).filter(({ name, mode }) => mode.startsWith('100') && name.endsWith(pattern.slice(1)));
  const found = files.filter(({ id }) => object(repository.git, id).body.includes(text));
  return [found.length ? 0 : 1, found.map(({ name }) => `${revision}:${name}\0`).join('')];
}

// `id` and every commit before it, the newest first, in a history with no merge.
function history(git, id) {
  const ids = [];
  for (let at = id; at;) {
    ids.push(at);
    const { type, body } = object(git, at);
    need(type === 'commit');
    const text = body.toString('latin1');
    const parents = [...text.slice(0, text.indexOf('\n\n')).matchAll(/^parent ([0-9a-f]{40})$/gmu)];
    need(parents.length < 2);
    at = parents[0]?.[1];
  }
  return ids;
}

function mergeBase(call, args) {
  const repository = plain(call);
  const isAncestor = args[0] === '--is-ancestor';
  const named = isAncestor ? args.slice(1) : args;
  need(named.length === 2);
  const [one, other] = named.map((name) => resolve(repository, name));
  need(one && other);
  const [before, after] = [history(repository.git, one), history(repository.git, other)];
  if (isAncestor) return [after.includes(one) ? 0 : 1, ''];
  const base = before.find((id) => after.includes(id));
  return base ? [0, `${base}\n`] : [1, ''];
}

function worktree(call, args) {
  need(args.join(' ') === 'list --porcelain');
  const { git, top, at } = plain(call);
  need(!existsSync(path.join(git, 'worktrees')));
  return [0, `worktree ${top}\nHEAD ${at.id ?? NONE}\n${at.ref ? `branch ${at.ref}` : 'detached'}\n\n`];
}

// The patterns the plugin gives `config --get-regexp`, each as the settings it finds in a plain repository, which holds no
// credential helper (quick-repository.mjs PLAIN).
const PATTERNS = { '^remote\\..*\\.url$': /^remote\..*\.url$/u, '^credential\\..*helper$': null };

function config(call, args) {
  const { config: held } = plain(call);
  const flags = args.filter((arg) => arg.startsWith('--'));
  const names = args.filter((arg) => !arg.startsWith('--'));
  need(names.length === 1 && args.at(-1) === names[0]);
  if (flags.join(' ') === '--get-regexp') {
    need(Object.hasOwn(PATTERNS, names[0]));
    const found = [...held].filter(([key]) => PATTERNS[names[0]]?.test(key));
    return [found.length ? 0 : 1, found.map(([key, value]) => `${key} ${value}\n`).join('')];
  }
  need(['', '--get', '--local --no-includes --get-all'].includes(flags.join(' ')) && /^(?:user\.(?:name|email)|remote\.[\w-]+\.url)$/u.test(names[0]));
  const value = held.get(names[0]) ?? (flags.includes('--local') ? undefined : call.global.get(names[0]));
  return value === undefined ? [1, ''] : [0, `${value}\n`];
}

function remote(call, args) {
  const { git, config: held } = plain(call);
  // Where an old repository keeps remotes in files.
  need(['remotes', 'branches'].every((name) => !existsSync(path.join(git, name)) || readdirSync(path.join(git, name)).length === 0));
  if (args.length === 0) return [0, [...new Set([...held.keys()].flatMap((key) => /^remote\.(.+)\.[a-z]+$/u.exec(key)?.[1] ?? []))].sort().map((name) => `${name}\n`).join('')];
  const [verb, ...rest] = args;
  const name = rest.pop();
  need(verb === 'get-url' && rest.every((arg) => ['--push', '--all'].includes(arg)) && !name?.startsWith('-'));
  const url = held.get(`remote.${name}.url`);
  need(url);
  return [0, `${(rest.includes('--push') && held.get(`remote.${name}.pushurl`)) || url}\n`];
}

function symbolicRef(call, args) {
  need(args.length === 2 && args[0] === '--quiet');
  const { git, at } = plain(call);
  if (args[1] === 'HEAD') return at.ref ? [0, `${at.ref}\n`] : [1, ''];
  need(/^refs\/remotes\/[\w-]+\/HEAD$/u.test(args[1]));
  need(textOf(path.join(git, args[1])) === null);
  return [1, ''];
}

export const READS = { 'cat-file': catFile, config, grep, 'ls-tree': lsTree, 'merge-base': mergeBase, remote, 'rev-parse': revParse, show, 'symbolic-ref': symbolicRef, worktree };
