// Reads a plain git repository from its files, for the calls quick-git.mjs and quick-reads.mjs answer in process.
// Whatever these do not know throws PASS, and git answers that call.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

export const ID = /^[0-9a-f]{40}$/u;
export const NONE = '0'.repeat(40);
// A ref name with no special part.
export const REF = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*$/u;
// The settings of a repository that change nothing here.
const PLAIN = new RegExp(`^(?:${[
  'core\\.(?:repositoryformatversion=0|filemode=true|bare=false|logallrefupdates=true|ignorecase=(?:true|false)|precomposeunicode=(?:true|false))',
  'user\\.(?:name|email)=.*', 'commit\\.gpgsign=false', 'remote\\.[\\w-]+\\.(?:url|fetch|pushurl)=.*', 'branch\\.[\\w/-]+\\.(?:remote|merge)=.*',
  'maintenance\\.auto=false', 'gc\\.auto=0',
].join('|')})$`, 'u');
const BUSY = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'sequencer', 'rebase-merge', 'rebase-apply', 'shallow', 'commondir', 'index.lock', 'HEAD.lock', 'info/sparse-checkout', 'info/attributes', 'objects/info/alternates'];

// Thrown for a call git must answer. No ref, index, or config has changed when it is, only an object git would write too.
export const PASS = Symbol('git answers');
export const need = (holds) => {
  if (!holds) throw PASS;
};
export const textOf = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    need(error.code === 'ENOENT');
    return null;
  }
};
export const lines = (text) => (text ?? '').split('\n').filter(Boolean);

// A config text as { 'section.sub.key': value }, or git's when a line is not `[section]`, `[section "sub"]`, or
// `key = value`, or a key is there twice.
export function settings(text) {
  const out = new Map();
  let section = null;
  for (const line of lines(text)) {
    const head = /^\[([a-z]+)(?: "([\w/-]+)")?\]$/u.exec(line);
    if (head) section = head[2] === undefined ? head[1] : `${head[1]}.${head[2]}`;
    else {
      const pair = /^\t([A-Za-z]+) = ((?!\s)[^"\\#;]*[^"\\#;\s])$/u.exec(line);
      need(pair && section);
      const key = `${section}.${pair[1].toLowerCase()}`;
      need(PLAIN.test(`${key}=${pair[2]}`) && !out.has(key));
      out.set(key, pair[2]);
    }
  }
  return out;
}

// The repository whose top is `dir`, or git's: a plain one, with no other call in the middle of a change.
export function open(dir) {
  const git = path.join(dir, '.git');
  need(lstatSync(git, { throwIfNoEntry: false })?.isDirectory());
  need(!BUSY.some((name) => existsSync(path.join(git, name))));
  const config = settings(textOf(path.join(git, 'config')));
  need(config.get('core.bare') === 'false');
  return { dir, git, config };
}

export const loose = (git, id) => path.join(git, 'objects', id.slice(0, 2), id.slice(2));

// The object `id` as { type, body }, or git's when it is not in a file of its own.
export function object(git, id) {
  const file = loose(git, id);
  need(existsSync(file));
  const bytes = inflateSync(readFileSync(file));
  const end = bytes.indexOf(0);
  const [, type, length] = /^(blob|tree|commit|tag) (\d+)$/u.exec(bytes.toString('latin1', 0, Math.max(end, 0))) ?? [];
  const body = bytes.subarray(end + 1);
  need(type && Number(length) === body.length);
  return { type, body };
}

// The tree of the commit `id`.
export function treeOf(git, id) {
  const { type, body } = object(git, id);
  const tree = /^tree ([0-9a-f]{40})\n/u.exec(body.toString('latin1', 0, 46))?.[1];
  need(type === 'commit' && tree);
  return tree;
}

// The commit the full ref name `ref` holds, or null.
export function readRef(git, ref) {
  const file = path.join(git, ref);
  const at = lstatSync(file, { throwIfNoEntry: false });
  if (at?.isDirectory()) return null;
  // A link stands for the ref it leads to, as `ref: ` does.
  need(!at?.isSymbolicLink());
  const text = textOf(file)?.trim();
  if (text !== undefined) {
    need(ID.test(text));
    return text;
  }
  const packed = lines(textOf(path.join(git, 'packed-refs'))).find((line) => line.endsWith(` ${ref}`));
  return packed ? packed.slice(0, 40) : null;
}

// { ref, id } of HEAD: the branch it names, null when it is at a commit, and that commit, null before the first one.
export function head(git) {
  need(!lstatSync(path.join(git, 'HEAD'), { throwIfNoEntry: false })?.isSymbolicLink());
  const text = (textOf(path.join(git, 'HEAD')) ?? '').trim();
  if (ID.test(text)) return { ref: null, id: text };
  const ref = /^ref: (refs\/heads\/(.+))$/u.exec(text);
  need(ref && REF.test(ref[2]));
  return { ref: ref[1], id: readRef(git, ref[1]) };
}
