// Git's answers, kept for this process and given again only while every file each one was read from holds the same text.
//
// The plugin asks git the same few questions many times: where a checkout's folders are, a config value, which commit a
// ref names, what a commit holds. Starting git costs far more than reading the small files its answer comes from. So an
// answer is kept with the exact text of those files, and each later ask reads them again: any difference, and git runs.
//
// Only the questions in QUESTIONS are kept, and only in a plain repository, as `evidence` reads one, or in no repository at
// all. Anything else, such as a config that includes another file, a ref store of another format, or an environment that
// points git elsewhere, always runs git. So does a read of the working tree. A failed answer is never kept, but for git's
// own "there is none", where the same files prove it: no repository, no such key, no such ref. "No such path" in a commit is
// not among them: git says the same while a fetch has brought the commit and not yet its tree. A commit, tree, or file
// named by its full id never changes, so a kept answer about one is still right after git drops the object.
//
// Git finds a repository by climbing from the folder it was started in, so those folders are read for every answer. In no
// repository the climb reaches the root, and a folder shared with the rest of the machine, such as its temporary folder,
// is among them; a file made or removed in one while git ran would cost the answer. What a repository standing in one of
// them for that moment could have changed is what `aboveDecides` asks, which keeps two answers through such a write and
// gives up what each of them costs. Which folder each one is stays evidence for every answer, so a folder put in
// another's place, or a filesystem mounted over one, still ends a kept answer.

import { accessSync, constants, lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { readRegular } from './attempt-clone.mjs';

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
// may mean a tag, a branch, a file in the git folder, or the start of an id. So may a missing ref that ends as the names of
// `git describe` do, which git then reads as the commit id at its end.
function revisions(args) {
  const refs = [];
  for (const arg of args) {
    if (OBJECT.test(arg)) continue;
    const ref = REVISION.exec(arg)?.[1];
    if (!ref || ref.includes('..') || /-g[0-9a-fA-F]+$/u.test(ref)) return null;
    refs.push(ref);
  }
  return args.length ? refs : null;
}

const flagsOf = (args, allowed) => args.filter(isFlag).every((arg) => allowed.includes(arg));

// Each question git's answer is kept for, by subcommand: what its arguments make it read beside the repository's folders
// and config, as { refs, none, remotes }, or null for a form that is not kept. `refs` are the refs it resolves; `none` says
// whether its exit 1, "there is none", comes from those files alone: true, or 'absent' when the ref is nowhere; `remotes`
// that it reads a remote, which an old repository may keep in files beside its config; `index` that it reads the index;
// and `anywhere` that git runs it in no repository too, so its exit 1 there is no sign that one was found
// (`aboveDecides`). Every other form git refuses outside a repository, where it exits 128 instead.
const QUESTIONS = {
  'rev-parse'(args) {
    if (args.length && args.every((arg) => FOLDER_FLAGS.has(arg))) return { refs: [] };
    if (!flagsOf(args, ['--verify', '--quiet', '-q', '--end-of-options'])) return null;
    const named = args.filter((arg) => !isFlag(arg));
    // Without --verify, git takes a name it cannot resolve for a file of the working tree.
    const refs = named.length === 1 && args.includes('--verify') ? revisions(named) : null;
    // Exit 1 also says a commit is missing, which a fetch can bring with no ref changed: only an absent ref is proof.
    return refs && { refs, none: 'absent' };
  },
  config(args) {
    const names = args.filter((arg) => !isFlag(arg));
    const reads = args.filter((arg) => CONFIG_READS.has(arg)).length;
    // With no read option, one name is a read and two are a write.
    if (!args.length || !args.every((arg) => !isFlag(arg) || CONFIG_FLAGS.has(arg)) || reads > 1) return null;
    if (names.length !== (args.includes('--list') ? 0 : 1)) return null;
    // Without --local, which git refuses outside a repository, it reads the files a folder in no repository has too.
    return { refs: [], none: true, anywhere: !args.includes('--local') };
  },
  remote(args) {
    if (!args.length || (args.length === 1 && args[0] === '-v')) return { refs: [], remotes: true };
    return args[0] === 'get-url' && args.length >= 2 && flagsOf(args, ['--push', '--all']) && !isFlag(args.at(-1)) ? { refs: [], remotes: true } : null;
  },
  // Never with --short, whose answer turns on every other ref of the same short name.
  'symbolic-ref'(args) {
    const names = args.filter((arg) => !isFlag(arg));
    return flagsOf(args, ['--quiet', '-q']) && names.length === 1 && IS_REF.test(names[0]) && !names[0].includes('..') ? { refs: names, none: true } : null;
  },
  // A file at a commit, whole: `git show` of a commit itself is a diff, which attributes and more config shape. Only with
  // the `--` that ends the revisions, else git may take the name for a pattern or a file of the working tree.
  show: ([name, ...rest]) => (name?.includes(':') && rest.length === 1 && rest[0] === '--' ? wrap(revisions([name])) : null),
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
const wrap = (refs) => refs && { refs };

// A file that is not there.
const ABSENT = Symbol('absent');
// The last text read of each file, so an unchanged one is held once and compares at once, however many answers use it.
const texts = new Map();
// About how many characters `texts` and the kept answers hold, and the most of them: past it everything is dropped.
const MOST_HELD = 64 * 1024 * 1024;
const EACH_KEPT = 2000;
let size = 0;

// The text of `file` with each byte kept, or ABSENT, with its mark added to `marks` (attempt-clone.mjs readRegular).
function textOf(file, marks, options) {
  // The user's config is often this one, which is no regular file.
  if (file === '/dev/null') return '';
  const read = readRegular(file, options);
  // Its folder's mark too: a folder or link swapped and put back changes nothing in the file itself.
  marks.push(read?.mark ?? '', ...folderMark(path.dirname(file)));
  const text = read ? read.text : ABSENT;
  const last = texts.get(file);
  if (last === text) return last;
  texts.set(file, text);
  size += text === ABSENT ? 0 : text.length;
  return text;
}

// A mark of `folder`, or of the nearest one above it that is there: [place, written], which folder it is, so another put
// in its place, or a filesystem mounted over it, is not the same one, and when its entries last changed, which any file
// made, moved, or removed in it changes. The two are held apart because `aboveDecides` reads only the second of them.
function folderMark(folder) {
  for (let at = folder; ; at = path.dirname(at)) {
    if (!entry(at)) continue;
    const { dev, ino, ctimeNs } = lstatSync(at, { bigint: true });
    return [`${dev}:${ino}`, `${ctimeNs}`];
  }
}

// The folder a git file names, from its bytes as textOf keeps them, against `base`: resolved by the system, as git's own
// open is, so a `..` after a link climbs from the link's target.
function folderIn(text, base) {
  const named = Buffer.from(text, 'latin1').toString('utf8');
  return realpathSync.native(path.isAbsolute(named) ? named : `${base}/${named}`);
}

// Every stat here is asked for `{ bigint: true }`, as folderMark's is: placeOf builds a folder's identity from one, and
// an inode is a 64-bit identifier a `Number` holds only 53 bits of, so two folders of one device whose identifiers round
// to the same `Number` would stand for each other in a kept answer.
function entry(file) {
  try {
    return lstatSync(file, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// Environment a kept answer may be read under: each GIT_ variable that changes no answer of QUESTIONS, or that the key
// holds. Any other GIT_ variable set, such as GIT_DIR, always runs git.
const KNOWN_ENV = /^GIT_(?:CONFIG_(?:GLOBAL|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+)|EXEC_PATH|NO_REPLACE_OBJECTS|(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|TERMINAL_PROMPT|ASKPASS|SSH|SSH_COMMAND|EDITOR|SEQUENCE_EDITOR|PAGER|OPTIONAL_LOCKS)$/u;
const KEY_ENV = /^(?:GIT_|(?:PATH|HOME|XDG_CONFIG_HOME|LANG|LANGUAGE|LC_[A-Z]+|SUDO_UID)$)/u;

// A setting the environment gives that would bring in another config file or change how the repository is laid out: evidence
// looks for those in the config files alone.
const UNPLAIN_KEY = /^(?:include|extensions\.|core\.(?:worktree|bare|repositoryformatversion)$)/iu;

// The part of `env` an answer depends on, or null when it may point git elsewhere or bring in another config file.
function environmentKey(env) {
  const held = Object.entries(env).filter(([name, value]) => value !== undefined && KEY_ENV.test(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  if (held.some(([name, value]) => name.startsWith('GIT_') && (!KNOWN_ENV.test(name) || (name.startsWith('GIT_CONFIG_KEY_') && UNPLAIN_KEY.test(value))))) return null;
  return held.map(([name, value]) => `${name}=${value}`).join('\0');
}

// The user's config files git reads under `env`, or null when it cannot be told.
function userConfigs(env) {
  if (env.GIT_CONFIG_GLOBAL !== undefined) return path.isAbsolute(env.GIT_CONFIG_GLOBAL) ? [env.GIT_CONFIG_GLOBAL] : null;
  if (!env.HOME || !path.isAbsolute(env.HOME)) return null;
  if (env.XDG_CONFIG_HOME && !path.isAbsolute(env.XDG_CONFIG_HOME)) return null;
  return [path.join(env.XDG_CONFIG_HOME || path.join(env.HOME, '.config'), 'git/config'), path.join(env.HOME, '.gitconfig')];
}

// A value that stands for a folder as git finds it: its owner and mode, which git checks, and its place on disk, so another
// folder moved to the same path is not the same one.
const placeOf = (stat) => `${stat.dev}:${stat.ino}:${stat.uid}:${stat.mode}`;
// What a HEAD holds in a folder git takes for a repository; with any other text git looks further up.
const HEAD_TEXT = new RegExp(`^(?:ref:[ \\t]*refs/[^ \\t\\n\\r]+|${SHA})[ \\t\\n\\r]*$`, 'u');

// A setting that brings in another config file, moves the work tree, or keeps refs in another format.
const UNPLAIN = /include|refstorage|worktree\s*=/iu;

// What the answer to `question` in the repository `cwd` is in is read from: { seen, marks, above, absent, outside }, a list of values to
// compare one by one, a mark of each file and folder read, which any write changes, a mark of each folder git climbed
// through to find the repository, whether the ref it names is nowhere, and
// whether `cwd` is in no repository, with no `.git` in it or above it. Null when that is not a plain repository: a `.git`
// that is a link, a folder that could itself be a bare repository or that git would pass over, an UNPLAIN config, or
// remotes in files of their own. `configs` are the config files outside the repository.
function evidence(cwd, question, configs) {
  const marks = [];
  // Which folder each one git climbed through is goes with the rest of the evidence; when it was last written goes in
  // `above`, which `aboveDecides` says when to read.
  const climb = [];
  const above = [];
  const text = (file, options) => textOf(file, marks, options);
  let top = cwd;
  let dot;
  for (; ; top = path.dirname(top)) {
    const [place, written] = folderMark(top);
    climb.push(place);
    above.push(written);
    if (entry(path.join(top, 'HEAD'))) return null;
    dot = entry(path.join(top, '.git'));
    if (dot) break;
    if (path.dirname(top) === top) {
      const outer = configs.map((file) => text(file, { follow: true }));
      return outer.some((each) => each !== ABSENT && UNPLAIN.test(each)) ? null : { seen: [...climb, ...outer], marks, above, outside: true };
    }
  }
  const seen = [...climb, top, placeOf(lstatSync(top, { bigint: true })), placeOf(dot)];
  let own = path.join(top, '.git');
  if (dot.isFile()) {
    const pointer = text(own);
    const target = pointer === ABSENT ? null : /^gitdir: ([^\r\n]+)[\r\n]*$/u.exec(pointer)?.[1];
    if (!target) return null;
    own = folderIn(target, top);
    seen.push(pointer);
  } else if (!dot.isDirectory()) return null;
  const shared = text(path.join(own, 'commondir'));
  const common = shared === ABSENT ? own : folderIn(shared.replace(/[\r\n]+$/u, ''), own);
  const folders = [own, common, path.join(common, 'objects'), path.join(common, 'refs')].map(entry);
  if (!folders.every((stat) => stat?.isDirectory()) || entry(path.join(common, 'reftable'))) return null;
  for (const name of ['objects', 'refs']) accessSync(path.join(common, name), constants.X_OK);
  seen.push(own, common, shared, ...folders.map(placeOf));
  marks.push(...folderMark(own), ...folderMark(common));
  // The user's own config files are often links to a folder of settings.
  const settings = [...configs.map((file) => text(file, { follow: true })), text(path.join(common, 'config')), text(path.join(own, 'config.worktree'))];
  if (settings.some((each) => each !== ABSENT && UNPLAIN.test(each))) return null;
  const head = text(path.join(own, 'HEAD'));
  if (head === ABSENT || !HEAD_TEXT.test(head)) return null;
  seen.push(...settings, head);
  // What cuts or grafts history, and where else objects come from.
  for (const file of ['shallow', 'info/grafts', 'objects/info/alternates']) seen.push(text(path.join(common, file)));
  if (question.remotes && ['remotes', 'branches'].some((name) => entry(path.join(common, name)) && readdirSync(path.join(common, name)).length)) return null;
  if (question.index) seen.push(text(path.join(own, 'index')));
  let absent = false;
  for (const ref of question.refs) {
    const found = follow(ref, (name) => placeIn(name === 'HEAD' ? own : common, name, marks), text, seen);
    if (found === null) return null;
    absent = !found;
  }
  return { seen, marks, above, absent };
}

// Where the ref `name` is in the git folder `folder`, with a mark of each folder between the two added to `marks`: one of
// them swapped and put back changes nothing in the folders below it.
function placeIn(folder, name, marks) {
  const file = path.join(folder, name);
  for (let at = path.dirname(path.dirname(file)); at.length > folder.length; at = path.dirname(at)) marks.push(...folderMark(at));
  return file;
}

// Adds to `seen` the files the ref `ref` is read from, through each ref it points at; `at(name)` is where a ref's own file
// is, and `text` reads one. True when it ends at a commit id, false when the ref itself is nowhere, and null, for git to
// answer, on anything else: a ref that points at none, a name git would find in another place, or a text that is no ref.
function follow(ref, at, text, seen) {
  const packed = text(at('packed-refs'));
  seen.push(packed);
  const isPacked = (line) => packed !== ABSENT && packed.includes(line);
  let name = ref;
  for (let depth = 0; depth < 5; depth += 1) {
    const own = text(at(name));
    seen.push(name, own);
    if (own === ABSENT) {
      if (isPacked(` ${name}\n`)) return true;
      if (depth > 0) return null;
      // Git then tries the name below refs/, refs/tags/, refs/heads/, and refs/remotes/ too.
      const others = ['', 'tags/', 'heads/', 'remotes/'].flatMap((folder) => [name, `${name}/HEAD`].map((each) => text(at(`refs/${folder}${each}`))));
      seen.push(...others);
      return others.some((each) => each !== ABSENT) || isPacked(`/${name}\n`) || isPacked(`/${name}/HEAD\n`) ? null : false;
    }
    if (LOOSE_ID.test(own)) return true;
    const next = /^ref:[ \t\n\r]*([^ \t\n\r]+)[ \t\n\r]*$/u.exec(own)?.[1];
    if (!next || !IS_REF.test(next) || next.includes('..')) return null;
    name = next;
  }
  return null;
}
const LOOSE_ID = new RegExp(`^${SHA}[ \\t\\n\\r]*$`, 'u');

const same = (a, b) => a.length === b.length && a.every((each, i) => each === b[i]);

// The longest answer kept.
const LONGEST = 1024 * 1024;
const kept = new Map();
// Questions asked with a system config git alone can place, by key, and how many times one came back: its place is asked for
// at the third, since a hook that repeats two questions and ends, as the one before a file write, would only pay for it.
const WORTH_LOOKING = 3;
const askedOnce = new Set();
let repeats = 0;
const systemFiles = new Map();

// Forgets every answer, as a new process starts. For a test that counts the git calls one process makes.
export function forgetGitAnswers() {
  for (const each of [kept, askedOnce, systemFiles, texts]) each.clear();
  size = 0;
  repeats = 0;
}

// The system's config files under `env` for the question `key`, or null while git runs for it: git alone can say where it
// keeps them, which costs a call, so `systemConfig()` is asked only once WORTH_LOOKING asks came back, and once for each PATH.
// A caller with no time for that call gives none.
function systemConfigs(env, key, systemConfig) {
  if (/^(?:1|true|yes|on)$/iu.test(env.GIT_CONFIG_NOSYSTEM ?? '')) return [];
  if (!systemFiles.has(env.PATH)) {
    if (askedOnce.has(key)) repeats += 1;
    else {
      askedOnce.add(key);
      size += key.length;
    }
    if (repeats < WORTH_LOOKING || !systemConfig) return null;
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
function isAnswer({ status, stderr }, { none }, { absent, outside }) {
  if (status === 0) return true;
  if (status === 1) return none === true || (none === 'absent' && absent === true);
  return status === 128 && outside === true && /^fatal: not a git repository/u.test(stderr);
}

// Git's own report that it climbed as far as it goes and found no repository: to the root, or to a mount point, where
// it stops unless told to cross one, as it does on a machine whose temporary folder is a mount of its own. Both forms
// as git 2.98.0 gives them. Its other 128s name what it found of the moment instead, such as a `.git` file pointing at
// no repository, or a repository of a format it will not read, and a folder with none gives none of those.
const NO_REPOSITORY = /^fatal: not a git repository \((?:or any of the parent directories\): \.git|or any parent up to mount point [^\n]+\)\r?\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.)\r?\n?$/u;

// Whether the time each folder git climbed through was last written decides whether `result` is kept. It says that no
// repository stood in one of them while git ran, which matters for every answer a repository there could have given.
// Two answers it could not, each held to the bytes a folder with no repository gives: git's own report that it climbed
// as far as it goes and found no repository, and a config key that is nowhere, from a read git runs `anywhere`, since
// a repository's own config could only have added a key, never taken one away. Those two are the answer for a folder
// with no repository whatever was written above it, so a folder shared with the rest of the machine costs them nothing.
//
// Every other answer keeps those times, among them the exit 1 of a read git refuses outside a repository, such as
// `ls-files --error-unmatch` or `config --local`: in no repository git exits 128 for one of those, so its exit 1 says a
// repository answered it. So does anything git said beside the answer, since a repository of a moment is what it would
// be about: a warning that its format is one git will not read comes with the same exit 1 as a config key that is
// nowhere.
//
// What the second of the two gives up is a folder above the user's config moved aside and back while git ran, which
// hides the file without changing it or its own folder. No layout is protected from that as such: the times here are
// of the folders git climbed from the call's own folder, so they cover the config only where it happens to sit above
// that one, and a config under the user's home read from a checkout elsewhere was never covered. Which folder each one
// is, rather than when it was written, is evidence like any other and is compared for every answer.
function aboveDecides({ outside }, { status, stdout, stderr }, { anywhere }) {
  if (outside !== true || stdout !== '') return true;
  if (status === 128) return !NO_REPOSITORY.test(stderr);
  return !(status === 1 && anywhere === true && stderr === '');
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
  // Kept only when no file the answer was read from was written while git ran, not even with the same text again, so the
  // answer and the texts beside it are of one moment.
  const after = orNull(at.read);
  if (!after || !same(before.seen, after.seen) || !same(before.marks, after.marks)) return result;
  if (aboveDecides(before, result, at.question) && !same(before.above, after.above)) return result;
  size += EACH_KEPT + at.key.length + result.stdout.length;
  kept.set(at.key, { seen: before.seen, result: { ...result } });
  return result;
}
