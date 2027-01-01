// The programs that write their operands, and which operands each one writes, for the main-checkout rule's Bash
// targets (bash-writes.mjs).

import { homedir } from 'node:os';
import path from 'node:path';

import { assignsVariable, isLongOption, readShortOptions } from '../../shell-lex.mjs';

// Programs whose every operand is written, and the options of each that take a value: the rest of a short option's
// word (`-e's/a/b/'`), or else the next word. A long one also matches by a prefix, as getopt_long reads it:
// `sed --fi script.sed` takes `--file`'s value.
export const WRITERS = new Map([
  ['tee', new Set()],
  ['rm', new Set()],
  ['unlink', new Set()],
  ['touch', new Set(['-t', '-r', '-d', '--reference', '--date'])],
  ['mkdir', new Set(['-m', '--mode'])],
  // -l takes a value in GNU sed and none in BSD sed, so it is left out and its value reads as one more operand.
  ['sed', new Set(['-e', '-f', '--expression', '--file', '--line-length'])],
  ['cp', new Set(['-S', '--suffix', '-t', '--target-directory'])],
  ['mv', new Set(['-S', '--suffix', '-t', '--target-directory'])],
  ['ln', new Set(['-S', '--suffix', '-t', '--target-directory'])],
  ['install', new Set(['-S', '--suffix', '-t', '--target-directory', '-m', '--mode', '-o', '--owner', '-g', '--group'])],
  ['truncate', new Set(['-s', '--size', '-r', '--reference', '-o'])],
  ['dd', new Set()],
  // Options that take the rest of their word or the next one (perlrun, ruby -h). The rest-only ones are in REST_VALUES:
  // listed here, they would take the next word, which can be the file written.
  ['perl', new Set(['-e', '-E', '-I'])],
  [
    'ruby',
    new Set([
      '-e', '-I', '-C', '-r', '-E', '--encoding', '--external-encoding', '--internal-encoding', '--enable', '--disable',
      '--backtrace-limit', '--parser', '--crash-report', '--dump',
    ]),
  ],
  // A value option whose name extends a switch (`--partial-dir`, `--backup-dir`) is left out, so the switch never
  // swallows an operand. An unlisted option's value reads as one more path: blocked by mistake, never missed.
  [
    'rsync',
    new Set([
      '-e', '--rsh', '--rsync-path', '-f', '--filter', '--exclude', '--exclude-from', '--include', '--include-from',
      '--files-from', '-T', '--temp-dir', '--compare-dest', '--copy-dest', '--link-dest', '--chmod', '--chown',
      '--suffix', '--log-file', '--info', '--debug', '--timeout', '--bwlimit', '--max-size', '--min-size', '-B',
      '--block-size', '-M', '--remote-option', '--out-format', '--password-file', '--port',
    ]),
  ],
]);
// Options that take only the rest of their word: sed's in-place suffix, `-i.bak`, so `-ie` is -i with the suffix "e".
// BSD sed's -I edits in place too.
// perl and ruby take `-i[suffix]` the same way, and their other rest-only options (`-Mstrict`, `-rjson`) never take the
// next word: `perl -M strict` is an error.
const REST_VALUES = new Map([
  ['sed', new Set(['-i', '-I'])],
  ['perl', new Set(['-i', '-M', '-m', '-C', '-x', '-D', '-F'])],
  ['ruby', new Set(['-i', '-F', '-x'])],
]);
// Options whose value has a fixed shape (perl -h, ruby -h), so the switches after it still count: `-0777pi`, `-lpi`,
// `-dpi`, `-W0pi`, `-Kupi`. Each pattern matches the option letter and its value.
const SHORT_VALUES = new Map([
  ['perl', /0(?:x[0-9a-f]+|[0-7]+)?|l[0-7]*|dt?(?::[\w:=,]+)?/giu],
  ['ruby', /0[0-7]*|W(?:[0-2]|:\w+)?|K[a-zA-Z]?|T[0-9]*/gu],
]);
// The option that gives a script on the command line, so every operand is a file; without it the first is the script.
const SCRIPT_OPTIONS = new Map([['perl', ['-e', '-E']], ['ruby', ['-e']]]);
// The options that change the folder the interpreter runs in.
const CHANGES_FOLDER = new Map([['perl', ['-x']], ['ruby', ['-C', '-x']]]);

// The cp-like writers: they write their last operand, or the -t directory.
const COPIERS = new Set(['cp', 'ln', 'install']);
// An rsync operand naming another host: `host:path`, `user@host:path`, `host::module`, or `rsync://host/module`.
const REMOTE = /^[^/]*:/u;
// A single-colon remote operand, `host:path`, `user@host:path`, or a bracketed IPv6 host, `[::1]:path`: a remote shell
// starts the other side, never a daemon, as for `host::module` and `rsync://host/module`.
const SHELL_REMOTE = /^(?!rsync:\/\/)(?:[^/:]*|(?:[^/:@[]*@)?\[[^\]/]*\]):(?!:)/u;
// The remote shells that reach another machine: a bare ssh or rsh, or one by its absolute path in a system program
// folder. Any other program the call names, such as `./sh`, or a shim named ssh by any other path, as `./ssh`,
// `bin/ssh`, or `~/ssh`, may run the other side here, so a single-colon destination's path part is then a local one.
// Accepted residuals: a shim on PATH named ssh, and ssh or rsh to this machine, as `-e ssh localhost:<path>`, write
// here unseen.
const REMOTE_SHELLS = new Set(['ssh', 'rsh']);
const SYSTEM_PROGRAMS = new Set(['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin']);
const isRemoteShell = (word) => REMOTE_SHELLS.has(word) || (path.isAbsolute(word) && SYSTEM_PROGRAMS.has(path.dirname(word)) && REMOTE_SHELLS.has(path.basename(word)));
// Whether the remote shell the call names may run the other side here: its program word, the first word of the last
// `-e`, `--rsh`, or `--rsh=` value, or else of an RSYNC_RSH the call itself sets (assignsVariable), as a prefix
// assignment or `env` does, is not a remote shell (isRemoteShell). One built at run time may be anything.
function shellMayBeLocal(rsh, invocation) {
  const value = rsh ?? (assignsVariable(invocation, 'RSYNC_RSH') ? invocation.environment.findLast((change) => change.name === 'RSYNC_RSH')?.value : null);
  if (!value) return false;
  return value.dynamic === true || !isRemoteShell(value.text.trim().split(/\s+/u)[0]);
}
// The path part of a remote operand, `.` when it names none, as `host:` lands in the folder the other side starts in.
const remotePart = (token) => ({ ...token, text: token.text.slice(SHELL_REMOTE.exec(token.text)[0].length) || '.' });

// A write target as the shell reads a leading `~`: `~` and `~/x` are in the home folder, not in the shell's folder.
// `~user` stays as written, and so does a token marked `literal`, cut from inside a word or built by this rule: the shell
// expands `~` only at a word's start, so `-t~/x` and `of=~/x` name a folder called `~`, and never one the lexer marks
// `quotedTilde`, as `"~/x"`, `'~'`, and `\~/x` are. Accepted residual: a partly quoted `~"/x"`, `~\/x`, or `""~/x`,
// which bash and sh leave a folder named `~` and zsh expands, reads as the home folder.
export const isHomeWord = ({ text, literal = false, quotedTilde = false }) => !literal && !quotedTilde && (text === '~' || text.startsWith('~/'));
// The home folder and the rest as spelled, with no `..` folded away, for a guard that reads where the system lands.
export const expandHome = (token) => (isHomeWord(token) ? `${homedir()}${token.text.slice(1)}` : token.text);

// The flags and operands of a call of `program` with `args`, its options read as `written` reads them: none after `--`,
// and a value option's value, the rest of its word or the next word, is neither, so `cp -S -local a b` has the flags
// `-S` and two operands. A word built from an expansion keeps its place as one opaque word: it is never `--` and never
// split into letters, and one that starts with `-` is an unknown option that takes no value and gives no flag. The
// config guard reads `cp`'s link options with it.
export function optionsOf(program, args, valueFlags = WRITERS.get(program) ?? new Set()) {
  const flags = [];
  const operands = [];
  let ended = false;
  for (let i = 0; i < args.length; i += 1) {
    const { text, dynamic } = args[i];
    if (dynamic) {
      if (ended || !text.startsWith('-')) operands.push(args[i]);
    } else if (!ended && text === '--') ended = true;
    else if (!ended && text.startsWith('--')) {
      flags.push(text);
      if (valueFlags.has(text) || (/^--[^=]+$/u.test(text) && [...valueFlags].some((option) => option.startsWith(text)))) i += 1;
    } else if (!ended && text.startsWith('-') && text.length > 1) {
      const { options, value } = readShortOptions(text, valueFlags);
      flags.push(...options);
      if (value?.attached === null) i += 1;
    } else operands.push(args[i]);
  }
  return { flags, operands };
}

// The operands a writer writes: all of them, every path of mv, the destination of cp and rsync (and rsync's sources
// under --remove-source-files), and the files of sed -i, never its script; for cp, ln, install, mv, and rsync, also the
// name each makes inside a destination folder (joinedNames). `invocation` is the call as shell-lex.mjs readInvocation
// reads it, whose own changes to its environment may name rsync's remote shell.
export function written(program, args, valueFlags = WRITERS.get(program), invocation = { environment: [] }) {
  const flags = [];
  let rsh = null;
  const operands = [];
  let folder = null;
  let suffix = null;
  let ended = false;
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i];
    if (!ended && text === '--') ended = true;
    else if (!ended && text.startsWith('--')) {
      flags.push(text);
      if (program === 'rsync' && isLongOption(text, '--rsh', '--rsh')) rsh = text.includes('=') ? { text: text.slice(text.indexOf('=') + 1), dynamic: args[i].dynamic } : args[i + 1] ?? null;
      if (valueFlags.has(text) || (/^--[^=]+$/u.test(text) && [...valueFlags].some((option) => option.startsWith(text)))) i += 1;
    } else if (!ended && text.startsWith('-') && text.length > 1) {
      // Drop the values of fixed-shape options, up to the first option that takes the rest of the word.
      const cluster = SHORT_VALUES.has(program) ? withoutShortValues(text, program) : text;
      const { options, value } = readShortOptions(cluster, valueFlags, REST_VALUES.get(program));
      flags.push(...options);
      if (program === 'rsync' && value?.option === '-e') rsh = value.attached === null ? args[i + 1] ?? null : { text: value.attached, dynamic: args[i].dynamic };
      if (SCRIPT_OPTIONS.has(program) && value?.option === '-i') suffix = { text: value.attached ?? '', dynamic: args[i].dynamic };
      if (CHANGES_FOLDER.get(program)?.includes(value?.option)) {
        // ruby changes folder at each option, so `ruby -C one -C two` runs in one/two; perl keeps only its last -x.
        const next = value.attached === null ? args[i + 1] ?? null : { text: value.attached, dynamic: args[i].dynamic, literal: true };
        const compose = program === 'ruby' && folder !== null && next && !path.isAbsolute(next.text) && !isHomeWord(next);
        // A bare perl -x keeps the folder an earlier -x chose.
        if (next && next.text !== '') folder = compose ? { text: path.join(folder.text, next.text), dynamic: folder.dynamic || next.dynamic, literal: folder.literal, ...(folder.quotedTilde ? { quotedTilde: true } : {}) } : next;
      }
      if (value?.attached === null) i += 1;
    } else if (text !== '') {
      operands.push(args[i]); // an empty operand is BSD sed's `-i ''` suffix
      // perl and ruby read their own options only up to the first operand; what follows is the script's.
      if (SCRIPT_OPTIONS.has(program)) ended = true;
    }
  }
  if (program === 'dd') return operands.filter(({ text }) => text.startsWith('of=')).map((token) => ({ ...token, text: token.text.slice(3), literal: true }));
  if (program === 'install' && flags.some((flag) => flag === '-d' || isLongOption(flag, '--directory', '--d'))) return operands;
  if (COPIERS.has(program) || program === 'mv') {
    const directory = targetDirectory(args);
    const joined = copyJoined(program, operands, directory, program === 'cp' && flags.some((flag) => isLongOption(flag, '--parents', '--pa')));
    if (program === 'mv') return [...operands, ...(directory ? [directory] : []), ...joined];
    if (directory) return [directory, ...joined];
    return [...(operands.length >= 2 ? operands.slice(-1) : []), ...joined];
  }
  if (program === 'rsync') {
    if (operands.length < 2) return [];
    const removesSources = flags.some((flag) => isLongOption(flag, '--remove-source-files', '--remov') || isLongOption(flag, '--remove-sent-files', '--remov'));
    // -R keeps the source's relative path, and the last of it and --no-R wins.
    const relative = flags.findLastIndex((flag) => flag === '-R' || isLongOption(flag, '--relative', '--rel')) > flags.findLastIndex((flag) => flag === '--no-R' || isLongOption(flag, '--no-relative', '--no-rel'));
    // Under a remote shell that may run here, a single-colon destination is judged by its path part, as a local one.
    const into = operands.at(-1);
    const synced = shellMayBeLocal(rsh, invocation) && SHELL_REMOTE.test(into.text) ? [...operands.slice(0, -1), remotePart(into)] : operands;
    return [...(removesSources ? synced : synced.slice(-1)).filter((token) => !REMOTE.test(token.text)), ...syncJoined(synced, relative)];
  }
  if (SCRIPT_OPTIONS.has(program)) {
    // perl -i and ruby -i edit their files in place; without -i they only read them, and -c only checks syntax.
    if (!flags.includes('-i') || flags.includes('-c')) return [];
    const edited = flags.some((flag) => SCRIPT_OPTIONS.get(program).includes(flag)) ? operands : operands.slice(1);
    // A suffix also writes a backup: `-i.bak` beside each file, `-i'old/*'` with `*` for the file's name.
    const backups = suffix?.text ? edited.map((token) => ({ ...token, dynamic: token.dynamic || suffix.dynamic, text: backupOf(program, expandHome(token), suffix.text), literal: true })) : [];
    const files = [...edited, ...backups];
    // ruby -C and -x, and perl -x, run in the folder they name: a relative file is read from there.
    if (folder === null || folder.text === '') return files;
    // The joined path starts with the folder's text, so the folder's quote mark on a leading `~` is its mark, set or
    // cleared: a quoted file's mark never lands on the folder's unquoted `~`, as in `ruby -C ~ -i -pe x "~/a"`.
    const inFolder = ({ quotedTilde, ...token }) => ({ ...token, text: path.join(folder.text, token.text), dynamic: token.dynamic || folder.dynamic, literal: folder.literal, ...(folder.quotedTilde ? { quotedTilde: true } : {}) });
    return files.map((token) => (path.isAbsolute(token.text) || isHomeWord(token) ? token : inFolder(token)));
  }
  if (program !== 'sed') return operands;
  // GNU sed takes a prefix of a long option: `--i` is `--in-place`, `--e` is `--expression`, `--fi` is `--file`.
  const inPlace = flags.some((flag) => REST_VALUES.get('sed').has(flag) || isLongOption(flag, '--in-place', '--i'));
  if (!inPlace) return [];
  const scripted = flags.some((flag) => flag === '-e' || flag === '-f' || isLongOption(flag, '--expression', '--e') || isLongOption(flag, '--file', '--fi'));
  return scripted ? operands : operands.slice(1);
}

// A destination the text shows is a folder: one with a closing slash, `.`, `..`, or ending in either.
const FOLDER_TEXT = /\/$|(?:^|\/)\.\.?$/u;
// A source's last part, or kept path, that names no file the copy makes: `.` or `..`, or one built at run time or by a glob.
const NO_NAME = /^\.\.?$|[$`*?[{]/u;

// The names cp, ln, install, or mv makes inside a destination folder (joinedNames): its sources are every operand but
// the destination, and the destination is certain a folder for -t, two or more sources, FOLDER_TEXT, ln with one
// operand, which links into the shell's folder, or cp --parents, which makes each source's relative path there.
function copyJoined(program, operands, directory, parents) {
  const lone = program === 'ln' && !directory && operands.length === 1;
  const sources = directory || lone ? operands : operands.slice(0, -1);
  const into = directory ?? (lone ? { text: '.', dynamic: false, literal: true } : operands.at(-1));
  if (!into) return [];
  const certain = Boolean(directory) || lone || parents || sources.length >= 2 || FOLDER_TEXT.test(into.text);
  return joinedNames(sources, into, certain, parents ? keptPath : path.basename);
}

// The names rsync makes inside its destination (joinedNames). Each is certain: rsync never renames a folder source, so
// `rsync -a pkg/dir new` makes new/dir whether or not new is there. The price is a rare extra refusal of a file synced
// to a new name, as `rsync -a pkg/x.md new.md` also names new.md/x.md. A source spelled remote lands by its path part,
// `host:/x/y` as `<into>/y`, since an `-e` shim can make it local; a remote destination makes no local name, unless
// the remote shell the call names may run here (anything but ssh or rsh, bare or in a system program folder), when
// written() hands it here by its path part.
// Without -R a source with a closing slash copies its contents, the stated residual below; with -R it makes its kept
// path, which GNU rsync starts after a `/./` marker and openrsync does not, so a marked source names both.
function syncJoined(operands, relative) {
  const into = operands.at(-1);
  if (REMOTE.test(into.text)) return [];
  const sources = operands.slice(0, -1).map((source) => (REMOTE.test(source.text) ? { ...source, text: source.text.slice(source.text.indexOf(':') + 1) } : source));
  if (!relative) return joinedNames(sources.filter((source) => !source.text.endsWith('/')), into, true);
  const marked = sources.flatMap((source) => {
    const marker = source.text.indexOf('/./');
    return marker === -1 ? [source] : [source, { ...source, text: source.text.slice(marker + 3) }];
  });
  return joinedNames(marked, into, true, keptPath);
}

// The path rsync -R and cp --parents make below the destination: the source without a leading `/` or `./`.
const keptPath = (text) => path.normalize(text).replace(/^\/+|\/+$/gu, '');

// `<into>/<name of each source>`, its last part or, with `name` keptPath, its relative path, each marked
// `joined: { into, certain }`: `into` the destination token, and `certain` when the text says it is a folder; each keeps
// the destination's `literal` and `quotedTilde` marks, since its text starts with the destination's. A reader
// keeps an uncertain one only when its destination is a folder on the disk (bash-writes.mjs bashWrites,
// unattended-shell.mjs shellWrites), so a rename yields none. Accepted residual: what a copied, moved, or synced folder
// holds is not read, so `cp -R pkg <dest>` is judged by `<dest>/pkg` alone, however many host files pkg holds, as is
// `rsync -a pkg/ <dest>/` by `<dest>`, and a source named by a glob.
function joinedNames(sources, into, certain, name = path.basename) {
  return sources
    .map((source) => name(source.text))
    .filter((each) => each !== '' && !NO_NAME.test(each))
    .map((each) => ({ text: joinedText(into, each), dynamic: into.dynamic, literal: into.literal, ...(into.quotedTilde ? { quotedTilde: true } : {}), joined: { into, certain } }));
}

// The text of `name` inside the destination token `into`. A destination built from a variable or led by `~` is joined as
// written, not normalized, so `$TMPDIR/../t/x` and `~/../t/x` keep the part the reader expands; path.join folds them to `t/x`.
const joinedText = (into, name) => (into.dynamic || isHomeWord(into) ? `${into.text.replace(/\/+$/u, '')}/${name}` : path.join(into.text, name));

// The backup an in-place edit with `suffix` writes for `file`, as each interpreter does it (checked by running both):
// perl puts the file, as written, in place of each `*` (`-i'old/*'` on `src/f` writes `old/src/f`) and otherwise
// appends the suffix; ruby always appends it, `*` included.
function backupOf(program, file, suffix) {
  return program === 'perl' && suffix.includes('*') ? suffix.replaceAll('*', file) : `${file}${suffix}`;
}

// A perl or ruby option cluster without the values of its fixed-shape options: `-0777pi` reads as `-0pi`. What follows
// an option that takes the rest of the word (`-i.bak0`, `-Mfoo0`) belongs to it and stays.
function withoutShortValues(text, program) {
  const rest = REST_VALUES.get(program);
  const values = WRITERS.get(program);
  let out = '-';
  for (let i = 1; i < text.length; i += 1) {
    const option = `-${text[i]}`;
    if (rest.has(option) || values.has(option)) return out + text.slice(i);
    out += text[i];
    const pattern = SHORT_VALUES.get(program);
    pattern.lastIndex = i;
    const match = pattern.exec(text);
    if (match?.index === i) i += match[0].length - 1;
  }
  return out;
}

// The directory cp or mv writes into with GNU -t, in any spelling: `-t DIR`, `-tDIR`, `-ft DIR`, `--target-directory=DIR`,
// or a prefix of it. Null without one.
function targetDirectory(args) {
  for (let i = 0; i < args.length; i += 1) {
    const { text, dynamic } = args[i];
    if (text === '--') return null;
    if (text.startsWith('--')) {
      if (!isLongOption(text, '--target-directory', '--t')) continue;
      const equals = text.indexOf('=');
      return equals === -1 ? args[i + 1] ?? null : { text: text.slice(equals + 1), dynamic, literal: true };
    }
    if (!/^-./u.test(text)) continue;
    // In a cluster, -S takes the rest as its suffix, and -t takes the rest, or the next word, as the directory.
    const { value } = readShortOptions(text, WRITERS.get('cp'));
    if (value?.option === '-t') return value.attached === null ? args[i + 1] ?? null : { text: value.attached, dynamic, literal: true };
  }
  return null;
}
