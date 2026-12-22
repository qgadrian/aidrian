// Git's answers, kept for this process and given again only while every file each one was read from holds the same text.
//
// The plugin asks git the same few questions many times: where a checkout's folders are, a config value, which commit a
// ref names, what a commit holds. Starting git costs far more than reading the small files its answer comes from. So an
// answer is kept with the exact text of those files, and each later ask reads them again: any difference, and git runs.
//
// Only the questions in QUESTIONS are kept, and only in a plain repository, as `evidence` reads one, or in no repository at
// all. Anything else, such as a config that includes another file, a ref store of another format, or an environment that
// points git elsewhere, always runs git. So does a read of the working tree. A failed answer is never kept, but for git's
// own "there is none", where the same files prove it: no repository, no such key or ref, no such path in a commit. A commit, tree, or file named by its full id never changes, so
// a kept answer about one is still right after git drops the object.

import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const SHA = '[0-9a-f]{40}';
const REF = '(?:HEAD|refs/(?:heads|tags|remotes)/[A-Za-z0-9_][A-Za-z0-9_./+-]*)';
const PEEL = '(?:\\^\\{(?:commit|tree)\\})?';
const pattern = (source) => new RegExp(`^(?:${source})$`, 'u');
const IS_SHA = pattern(SHA);
const IS_REF = pattern(REF);
const OBJECT = pattern(`${SHA}${PEEL}(?::.+)?`);
const REVISION = pattern(`(${REF})${PEEL}(?::.+)?`);

const FOLDER_FLAGS = new Set(['--path-format=absolute', '--git-common-dir', '--git-dir', '--absolute-git-dir', '--show-toplevel', '--show-prefix', '--is-inside-work-tree', '--is-shallow-repository']);
const CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--list']);
const CONFIG_FLAGS = new Set([...CONFIG_READS, '-z', '--show-scope', '--local', '--no-includes', '--type=bool', '--bool']);
const isFlag = (arg) => arg.startsWith('-');

// The revisions `args` name when each is a full commit id or a full ref name, else null. A short name is left to git: it
// may mean a tag, a branch, a file in the git folder, or the start of an id.
function revisions(args) {
  const refs = [];
  for (const arg of args) {
    if (OBJECT.test(arg)) continue;
    const ref = REVISION.exec(arg)?.[1];
    if (!ref || ref.includes('..')) return null;
    refs.push(ref);
  }
  return args.length ? refs : null;
}

const flagsOf = (args, allowed) => args.filter(isFlag).every((arg) => allowed.includes(arg));

// Each question git's answer is kept for, by subcommand: what its arguments make it read beside the repository's folders
// and config, as { refs, none, remotes }, or null for a form that is not kept. `refs` are the refs it resolves; `none` says
// whether its exit 1, "there is none", comes from those files alone: true, or 'absent' when the ref is nowhere; `remotes`
// that it reads a remote, which an old repository may keep in files beside its config; `index` that it reads the index; and
// `path` that it names a path in a commit, which a commit lacks for good (NO_PATH).
const QUESTIONS = {
  'rev-parse'(args) {
    if (args.length && args.every((arg) => FOLDER_FLAGS.has(arg))) return { refs: [] };
    if (!flagsOf(args, ['--verify', '--quiet', '-q', '--end-of-options'])) return null;
    const named = args.filter((arg) => !isFlag(arg));
    const refs = named.length === 1 ? revisions(named) : null;
    // Exit 1 also says a commit is missing, which a fetch can bring with no ref changed: only an absent ref is proof.
    return refs && { refs, none: 'absent' };
  },
  config(args) {
    const names = args.filter((arg) => !isFlag(arg));
    const reads = args.filter((arg) => CONFIG_READS.has(arg)).length;
    // With no read option, one name is a read and two are a write.
    if (!args.length || !args.every((arg) => !isFlag(arg) || CONFIG_FLAGS.has(arg)) || reads > 1) return null;
    if (names.length !== (args.includes('--list') ? 0 : 1)) return null;
    return { refs: [], none: true };
  },
  remote(args) {
    if (!args.length || (args.length === 1 && args[0] === '-v')) return { refs: [], remotes: true };
    return args[0] === 'get-url' && args.length >= 2 && flagsOf(args, ['--push', '--all']) && !isFlag(args.at(-1)) ? { refs: [], remotes: true } : null;
  },
  'symbolic-ref'(args) {
    const names = args.filter((arg) => !isFlag(arg));
    return flagsOf(args, ['--quiet', '-q', '--short']) && names.length === 1 && IS_REF.test(names[0]) && !names[0].includes('..') ? { refs: names, none: true } : null;
  },
  // A file at a commit, whole: `git show` of a commit itself is a diff, which attributes and more config shape.
  show: (args) => (args.length === 1 && args[0].includes(':') ? wrap(revisions(args), { path: true }) : null),
  'cat-file': (args) => (args.length === 2 && ['-e', '-t', '-p', '-s'].includes(args[0]) ? wrap(revisions(args.slice(1))) : null),
  'ls-tree'(args) {
    const end = args.includes('--') ? args.indexOf('--') : args.length;
    const named = args.slice(0, end).filter((arg) => !isFlag(arg));
    return named.length === 1 && flagsOf(args.slice(0, end), ['-r', '-z', '--name-only', '--full-tree']) ? wrap(revisions(named)) : null;
  },
  // Whether the index holds a path; with no other option, `ls-files` reads the index alone.
  'ls-files': (args) => (args.length === 3 && args[0] === '--error-unmatch' && args[1] === '--' ? { refs: [], index: true, none: true } : null),
  'merge-base'(args) {
    const named = args.filter((arg) => !isFlag(arg));
    // Exit 1 says "no such ancestor", which the ids alone decide in a repository whose history is whole.
    return named.length === 2 && flagsOf(args, ['--is-ancestor']) && named.every((arg) => IS_SHA.test(arg)) ? { refs: [], none: true } : null;
  },
};
const wrap = (refs, more) => refs && { refs, ...more };
// Git's words, exit 128, for a path that a commit it holds does not have. In another language the answer is not kept.
const NO_PATH = /^fatal: path '[^\n]*' (?:does not exist in|exists on disk, but not in) '[^\n]*'\n$/u;

// The text of `file` with each byte kept, or ABSENT; anything else, such as a folder or a file it may not read, throws.
const ABSENT = Symbol('absent');
// The last text read of each file, so an unchanged one is held once and compares at once, however many answers use it.
const texts = new Map();
// The characters held in `texts` and in the kept answers, and the most of them: past it everything is dropped.
const MOST_HELD = 64 * 1024 * 1024;
let size = 0;
function textOf(file) {
  let text;
  try {
    text = readFileSync(file, 'latin1');
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    text = ABSENT;
  }
  const last = texts.get(file);
  if (last === text) return last;
  texts.set(file, text);
  size += text === ABSENT ? 0 : text.length;
  return text;
}

// A path a git file holds, from its bytes as textOf keeps them.
const pathIn = (text) => Buffer.from(text, 'latin1').toString('utf8');

function entry(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// Environment a kept answer may be read under: each GIT_ variable that changes no answer of QUESTIONS, or that the key
// holds. Any other GIT_ variable set, such as GIT_DIR, always runs git.
const KNOWN_ENV = /^GIT_(?:CONFIG_(?:GLOBAL|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+)|EXEC_PATH|NO_REPLACE_OBJECTS|(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|TERMINAL_PROMPT|ASKPASS|SSH|SSH_COMMAND|EDITOR|SEQUENCE_EDITOR|PAGER|OPTIONAL_LOCKS)$/u;
const KEY_ENV = /^(?:GIT_|(?:PATH|HOME|XDG_CONFIG_HOME|LANG|LANGUAGE|LC_[A-Z]+|SUDO_UID)$)/u;

// The part of `env` an answer depends on, or null when it may point git elsewhere or bring in another config file.
function environmentKey(env) {
  const held = Object.entries(env).filter(([name, value]) => value !== undefined && KEY_ENV.test(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  if (held.some(([name, value]) => name.startsWith('GIT_') && (!KNOWN_ENV.test(name) || /^include/iu.test(value)))) return null;
  return held.map(([name, value]) => `${name}=${value}`).join('\0');
}

// The user's config files git reads under `env`, or null when it cannot be told.
function userConfigs(env) {
  if (env.GIT_CONFIG_GLOBAL !== undefined) return path.isAbsolute(env.GIT_CONFIG_GLOBAL) ? [env.GIT_CONFIG_GLOBAL] : null;
  if (!env.HOME || !path.isAbsolute(env.HOME)) return null;
  if (env.XDG_CONFIG_HOME && !path.isAbsolute(env.XDG_CONFIG_HOME)) return null;
  return [path.join(env.XDG_CONFIG_HOME || path.join(env.HOME, '.config'), 'git/config'), path.join(env.HOME, '.gitconfig')];
}

// A value that stands for `file` as git finds a folder: its owner, which git checks (safe.directory), and its place on
// disk, so another folder moved to the same path is not the same one.
const placeOf = (stat) => `${stat.dev}:${stat.ino}:${stat.uid}`;

// A setting that brings in another config file, moves the work tree, or keeps refs in another format.
const UNPLAIN = /include|refstorage|worktree\s*=/iu;

// What the answer to `question` in the repository `cwd` is in is read from: { seen, absent, outside }, a list of texts to
// compare one by one, whether the ref it names is nowhere, and whether `cwd` is in no repository, with no `.git` in it or
// above it. Null when that is not a plain repository: a `.git` that is a link, a folder that could itself be a bare
// repository, an UNPLAIN config, or remotes in files of their own. `configs` are the config files outside the repository.
function evidence(cwd, question, configs) {
  let top = cwd;
  let dot;
  for (; ; top = path.dirname(top)) {
    if (entry(path.join(top, 'HEAD'))) return null;
    dot = entry(path.join(top, '.git'));
    if (dot) break;
    if (path.dirname(top) === top) {
      const outer = configs.map(textOf);
      return outer.some((text) => text !== ABSENT && UNPLAIN.test(text)) ? null : { seen: outer, outside: true };
    }
  }
  const seen = [top, placeOf(lstatSync(top)), placeOf(dot)];
  let own = path.join(top, '.git');
  if (dot.isFile()) {
    const pointer = textOf(own);
    const target = pointer === ABSENT ? null : /^gitdir: ([^\n]+)\n?$/u.exec(pointer)?.[1];
    if (!target) return null;
    own = path.resolve(top, pathIn(target));
    seen.push(pointer);
  } else if (!dot.isDirectory()) return null;
  const shared = textOf(path.join(own, 'commondir'));
  const common = shared === ABSENT ? own : path.resolve(own, pathIn(shared).replace(/\n$/u, ''));
  const folders = [own, common, path.join(common, 'objects'), path.join(common, 'refs')].map(entry);
  if (!folders.every((stat) => stat?.isDirectory()) || entry(path.join(common, 'reftable'))) return null;
  seen.push(shared, ...folders.map(placeOf));
  for (const file of [...configs, path.join(common, 'config'), path.join(own, 'config.worktree')]) {
    const text = textOf(file);
    if (text !== ABSENT && UNPLAIN.test(text)) return null;
    seen.push(text);
  }
  // Each folder's HEAD makes it a repository to git; then what cuts or grafts history, and where else objects come from.
  seen.push(textOf(path.join(own, 'HEAD')), textOf(path.join(common, 'HEAD')));
  for (const file of ['shallow', 'info/grafts', 'objects/info/alternates']) seen.push(textOf(path.join(common, file)));
  if (question.remotes && ['remotes', 'branches'].some((name) => entry(path.join(common, name)) && readdirSync(path.join(common, name)).length)) return null;
  if (question.index) seen.push(textOf(path.join(own, 'index')));
  let absent = false;
  for (const ref of question.refs) {
    const found = follow(ref, own, common, seen);
    if (found === null) return null;
    absent = !found;
  }
  return { seen, absent };
}

// Adds to `seen` the files the ref `ref` is read from, through each ref it points at. True when it ends at a commit, false
// when the last one is nowhere, and null when it goes on too long or leaves the names this module reads.
function follow(ref, own, common, seen) {
  const packed = textOf(path.join(common, 'packed-refs'));
  seen.push(packed);
  let name = ref;
  for (let depth = 0; depth < 5; depth += 1) {
    const text = textOf(path.join(name === 'HEAD' ? own : common, name));
    seen.push(name, text);
    if (text === ABSENT) {
      // Git then tries the name below refs/, refs/tags/, refs/heads/, and refs/remotes/ too.
      const others = ['', 'tags/', 'heads/', 'remotes/'].flatMap((folder) => [name, `${name}/HEAD`].map((each) => textOf(path.join(common, 'refs', folder + each))));
      seen.push(...others);
      return others.some((each) => each !== ABSENT) || (packed !== ABSENT && (packed.includes(` ${name}\n`) || packed.includes(`/${name}\n`)));
    }
    const next = /^ref:\s*(\S+)\s*$/u.exec(text)?.[1];
    if (!next) return true;
    if (!IS_REF.test(next) || next.includes('..')) return null;
    name = next;
  }
  return null;
}

const same = (a, b) => a.length === b.length && a.every((each, i) => each === b[i]);

// The longest answer kept.
const LONGEST = 1024 * 1024;
const kept = new Map();
// Questions asked once with a system config git alone can place, by key: its place is asked for at the second ask.
const askedOnce = new Set();
const systemFiles = new Map();

// Forgets every answer, as a new process starts. For a test that counts the git calls one process makes.
export function forgetGitAnswers() {
  for (const each of [kept, askedOnce, systemFiles, texts, parsed]) each.clear();
  size = 0;
}

// The system's config files under `env` for the question `key`, or null while git runs for it: git alone can say where it
// keeps them, which costs a call, so `systemConfig()` is asked only once a question comes back, and once for each PATH.
function systemConfigs(env, key, systemConfig) {
  if (/^(?:1|true|yes|on)$/iu.test(env.GIT_CONFIG_NOSYSTEM ?? '')) return [];
  if (!systemFiles.has(env.PATH)) {
    if (!askedOnce.has(key)) {
      askedOnce.add(key);
      size += key.length;
      return null;
    }
    systemFiles.set(env.PATH, systemConfig());
  }
  return systemFiles.get(env.PATH);
}

// How to look for the answer to `git <args>`: { key, question, read }, `read()` giving its evidence now, or null when git
// must run.
function lookup({ args, cwd, env, form }, systemConfig) {
  const question = form !== null && Object.hasOwn(QUESTIONS, args[0]) ? QUESTIONS[args[0]](args.slice(1)) : null;
  const place = question && environmentKey(env);
  const user = question && userConfigs(env);
  if (typeof place !== 'string' || !user) return null;
  const folder = realpathSync.native(cwd ?? process.cwd());
  const key = JSON.stringify([folder, form, args, place]);
  const system = systemConfigs(env, key, systemConfig);
  return system && { key, question, read: () => evidence(folder, question, [...system, ...user]) };
}

// `act()`'s value, or null when a file it reads cannot be read: git then answers.
function orNull(act) {
  try {
    return act();
  } catch {
    return null;
  }
}

// Whether `result` is an answer the evidence proves, not a failure that may pass.
function isAnswer({ status, stderr }, { none, path: named }, { absent, outside }) {
  if (status === 0) return true;
  if (status === 1) return none === true || (none === 'absent' && absent === true);
  return status === 128 && (outside ? /^fatal: not a git repository/u.test(stderr) : named === true && NO_PATH.test(stderr));
}

// `ask()`'s result, which runs `git <args>` in `cwd` under `env`, or a kept one that is still true. `form` names the options
// that shape the result, or is null for a call that is never kept. `systemConfig()` gives the system's config files, as git
// names them, or null.
export function keptAnswer(call, ask, systemConfig) {
  if (size > MOST_HELD) forgetGitAnswers();
  const at = orNull(() => lookup(call, systemConfig));
  const before = at && orNull(at.read);
  if (!before) return ask();
  const known = kept.get(at.key);
  if (known && same(known.seen, before.seen)) return { ...known.result };
  const result = ask();
  if (result.error || !isAnswer(result, at.question, before) || typeof result.stdout !== 'string' || result.stdout.length > LONGEST) return result;
  // Kept only when nothing moved while git ran, so the answer and the texts beside it are of one moment.
  const after = orNull(at.read);
  if (!after || !same(before.seen, after.seen)) return result;
  size += at.key.length + result.stdout.length;
  kept.set(at.key, { seen: before.seen, result: { ...result } });
  return result;
}

const parsed = new Map();

// `ask()`'s result, which has git parse the config file `file` alone, or a kept one for the same text under the same PATH:
// a file named to `git config --file` brings in no other. Kept as keptAnswer keeps one.
export function keptParse(file, env, ask) {
  if (size > MOST_HELD) forgetGitAnswers();
  const text = orNull(() => textOf(file));
  if (typeof text !== 'string') return ask();
  const key = `${env.PATH}\0${text}`;
  if (parsed.has(key)) return { ...parsed.get(key) };
  const result = ask();
  if (result.error || result.status !== 0 || orNull(() => textOf(file)) !== text) return result;
  size += key.length + result.stdout.length;
  parsed.set(key, { ...result });
  return result;
}
