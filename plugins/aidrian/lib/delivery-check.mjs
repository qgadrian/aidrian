// The delivery check behind a subagent's `stop` row (dispatch-rows.mjs stopRow, scripts/hook-subagent-stop.mjs): the .md
// and .json paths its last message presents as written, and those of them that exist under none of the roots such a path
// can be relative to. A path is sent back only when it exists nowhere the agent could have meant, so each root here is one
// a real report named a file from, and that the check once missed: the state folder (`dispatch/`, `plans/`, `reviews/`,
// `tmp/`), the plugin and its skill folders (`references/tracker.md`, `skills/<name>/...`), the project and every worktree
// of its repository, and any file the agent's own Read, Write, or Edit calls named, such as one in another project.
// The check also reads the subagent's brief: a handoff file the brief names on a `Handoff file: <path>` line, an absolute
// `<state>/dispatch/*.json` path whose name holds the agent's own, must exist when it stops. A handback can reach another
// session than the one that dispatched it, or none once that one has ended, so the file is the record its dispatcher reads.
// A write needs an authority (writeAuthorized): the agent's transcript, or a host's delivery request for this run, a
// `handoff_request` whose `settled` is the host's vouch that the markers came from the verified dispatch and that the
// turn ending gave its final report (brief-markers.mjs deliveryRequest). Markers supplied without either are checked
// for reporting alone. The authority decides whether a report may be written at all, never where: every path rule
// below still decides that, and no other check reads it.
// When the agent stops without a requested file, with none of its own background tasks running, and is not sent back for another reason,
// the stop hook writes its final report there (deliverHandoffs): a brief can name the file for an agent with no file tool or shell, or make it optional,
// and the report is the handoff either way. The agent is sent back for it only when it has no report to write.
// A handoff file counts as written only when it is a regular file changed at or after the subagent's transcript began,
// by its first entry's timestamp: one an earlier dispatch left, a link, or a folder is stale, owed, and replaced. A
// transcript with no timestamp keeps the file's existence as the test. Only the marker lines name the run's output, so a
// sign-off brief that names an earlier run's handoff of the same role to read never owes it, and a brief with none owes none.
// While one of its own background tasks runs and a later stop is sure, the file is not due yet, and owes nothing.
// docs/hooks.md#delivery-check.

import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { checkoutRoots, repositoryCheckouts } from './git.mjs';
import { pluginAgentName } from './hosts/index.mjs';
import { loadConfig } from './config.mjs';
import { stateDir } from './project.mjs';
import { ownIssue, ownsHandoff } from './project-run-guard.mjs';
import { firstPrompt, readText, filesTouched, lastHandback } from './transcript.mjs';
import { issueHeld, readUnattendedMark } from './unattended-mark.mjs';

import { CLAIMED_PATHS, deliveryRequest, handoffMarkers, reportRequest } from './brief-markers.mjs';
export { handoffMarkers };
// A path an agent's last message names: a .md or .json token with a `/`, not inside a URL or a template, and not after
// an ellipsis character, which shortens it, nor after `]` or `?`, where it is the tail of a glob such as `[ab]x/y.md`.
const CLAIM = /(?<![\w.~/:@<>{}$*%#…\]?-])(~?[\w.-]*\/[\w.~/-]*\.(?:md|json))(?![\w/<>{}*-])/gu;
// A line that presents a file as delivered: a delivery word that is not part of a path, or the 📄 file marker.
const DELIVERY_LINE = /(?<![\w./-])(?:wrote|written|created|saved|handoffs?|outputs?)(?![\w./-])|📄/iu;
// A path shortened with `...`, such as `.../review/x.json`: its full form is unknown, so it cannot be checked.
const ELIDED = /(?:^|\/)\.{3,}(?:\/|$)/u;
// A path no agent writes a file at: one name right under the root, or a folder named like a .md or .json file.
const NO_FILE = /^\/[^/]+$|\.(?:md|json)\//u;
// A path that climbs out of a folder it named, `made/../sub/new.md` or `/tmp/s/../x.json`: an example of a path trick,
// unless the delivery word names it, as in "Wrote docs/../out/handoff.json" (EXPLICIT). A leading `../`, as in
// `../docs/real.md`, or `~/../`, which climbs out of the home folder, is still a claim.
const TRAVERSAL = /(?:^|\/)(?!\.{1,2}\/|~\/)[^/]+\/\.\.(?:\/|$)/u;
// The text just before a path the delivery word names: the word, an optional `to` or `:`, and an opening backtick.
const EXPLICIT = /(?<![\w./-])(?:wrote|written|created|saved|handoffs?|outputs?)(?:\s+to)?:?\s*`?$/iu;
// Text a report quotes rather than says, whose paths it does not present: a code span with whitespace inside, such as
// `cat > sub/new.md <<EOF`, a command or its output, where a path is an argument (a span that holds only a path has
// none; spans pair left to right); and a path in single quotes, such as a test's `actual 'folder/config.json'`, a value.
const CODE_SPAN = /`[^`\n]*`/gu;
const SINGLE_QUOTED = /'[^'\s]+'/gu;
const blank = (text) => ' '.repeat(text.length);
const quotedOut = (line) => line.replace(CODE_SPAN, (span) => (/\s/u.test(span) ? blank(span) : span)).replace(SINGLE_QUOTED, blank);
// This plugin's folder: lib/ is one below it.
const PLUGIN_FOLDER = path.resolve(import.meta.dirname, '..');

// The paths a subagent's last message presents as delivered, those of them that exist nowhere, the handoff files its
// brief asks for that it has not written, and its brief's markers the hook cannot fill: { claims, missing, unwritten, rejected }.
// `since` is when the subagent's transcript began, or null (handoffSince).
export function checkDelivery(input, project, places = {}) {
  const cwd = typeof input.cwd === 'string' ? input.cwd : project.root;
  const { owed: unwritten, refused, rejected, unnamed } = briefHandoffs(input, project, places);
  // A handoff the session may not write (issueOwner) is no file the agent owes, nor one it delivered: a claim of it
  // neither sends the agent back nor reads as a delivered file on the stop row.
  // Nor is a path the brief's rejected marker names: the hook told the agent to write nothing there and to name the
  // path in its report, so a report that does is never sent back, filed, or logged as a delivered file for it.
  const markedPaths = new Set(rejected.filter(({ value }) => value).map(({ value }) => resolveClaim(cwd, value)));
  const claims = claimedPaths(input.last_assistant_message).filter((claim) => !markedPaths.has(resolveClaim(cwd, claim)));
  const since = handoffSince(input);
  if (!claims.length) return { claims, missing: [], unwritten, rejected, since };
  const missing = missingPaths(claims, cwd, { roots: () => deliveryRoots(project, cwd), touched: () => touchedFiles(input) });
  // A claim that exists nowhere and ends in the folder and file name, `dispatch/<name>`, of a handoff the session may not
  // write, or of a marked dispatch file not named for this agent, is neither missing nor a claim. That end decides, since
  // a report spells the rest of the path in many ways. An agent with no file tool or shell cannot write the second, and the hook cannot tell whose file it is, so
  // it never does. One that exists is a claim like any other. Accepted: an agent that claims such a file and did not
  // write it is let end.
  const end = (file) => resolveClaim(cwd, file).split(path.sep).slice(-2).join('/');
  const notOwed = new Set([...refused, ...unnamed].map(end));
  const kept = missing.filter((claim) => !notOwed.has(end(claim)));
  return { claims: claims.filter((claim) => !missing.includes(claim) || kept.includes(claim)), missing: kept, unwritten, rejected, since };
}

// When the subagent's run began: the report-only request's start or the transcript's first timestamp.
export function handoffSince(input) {
  const request = reportRequest(input);
  if (request) return request.started_at;
  const transcript = typeof input.agent_transcript_path === 'string' ? readText(input.agent_transcript_path) : null;
  const first = transcript?.split('\n').find((line) => line.trim() !== '');
  if (!first) return null;
  try {
    const at = Date.parse(JSON.parse(first)?.timestamp);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

// Whether the handoff file `file` counts as written by this run: with `since`, a regular file, not a link or a folder,
// whose status changed at or after it; without, any file there.
function handedIn(file, since) {
  if (since === null) return existsSync(file);
  try {
    const stat = lstatSync(file);
    return stat.isFile() && stat.ctimeMs >= since;
  } catch {
    return false;
  }
}

// The handoff files a subagent's brief asks it to write that it has not written (handedIn): each absolute
// `<state>/dispatch/<name>.json` a `Handoff file:` marker of the transcript's first prompt names, whose `<name>` ends with
// the agent's own name, such as `feat-12-S1-code-reviewer.json` or `S1-code-reviewer-result.json` for
// `aidrian:code-reviewer`. A path anywhere else in the brief, such as a handoff it tells the agent to read, is never owed.
// No brief, no marker, no agent name, or no state folder: none.
export function unwrittenHandoffs(input, project, places = {}) {
  return briefHandoffs(input, project, places).owed;
}

// The `Handoff file:` markers of a subagent's brief: `owed`, unwrittenHandoffs's files; `refused`, those the session may
// not be handed (issueOwner), which are never owed; `unnamed`, the dispatch files not named for this agent, never owed
// either; and `rejected`, each marker the hook cannot fill whose path this run did not write either, as
// { value, problem }: one that names no path, or a path that is not an absolute `.json` path in the state folder's
// `dispatch/`. A rejected marker is a brief's mistake, such as a `<state>` left unexpanded, and is reported, never
// skipped in silence. A dispatch file not named for this agent is no mistake to report: it may be another agent's
// handoff, for this one to read.
export function briefHandoffs(input, project, places = {}) {
  const role = typeof input.agent_type === 'string' ? input.agent_type.split(':').pop() : '';
  const agent = reportRequest(input) ? pluginAgentName(role) : role;
  if (!agent.trim()) return { owed: [], refused: [], rejected: [], unnamed: [] };
  const transcript = typeof input.agent_transcript_path === 'string' ? readText(input.agent_transcript_path) : null;
  const marked = transcript ? handoffMarkers(firstPrompt(transcript)) : reportRequest(input)?.markers;
  if (!marked?.length) return { owed: [], refused: [], rejected: [], unnamed: [] };
  let folder;
  try {
    folder = path.join(stateDir(project), 'dispatch');
  } catch {
    return { owed: [], refused: [], rejected: [], unnamed: [] };
  }
  const wholePath = new RegExp(`^${escapeRegExp(folder)}/[^/]+\\.json$`, 'u');
  // The agent's name as the file name's last word, or the one before a last word such as `result`: a branch that holds
  // the name, as in `fix-code-reviewer-S1-backend-developer.json`, does not make the file this agent's.
  const word = new RegExp(`(?:^|[-_.])${escapeRegExp(agent)}(?:[-_.]\\w+)?\\.json$`, 'u');
  const problemOf = (file) => {
    if (!file) return 'names no path';
    return wholePath.test(file) ? null : `is not an absolute \`.json\` path in \`${folder}/\``;
  };
  const owner = issueOwner(input, project, folder, places);
  const files = [...new Set(marked.filter((file) => wholePath.test(file)))];
  const agents = files.filter((file) => word.test(path.basename(file)));
  const cwd = typeof input.cwd === 'string' ? input.cwd : project.root;
  const since = handoffSince(input);
  const refused = agents.filter((file) => !owner(path.basename(file)));
  // A rejected path the agent wrote in this run, a regular file changed since it began (handedIn), is no mistake to
  // report; an earlier run's file, a link, or a folder there still is. With no start time to hold it to, any file there
  // could be an earlier run's, so the mistake is reported.
  const rejected = [...new Set(marked)]
    .map((value) => ({ value, problem: problemOf(value) }))
    .filter(({ value, problem }) => problem && !(value && since !== null && handedIn(path.resolve(cwd, value), since)));
  const unnamed = files.filter((file) => !agents.includes(file));
  return { owed: agents.filter((file) => !refused.includes(file) && !handedIn(file, since)), refused, rejected, unnamed };
}

// Which handoff file names the session `input.session_id` may be handed, as the write guard rules them: any, for a
// session that works no project run's issue (unattended-mark.mjs issueHeld); else only those of its own issue's branch
// that no other issue of the run spells alike (project-run-guard.mjs ownsHandoff), and none when its issue cannot be read
// or the dispatch folder `folder` is a link, which the guard grants no write through either.
// So one issue's report never replaces another's handoff through the stop hook either.
function issueOwner(input, project, folder, { env = process.env, home } = {}) {
  let mark;
  try {
    mark = readUnattendedMark(input.session_id, { env, ...(home ? { home } : {}) });
  } catch {
    mark = { root: null };
  }
  if (!issueHeld(mark)) return () => true;
  if (linkedFolder(folder)) return () => false;
  let issue = null;
  try {
    issue = ownIssue(project, loadConfig(project).config, mark, home ? { home } : {});
  } catch {}
  return (name) => ownsHandoff(issue, name);
}

// Whether the folder `folder` is not itself where its spelling leads, as when it is a link: its parent's own path, links
// resolved, and its name, differ from it with links resolved. A folder that cannot be read yet is none.
function linkedFolder(folder) {
  try {
    return realpathSync(folder) !== path.join(realpathSync(path.dirname(folder)), path.basename(folder));
  } catch {
    return false;
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// `delivery` once the agent's final report is written to each handoff file it owes (`unwritten`), with `written`, the
// files the hook wrote, and those files out of `unwritten` and `missing`. A stop with a background task of the agent's
// own still `running`, and a later stop sure to come (the stop hook decides), is no end of its work, so nothing is written then, and no handoff is due yet: the owed files move
// from `unwritten` to `pending`, and out of `claims` and `missing` when the report names them, so they neither send the
// agent back nor count as undelivered, and the stop row says `pending`. The delivery check once
// filed a lesson on every such stop, though the next stop, with the task done, wrote the file. Nothing is written with
// no report either (finalReport).
// With `write: false`, nothing is written: the result is the delivery as it would be once every owed file is, with
// `written` empty, so the stop hook decides on a send-back before it writes. A report the agent is sent back to correct
// is not its last, and a file written from it would stand, since a later stop skips a handoff file that exists.
// Whether anything may be written for this stop at all: the agent's own transcript, which is what a host that keeps one
// supplies, or a host's delivery request for this run. Nothing else grants it, and neither grants anything but the
// delivery write.
export const writeAuthorized = (input) =>
  (typeof input.agent_transcript_path === 'string' && input.agent_transcript_path !== '') || deliveryRequest(input) !== null;

export function deliverHandoffs(input, delivery, { running = false, write = true } = {}) {
  const owed = delivery.unwritten ?? [];
  // A pending file is out of `claims` and `missing` too: a report that names it on a delivery line, such as a `Handoff:`
  // line, would otherwise send the agent back for it and count it undelivered, or show on the stop row as a file delivered.
  if (owed.length && running) {
    const named = { claims: uncovered(input, delivery.claims, owed), missing: uncovered(input, delivery.missing, owed) };
    return { ...delivery, ...named, unwritten: [], pending: owed, written: [] };
  }
  // A request with no write authority stays owed, in the preview that decides whether to send a correction too.
  const report = owed.length && writeAuthorized(input) ? finalReport(input) : null;
  if (report === null) return { ...delivery, written: [] };
  const written = write ? writeHandoffs(owed, report, { since: delivery.since ?? null }) : [];
  const covered = write ? written : owed;
  return { ...delivery, missing: uncovered(input, delivery.missing, covered), unwritten: owed.filter((file) => !covered.includes(file)), written };
}

// The `claims` that name none of `files`: a claim names a file when it resolves to it from the hook's folder,
// or is its tail.
function uncovered(input, missing, files) {
  const cwd = typeof input.cwd === 'string' ? input.cwd : null;
  const names = (claim) => files.some((file) => (cwd && file === resolveClaim(cwd, claim)) || file.endsWith(`${path.sep}${path.normalize(claim)}`));
  return missing.filter((claim) => !names(claim));
}

// The subagent's final report: the message of its last handback call (transcript.mjs lastHandback), else its last
// message; null when neither holds text. `transcript`, the agent's transcript a caller read already, spares a second read.
export function finalReport(input, { transcript = typeof input.agent_transcript_path === 'string' ? readText(input.agent_transcript_path) : null } = {}) {
  const handback = transcript ? lastHandback(transcript) : null;
  const report = handback ?? input.last_assistant_message;
  return typeof report === 'string' && report.trim() !== '' ? report : null;
}

// Writes `report` to each of `files` this run has not written, and returns those written. A file that appeared since
// the check, as one its dispatcher wrote, is kept as it is; one that cannot be written is left owed. With `since`, when
// the subagent's run began, a stale file, one changed before it, a link, or anything but a regular file, is replaced: the
// report goes to a new temporary file beside it, made only when none is there, then renamed over it, so no link is
// followed. A folder cannot be replaced, and stays owed.
export function writeHandoffs(files, report, { since = null } = {}) {
  const body = `${JSON.stringify(handoffRecord(report), null, 2)}\n`;
  return files.filter((file) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      if (since === null) {
        writeFileSync(file, body, { flag: 'wx' });
        return true;
      }
      if (handedIn(file, since)) return false;
      const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 });
      try {
        renameSync(temporary, file);
      } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
      }
      return true;
    } catch {
      return false;
    }
  });
}

// What a handoff file holds for `report`: the JSON object it is, alone or as its one fenced block, else the report as
// text, `{ "written_by": "stop-hook", "report": "<text>" }`, so a reader can tell the hook wrote it.
const FENCED = /^```(?:json)?\s*\n([\s\S]*?)\n```$/u;
export function handoffRecord(report) {
  const text = report.trim();
  const json = FENCED.exec(text)?.[1] ?? text;
  try {
    const value = JSON.parse(json);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Not JSON: written as text.
  }
  return { written_by: 'stop-hook', report: text };
}

// The .md and .json paths a message presents as delivered, once each, at most CLAIMED_PATHS. A path on any other line
// is a mention, such as "docs/old.md does not exist", and is never checked; nor is one the line quotes (quotedOut), as
// in `cat > sub/new.md <<EOF` or 'folder/config.json', nor a path shortened with `...` or `…`, nor one that is no file
// an agent writes: a name right under the root, `/openapi.json`, is a service's route, one with a .md or .json folder,
// `base.json/local.json`, is a list of file names joined by slashes, and `made/../sub/new.md` is a traversal example.
// The delivery word is read on the whole line, quotes included. A line read sentence by sentence lost real claims,
// "HAL9K wrote the handoff. It is at <path>.", so a delivery word elsewhere on the line still counts.
export function claimedPaths(message) {
  if (typeof message !== 'string') return [];
  const lines = message.split('\n').filter((line) => DELIVERY_LINE.test(line));
  const claims = lines.flatMap((line) => {
    const text = quotedOut(line);
    return [...text.matchAll(CLAIM)]
      .filter((match) => !TRAVERSAL.test(match[1]) || EXPLICIT.test(text.slice(0, match.index)))
      .map((match) => match[1].replace(/[.]+$/u, ''));
  });
  return [...new Set(claims.filter((claim) => !ELIDED.test(claim) && !NO_FILE.test(claim)))].slice(0, CLAIMED_PATHS);
}

// The claimed paths that exist nowhere: not absolute or from `cwd`, not from its checkout or the main checkout, and not
// from any of the other `roots` or the end of a `touched` file, each read only once a claim needs it.
export function missingPaths(claims, cwd, { roots = () => [], touched = () => [] } = {}) {
  let checkouts;
  let others;
  let files;
  return claims.filter((claim) => {
    if (existsSync(resolveClaim(cwd, claim))) return false;
    if (path.isAbsolute(claim) || claim.startsWith('~/')) return true;
    checkouts ??= checkoutRoots(cwd);
    if (checkouts && [checkouts.current, checkouts.main].some((root) => existsSync(path.join(root, claim)))) return false;
    others ??= roots();
    if (others.some((root) => existsSync(path.join(root, claim)))) return false;
    files ??= touched();
    const tail = `${path.sep}${path.normalize(claim)}`;
    return !files.some((file) => file.endsWith(tail) && existsSync(file));
  });
}

// A claimed path as a file: `~/` from the home folder, any other relative path from `base`.
export const resolveClaim = (base, claim) => (claim.startsWith('~/') ? path.join(homedir(), claim.slice(2)) : path.resolve(base, claim));

// The other roots a relative claim may be read from: the project, its state folder, every worktree of its repository,
// this plugin, its skills folder, and each skill's folder.
export function deliveryRoots(project, cwd) {
  const roots = [project.root];
  try {
    roots.push(stateDir(project));
  } catch {
    // No state folder to read: the other roots still count.
  }
  roots.push(...(repositoryCheckouts(cwd) ?? []), PLUGIN_FOLDER, ...skillFolders());
  return [...new Set(roots)];
}

function skillFolders() {
  const skills = path.join(PLUGIN_FOLDER, 'skills');
  try {
    return [skills, ...readdirSync(skills, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(skills, entry.name))];
  } catch {
    return [];
  }
}

// The absolute files the subagent's own Read, Write, and Edit calls named.
function touchedFiles(input) {
  const transcript = typeof input.agent_transcript_path === 'string' ? readText(input.agent_transcript_path) : null;
  return transcript ? filesTouched(transcript).filter((file) => path.isAbsolute(file)) : [];
}
