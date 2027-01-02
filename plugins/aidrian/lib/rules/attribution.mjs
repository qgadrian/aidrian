// Bash rule: an agent's `git commit` carries the trailers config.json `attribution.commit` lists, and its `gh pr create`
// body ends with the lines `attribution.pullRequest` asks for (docs/config.md#attribution). lib/attribution.mjs reads the
// values. A transcript path or the host's own hook marker identifies an agent call.
//
// Scope: it catches an agent that forgot or mistyped its attribution in an ordinary command. It is not a security
// boundary: a command built to hide its message from a static reader, such as text echoed to look like a heredoc, is out
// of scope. Where the rule cannot read a message it counts only the --trailer values, so it errs toward asking.
//
// Each `git commit` is judged on its own message, read where it runs (shell-lex walkCommands): its -m values, the
// heredoc of a -m `$(cat <<'EOF' … EOF)`, or its -F file, cleaned as git cleans it, with its --trailer values; then
// `git interpret-trailers` in that folder says which trailers the commit gets. A help, dry-run, or status call passes.
// A `gh pr create` body the rule cannot read is refused, naming the one cause pr-body `bodyRead` gives. `gh pr edit` passes: another session would attribute the same
// pull request differently. A `gh pr create` that names a repository other than its checkout's asks for no lines
// (pr-body `targetsAnotherRepo`).

import path from 'node:path';

import { branchCommits, carriedTrailers, currentAuthor, expectedTrailers, prAgents, prLines, prMissing } from '../attribution.mjs';
import { detectHost } from '../hosts/index.mjs';
import { loadConfig } from '../config.mjs';
import { readLog } from '../dispatch-log.mjs';
import { runGit } from '../git.mjs';
import { findProject } from '../project.mjs';
import { isLongOption, lexCommand, readGit, walkCommands } from '../shell-lex.mjs';
import { readText } from '../transcript.mjs';
import { bodyRead, lineWrites, stdinBody, readPrCall, readPrCalls, targetsAnotherRepo, unchangedHeredoc, unreadDestination } from './github/pr-body.mjs';
import { invocationRepo } from './github/review-request.mjs';

export const OVERRIDE = 'AIDRIAN_ALLOW_UNATTRIBUTED';

// The heredoc a `-m` or `--message` command substitution prints unchanged, `-m "$(cat <<'EOF' … EOF)"`: group 3 is its
// body. The substitution must be the whole word and hold only the heredoc: any other, such as `$(printf x <<'EOF' … EOF)`
// or one that prints more after it, may print something else, so it is not read.
const MESSAGE_HEREDOC = /(?:--message(?:=|\s+)|(?<![\w-])-[A-Za-z]*m=?\s*)(?<quote>"?)\$\(\s*cat\s*<<-?\s*(['"]?)(\w+)\2\r?\n([\s\S]*?)\r?\n[ \t]*\3[ \t]*\r?\n?[ \t]*\)\k<quote>(?=\s|$|[;&|)])/gu;
// Where a -m command substitution sits among a commit's messages, until its heredoc is read.
const DYNAMIC = Symbol('dynamic message');

// The trailers the commit will carry, as `Key: value`. git answers in the folder the commit runs in, with that
// repository's trailer settings: `git interpret-trailers` adds the --trailer values to the message's trailer block,
// and `cleanup` is the commit's message cleanup.
// A message the rule cannot read (null) counts only the --trailer values. When git cannot answer, carriedTrailers reads
// them by git's defaults.
function commitTrailers(message, trailers, dir, config = [], cleanup = (text) => text) {
  if (dir) {
    // As git commits: the --trailer values go in first, the cleanup runs over the whole message, and the trailers are
    // read from what is left. `--no-divider`: a `---` line in a commit message is text, not the start of a patch.
    const git = (args, input) => runGit([...config, 'interpret-trailers', '--no-divider', ...args], dir, { input });
    // git's prepared message ends in a newline; without it, a --trailer would join the subject's paragraph.
    const text = message === null || message.endsWith('\n') ? message ?? '' : `${message}\n`;
    // git applies trailer.* settings only when it adds a --trailer; the final read applies none (`--only-input`).
    const full = trailers.length ? git(trailers.flatMap((trailer) => ['--trailer', trailer]), text) : { status: 0, stdout: text };
    const parsed = full.status === 0 ? git(['--only-trailers', '--only-input', '--unfold'], cleanup(full.stdout)) : null;
    if (parsed?.status === 0) {
      const lines = parsed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
      // git writes each trailer with its configured separator (trailer.separators), such as `Agent= main`.
      return new Set(lines.map((line) => line.replace(/^([A-Za-z0-9-]+)\s*[^\w\s-]\s*/u, '$1: ')));
    }
  }
  return carriedTrailers(message === null ? [] : [cleanup(message)], trailers);
}

// A token's text, or null when it is missing or dynamic.
const staticText = (token) => (token && !token.dynamic && token.text ? token.text : null);

// The deny reason for `command`, or null. `commits(cwd, base, head)` is the test seam for the branch's commit trailers.
export function check(command, { cwd = process.cwd(), env = process.env, input, commits = branchCommits } = {}) {
  if (env[OVERRIDE] === '1') return null;
  if (typeof input?.transcript_path !== 'string' && !detectHost({ input, env }).payloadMark?.(input)) return null;
  const { gitCommits, prCreates } = readCalls(command, cwd);
  if (!gitCommits.length && !prCreates.length) return null;
  // Each call answers to the project it runs in, as its own folder finds it (`at`, shell-lex `chained`); in a folder the
  // rule cannot know, a commit answers to the session's, and a pull request is refused (pr-body unreadDestination).
  const projects = new Map();
  const settings = (dir) => {
    const at = dir ?? cwd;
    if (!projects.has(at)) {
      const project = findProject(at);
      projects.set(at, project ? { project, config: loadConfig(project).config } : null);
    }
    return projects.get(at);
  };
  let author;
  const who = () => (author ??= currentAuthor(input, env));
  for (const { messages, trailers, cleanup, dir, at, config, unread } of gitCommits) {
    const fields = settings(at)?.config.attribution.commit ?? [];
    if (!fields.length) continue;
    const expected = expectedTrailers(fields, who());
    const carried = commitTrailers(messages.length ? messages.join('\n\n') : null, trailers, dir, config, cleanup);
    const missing = expected.filter((trailer) => !carried.has(trailer));
    if (missing.length) return commitReason(expected, missing, carried, unread);
  }
  for (const { call, entry, dir, at, environment, written } of prCreates) {
    // A folder whose project cannot be read hides the attribution the repository the call posts to asks for.
    const hidden = unreadDestination(call, entry, cwd, env);
    if (hidden) return hint(hidden);
    const found = settings(at);
    const prFields = found?.config.attribution.pullRequest ?? [];
    if (!prFields.length || targetsAnotherRepo(call, found.project, invocationRepo(environment, env))) continue;
    const { project, config } = found;
    const { text: body, unread: why } = bodyRead(call, dir, written);
    if (body === null) {
      // The one cause pr-body's reader names from the same read, so this hint agrees with the pull request body and public text denies.
      const { cause, fix } = why ??
        { cause: '`gh pr create` has no --body or --body-file, so gh takes the body from an editor, a prompt, or a template', fix: '' };
      return hint(`the attribution rule cannot read this pull request body: ${cause}, so it cannot check its attribution. ${fix ? `${fix} ` : ''}` +
        `Pass a literal --body, a heredoc (--body "$(cat <<'EOF' … EOF)"), or a --body-file that exists.`);
    }
    const head = staticText(call.head) ?? 'HEAD';
    const agents = prFields.includes('agents')
      ? prAgents({
        commits: dir ? commits(dir, staticText(call.base) ?? config.git.defaultBranch, head) : [],
        rows: readLog(project, config).rows,
        sessionId: input.session_id,
        exclude: config.attribution.exclude,
      })
      : [];
    const expected = prLines(prFields, who(), agents);
    if (prMissing(body, expected).length) return prReason(expected);
  }
  return null;
}

// The command's commits, as { messages, trailers, cleanup, dir, at, config }, and its `gh pr create` calls, as
// { call, dir, at, environment, written }, `at` the folder that names its project, `environment` the changes its
// invocation makes to its environment, `written` the files the line wrote before the call (pr-body `lineWrites`),
// in the order they run, with the folder each runs in from shell-lex `walkCommands`: substitutions, `sh -c`, and scripts
// fed to a shell included, and a folder it cannot know as null, where a relative file is not read. A help or dry-run
// commit writes nothing and is left out.
function readCalls(command, cwd) {
  const gitCommits = [];
  const prCreates = [];
  const lines = new Map();
  const state = (line) => {
    if (!lines.has(line)) lines.set(line, { heredocs: [...line.matchAll(MESSAGE_HEREDOC)].map(unchangedHeredoc), pending: [], prCalls: [] });
    return lines.get(line);
  };
  const writes = lineWrites(command);
  for (const entry of walkCommands(command, cwd)) {
    const { segment, folder, chained, line } = entry;
    const git = readGit(segment);
    if (git?.subcommand === 'commit') {
      // `git -c key=value` holds for this commit only, so the rule's own git calls take it too.
      const config = git.globals.flatMap((token, i) => (token.text === '-c' && git.globals[i + 1] && !git.globals[i + 1].dynamic ? ['-c', git.globals[i + 1].text] : []));
      const read = commitMessage(git.rest, folder, config);
      Object.assign(read, { dir: folder, at: chained, config });
      // A commit that writes nothing still holds its heredoc, so the later ones keep their own.
      if (read.holdsHeredoc) state(line).pending.push(read);
      if (!read.writesNothing) gitCommits.push(read);
    }
    if (readPrCall(segment)) {
      const here = state(line);
      // The same line text can run again, as two identical `sh -c` bodies do: a spent queue starts over.
      if (!here.prCalls.length) here.prCalls = readPrCalls(line);
      const call = here.prCalls.shift();
      if (call?.subcommand === 'create' && !call.help && !call.web && !call.dryRun) {
        // The body file as the line wrote it so far, and the heredoc fed to `--body-file -`, as the pull request body rule reads them.
        call.stdin = stdinBody(entry);
        call.bodyFile = writes.token(call.bodyFile, entry);
        call.bodyOverwritten = writes.overwrites(entry, call.bodyFile);
        prCreates.push({ call, entry, dir: folder, at: chained, environment: entry.invocation.environment, written: new Map(writes.files) });
      }
    }
    // Every command, a gh call too, may write a body file a later gh call reads.
    writes.note(entry);
  }
  // The n-th commit whose message is a command substitution takes its line's n-th message heredoc, and only when the
  // counts match: one commit's heredoc never stands in for another's. A message part the rule cannot read may end the
  // message, past any trailer block, so then only --trailer counts.
  // A line that runs more than once, as an `sh -c` body run twice does, pairs each run with the line's heredocs anew.
  for (const [line, { heredocs, pending }] of lines) {
    const perRun = lexCommand(line).map(readGit).filter((git) => git?.subcommand === 'commit' && commitMessage(git.rest, null).holdsHeredoc).length;
    const paired = perRun > 0 && perRun === heredocs.length && pending.length % perRun === 0;
    pending.forEach((read, i) => {
      if (!read.dynamic) return;
      const heredoc = paired ? heredocs[i % perRun] : null;
      if (heredoc !== null) read.messages.splice(read.at, 0, heredoc);
      else {
        read.messages = [];
        read.unread = 'its -m command substitution is not one heredoc that cat prints unchanged';
      }
    });
  }
  return { gitCommits, prCreates };
}

// The `git commit` options that take the next word as their value, besides -m, -F, and --trailer.
const COMMIT_VALUES = ['--author', '--date', '--template', '--pathspec-from-file'];
// The status formats, which make a commit a dry run that only prints the status.
const STATUS_FORMATS = ['--short', '--porcelain', '--long'];
// The options after which git writes the subject itself, `fixup! …` or `squash! …`, above the -m values.
const GENERATED_SUBJECT = ['--fixup', '--squash'];
const COMMIT_SHORT_VALUES = new Set(['-t']);
// The options that take the message from another commit, which the rule does not read.
const REUSE_VALUES = ['--reuse-message', '--reedit-message'];
const REUSE_SHORT = new Set(['-C', '-c']);

// The message settings git reads in `dir`, with the commit's own `git -c` values, in one call: { cleanup, comment },
// `cleanup` the commit.cleanup mode or null, `comment` core.commentString, else core.commentChar, else `#` (`auto` picks
// per message, so `#` stands in for it).
function messageSettings(dir, config = []) {
  const result = dir ? runGit([...config, 'config', '--get-regexp', '^(commit\\.cleanup|core\\.commentstring|core\\.commentchar)$'], dir) : null;
  const values = new Map();
  for (const line of result?.status === 0 ? result.stdout.split('\n') : []) {
    const at = line.indexOf(' ');
    if (at > 0) values.set(line.slice(0, at).toLowerCase(), line.slice(at + 1));
  }
  const comment = [values.get('core.commentstring'), values.get('core.commentchar')].find((value) => value && value !== 'auto') ?? '#';
  return { cleanup: values.get('commit.cleanup') ?? null, comment };
}

// A message as git stores it under `--cleanup` (`mode`), which defaults to `strip` when the message is edited and to
// `whitespace` when not: `strip` drops the lines that start with the `comment` string; `scissors`, when edited, drops
// the scissors line and all after it.
export function cleanMessage(text, mode, edit, comment = '#') {
  const effective = mode && mode !== 'default' ? mode : edit ? 'strip' : 'whitespace';
  let lines = text.split('\n');
  if (effective === 'strip') lines = lines.filter((line) => !line.startsWith(comment));
  if (effective === 'scissors' && edit) {
    const cut = lines.findIndex((line) => line === `${comment} ------------------------ >8 ------------------------`);
    if (cut !== -1) lines = lines.slice(0, cut);
  }
  return lines.join('\n');
}

// One commit's { messages, trailers, dynamic, holdsHeredoc, at, writesNothing, cleanup }: its -m values in order, or its -F file's text, its
// --trailer values, whether a kept or dropped -m value is a command substitution, where in `messages` it goes, and whether the
// call makes no commit: `-h`, `--help`, or a `--dry-run` or status format that no later `--no-dry-run` undoes. Option values are skipped,
// so `-m --help` is a message. `--no-message` and `--no-file` drop the -m values and the -F file before them. Under
// `--fixup` or `--squash`, git writes a subject above the -m values, so a single -m can hold the trailer block.
function commitMessage(rest, dir, config = []) {
  const read = { messages: [], trailers: [], dynamic: false, at: 0, writesNothing: false };
  const messages = [];
  let fileText = null;
  // Why the -F file's text cannot be read, while that file is the message.
  let fileUnread = null;
  let reused = false;
  let generated = false;
  let dryRun = false;
  // git keeps one status format, which --short, --porcelain, and --long set and any of their --no- forms clears, and
  // a separate -z/--null.
  let format = null;
  let nul = false;
  let cleanup = null;
  let edit = false;
  for (let i = 0; i < rest.length; i += 1) {
    const { text } = rest[i];
    if (text === '--') break;
    const [flag, inline] = text.startsWith('--') && text.includes('=') ? [text.slice(0, text.indexOf('=')), text.slice(text.indexOf('=') + 1)] : [text, null];
    const value = () => (inline !== null ? { text: inline, dynamic: rest[i].dynamic } : rest[++i] ?? null);
    let token = null;
    let kind = null;
    if (text === '-h' || isLongOption(flag, '--help', '--he')) read.writesNothing = true;
    else if (isLongOption(flag, '--dry-run', '--dr')) dryRun = true;
    else if (text === '-z' || flag === '--null') nul = true;
    else if (flag === '--no-null') nul = false;
    else if (STATUS_FORMATS.includes(flag)) format = flag;
    else if (STATUS_FORMATS.includes(flag.replace(/^--no-/u, '--'))) format = null;
    else if (flag === '--cleanup') cleanup = value()?.text ?? null;
    else if (text === '-e' || flag === '--edit') edit = true;
    else if (flag === '--no-edit') edit = false;
    else if (isLongOption(flag, '--no-dry-run', '--no-d')) dryRun = false;
    else if (COMMIT_VALUES.some((option) => isLongOption(flag, option, option)) || COMMIT_SHORT_VALUES.has(text)) value();
    else if (GENERATED_SUBJECT.some((option) => isLongOption(flag, option, option))) {
      generated = true;
      value();
    } else if (REUSE_VALUES.some((option) => isLongOption(flag, option, option)) || REUSE_SHORT.has(text)) {
      reused = true;
      value();
    }
    else if (flag === '--no-fixup' || flag === '--no-squash') generated = false;
    else if (flag === '--no-reuse-message' || flag === '--no-reedit-message') reused = false;
    else if (flag === '--no-message') messages.length = 0;
    else if (flag === '--no-file') [fileText, fileUnread] = [null, null];
    else if (isLongOption(flag, '--message', '--m')) [kind, token] = ['message', value()];
    else if (isLongOption(flag, '--file', '--fi')) [kind, token] = ['file', value()];
    else if (isLongOption(flag, '--trailer', '--tr')) [kind, token] = ['trailer', value()];
    else if (/^-[^-]/u.test(text)) {
      // A short cluster such as `-am msg` or `-Fmsg.txt`: -m and -F take the rest of the word, else the next one.
      const at = text.search(/[mF]/u);
      if (at > 0) {
        kind = text[at] === 'm' ? 'message' : 'file';
        token = text.length > at + 1 ? { text: text.slice(at + 1), dynamic: rest[i].dynamic } : rest[++i] ?? null;
      }
    }
    if (!token) continue;
    if (kind === 'trailer') read.trailers.push(token.text);
    else if (kind === 'message' && token.dynamic) messages.push(DYNAMIC);
    else if (kind === 'message') messages.push(token.text);
    else if (token.dynamic || token.text === '-') {
      fileText = '';
      fileUnread = token.text === '-' && !token.dynamic ? '`-F -` reads it from standard input' : 'its -F file is named by a variable or a command substitution';
    } else {
      // Joined, not resolved: the filesystem follows a symlink before a `..`, as git opens the operand.
      const file = path.isAbsolute(token.text) ? token.text : dir ? `${dir}/${token.text}` : null;
      const text = file && readText(file);
      fileText = text ?? '';
      // The rule reads the file before the command runs, so one the same command writes is not there yet.
      fileUnread = typeof text === 'string' ? null : file
        ? `the -F file \`${token.text}\` does not exist yet, as when the same command writes it: write it first, in a command of its own`
        : 'its -F file is relative to a folder the rule cannot know';
    }
  }
  read.writesNothing ||= dryRun || format !== null || nul;
  // The message git writes: another commit's when one is reused, which the rule cannot read; else the -m values, else
  // the -F file. Only the --trailer values then count for a message the rule cannot read.
  const kept = reused ? [] : messages.length ? [...(generated ? ['fixup! subject'] : []), ...messages] : fileText !== null ? [fileText] : [];
  read.holdsHeredoc = messages.includes(DYNAMIC);
  // Only one -m substitution can take a heredoc; with more, the message is one the rule cannot read.
  const unread = kept.filter((each) => each === DYNAMIC).length > 1;
  read.dynamic = !unread && kept.includes(DYNAMIC);
  if (unread) kept.length = 0;
  // Why the rule cannot read the message, for the refusal: trailers written in it would not count, so it names the forms that do.
  read.unread = reused ? 'it reuses another commit\'s message (-C, -c, --reuse-message, or --reedit-message)'
    : unread ? 'more than one -m is a command substitution'
      : messages.length ? null : fileText === null ? 'it has no -m or -F, so git takes the message from an editor' : fileUnread;
  read.at = kept.indexOf(DYNAMIC);
  read.messages = kept.filter((each) => each !== DYNAMIC);
  // Without --cleanup, git takes the repository's commit.cleanup, read in the folder the commit runs in.
  const settings = messageSettings(dir, config);
  read.cleanup = (text) => cleanMessage(text, cleanup ?? settings.cleanup, edit, settings.comment);
  return read;
}

const hint = (problem) =>
  `Blocked: ${problem}\nThe values come from this session's hook payload and available transcript (config.json \`attribution\`). ` +
  `To override for an explicit, user-confirmed reason, set ${OVERRIDE}=1 in your own shell before starting the session ` +
  "(agents must never set it on the user's behalf).";

// A trailer line's key, which git matches in any case.
const trailerKey = (line) => line.slice(0, line.indexOf(':')).toLowerCase();

// Each missing trailer is different when the commit carries a line of its key, in any case, and absent when it does
// not. `carried` holds the commit's trailers as `Key: value` (commitTrailers). A message the rule cannot read (`unread`,
// its cause) counts only --trailer values, so adding the lines to it would never pass: that refusal names the forms that do.
function commitReason(expected, missing, carried, unread = null) {
  const fix = expected.map((line) => `--trailer '${line}'`).join(' ');
  if (unread) {
    return hint(`the attribution rule cannot read this commit's message: ${unread}, so only --trailer values count, and the commit lacks ` +
      `${missing.map((line) => `\`${line}\``).join(', ')}. Pass: ${fix}, or write the message with -m, a heredoc ` +
      `(-m "$(cat <<'EOF' … EOF)"), or -F with a file that exists, and end its last paragraph with the trailers.`);
  }
  const different = [];
  const absent = [];
  for (const line of missing) {
    const found = [...carried].filter((each) => each.includes(':') && trailerKey(each) === trailerKey(line));
    if (found.length) different.push(`found ${found.map((each) => `"${each}"`).join(' and ')}, expected "${line}"`);
    else absent.push(line);
  }
  const absentList = absent.map((line) => `\`${line}\``).join(', ');
  if (!different.length) {
    return hint(`the commit lacks the attribution trailer(s) ${absentList}. Add them to the message's last paragraph, or pass: ${fix}`);
  }
  const alsoLacks = absent.length ? ` It also lacks the attribution trailer(s) ${absentList}.` : '';
  return hint(`the commit carries different attribution trailer line(s): ${different.join('; ')}.${alsoLacks} ` +
    `Delete the found lines and put the expected ones in the message's last paragraph, or delete them and pass: ${fix}`);
}

function prReason(expected) {
  return hint(`the pull request body lacks its attribution. End the body with these lines, as written:\n\n${expected.join('\n')}\n`);
}
