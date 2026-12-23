// Does a test's plain fixture git calls in process: about a third of the suite's git time was tests making their own
// repositories. It writes the files git writes, so the objects, their ids, and the refs are the same ones.
//
// It knows only the shapes below, in a plain repository. Anything else goes to git: another option or setting, a hook, an
// ignore rule past plain names, an attributes file, a linked worktree, a fake git on PATH, and every call whose result is
// an error. The plugin's own calls carry settings no shape here takes (lib/git.mjs GATE_CONFIG), and its few
// direct ones ask what no shape here answers, so the code under test always runs git.
// With AIDRIAN_TEST_GIT=real every call goes to git: CI runs one of its Node versions that way.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, appendFileSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const ID = /^[0-9a-f]{40}$/u;
const NONE = '0'.repeat(40);
// A name or email git writes as it is, a ref name with no special part, and a value a config file holds unquoted.
const PERSON = /^[A-Za-z0-9](?:[A-Za-z0-9 @.+_-]*[A-Za-z0-9])?$/u;
const REF = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*$/u;
const VALUE = /^[A-Za-z0-9/][A-Za-z0-9@:/._+-]*$/u;
// The settings of a repository that change nothing here.
const PLAIN = new RegExp(`^(?:${[
  'core\\.(?:repositoryformatversion=0|filemode=true|bare=false|logallrefupdates=true|ignorecase=(?:true|false)|precomposeunicode=(?:true|false))',
  'user\\.(?:name|email)=.*', 'commit\\.gpgsign=false', 'remote\\.[\\w-]+\\.(?:url|fetch|pushurl)=.*', 'branch\\.[\\w/-]+\\.(?:remote|merge)=.*',
  'maintenance\\.auto=false', 'gc\\.auto=0',
].join('|')})$`, 'u');
const BUSY = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'sequencer', 'rebase-merge', 'rebase-apply', 'shallow', 'index.lock', 'HEAD.lock', 'info/sparse-checkout', 'info/attributes', 'objects/info/alternates'];

// Thrown for a call git must answer. No ref, index, or config has changed when it is, only an object git would write too.
const PASS = Symbol('git answers');
// Whether the call under way has begun to change what git reads. An object stored early changes nothing: git stores it again.
let changed = false;
const need = (holds) => {
  if (!holds) throw PASS;
};
const textOf = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    need(error.code === 'ENOENT');
    return null;
  }
};
const lines = (text) => (text ?? '').split('\n').filter(Boolean);

// A config text as { 'section.sub.key': value }, or git's when a line is not `[section]`, `[section "sub"]`, or `key = value`.
function settings(text) {
  const out = new Map();
  let section = null;
  for (const line of lines(text)) {
    const head = /^\[([a-z]+)(?: "([\w/-]+)")?\]$/u.exec(line);
    if (head) section = head[2] === undefined ? head[1] : `${head[1]}.${head[2]}`;
    else {
      const pair = /^\t([A-Za-z]+) = ([^"\\#;]*[^"\\#;\s])$/u.exec(line);
      need(pair && section);
      out.set(`${section}.${pair[1].toLowerCase()}`, pair[2]);
      need(PLAIN.test(`${section}.${pair[1].toLowerCase()}=${pair[2]}`));
    }
  }
  return out;
}

// The repository whose top is `dir`, or git's: a plain one, with no other call in the middle of a change.
function open(dir) {
  const git = path.join(dir, '.git');
  need(lstatSync(git, { throwIfNoEntry: false })?.isDirectory());
  need(!BUSY.some((name) => existsSync(path.join(git, name))));
  const config = settings(textOf(path.join(git, 'config')));
  need(config.get('core.bare') === 'false');
  return { dir, git, config };
}

const loose = (git, id) => path.join(git, 'objects', id.slice(0, 2), id.slice(2));

function idOf(type, body) {
  const bytes = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
  return { id: createHash('sha1').update(bytes).digest('hex'), bytes };
}

function store(git, type, body) {
  const { id, bytes } = idOf(type, body);
  const file = loose(git, id);
  if (existsSync(file)) return id;
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, deflateSync(bytes, { level: 1 }), { mode: 0o444 });
  renameSync(temp, file);
  return id;
}

// The tree of the commit `id`, or git's when that object is not one file.
function treeOf(git, id) {
  const file = loose(git, id);
  need(existsSync(file));
  const text = inflateSync(readFileSync(file)).toString('latin1');
  const tree = /^commit \d+\0tree ([0-9a-f]{40})\n/u.exec(text);
  need(tree);
  return tree[1];
}

// The commit the full ref name `ref` holds, or null.
function readRef(git, ref) {
  const file = path.join(git, ref);
  if (lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) return null;
  const text = textOf(file)?.trim();
  if (text !== undefined) {
    need(ID.test(text));
    return text;
  }
  const packed = lines(textOf(path.join(git, 'packed-refs'))).find((line) => line.endsWith(` ${ref}`));
  return packed ? packed.slice(0, 40) : null;
}

// { ref, id } of HEAD: the branch it names, null when it is at a commit, and that commit, null before the first one.
function head(git) {
  const text = (textOf(path.join(git, 'HEAD')) ?? '').trim();
  if (ID.test(text)) return { ref: null, id: text };
  const ref = /^ref: (refs\/heads\/(.+))$/u.exec(text);
  need(ref && REF.test(ref[2]));
  return { ref: ref[1], id: readRef(git, ref[1]) };
}

function writeRef(git, ref, id) {
  const file = path.join(git, ref);
  need(!lstatSync(file, { throwIfNoEntry: false })?.isDirectory() && !existsSync(`${file}.lock`));
  // A folder of the name that is itself a ref leaves no room for this one.
  for (let at = path.dirname(file); at.length > git.length; at = path.dirname(at)) need(!lstatSync(at, { throwIfNoEntry: false })?.isFile());
  need(!lines(textOf(path.join(git, 'packed-refs'))).some((line) => line.includes(` ${ref}/`) || ref.startsWith(`${line.slice(41)}/`)));
  return () => {
    changed = true;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.lock`, `${id}\n`, { flag: 'wx' });
    renameSync(`${file}.lock`, file);
  };
}

function log(git, ref, line) {
  const file = path.join(git, 'logs', ref);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, line);
}

// Who and when, as git writes them: `name <email> seconds zone`.
function person(call, repository, role) {
  const pick = (field) => call.env[`GIT_${role}_${field.toUpperCase()}`] ?? call.config.get(`user.${field}`) ?? repository.config.get(`user.${field}`) ?? call.global.get(`user.${field}`);
  const [name, email] = [pick('name'), pick('email')];
  need(PERSON.test(name ?? '') && PERSON.test(email ?? ''));
  const zone = -new Date(call.now).getTimezoneOffset();
  const two = (n) => String(n).padStart(2, '0');
  return `${name} <${email}> ${Math.floor(call.now / 1000)} ${zone < 0 ? '-' : '+'}${two(Math.floor(Math.abs(zone) / 60))}${two(Math.abs(zone) % 60)}`;
}

// The index as { entries, mtime }: a Map of path to { stat, mode, id }, or git's when it holds more than plain entries.
function readIndex(git) {
  const file = path.join(git, 'index');
  const found = statSync(file, { throwIfNoEntry: false, bigint: true });
  const entries = new Map();
  if (!found) return { entries, mtime: null };
  const data = readFileSync(file);
  need(data.length >= 32 && data.toString('latin1', 0, 4) === 'DIRC' && data.readUInt32BE(4) === 2);
  let at = 12;
  for (let left = data.readUInt32BE(8); left > 0; left -= 1) {
    const flags = data.readUInt16BE(at + 60);
    const end = data.indexOf(0, at + 62);
    need((flags & 0xf000) === 0);
    entries.set(data.toString('utf8', at + 62, end), { stat: Buffer.from(data.subarray(at, at + 40)), mode: data.readUInt32BE(at + 24), id: data.toString('hex', at + 40, at + 60) });
    at += Math.ceil((end - at + 1) / 8) * 8;
  }
  while (at < data.length - 20) {
    need(data.toString('latin1', at, at + 4) === 'TREE');
    at += 8 + data.readUInt32BE(at + 4);
  }
  return { entries, mtime: found.mtimeNs };
}

function writeIndex(git, entries) {
  const names = [...entries.keys()].map((name) => [Buffer.from(name), entries.get(name)]).sort(([a], [b]) => Buffer.compare(a, b));
  const top = Buffer.alloc(12);
  top.write('DIRC', 'latin1');
  top.writeUInt32BE(2, 4);
  top.writeUInt32BE(names.length, 8);
  const parts = [top];
  for (const [name, entry] of names) {
    const row = Buffer.alloc(Math.ceil((62 + name.length + 1) / 8) * 8);
    entry.stat.copy(row, 0);
    row.writeUInt32BE(entry.mode, 24);
    row.write(entry.id, 40, 'hex');
    row.writeUInt16BE(Math.min(name.length, 0xfff), 60);
    name.copy(row, 62);
    parts.push(row);
  }
  const body = Buffer.concat(parts);
  changed = true;
  writeFileSync(path.join(git, 'index.lock'), Buffer.concat([body, createHash('sha1').update(body).digest()]), { flag: 'wx' });
  renameSync(path.join(git, 'index.lock'), path.join(git, 'index'));
}

// The file `name` of the working copy as an index entry, with its content to store.
function fileEntry(dir, name) {
  need(/^[\x20-\x7e]+$/u.test(name) && !name.includes('\\'));
  const file = path.join(dir, name);
  const at = lstatSync(file, { bigint: true });
  need(at.isFile() || at.isSymbolicLink());
  const body = at.isFile() ? readFileSync(file) : Buffer.from(readlinkSync(file));
  const mode = at.isFile() ? ((at.mode & 0o100n) ? 0o100755 : 0o100644) : 0o120000;
  const stat = Buffer.alloc(40);
  const second = 1_000_000_000n;
  for (const [i, n] of [at.ctimeNs / second, at.ctimeNs % second, at.mtimeNs / second, at.mtimeNs % second, at.dev, at.ino, BigInt(mode), at.uid, at.gid, at.size].entries()) stat.writeUInt32BE(Number(n & 0xffffffffn), i * 4);
  return { stat, mode, id: idOf('blob', body).id, body };
}

// Whether the ignore file at the top of `dir` names an entry, from its name and whether it is a folder: plain names, `*.ext`,
// and `folder/`, each of which holds at any depth. Any other rule is git's.
function ignores(dir) {
  const rules = lines(textOf(path.join(dir, '.gitignore'))).filter((line) => !line.startsWith('#'));
  need(rules.every((rule) => /^(?:\*\.)?[A-Za-z0-9._-]+\/?$/u.test(rule)));
  const named = (name, isFolder, held) => held.some((rule) => {
    if (rule.endsWith('/') && !isFolder) return false;
    const plain = rule.replace(/\/$/u, '');
    return plain.startsWith('*') ? name.endsWith(plain.slice(1)) : name === plain;
  });
  const lower = rules.map((rule) => rule.toLowerCase());
  return (name, isFolder) => {
    const found = named(name, isFolder, rules);
    // Whether another case of a name matches depends on the disk, so git says.
    need(found === named(name.toLowerCase(), isFolder, lower));
    return found;
  };
}

// Every file under `name` (the whole working copy for '') that `ignored` does not name, or git's when a folder holds
// another rule about files or a repository.
function filesUnder(dir, name, ignored, out = []) {
  for (const entry of readdirSync(path.join(dir, name), { withFileTypes: true })) {
    if (name === '' && entry.name === '.git') continue;
    // git follows an attributes file whether or not a rule ignores it.
    need(entry.name.toLowerCase() !== '.gitattributes');
    if (ignored(entry.name, entry.isDirectory())) continue;
    need((name === '' && entry.name === '.gitignore') || !['.git', '.gitignore', '.gitmodules'].includes(entry.name.toLowerCase()));
    const each = name === '' ? entry.name : `${name}/${entry.name}`;
    if (entry.isDirectory()) filesUnder(dir, each, ignored, out);
    else out.push(each);
  }
  return out;
}

function add(call, args) {
  const repository = open(call.dir);
  const { git, dir } = repository;
  need(textOf(path.join(git, 'info/exclude')) === template().exclude);
  const words = args.filter((arg) => !['-q', '--'].includes(arg));
  const whole = words.length > 0 && words.every((word) => ['-A', '--all', '.'].includes(word));
  const { entries, mtime } = readIndex(git);
  // A submodule's entry stands for a folder git looks into itself.
  need([...entries.values()].every((entry) => entry.mode !== 0o160000));
  const fresh = [];
  const ignored = ignores(dir);
  // A tracked file stays tracked whatever a rule says.
  need(![...entries.keys()].some((name) => name.split('/').some((part, i, parts) => ignored(part, i < parts.length - 1))));
  if (whole) {
    for (const name of filesUnder(dir, '', ignored)) fresh.push([name, fileEntry(dir, name)]);
    entries.clear();
  } else {
    need(words.length > 0);
    // A rule in a folder above a named file, up to the top, holds for it too: read the whole copy for them.
    filesUnder(dir, '', ignored);
    for (const word of words) {
      need(!/^[-:]|[*?[\]\\]/u.test(word) && !path.isAbsolute(word) && path.posix.normalize(word) === word && !word.startsWith('..') && !word.endsWith('/'));
      const parts = word.split('/');
      need(!parts.some((part) => ignored(part, true) || /^\.?git(?:~\d+)?$/iu.test(part)));
      for (let i = 1; i < parts.length; i += 1) need(lstatSync(path.join(dir, ...parts.slice(0, i)), { throwIfNoEntry: false })?.isDirectory());
      const at = lstatSync(path.join(dir, word), { throwIfNoEntry: false });
      need(at);
      for (const name of at.isDirectory() ? filesUnder(dir, word, ignored) : [word]) fresh.push([name, fileEntry(dir, name)]);
      for (const name of [...entries.keys()]) if (name === word || name.startsWith(`${word}/`) || word.startsWith(`${name}/`)) entries.delete(name);
    }
    // An entry as new as the index it is in may have changed since with the same times: git compares such a file's content,
    // and would take it for older than the index written now. Size 0 keeps it comparing (racy-git in git's own docs).
    for (const [name, entry] of entries) {
      const changed = BigInt(entry.stat.readUInt32BE(8)) * 1_000_000_000n + BigInt(entry.stat.readUInt32BE(12));
      if (mtime === null || changed < mtime) continue;
      const file = path.join(dir, name);
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && idOf('blob', readFileSync(file)).id !== entry.id) entry.stat.writeUInt32BE(0, 36);
    }
  }
  for (const [name, { body, ...entry }] of fresh) {
    store(git, 'blob', body);
    entries.set(name, entry);
  }
  writeIndex(git, entries);
  return '';
}

// Stores the tree of the index entries `rows`, [path parts, entry] each, and gives its id.
function storeTree(git, rows) {
  const folders = new Map();
  const items = [];
  for (const [parts, entry] of rows) {
    if (parts.length === 1) items.push([parts[0], entry.mode.toString(8), entry.id]);
    else folders.set(parts[0], [...(folders.get(parts[0]) ?? []), [parts.slice(1), entry]]);
  }
  for (const [name, inner] of folders) items.push([name, '40000', storeTree(git, inner)]);
  const key = ([name, mode]) => Buffer.from(mode === '40000' ? `${name}/` : name);
  items.sort((a, b) => Buffer.compare(key(a), key(b)));
  return store(git, 'tree', Buffer.concat(items.flatMap(([name, mode, id]) => [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')])));
}

function commit(call, args) {
  const repository = open(call.dir);
  const { git } = repository;
  const messages = [];
  let quiet = false;
  let empty = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-q') quiet = true;
    else if (args[i] === '--allow-empty') empty = true;
    else if (args[i] === '-m' || args[i] === '-qm') {
      quiet ||= args[i] === '-qm';
      messages.push(args[i += 1]);
    } else need(args[i] === '--no-gpg-sign');
  }
  need(quiet && messages.length > 0);
  const message = messages.join('\n\n');
  // Text git's clean-up leaves as it is.
  need(typeof message === 'string' && messages.every(Boolean) && !/^\n|\n$|[ \t\r\v\f](?:\n|$)|\n\n\n|\0/u.test(message));
  if (call.config.get('core.hookspath') !== '/dev/null') need((existsSync(path.join(git, 'hooks')) ? readdirSync(path.join(git, 'hooks')) : []).every((name) => name.endsWith('.sample')));
  const { ref, id: parent } = head(git);
  need(ref);
  const { entries } = readIndex(git);
  const [author, committer] = [person(call, repository, 'AUTHOR'), person(call, repository, 'COMMITTER')];
  const before = parent ? treeOf(git, parent) : null;
  need(empty || parent || entries.size > 0);
  const tree = storeTree(git, [...entries].map(([name, entry]) => [name.split('/'), entry]));
  need(empty || tree !== before);
  const id = store(git, 'commit', Buffer.from(`tree ${tree}\n${parent ? `parent ${parent}\n` : ''}author ${author}\ncommitter ${committer}\n\n${message}\n`));
  writeRef(git, ref, id)();
  writeFileSync(path.join(git, 'COMMIT_EDITMSG'), `${message}\n`);
  const subject = message.split('\n')[0];
  for (const each of ['HEAD', ref]) log(git, each, `${parent ?? NONE} ${id} ${committer}\tcommit${parent ? '' : ' (initial)'}: ${subject}\n`);
  return '';
}

function revParse(call, args) {
  const { git } = open(call.dir);
  need(args.length === 1);
  const [, name, tree] = /^(.*?)(\^\{tree\})?$/u.exec(args[0]);
  let id;
  if (name === 'HEAD') ({ id } = head(git));
  else {
    need(REF.test(name) && !/^[0-9a-f]{4,40}$/u.test(name) && !name.endsWith('.lock'));
    if (name.startsWith('refs/')) id = readRef(git, name);
    else {
      // A name more than one ref answers to is git's to judge.
      need(!existsSync(path.join(git, name)));
      const found = ['refs', 'refs/tags', 'refs/heads', 'refs/remotes'].map((at) => readRef(git, `${at}/${name}`)).filter(Boolean);
      need(found.length === 1 && !existsSync(path.join(git, 'refs/remotes', name, 'HEAD')));
      [id] = found;
    }
  }
  need(id);
  return `${tree ? treeOf(git, id) : id}\n`;
}

function init(call, args) {
  let branch = null;
  let quiet = false;
  let dir = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-q') quiet = true;
    else if (args[i] === '-b') branch = args[i += 1];
    else {
      need(dir === null && !args[i].startsWith('-'));
      dir = args[i];
    }
  }
  need(quiet && (branch === null || REF.test(branch)));
  const top = path.resolve(call.dir, dir ?? '.');
  const at = lstatSync(top, { throwIfNoEntry: false });
  need((!at || at.isDirectory()) && !lstatSync(path.join(top, '.git'), { throwIfNoEntry: false }));
  const from = template();
  changed = true;
  mkdirSync(top, { recursive: true });
  cpSync(from.dir, path.join(top, '.git'), { recursive: true });
  if (branch !== null) writeFileSync(path.join(top, '.git/HEAD'), `ref: refs/heads/${branch}\n`);
  return '';
}

// The git folder of a new repository, made by git once a process, without its example hooks: { dir, exclude }.
let made = null;
function template() {
  if (made) return made;
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-git-empty-'));
  childProcess.execFileSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', 'init', '-q'], { stdio: 'pipe' });
  const git = path.join(dir, '.git');
  if (existsSync(path.join(git, 'hooks'))) for (const name of readdirSync(path.join(git, 'hooks'))) rmSync(path.join(git, 'hooks', name));
  made = { dir: git, exclude: textOf(path.join(git, 'info/exclude')) };
  return made;
}

// `config <key> <value>` of a key the repository lacks, and `remote add <name> <url>`: git adds each to its section's end.
function addSettings(git, section, pairs) {
  const file = path.join(git, 'config');
  const all = textOf(file).split('\n');
  const start = all.indexOf(section);
  const rows = pairs.map(([key, value]) => `\t${key} = ${value}`);
  if (start < 0) all.splice(all.length - 1, 0, section, ...rows);
  else {
    let end = start + 1;
    while (all[end]?.startsWith('\t')) end += 1;
    all.splice(end, 0, ...rows);
  }
  need(!existsSync(`${file}.lock`));
  changed = true;
  writeFileSync(file, all.join('\n'));
  return '';
}

function config(call, args) {
  const { git, config: held } = open(call.dir);
  need(args.length === 2 && ['user.name', 'user.email', 'commit.gpgsign'].includes(args[0]) && !held.has(args[0]));
  need(args[0] === 'commit.gpgsign' ? args[1] === 'false' : PERSON.test(args[1]));
  const [section, key] = args[0].split('.');
  return addSettings(git, `[${section}]`, [[key, args[1]]]);
}

function remote(call, args) {
  const { git, config: held } = open(call.dir);
  const [verb, name, url] = args;
  need(args.length === 3 && verb === 'add' && /^[a-z]+$/u.test(name) && VALUE.test(url) && ![...held.keys()].some((key) => key.startsWith(`remote.${name}.`)));
  return addSettings(git, `[remote "${name}"]`, [['url', url], ['fetch', `+refs/heads/*:refs/remotes/${name}/*`]]);
}

function updateRef(call, args) {
  const repository = open(call.dir);
  const { git } = repository;
  const [ref, to] = args;
  need(args.length === 2 && /^refs\/remotes\/./u.test(ref) && REF.test(ref));
  const id = to === 'HEAD' ? head(git).id : to;
  need(ID.test(id ?? '') && treeOf(git, id));
  need(!lstatSync(path.join(git, ref), { throwIfNoEntry: false })?.isSymbolicLink());
  const old = readRef(git, ref);
  need(old !== id);
  const line = `${old ?? NONE} ${id} ${person(call, repository, 'COMMITTER')}\n`;
  writeRef(git, ref, id)();
  log(git, ref, line);
  return '';
}

const VERBS = { add, commit, config, init, remote, 'rev-parse': revParse, 'update-ref': updateRef };
// The `-c` settings of a call that this file follows.
const GIVEN = /^(?:user\.name=|user\.email=|commit\.gpgsign=false$|core\.hooksPath=\/dev\/null$)/u;
const OPTIONS = ['cwd', 'encoding', 'stdio', 'env', 'timeout', 'maxBuffer', 'killSignal', 'windowsHide'];
const KNOWN_ENV = /^GIT_(?:CONFIG_GLOBAL|CONFIG_NOSYSTEM|(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL)|EDITOR|PAGER|TERMINAL_PROMPT|NO_REPLACE_OBJECTS)$/u;

// The program `name` that `search`, a PATH, finds.
const programIn = (search, name) => (search ?? '').split(path.delimiter).map((dir) => path.join(dir, name)).find((file) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
});

// What git would print for `git <args>` with `options`, done here, or null when git must run.
function quick(args, options, own) {
  changed = false;
  try {
    need(Array.isArray(args) && args.every((arg) => typeof arg === 'string') && Object.keys(options).every((name) => OPTIONS.includes(name)));
    need([options.stdio ?? 'pipe'].flat().every((each) => each === 'pipe' || each === 'ignore'));
    const env = options.env ?? process.env;
    need(env.GIT_CONFIG_NOSYSTEM === '1' && env.TZ === process.env.TZ && Object.keys(env).every((name) => !name.startsWith('GIT_') || KNOWN_ENV.test(name)));
    need(programIn(env.PATH, 'git') === own.git);
    const global = env.GIT_CONFIG_GLOBAL === '/dev/null' ? '' : textOf(env.GIT_CONFIG_GLOBAL ?? '');
    need(global === '' || global === own.global);
    const call = { env, dir: path.resolve(String(options.cwd ?? '.')), config: new Map(), global: settings(global), now: Date.now() };
    let at = 0;
    for (; args[at] === '-C' || args[at] === '-c'; at += 2) {
      if (args[at] === '-C') call.dir = path.resolve(call.dir, args[at + 1]);
      else {
        need(GIVEN.test(args[at + 1] ?? ''));
        const [key, ...value] = args[at + 1].split('=');
        call.config.set(key.toLowerCase(), value.join('='));
      }
    }
    need(Object.hasOwn(VERBS, args[at] ?? '') && statSync(options.cwd ?? '.', { throwIfNoEntry: false })?.isDirectory());
    return VERBS[args[at]](call, args.slice(at + 1));
  } catch (error) {
    // A file this cannot read, or an object it cannot unpack, is git's to judge while nothing has changed.
    if (error === PASS || (!changed && (error.syscall || /^Z_/u.test(error.code ?? '')))) return null;
    throw error;
  }
}

// Makes spawnSync and execFileSync answer the plain fixture calls of this process. `gitconfig` is the tests' own global config.
export function installQuickGit(gitconfig) {
  if (process.env.AIDRIAN_TEST_GIT === 'real' || process.platform === 'win32') return;
  const own = { git: programIn(process.env.PATH, 'git'), global: readFileSync(gitconfig, 'utf8') };
  const { spawnSync, execFileSync } = childProcess;
  const shaped = (text, { encoding, stdio }, i) => {
    if ((Array.isArray(stdio) ? stdio[i] : stdio) === 'ignore') return null;
    return encoding && encoding !== 'buffer' ? text : Buffer.from(text);
  };
  const split = (args, options) => (Array.isArray(args) ? [args, options ?? {}] : [[], args ?? {}]);
  childProcess.spawnSync = function (file, ...rest) {
    const [args, options] = split(...rest);
    const text = file === 'git' ? quick(args, options, own) : null;
    if (text === null) return spawnSync.call(this, file, ...rest);
    const [stdout, stderr] = [shaped(text, options, 1), shaped('', options, 2)];
    return { pid: process.pid, output: [null, stdout, stderr], stdout, stderr, status: 0, signal: null };
  };
  childProcess.execFileSync = function (file, ...rest) {
    const [args, options] = split(...rest);
    const text = file === 'git' ? quick(args, options, own) : null;
    return text === null ? execFileSync.call(this, file, ...rest) : shaped(text, options, 1);
  };
  syncBuiltinESMExports();
}
