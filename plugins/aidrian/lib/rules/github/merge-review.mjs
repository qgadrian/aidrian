// Bash rule, and the decision of the GitHub MCP merge hook: no merge while a review the Human asked for has no answer,
// while a gate review is out, or while the review of the pull request's head has not finished. docs/hooks.md#merge-guard.
// A merge is:
//   - `gh pr merge` (but `--disable-auto`, and `--help` or `-h`, which merge nothing), `--auto` included;
//   - `gh api repos/<owner>/<name>/pulls/<n>/merge` sent as a PUT or a POST, a query or fragment after it included, and,
//     for a session no Human attends, a `gh api` call a word the shell fills in may make one (readMerge `unsure`), but
//     for an endpoint whose only expansions are whole digit segments, read by its literal parts (digitSegments);
//   - the MCP tool `mcp__github__merge_pull_request`, or a host connector's call that stands for it (scripts/hook-mcp-github.mjs).
// A GraphQL call through `gh api` that may merge (MERGE_MUTATIONS) names its pull request by a node id no record is keyed
// by, and a curl call that names a merge URL, GraphQL, or a mutation is no call the rule reads (readCurl), so inside a
// project each is refused outright, for every session, with the `gh pr merge` to run instead.
// Each is read wherever it runs (shell-lex walkCommands): in a substitution, `sh -c`, `eval`, or a heredoc fed to a shell.
// A shell fed text the rule cannot read as commands, such as a pipe into `bash`, is refused when that text names a merge.
// It reads only this machine's review record (lib/review/state.mjs), scoped to the merge's repository when the call names
// one: an entry or outcome for another repository with the same number is not this merge's. A call that names none, as
// `gh pr merge 5` in a fork checkout whose gh default may be the upstream, reads every entry. Then, in this order:
//   1. a `pending` entry not answered denies, whatever the head or the outcome: a request sent is owed until the bot answers;
//   2. no record the review step wrote (no outcome, no round) allows: the guard holds a review that is open or asked
//      for, not that one happens, so a review run outside `aidrian pr review` is not guarded;
//   3. otherwise the head needs a finished outcome (`received`, `none_needed`) on that very head.
// Its network call is `gh pr view --json number,headRefOid,baseRefName,url`, made only when the call names no head or no
// pull request and a record may apply, and bounded at 3 s, or at the command's deadline below if sooner (none past it). A merge whose head it then cannot read is refused, as the review gate
// refuses a request whose pull request it cannot read: `--match-head-commit <sha>` names it.
// A record from another machine is not read here: that is the known limit, as for review-extend.
// Before it reads the record, a merge of this repository (one that names none, or one of this checkout's remotes) holds
// the working copy to the config the base branch commits, and refuses a state folder inside a checkout of this repository
// and a checkout at the folder the records go in (review/in-force.mjs baseProblem), from local git alone. A merge naming its number compares with origin's default branch
// first (origin/HEAD, else the plugin's default branch name on origin), before any read; once a view is made, with the base
// it names. With no such ref here it makes only the refusals about the checkouts, which need no base. Its recourse says
// which compare failed (recourse). With a read that fails, or no time left, the guard goes on as it would, since
// a hook lets the action run when it cannot read. Every git read of this
// hold is stopped after 1 s, or at the 4 s deadline below if sooner. This hold applies with no record too, and neither of
// the waivers below reaches it.
// The Human waives the record's denial with an AskUserQuestion answer, given at or after the head's outcome and every
// entry still owed, to a question naming `#<PR>` and the head's first 7 characters, whose chosen option starts with
// "Merge anyway". Without a transcript the host writes in that shape (Codex), the Human merges in their own shell, and
// every attended denial hands over that one command (handOver), so a decision the Human typed in chat is never asked
// twice; a chat message is never taken as the answer. A session no Human attends is asked no question (unattendedCap).
// A review stopped at its round limit (`extension_check` or `round_limit` on the merge's head, nothing owed) runs no
// more, so its denial offers no wait: it asks to ship with what the review left open filed as an issue, or to grant
// more rounds, neither preferred, and an answer starting "Merge with the findings filed" waives it too, there only.
// For that answer, the guard does not check that the issue was filed. `extension_ask` keeps the first question: it waits
// for the Human. When every open finding of the head is low (lib/review/delegation.mjs lowOnly), the denial also names a
// third route: the Human answers in their own words that the session decides, and the session records that answer with
// the follow-up issue (`aidrian pr delegate`, which the review-delegate rule holds to the Human's answer to this very
// question, roundLimitQuestion, and which checks the issue). That record waives the denial for a merge that names the
// head, while every open finding of the head stays low and the entry is at or after the outcome; an entry another
// session recorded is not taken when the hook gives this session's id and the entry holds its own. The guard reads it
// from the record it already loaded, with no call.
// An unattended run's judge verdict (`aidrian pr extend --verdict land` or `aidrian pr waive`, lib/review/waiver.mjs) waives it in that answer's place, only
// for `round_limit` on the merge's own head, nothing owed, and only under both switches:
// `github.unattendedWaiver.allow` on the default and base branches, read from GitHub, and the main checkout's local switch.
// It never stands in for the review bot: it waives only this machine's reviewers' findings, each of medium severity or
// lower and none a security finding, and only once the bot passed exactly that head on the forge.
// A verdict counts only for a merge that names its head. Those reads are made only when the switch is on and the denial
// is waivable: the view when the guard's own lacks the base, git's project folder, then the review trail (and, for a
// pointer to another folder, up to five REST reads), which merge trust then reads no second time.
// All share one clock from the hook's start (`startedAt`, for the whole command), the guard's own head lookup included:
// none begins at 4 s, the waiver's first only within 1.5 s (checked once, before it; its later reads and the head lookup
// have only the 4 s), and each is stopped with SIGKILL at 1 s (3 s for a view) or at 4 s if sooner.
// A read that fails or would begin too late keeps the denial.
// Under full autonomy, a follow-up issue recorded with `aidrian pr file-findings` (lib/review/round-cap-filed.mjs
// guardFiled) waives it for `round_limit` on the merge's own head too, before any judge's verdict is read: for a merge
// that names that head, every open finding medium or lower at its peak and none a security finding, the review bot's
// pass of exactly the head, no acceptance held against the body at the head, and the issue and the stand-in's comment
// read again on the forge, in the same deadline and start check as the waiver, which takes its view and trail. A
// project run's session writes a `substituted` row to the run's ledger once every other check passed (takeWaived).
// The residuals and the security findings filed and judged for the head (lib/review/residual-filed.mjs) no longer
// hold the cap's stand-in back. On a `received` head, which an attended session merges on the gate's word, a session no Human attends is
// held to the findings the record holds for the Human too (guardResidual): while it holds one, it merges only while the
// entry of each kind filed and judged for the head stands, read again, with every other acceptance; with no entry, or a stale one,
// it waits for the Human.
// A session no Human attends (its unattended mark, lib/unattended-mark.mjs, read by the host's session id) may not take
// the record's word alone, which a project run's confined session can write: a merge the checks above let through, with
// a record or none, the Human's answer, or a waiver, must also be `gh pr merge`, never `gh api` or the merge tool, name
// its number and full head, in the repository and on the host the session is pinned to, both named in its own words
// (every host the merge names, ghHosts, and `hostGiven`), on a base that requires no merge queue, and pass
// lib/review/merge-trust.mjs trustProblem on the forge (unattendedProblem); a pull request
// of a project run's issue may close or link no other issue, by its title, body, commits, the merge's own subject and
// body, and the issues the forge links to it, by hand in its sidebar included (mergeClosesProblem). A project run's
// driver may merge in another repository than its run's only as a merge from another project (review/from-projects.mjs):
// that repository's team lists the run's repository on the forge, and every check above runs against that repository,
// its records read from its own state folder. Attended sessions are unchanged.

import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';

import { confinedRun } from '../../attempt-clone.mjs';
import { loadConfig, resolveAutoMerge } from '../../config.mjs';
import { forgeFor, isTrustedCommenter, repoIdentity } from '../../forges/index.mjs';
import { isWithin, resolvedPath } from '../../fs.mjs';
import { knownPrefix } from '../../git.mjs';
// A cycle (pr-auto-merge.mjs imports this file), benign while neither uses the other's exports as it loads.
import { branchPolicies, changesRequested, headPolicyProblem, includesGuardedPaths, includesPolicyFiles, localFileOf, mergeSwitch, pathsProblem, pointerProblem, policiesOrPointer, refusingBranches, reviewProblem, settingsProblem, startDocs, switchElsewhere, teamDefaultTail, trailDocs, trailPaths, trailPointerProblem, trailPolicies, unreviewedLists, wholeTrail } from '../../pr-auto-merge.mjs';
import { computeVerdict } from '../../pr-checks.mjs';
import { feedbackHold } from '../../pr-product-feedback.mjs';
import { findProject } from '../../project.mjs';
import { closingTextsProblem, forgeClosingProblem, markedProject, mergeClosingContext, runIn } from '../../closing-words.mjs';
import { pinnedRepository, readRun } from '../../project-run.mjs';
import { mergeHint, pullUrl, repoSelector, STRATEGY_FLAG } from '../../remotes.mjs';
import { remoteRepos, repoName } from '../../review-gate.mjs';
import { baseProblem, boundedReads, recourse } from '../../review/in-force.mjs';
import { delegationFor, lowOnly } from '../../review/delegation.mjs';
import { guardFiled } from '../../review/round-cap-filed.mjs';
import { guardResidual } from '../../review/residual-filed.mjs';
import { driverSource, fromProject, fromProjectsProblem, githubSpelling, isPluginTarget, noForeignRecord, policyLinkProblem } from '../../review/from-projects.mjs';
import { mergeQueueProblem, readHumanSignoffs, sameBot, trustProblem } from '../../review/merge-trust.mjs';
import { bodyAccepts } from '../../review/settled.mjs';
import { CAPPED, clip, emptyState, FINISHED, foreignRecordWhy, openCount, owed, owedElsewhere, pendingOf, readLocalState, recordProblem, recordRepos, recordsOrigin, sameCommit, withOwnRecords, withRecordMemo } from '../../review/state.mjs';
// A cycle (waiver.mjs → pr-auto-merge.mjs → this file), benign while neither uses the other's exports as it loads.
import { budgetedForge, guardWaiver, READ_TIMEOUT_MS, runOf, trailKey, WAIVER_DEADLINE_MS } from '../../review/waiver.mjs';
import { shellPlain, sourceOf, walkCommands } from '../../shell-lex.mjs';
import { driverHold } from '../../run-driver.mjs';
import { readUnattendedMark } from '../../unattended-mark.mjs';
import { transcriptAnswers, waitingRoute } from '../review-extend.mjs';
import { severalRemotes } from '../review-signoff.mjs';
import { commandPath, invocationRepo, readWords, switchValue } from './review-request.mjs';

// How long the head lookup may take, inside the hook's 5 s, as pr-body's open pull request lookup.
const VIEW_TIMEOUT_MS = 3000;
const SHA = /^[0-9a-f]{7,40}$/iu;
// The options of `gh pr merge` and `gh api` that take a value, from each command's `--help`.
const MERGE_VALUES = ['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-R', '--repo'];
const API_VALUES = ['-f', '--raw-field', '-F', '--field', '-X', '--method', '-H', '--header', '-q', '--jq', '-t', '--template', '--input',
  '-p', '--preview', '--hostname', '--cache'];

// The forge the head lookup reads through: every call bounded at VIEW_TIMEOUT_MS, or at a shorter `timeoutMs` the caller
// gives. `options` are the adapter's, such as its `run` in a test, or `killSignal`.
export const viewForge = (cwd, options = {}) => forgeFor(cwd, { ...options, timeoutMs: Math.min(VIEW_TIMEOUT_MS, options.timeoutMs ?? VIEW_TIMEOUT_MS) });

// `{ number, headRefOid, baseRefName?, url? }` of the pull request gh finds for `target` (a number, URL, or branch; null for the current
// branch) in `repo` (null for this one), or null when gh cannot answer in time. The test seam of the guard's own view;
// the unattended waiver's reads go through its own bounded forge (lib/review/waiver.mjs). `timeoutMs` is the time the
// guard has left, so the lookup is stopped with SIGKILL at the command's deadline; a `forge` given, a test's, is used as is.
export function viewPrAt(cwd, forge = null) {
  return (target, repo, { timeoutMs = VIEW_TIMEOUT_MS } = {}) => {
    try {
      // The base and URL are for the unattended waiver's team read (lib/review/waiver.mjs), in the same call.
      const view = (forge ?? viewForge(cwd, { timeoutMs, killSignal: 'SIGKILL' })).change(target, 'number,headRefOid,baseRefName,url', { repo });
      return Number.isInteger(view?.number) && typeof view.headRefOid === 'string' ? view : null;
    } catch {
      return null;
    }
  };
}

// The merge one gh invocation makes, as { pr, head, target, repo }, or null when it makes none. A part the rule cannot
// read is null: a dynamic head or number is read through gh; a dynamic repository counts as this one.
// `cwd` is the folder a query file a `gh api graphql` call names is read from.
export function readMerge({ program, args, environment = [] }, env = {}, { cwd = process.cwd() } = {}) {
  if (program === 'curl') return readCurl(args);
  if (program !== 'gh') return null;
  const merge = readGh(args, environment, env, cwd);
  return merge && !merge.graphql ? { ...merge, ...ghHosts(args, environment, env, commandPath(args)[0] === 'api') } : merge;
}

function readGh(args, environment, env, cwd) {
  const command = commandPath(args);
  const literal = (token) => (token && !token.dynamic ? token.text : null);
  if (command[0] === 'api') {
    const { words, flags } = readWords(args, new Set(API_VALUES));
    // A `query` field that names a merge mutation is one, whatever endpoint it is sent to; and an endpoint that is
    // GraphQL's, however spelled, or one the shell builds, meets the query rules. Another field, such as a variable, or
    // `--jq`, names no mutation GitHub runs.
    if (queryNamesMutation(flags)) return { graphql: true, pr: null, head: null, target: null, repo: null, unreadable: false };
    if (words[1]?.dynamic || endpointOf(words[1]?.text) === 'graphql') {
      const graphql = graphqlMerge(args, flags, cwd);
      // A word that splits may add a query field, or `--input`, which graphqlMerge cannot see.
      if (graphql || !words[1]?.dynamic) return graphql ?? (reshapes(args, words, flags) ? { ...UNSURE } : null);
    }
    // The path gh requests, a variable included: `repos/<repo part>/pulls/<number>/merge`, with no query or fragment,
    // which GitHub routes without, and no scheme, host, or enterprise `api/v3/` of an absolute URL. An endpoint whose
    // only expansions are whole digit segments (digitSegments) is read with each as `$0`, a variable number.
    const digits = digitSegments(words[1]);
    const route = restPath(digits ?? words[1]?.text ?? '');
    const match = /(?:^|\/)repos\/(.+)\/pulls\/([^/]+)\/merge\/?$/iu.exec(route);
    const fields = flags.filter((flag) => ['-f', '--raw-field', '-F', '--field'].includes(flag.name));
    // A method the rule cannot read (`-X "$M"`) may be PUT: it counts as a merge.
    const given = flags.filter((flag) => flag.name === '-X' || flag.name === '--method').at(-1)?.value;
    const method = given?.dynamic ? 'PUT' : literal(given)?.toUpperCase() ?? (fields.length || flags.some((flag) => flag.name === '--input') ? 'POST' : 'GET');
    if (!match || !['PUT', 'POST'].includes(method)) return mayMergeRest(args, words, flags, route, method, given, digits !== null) ? { ...UNSURE } : null;
    // A number or repository part the rule cannot read (`$PR`, `${PR}`) is a merge it cannot check: refused. So is one
    // whose endpoint holds a placeholder gh fills (PLACEHOLDER), a leading `repos/{owner}/{repo}` included: gh fills it
    // from GH_REPO or the checkout's remote verbatim, unchecked as a GitHub name, and a GH_REPO the shell exported
    // earlier is not one the guard can read, so the merge may be another repository's, or a `..`, `?`, `#`, or escape
    // in the value may make it another path. Here, unlike mayMergeRest, one in the query refuses too: on the merge route
    // itself the query is request input GitHub may read, such as the merge's parameters, so a value gh fills there
    // unchecked is not provably harmless. One only in the fragment, after the first `#` written, stays: a request never
    // sends its fragment.
    const variable = /[$`]/u;
    if (variable.test(match[2]) || variable.test(match[1]) || !/^\d+$/u.test(match[2]) || !/^[^/]+\/[^/]+$/u.test(match[1]) || PLACEHOLDER.test(words[1].text.split('#')[0])) return { pr: null, head: null, target: null, repo: null, unreadable: true, api: true };
    const sha = fields.map((flag) => literal(flag.value)).find((text) => text?.startsWith('sha='))?.slice('sha='.length) ?? null;
    // `api`: a session no Human attends merges only through `gh pr merge` (unattendedProblem), so none takes this form.
    return { pr: Number(match[2]), head: sha && SHA.test(sha) ? sha : null, target: null, repo: match[1], text: apiMergeText(fields, flags), api: true };
  }
  if (command[0] !== 'pr' || command[1] !== 'merge') return null;
  const { words, flags } = readWords(args, new Set(MERGE_VALUES));
  // `--help` prints the command's options and merges nothing, so a read of them is never held; nor is `--disable-auto`.
  // Each exempts only as gh reads it, and only when every word is written out (switchValue): `-h` anywhere, and a last
  // `--help` or `--disable-auto` that is on, so `gh pr merge 7 --help=false`, which merges, is judged as `gh pr merge 7`.
  const value = (name) => switchValue(args, flags, name);
  if (['-h', '--help', '--disable-auto'].some((name) => value(name) === true)) return null;
  const last = (...names) => flags.filter((flag) => names.includes(flag.name)).at(-1)?.value ?? null;
  const target = words[2] ? literal(words[2]) : null;
  const head = literal(last('--match-head-commit'));
  // A URL names its pull request only in the one form gh and the guard read alike (pullUrl): its number, repository,
  // and host all come from that one read. A number names one, and any other word is a branch gh looks up.
  const url = target !== null && /:\/\//u.test(target) ? pullUrl(target) : undefined;
  const urlRepo = url ? `${url.owner}/${url.name}`.toLowerCase() : null;
  const number = target !== null && /^#?\d+$/u.test(target) ? Number(target.replace('#', '')) : null;
  const flagRepo = last('-R', '--repo');
  const ghRepo = invocationValue('GH_REPO', environment, env);
  // A selector gh may read otherwise than the guard does, such as one with a percent escape, which gh's API path decodes:
  // GH_REPO only where it selects the repository, with no pull request URL and no -R, since gh takes those first.
  const loose = [flagRepo, flagRepo || url !== undefined ? null : ghRepo].some((word) => word && !word.dynamic && repoSelector(word.text) === null);
  return {
    pr: url === undefined ? (number === 0 ? null : number) : url?.number ?? null,
    head: head && SHA.test(head) ? head : null,
    target,
    repo: flagRepo ? literal(flagRepo) : urlRepo ?? invocationRepo(environment, env),
    // A target the rule cannot read, such as `"$PR"`, is no pull request it can check; nor is a URL in any other form
    // than pullUrl's, a selector in any other than repoSelector's, or a pull request URL whose repository or host an
    // `-R` beside it contradicts, since the guard would read one and gh may merge the other.
    unreadable: (Boolean(words[2]) && target === null) || url === null || loose || selectorsDisagree(url, flagRepo),
    text: mergeText(last('-t', '--subject'), last('-b', '--body'), last('-F', '--body-file')),
    // `--auto` leaves the merge to GitHub once the checks pass, at whatever head the branch has then. gh reads its last
    // value: `--auto=false` merges at once. With a word the shell fills in (switchValue), which may be an `--auto`, it
    // counts as on, which a session no Human attends is refused.
    ...(value('--auto') !== false ? { auto: true } : {}),
  };
}

// The path of a `gh api` endpoint as gh requests it: without a query or fragment, and for an absolute URL without its
// scheme, host, and an enterprise `api/v3/`. Its case is kept: the repository part names a record folder.
function restPath(text) {
  let rest = text.trim();
  const url = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(.*)$/isu.exec(rest);
  if (url) rest = url[1];
  rest = rest.replace(/[?#].*$/su, '').replace(/^\/+/u, '');
  return url ? rest.replace(/^api\/(?:v3\/)?/iu, '') : rest;
}

// Whether a `gh api` call that reads as no REST merge of a pull request may be one all the same, for a session no Human
// attends, which merges only through `gh pr merge` (readMerge `unsure`; checkCommand passes it over for a session a Human
// attends). It may when it may write, and its path may reach a merge. It may write when its method, as read, is not GET or
// HEAD, or one the shell fills in, or a word the shell fills in may reshape the call (reshapes). Its path may reach a
// merge when such a word may, when the endpoint is missing or built by the shell, or when it names a `merge` or `merges`
// segment (a pull request's merge, or a branch merged into another), a dot segment, an escape, or a placeholder gh fills
// in after the guard reads it (PLACEHOLDER), in the endpoint's path (pathPart): one only in its query or fragment, after
// the first `?` or `#` written in it, cannot move the path, whatever gh fills. An endpoint the shell builds only of whole digit segments (`digits`,
// digitSegments) reaches no further than its literal parts: a `graphql` segment among them may too, since an empty digit
// segment may leave `//graphql`, which gh sends to GraphQL.
function mayMergeRest(args, words, flags, route, method, given, digits = false) {
  const reshaped = reshapes(args, words, flags);
  const writes = reshaped || Boolean(given?.dynamic) || !['GET', 'HEAD'].includes(method);
  const endpoint = words[1];
  const reaches = reshaped || !endpoint || (endpoint.dynamic && !digits) || /(?:^|\/)merges?(?:\/|$)|(?:^|\/)\.\.?(?:\/|$)|[%\\]/iu.test(route) ||
    (digits && /(?:^|\/)graphql(?:\/|$)/iu.test(route)) || PLACEHOLDER.test(pathPart(endpoint.text));
  return writes && reaches;
}

// The path part of a `gh api` endpoint's text as gh receives it: the text before the first `?` or `#` in it. The caller
// gives a word whose every `?` and `#` is written, not filled in by the shell: one the shell builds is read only in the
// digit form (digitSegments), whose expansions hold digits alone. gh fills a placeholder after it, but URL parsing splits
// the path at that first `?` or `#`, so whatever gh fills there stays in the query or fragment.
const pathPart = (text) => text.split(/[?#]/u)[0];

// What gh's api command fills in an endpoint after the guard reads it (fillPlaceholders in pkg/cmd/api/api.go):
// `{owner}`, `{repo}`, and `{branch}`, or `:owner`, `:repo`, and `:branch` before a character that is no letter, digit,
// or `_`, from GH_REPO or the checkout's remote and branch, verbatim. gh's pattern, `:(owner|repo|branch)\b|\{[a-z]+\}`,
// meets any other lower-case `{name}` too, and sends it as written, so that is no placeholder. A branch may hold slashes
// and any segment, so `repos/OWNER/REPO/pulls/37/{branch}` is the merge for a branch named `merge`. gh checks no owner
// or repository it fills as a GitHub name, so a `..`, `?`, `#`, or escape in one changes the path, as GH_REPO `o/r?`
// sends `repos/{owner}/{repo}/pulls/5/merge` to `repos/o/r`, and a GH_REPO the shell exported earlier is not one the
// guard can read. The guard reads no endpoint whose path holds one (pathPart), and no merge path that holds one anywhere.
const PLACEHOLDER = /:(?:owner|repo|branch)\b|\{(?:owner|repo|branch)\}/u;

// `${NAME//[^0-9]/}` or `${NAME//[!0-9]/}` as a whole path segment: a `/` before it, and a `/` or the word's end after.
const DIGIT_SEGMENT = /(?<=\/)\$\{[A-Za-z_][A-Za-z0-9_]*\/\/\[[!^]0-9\]\/\}(?=\/|$)/gu;

// The text of a `gh api` endpoint word whose every expansion is a whole digit segment, each written `$0`, or null for any
// other word. The word is one double-quoted string, as written (sourceOf), so it neither splits nor globs, and so bash
// and zsh fill each such segment with digits alone, or nothing (zsh joins an array first, then takes out every other
// character): no `/`, dot, `?`, `#`, escape, or letter, so the path's segments, and whether one is `merge` or `graphql`,
// are its literal parts'. A variable that may hold anything, such as `$CID` holding `../../merge?x=`, may make
// `…/comments/$CID/replies` the merge itself, with `/replies` its query, so any other expansion leaves the endpoint
// unread. The filter must be intact: a quote or backslash anywhere in the word, as in `${CID//["^"0-9]/}` or
// `${CID//[\^0-9]/}`, which the lexer reads without its quotes but bash and zsh read with a literal `^`, so the filter
// strips other characters, keeps the word from this form. So does any placeholder gh fills in after the guard reads the
// path (PLACEHOLDER), as in the path of every endpoint of a call that may write: the owner and repository are written out.
// One only after the first `?` or `#` (pathPart) stays: the split reads the word as written, its digit segments `$0`,
// and none of them can make a `?` or `#`.
function digitSegments(token) {
  if (!token?.dynamic || token.splits || token.expands || token.substituted) return null;
  if (sourceOf(token) !== `"${token.text}"` || /["'\\]/u.test(token.text)) return null;
  const rest = token.text.replace(DIGIT_SEGMENT, '');
  if (rest === token.text || /[$`]/u.test(rest)) return null;
  const written = token.text.replace(DIGIT_SEGMENT, () => '$0');
  return PLACEHOLDER.test(pathPart(written)) ? null : written;
}

// Whether a word the shell fills in may change how gh reads a `gh api` call's words: one that splits or globs into
// several, a value included; one the shell builds in an option's name; or one among two or more positional words,
// which gh may read as an option (switchValue reads the same of `gh pr merge`).
function reshapes(args, words, flags) {
  const positional = words.slice(1);
  return args.some((token) => token.splits || token.expands) || flags.some((flag) => /[$`]/u.test(flag.name)) ||
    (positional.length > 1 && positional.some((token) => token.dynamic));
}

// readGh's answer for a `gh api` call that may merge, for a session no Human attends alone (checkCommand).
const UNSURE = Object.freeze({ pr: null, head: null, target: null, repo: null, unreadable: true, api: true, unsure: true });

// Whether a pull request URL read by pullUrl, `url`, and an `-R` value `flagRepo` beside it name different repositories,
// or different hosts when the `-R` names one, or the `-R` is one the shell builds or repoSelector cannot read.
function selectorsDisagree(url, flagRepo) {
  if (!url || !flagRepo) return false;
  const selector = flagRepo.dynamic ? null : repoSelector(flagRepo.text);
  if (!selector) return true;
  return `${selector.owner}/${selector.name}`.toLowerCase() !== `${url.owner}/${url.name}`.toLowerCase() || (selector.host !== null && selector.host !== url.host);
}

// The value of the variable `name` for one gh invocation, after its assignments and env changes, as a word, or null
// when it is unset or empty.
function invocationValue(name, environment, env) {
  let value = typeof env[name] === 'string' && env[name] !== '' ? { text: env[name], dynamic: false } : null;
  for (const change of environment) {
    if (change.clear) value = change.keep?.includes(name) ? value : null;
    else if (change.name === name) value = change.value ?? null;
  }
  return value === null || value.text === '' ? null : value;
}

// The host a word names, lower-cased: from a URL, git's `host:path`, or gh's `HOST/OWNER/REPO`; null for a bare
// `OWNER/REPO`, which names none; UNREAD_HOST for a word the shell builds, or one that names no host gh could reach.
const UNREAD_HOST = Symbol('unread host');
function hostNamed(word, { bare = false } = {}) {
  if (!word || word.dynamic || /[$`]/u.test(word.text)) return UNREAD_HOST;
  const text = word.text.trim();
  if (!bare && !text.includes(':') && text.split('/').filter(Boolean).length === 2) return null;
  const host = repoIdentity(bare ? `https://${text}/o/n` : text)?.host ?? null;
  return host === null ? UNREAD_HOST : host.toLowerCase();
}

// The hosts one gh merge names, as { hosts } and { hostUnread: true }, each only when there is one, in gh's order:
// `gh pr merge` reads a pull request URL, else `-R`, else GH_REPO, with GH_HOST for a bare `OWNER/REPO` or none (gh
// then reads the checkout's remotes, the pinned one's for a session no Human attends); `gh api` reads `--hostname`,
// else GH_HOST, else github.com, and GH_REPO too, which may fill its `{owner}/{repo}`. Every `-R` given is kept, and
// for `gh api` every host it may use, so a merge is held to all of them; a word the shell builds is unread.
// `hostGiven` is true when a `gh pr merge`'s own words name the host and repository gh sends the merge to, whatever gh's
// config, the checkout's remotes, or the shell's exported variables say: a pull request URL, an `-R` that names its host
// each time, or, with neither, a GH_REPO that names its host, assigned in the command itself. A session no Human attends
// needs it (unattendedProblem): a bare `OWNER/REPO` leaves the host to GH_HOST, which the shell may set where the guard
// cannot read it, or to gh's default host, and a number alone leaves both to the remotes. `gh api` never sets it: no
// session no Human attends merges through `gh api`.
function ghHosts(args, environment, env, api) {
  const { words, flags } = readWords(args, new Set(api ? API_VALUES : MERGE_VALUES));
  const repos = flags.filter((flag) => ['-R', '--repo'].includes(flag.name)).map((flag) => flag.value ?? { text: '', dynamic: true });
  const ghRepo = invocationValue('GH_REPO', environment, env);
  const host = invocationValue('GH_HOST', environment, env);
  const withHost = (named) => (host && !named.some((each) => each !== null) ? [...named, hostNamed(host, { bare: true })] : named);
  const each = (named) => named.length > 0 && named.every((one) => typeof one === 'string');
  if (api) {
    const given = flags.filter((flag) => flag.name === '--hostname');
    const named = [ghRepo, ...repos].filter(Boolean).map((word) => hostNamed(word));
    named.push(...given.map((flag) => hostNamed(flag.value, { bare: true })));
    if (!given.length) named.push(host ? hostNamed(host, { bare: true }) : API_HOST);
    return placesOf(named);
  }
  // The host of a pull request URL and of a selector, as pullUrl and repoSelector read them: the one read readGh takes
  // its number and repository from.
  if (words[2] && /:\/\//u.test(words[2].text)) {
    const url = words[2].dynamic ? null : pullUrl(words[2].text);
    return url ? placesOf([url.host], true) : placesOf([UNREAD_HOST]);
  }
  const selectorHost = (word) => {
    const selector = word.dynamic ? null : repoSelector(word.text);
    return selector ? selector.host : UNREAD_HOST;
  };
  const chosen = repos.length ? repos : [ghRepo].filter(Boolean);
  const own = repos.length ? repos : [assignedValue('GH_REPO', environment)].filter(Boolean);
  return placesOf(withHost(chosen.map(selectorHost)), each(own.map(selectorHost)));
}

// The value the command itself gives the variable `name` for one invocation, after its assignments and env changes, as a
// word, or null when it gives none, clears it, or leaves it to the shell's own environment.
function assignedValue(name, environment) {
  let value = null;
  for (const change of environment) {
    if (change.clear) value = change.keep?.includes(name) ? value : null;
    else if (change.name === name) value = change.value ?? null;
  }
  return value === null || value.text === '' ? null : value;
}
const API_HOST = 'github.com';

const placesOf = (named, given = false) => {
  const hosts = [...new Set(named.filter((each) => typeof each === 'string'))];
  return { ...(hosts.length ? { hosts } : {}), ...(named.includes(UNREAD_HOST) ? { hostUnread: true } : {}), ...(given ? { hostGiven: true } : {}) };
};

// A URL path that is a pull request's REST merge, or GraphQL's endpoint, a variable included.
const CURL_MERGE = /\/repos\/.+\/pulls\/[^/]+\/merge\/?$/iu;
const CURL_GRAPHQL = /\/graphql\/?$/iu;

// A word's URL path as curl reads a URL, the value of a glued `--url=` included: no query or fragment, then no scheme
// and host, or, with no scheme, no first segment, which curl takes as the host (a variable there included). A bare host
// has none.
const urlPath = (text) => {
  const url = text.replace(/^--url=/u, '').replace(/[?#].*$/u, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(url)) return url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/iu, '');
  return url.startsWith('/') ? url : url.replace(/^[^/]*/u, '');
};

// Whether one curl call may merge, as { outright: true }, or null. curl is no merge tool, and reading which of its
// transfers writes, or which word is a body file, needs the arity of every curl option, so the rule parses none of it:
// a word whose URL path is a REST merge's or GraphQL's, or a word that names a merge mutation (namesMutation, a JSON
// body decoded, from its first `{` when an option is glued to it), refuses the call outright, a read included;
// `gh pr merge`, `gh pr view`, and `gh api` do those calls, and the guard reads them. It reads no file the call sends.
const curlNames = (text) => CURL_MERGE.test(urlPath(text)) || CURL_GRAPHQL.test(urlPath(text)) || namesMutation(text) || (text.includes('{') && namesMutation(text.slice(text.indexOf('{'))));
const readCurl = (args) => (args.some((token) => curlNames(token.text)) ? { outright: true } : null);

// Whether a `gh api` call's literal `query` field (`-f query=...`, `-F query=...`, not a file) names a merge mutation.
// With `--input`, the body is the file's, and gh sends the fields in the URL: graphqlMerge reads that file instead.
const queryNamesMutation = (flags) => !flags.some((flag) => flag.name === '--input') && flags.some((flag) => ['-f', '--raw-field', '-F', '--field'].includes(flag.name) && flag.value && !flag.value.dynamic &&
  /^query=(?!@)/u.test(flag.value.text) && MUTATION_TEXT.test(flag.value.text.slice('query='.length)));

// Whether a GraphQL request's text names a merge mutation: for a JSON request body, its `query` field once decoded, so
// an escape such as `\u0050` hides none and a variable's value counts for nothing; for any other text, as written.
function namesMutation(text) {
  if (typeof text !== 'string') return false;
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  const query = body && typeof body === 'object' && typeof body.query === 'string' ? body.query : text;
  return MUTATION_TEXT.test(query);
}

// The merge commit's own subject and body a merge names, for the closing-word check (lib/closing-words.mjs):
// { subject, body, unreadable }, each text null when the merge names none, and `unreadable` true when one comes from a
// file or a word built from a variable, which the guard cannot read.
function mergeText(subject, body, bodyFile) {
  const read = (token) => (token && !token.dynamic ? token.text : null);
  return { subject: read(subject), body: read(body), unreadable: Boolean(subject?.dynamic || body?.dynamic || bodyFile) };
}

// The same for a REST merge's `commit_title` and `commit_message` fields: a field built from a variable, one `-F` reads
// from a file (`@file`), or a request body from `--input` is unreadable.
function apiMergeText(fields, flags) {
  const text = { subject: null, body: null, unreadable: flags.some((flag) => flag.name === '--input') };
  for (const flag of fields) {
    if (!flag.value || flag.value.dynamic) {
      text.unreadable = true;
      continue;
    }
    const at = flag.value.text.indexOf('=');
    const [key, value] = at === -1 ? [flag.value.text, ''] : [flag.value.text.slice(0, at), flag.value.text.slice(at + 1)];
    if (!['commit_title', 'commit_message'].includes(key)) continue;
    if (['-F', '--field'].includes(flag.name) && value.startsWith('@')) text.unreadable = true;
    else text[key === 'commit_title' ? 'subject' : 'body'] = value;
  }
  return text;
}

// Why a merge no Human asks for would close, or link, an issue other than its project run's own, or null
// (closing-words.mjs): the pull request's title, body, and every commit message, from the review trail `trail` at the
// pinned head, and the merge's own subject and body, `merge.text`; then the issues the trail says the forge links to
// close at the merge, a sidebar link included (forgeClosingProblem), as `aidrian pr auto-merge` reads them. Only for a
// pull request of a run's issue, as mergeClosingContext reads `mark` and the main checkout `home`; `pr` is { repo, host }.
export function mergeClosesProblem({ trail, merge, mark, home, pr }) {
  const context = mergeClosingContext(mark, home, trail?.headRef);
  if (context === undefined) return null;
  if (merge.text?.unreadable) return 'its merge commit\'s subject or body comes from a file or a variable the guard cannot read, and a merge of a project run\'s issue may close only that issue';
  if (typeof trail?.title !== 'string' || trail.messagesComplete !== true || !Array.isArray(trail.messages) || trail.messages.some((each) => typeof each?.message !== 'string')) {
    return 'the forge did not give its title and every commit message, so whether its merge closes another issue cannot be told';
  }
  const texts = [
    { where: 'its title', text: trail.title, title: true },
    { where: 'its body', text: trail.body ?? '' },
    ...trail.messages.map((each) => ({ where: `commit ${String(each.oid ?? '').slice(0, 7) || 'with no SHA'}`, text: each.message })),
    ...(merge.text?.subject ? [{ where: 'the merge commit\'s subject', text: merge.text.subject, title: true }] : []),
    ...(merge.text?.body ? [{ where: 'the merge commit\'s body', text: merge.text.body }] : []),
  ];
  return closingTextsProblem(texts, context, pr) ?? forgeClosingProblem(trail, context, pr);
}

// The GraphQL mutations that merge a pull request, or leave its merge to GitHub: auto-merge and the merge queue.
export const MERGE_MUTATIONS = Object.freeze(['mergePullRequest', 'enablePullRequestAutoMerge', 'enqueuePullRequest']);
const MUTATION_TEXT = new RegExp(MERGE_MUTATIONS.join('|'), 'u');
// What a GraphQL call that may merge is, as a deny names it; `unreadable` when its query is one the guard cannot read.
const graphqlCall = (unreadable) => `${unreadable ? 'is a GraphQL call whose query the guard cannot read, which may' : 'is a GraphQL call that may'} merge a pull request or leave its merge to GitHub (${MERGE_MUTATIONS.join(', ')})`;

// The deny for such a call in a session a Human attends: it names its pull request by a node id, which no review record
// is keyed by, so the guard cannot check the review it owes, and refuses it outright.
export const graphqlReason = (unreadable) =>
  `Blocked: this ${graphqlCall(unreadable)}, by a node id the merge guard cannot match to a pull request's review record. ` +
  `Merge with \`gh pr merge <PR> ${STRATEGY_FLAG} --match-head-commit <sha>\`, which the guard checks; a query that only reads runs as before.`;

// The deny for a curl call that names a merge URL, GraphQL's endpoint, or a merge mutation, in any session (readCurl).
export const CURL_REASON = 'Blocked: this curl call names a pull request\'s merge URL, GraphQL\'s endpoint, or a merge mutation, and the merge guard reads ' +
  `no curl call, so it cannot check the review a merge owes. Merge with \`gh pr merge <PR> ${STRATEGY_FLAG} --match-head-commit <sha>\`, and read with \`gh pr view\` or \`gh api\`, ` +
  'which the guard reads.';

// The largest query file a `gh api graphql` call may name that the rule reads.
const QUERY_CAP = 1024 * 1024;
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// The text of the query file `file`, from `cwd`, read without following a link or waiting on a FIFO, or null when it is
// no regular file under QUERY_CAP bytes.
function queryFile(file, cwd) {
  let fd;
  try {
    fd = openSync(path.resolve(cwd, file), NO_FOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > QUERY_CAP) return null;
    const buffer = Buffer.alloc(stat.size);
    return buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// A `gh api` endpoint as written, normalized: no scheme and host of an absolute URL, no query string, and no leading or
// trailing slash, so `/graphql`, `graphql/`, `graphql?x=1`, and `https://api.github.com/graphql` all read `graphql`.
export function endpointOf(text) {
  if (typeof text !== 'string') return null;
  let rest = text.trim();
  const url = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)?$/iu.exec(rest);
  if (url) rest = url[1] ?? '';
  rest = rest.replace(/[?#].*$/u, '').replace(/^\/+|\/+$/gu, '');
  if (url) rest = rest.replace(/^api\/(?:v3\/)?/u, '');
  return rest.toLowerCase();
}

// A `gh api graphql` call that may merge (MERGE_MUTATIONS), as { graphql: true, pr: null, head: null, unreadable }, or
// null when it names none. It names one when its query field does (queryNamesMutation), or the query file a field (`-F query=@file`) or
// `--input` names does; a query the shell builds, a field value from a file it cannot read, and `--input -` may be one,
// and count as `unreadable`. The merge guard refuses such a call inside a project (graphqlReason), and to a session no
// Human attends wherever it runs.
function graphqlMerge(args, flags, cwd) {
  const found = (unreadable) => ({ graphql: true, pr: null, head: null, target: null, repo: null, unreadable });
  // gh reads the last `--input` alone.
  const input = flags.filter((flag) => flag.name === '--input').at(-1);
  for (const flag of input ? [input] : flags) {
    const value = flag.value;
    if (flag.name === '--input') {
      if (!value || value.dynamic || value.text === '-') return found(true);
      const text = queryFile(value.text, cwd);
      if (text === null || namesMutation(text)) return found(text === null);
      continue;
    }
    if (!['-f', '--raw-field', '-F', '--field'].includes(flag.name) || !value) continue;
    if (value.dynamic && /^(?:query|[^=]*[$`])/u.test(value.text)) return found(true);
    const at = /^query=@(.+)$/u.exec(value.text);
    if (flag.name.startsWith('-F') || flag.name === '--field') {
      if (at) {
        const text = queryFile(at[1], cwd);
        if (text === null || namesMutation(text)) return found(text === null);
      }
    }
  }
  return null;
}

// The options of the question at a capped review (state.mjs CAPPED), in the deny and in the answer mergeApproved takes.
export const SHIP = 'Merge with the findings filed';
export const GRANT = 'Grant more review rounds';
// SHIP holds no character a regular expression treats as special.
const SHIP_ANSWER = new RegExp(`^\\s*${SHIP}\\b`, 'iu');

// The Human's answer that waives the guard for `pr` at `head`, given at or after `since`: "Merge anyway", or, at a
// review stopped at its round limit (`capped`), "Merge with the findings filed".
export function mergeApproved(answers, { pr, head, since = null, capped = false }) {
  const names = new RegExp(`#${pr}(?!\\d)`, 'u');
  const sha7 = String(head).slice(0, 7).toLowerCase();
  const takes = (answer) => /^\s*merge anyway\b/iu.test(answer) || (capped && SHIP_ANSWER.test(answer));
  return answers.some((each) => names.test(each.question) && each.question.toLowerCase().includes(sha7) && takes(each.answer) &&
    (since === null || (each.at !== null && Date.parse(each.at) >= Date.parse(since))));
}

// `, with <N> finding(s) open` for a count, or nothing without one.
const withOpen = (count) => {
  if (count === null) return '';
  const noun = count === 1 ? 'finding' : 'findings';
  return `, with ${count} ${noun} open`;
};

// The review step's outcome on head `sha7`, as the deny names it: its status, and its reason when it has one.
// Record text a deny quotes is clipped (review/state.mjs clip), so a long reason, such as an error's stack, keeps it short.
const statusText = (outcome, sha7) => `the review of head ${sha7} is \`${clip(outcome.status)}\`${outcome.reason ? ` (${clip(outcome.reason)})` : ''}`;

// The question the guard asks at a review of `pr` stopped at its round limit on `head`, with `count` findings open (null:
// the record has no count). The review-delegate rule reads the Human's answer to this very text, so both build it here.
export function roundLimitQuestion(pr, head, count) {
  // With no count, the record does not say findings are what is open: the cap is also reached on a failing check.
  let left = 'them';
  if (count === null) left = 'what it left open';
  else if (count === 1) left = 'it';
  return `Review of pull request #${pr} at ${String(head).slice(0, 7).toLowerCase()} stopped at its round limit${withOpen(count)}. Ship, and file ${left} as an issue?`;
}

// The deny's tail at a review stopped at its round limit: ship with the findings filed, or grant more rounds, with
// neither preferred. The grant's route is the waiting check's own, else `aidrian pr extend`, whose refusal names it.
// `delegable`: every open finding of `head` is low, so the Human may also leave the decision to the session; `repoArg`
// is ` --repo <owner>/<name>` for the delegate command in a checkout whose remotes name several repositories.
function cappedAsk({ pr, count, last, head, delegable, repoArg, mergeArg = repoArg }) {
  const question = roundLimitQuestion(pr, head, count);
  const route = waitingRoute(pr, last) ??
    `Run \`aidrian pr extend ${pr} --human approve\`: it records the grant when an extension waits for the Human, and otherwise its refusal names the route to one more round.`;
  return `Only the Human decides this: ask with AskUserQuestion, the question "${question}", the options "${SHIP}" and "${GRANT}", ` +
    `and mark neither as preferred. When the Human picks "${SHIP}", file the findings the review left open as a follow-up issue, then merge. ` +
    `When the Human picks "${GRANT}", do not merge. ${route} ${delegable ? delegateRoute(pr, head, repoArg, mergeArg) : ''}`;
}

// The route when the Human answers in their own words that the session decides, offered only while every open finding is low.
const delegateRoute = (pr, head, repoArg, mergeArg = repoArg) =>
  'When the Human instead answers in their own words that the session decides, the session may ship, since every open finding is low: ' +
  `file what the review left open as an open follow-up issue that names pull request #${pr}, run \`aidrian pr delegate ${pr} --issue <issue> --head ${head}${repoArg}\` ` +
  `as its own command, then merge with \`gh pr merge ${pr}${mergeArg} ${STRATEGY_FLAG} --match-head-commit ${head}\`. `;

// ` --repo <owner>/<name>` for a command in a checkout whose remotes name several repositories: the merge's own when it
// names one, else a placeholder; '' with one remote. A git read that fails reads as one remote.
// ` --repo [<host>/]<owner>/<name>` for a merge command the guard suggests, when the merge named its repository: gh's
// default may be another one even in a checkout with one remote. The host is written when the merge named exactly one
// (`hosts`, readMerge's), github.com included, since the Human's shell may default to another. Only a name and host of GitHub's own characters are written, so no
// shell syntax reaches a command the Human runs; any other is a placeholder.
const SAFE_NAME = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/u;
const SAFE_HOST = /^[a-z0-9.-]+(?::\d{1,5})?$/u;
const safeRepo = (repo) => {
  const name = repoName(repo);
  return name && SAFE_NAME.test(name) ? name : null;
};
export const mergeRepoArg = (repo, hosts = []) => {
  if (repo === null || repo === undefined) return '';
  const name = safeRepo(repo);
  if (!name) return ' --repo <owner>/<name>';
  const [host] = hosts.length === 1 && SAFE_HOST.test(hosts[0]) ? hosts : [null];
  return ` --repo ${host ? `${host}/` : ''}${name}`;
};

const repoArgFor = (project, repo) => {
  let several = false;
  try {
    several = severalRemotes(project);
  } catch {}
  return several ? ` --repo ${safeRepo(repo) ?? '<owner>/<name>'}` : '';
};

const readTranscript = (file) => {
  try {
    return typeof file === 'string' && file !== '' ? readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
};

// Whether the record holds anything the guard reads: an entry still owed, or a review the step ran or is running.
const guards = (state) => Boolean(state) && (owed(state).length > 0 || state.outcome != null || state.rounds.length > 0);

// The deny for a merge that names no repository while this machine holds records of its number for several (#305):
// the guard cannot tell which pull request gh merges, so it reads none of them in its place.
const ambiguous = (pr, repos) =>
  `Blocked: this merges pull request #${pr} with no repository named, and this machine holds review records of #${pr} for ` +
  `several repositories (${repos.join(', ')}), so the merge guard cannot tell which one it checks. Name it: ` +
  `\`gh pr merge ${pr} -R <owner>/<name> ${STRATEGY_FLAG} --match-head-commit <sha>\`.`;
// A merge with no repository named, of a number this machine holds records of for more than one repository.
const ambiguousRecords = (project, pr, repo) => {
  if (repo !== null || pr === null) return null;
  const repos = recordRepos(project, pr).filter(Boolean).sort();
  return repos.length > 1 ? ambiguous(pr, repos) : null;
};

export const unresolved = (pr, how) =>
  `Blocked: this merges ${pr === null ? 'a pull request' : `pull request #${pr}`}, and the merge guard could not read ` +
  `${pr === null ? 'which one, or its head commit,' : 'its head commit'} in time to check its review. ${how}`;

const MERGE_HOW = `Name both: \`gh pr merge <PR> ${STRATEGY_FLAG} --match-head-commit <sha>\`, with the head the review covered.`;

// What a merge is told when a record file the decision read belongs to another user: the merge waits, whatever the
// decision made of the records it could read (withOwnRecords).
const foreignRecordDenial = (pr, file) =>
  `Blocked: this merges ${pr === null ? 'a pull request' : `pull request #${pr}`}, but ${foreignRecordWhy(file)}. ` +
  'Remove that file, or have the user who owns it remove it, and merge again once this machine holds its own record of the review.';

// A merge named in text the rule cannot read as commands: `gh pr merge`, or a `pulls/<n>/merge` API path.
const MERGE_TEXT = /\bpr\s+merge\b|\bpulls\/[^\s/]+\/merge\b/u;
export const UNREAD_REASON =
  'Blocked: this feeds a shell text the merge guard cannot read as commands (a pipe into a shell, a script, or nesting ' +
  'too deep), and that text names a merge, so the guard cannot check its review. Run the merge as its own command, ' +
  `\`gh pr merge <PR> ${STRATEGY_FLAG} --match-head-commit <sha>\`.`;

// The part of `state` that is for repository `repo` (null: unknown, so all of it): the owed entries for it, and the
// outcome and rounds when the record is. An entry's repository is its own `repo`, else the record's, else origin's;
// one still unknown counts for every repository. Every spelling compares as `owner/name`, lower-cased. The record file is
// per number, so a fork checkout holds upstream#5 and origin#5 in one record: each merge reads only its own entries.
// `readLocalState` gives a merge of `repo` that repository's own record alone; the entries another repository's record
// holds for it (state.mjs owedElsewhere), as one written before the record was keyed by repository does, are added.
export const recordFor = (project, pr, repo) => {
  const own = readLocalState(project, pr, repo);
  const extra = repo === null ? [] : owedElsewhere(project, pr, repo);
  if (!extra.length) return own;
  return { ...(own ?? { ...emptyState(pr, repoName(repo)) }), pending: [...pendingOf(own), ...extra] };
};

export function scoped(state, project, repo) {
  const target = repo === null ? null : repoName(repo);
  if (!state || target === null) return state;
  const home = repoName(state.repo ?? null) ?? recordsOrigin(project);
  const ours = (own) => own === null || own === target;
  const mine = ours(home);
  return { ...state, pending: owed(state).filter((entry) => ours(repoName(entry.repo ?? null) ?? home)), outcome: mine ? state.outcome : null, rounds: mine ? state.rounds : [] };
}

// The deny reason when a merge of this repository finds the working copy not held to `base` (baseProblem), or null. A
// merge of a repository this checkout has no remote for reads no record of it through this working copy's config.
function heldReason({ project, pr, repo, base, deadline, now }) {
  const git = boundedReads(deadline, now);
  const name = repoName(repo);
  let problem = null;
  try {
    if (name === null || remoteRepos(project, git()).includes(name)) problem = baseProblem(project, { repo: name ?? 'origin', base, git });
  } catch {}
  if (!problem) return null;
  const merge = pr === null ? 'a pull request' : `pull request #${pr}`;
  return `Blocked: this merges ${merge}, but ${problem.replace(/\.$/u, '')}. ${recourse(problem, base)}`;
}

// What the guard makes of the Human's recorded answer that left the decision to the session (lib/review/delegation.mjs):
// { allow, delegable, route }. Read only at a capped review whose open findings are all low (`delegable`), and taken only
// for a merge that names its head (`named`), as a recorded verdict; for another, `route` says to name it. `session` is the
// merging session's id, or null when the hook gives none: an entry another session recorded is then not taken.
// A later "Grant more review rounds" answer of this session to the same question (`answers`, `count`) outranks the entry.
// `repoArg` names the repository in the merge command it suggests, as `--repo` selected it.
function delegated({ state, pr, head, capped, named, session, answers = [], count = null, repoArg = '' }) {
  const delegable = capped && lowOnly(state, head).ok;
  let taken = delegable ? delegationFor(state, head, { session }) : null;
  const question = roundLimitQuestion(pr, head, count);
  const granted = taken && answers.some((each) => each.question === question && new RegExp(`^\\s*${GRANT}\\b`, 'iu').test(each.answer ?? '') &&
    each.at !== null && Date.parse(each.at) >= Date.parse(taken.at));
  if (granted) taken = null;
  let route = '';
  if (granted) route = ` The Human granted more review rounds after the recorded answer, so it no longer stands: do not merge; run \`aidrian pr extend ${pr} --human approve\`.`;
  else if (taken && !named) route = ` The Human's recorded answer covers this head, but only for a merge that names it: merge with \`gh pr merge ${pr}${repoArg} ${STRATEGY_FLAG} --match-head-commit ${head}\`, or give the merge tool its \`sha\`.`;
  return { allow: Boolean(taken) && named, delegable, route };
}

// The deny reason for a merge of `pr` at `head` in `project`, or null. `pr` or `head` null is read through
// `viewPr(target, repo)`; `answers` are the Human's AskUserQuestion answers in this session.
// `waiverForge` is the test seam for the unattended waiver's reads (lib/review/waiver.mjs guardWaiver, budgetedForge's
// `make`); null builds forgeFor's only when the waiver is asked. `startedAt` is when the hook's process started, shared by
// every merge of one command; `now` the clock. `session` is the merging session's id from the hook, or null.
// `from`, a merge from another project (review/from-projects.mjs fromProject), reads that repository's records alone,
// needs one, and takes no judge's verdict; the hold on this checkout's working copy is `project`'s as for any merge.
export function judgeMerge({ project, pr = null, head = null, target = null, repo = null, hosts = [], hostGiven = false, unreadable = false, viewPr, answers = [], how = MERGE_HOW, waiverForge = null, startedAt = null, now = Date.now, memo = {}, session = null, unattended = false, from = null }) {
  startedAt ??= now();
  // Only a merge that names its head can take a recorded verdict: otherwise gh merges whatever head the branch has then.
  const named = head !== null;
  // A number the rule cannot read is refused whatever the target: no record can say the merge is another's.
  if (unreadable) return unresolved(null, how);
  const held = (base) => heldReason({ project, pr, repo, base, deadline: startedAt + WAIVER_DEADLINE_MS, now });
  const before = pr === null ? null : held(null);
  if (before) return before;
  const records = from?.records ?? project;
  // With no record, a merge from another project has no review of its own repository to rest on.
  const none = () => (from ? `Blocked: no Human attends this session, and this merges pull request #${pr}, but ${noForeignRecord(pr, from)}. Or the Human merges in their own shell.` : null);
  const unnamed = ambiguousRecords(records, pr, repo);
  if (unnamed) return unnamed;
  let state = pr === null ? null : scoped(recordFor(records, pr, repo), records, repo);
  if (pr !== null && !guards(state)) return none();
  let view = null;
  if (pr === null || head === null) {
    // The lookup shares the command's deadline with the waiver's reads: with no time left it is not made, and the merge
    // is refused, told to name its head.
    const left = Math.floor(startedAt + WAIVER_DEADLINE_MS - now());
    view = left > 0 ? viewPr(pr ?? target, repo, { timeoutMs: Math.min(VIEW_TIMEOUT_MS, left) }) : null;
    if (!view) return unresolved(pr, how);
    const denied = held(view.baseRefName ?? null);
    if (denied) return denied;
    if (pr === null) {
      pr = view.number;
      const later = ambiguousRecords(records, pr, repo);
      if (later) return later;
      state = scoped(recordFor(records, pr, repo), records, repo);
      if (!guards(state)) return none();
    }
    head ??= view.headRefOid;
  }
  const sha7 = head.slice(0, 7);
  const owing = owed(state);
  const outcome = state.outcome ?? null;
  const onHead = outcome !== null && sameCommit(outcome.head, head);
  // Stopped at the round limit with nothing owed: no review runs, so there is nothing to wait for.
  const capped = owing.length === 0 && onHead && CAPPED.has(outcome.status);
  const count = capped ? openCount(state, head) : null;
  let problem;
  if (owing.length) {
    problem = owing.map((entry) => {
      if (entry.kind === 'review') return `a review dispatched at ${clip(entry.at)} has no result on record: wait for it, then record it with \`aidrian pr attest ${pr} --head <sha> --reviewer <who> --findings <n> --fixed <n>\``;
      const ask = `the Human asked for a bot review (recorded ${clip(entry.at)}) `;
      const cancel = '. A later instruction, such as a merge command, does not cancel it';
      return entry.sent
        ? `${ask}that was sent and has no answer yet: wait for it with \`aidrian pr await-review ${pr}\`${cancel}`
        : `${ask}that was never sent: send it with \`aidrian pr await-review ${pr} --request\` and merge after it answers${cancel}`;
    }).join('; and ');
  } else if (onHead && FINISHED.has(outcome.status)) {
    // Full autonomy's residual and security stand-ins (review/residual-filed.mjs guardResidual): for a merge no Human
    // attends of a head the record holds a finding for the Human of, the entry of each kind must stand, read again on the
    // forge, and a project run's merge takes it from the run's budget.
    if (!unattended || from) return null;
    const destination = hostGiven === true && hosts.length === 1 && repoName(repo) ? { host: hosts[0], repo: repoName(repo), number: pr } : null;
    const held = guardResidual({ project, state, pr, head, repo, view, forge: waiverForge, startedAt, now, memo, destination });
    if (!held.allow) return `Blocked: no Human attends this session, and this merges pull request #${pr} at ${sha7}, but ${held.why}. Do not merge: report the pull request unmerged with this reason. Or the Human merges in their own shell.`;
    if (held.take) {
      memo.take = () => {
        const why = held.take();
        return why ? `Blocked: this merges pull request #${pr} at ${sha7}, and the residual stand-in cannot be recorded: ${why}.` : null;
      };
    }
    return null;
  }
  else if (outcome === null && !state.rounds.length) return null;
  else if (capped) {
    problem = `${statusText(outcome, sha7)}: stopped at its round limit${withOpen(count)}, and not running`;
  } else {
    problem = outcome === null
      ? `its review record holds rounds but no finished review of head ${sha7}`
      : onHead ? statusText(outcome, sha7)
        : `the last review step covered ${String(outcome.head).slice(0, 7)}, not head ${sha7}`;
    problem += `: run \`aidrian pr review ${pr}\` until it returns \`received\` or \`none_needed\``;
  }
  const since = [onHead ? outcome.at : null, ...owing.map((entry) => entry.at)].filter((at) => typeof at === 'string').sort().at(-1) ?? null;
  if (mergeApproved(answers, { pr, head, since, capped })) return null;
  const delegation = delegated({ state, pr, head, capped, named, session, answers, count, repoArg: capped ? mergeRepoArg(repo, hosts) : '' });
  if (delegation.allow) return null;
  // A judge's recorded verdict, under both switches, for the round cap on this head only (waiverKind); none for a merge
  // from another project, whose switches and budget are the other repository's.
  // The pull request the merge names in its own words, host included (readMerge `hostGiven`): the waiver reads that one
  // alone, so gh resolves no bare owner/name on another host it is signed in to.
  const destination = hostGiven === true && hosts.length === 1 && repoName(repo) ? { host: hosts[0], repo: repoName(repo), number: pr } : null;
  // Full autonomy's stand-in at the round cap (review/round-cap-filed.mjs): the open findings filed as one follow-up
  // issue, recorded with `aidrian pr file-findings`, read again on the forge. Never for a merge from another project.
  // `shared`, this merge's own snapshot: the judge's waiver after it keeps the start check it passed, and takes the view
  // and review trail it read (waiver.mjs startOpen), so a stand-in that no longer stands never spends the waiver's window.
  const shared = {};
  const filed = from || !capped ? { allow: false, route: '' } : guardFiled({ project, state, pr, head, named, repo, view, forge: waiverForge, startedAt, now, memo, destination, unattended, shared });
  if (filed.allow) {
    if (filed.take) {
      memo.take = () => {
        const why = filed.take();
        return why ? `Blocked: this merges pull request #${pr} at ${sha7}, and the stand-in for the Human at the round cap cannot be recorded: ${why}.` : null;
      };
    }
    return null;
  }
  const waiver = from ? { allow: false, note: '', route: '' } : guardWaiver({ project, state, pr, head, named, repo, view, forge: waiverForge, startedAt, now, memo, destination, unattended, shared });
  const question = `Merge pull request #${pr} at ${sha7} before its review is finished?`;
  // The remotes are read only for the delegation route, which only a capped review whose open findings are all low names.
  const repoArg = delegation.delegable ? repoArgFor(project, repo) : '';
  const last = state.extensions?.at(-1) ?? null;
  let ask;
  // A merge from another project takes no judge's verdict, so its denial names no waiver to turn on.
  if (unattended) ask = capped && !from ? unattendedCap({ pr, last, local: project.paths.local }) : UNATTENDED_WAIT;
  else if (capped) ask = cappedAsk({ pr, count, last, head, delegable: delegation.delegable, repoArg, mergeArg: mergeRepoArg(repo, hosts) });
  else {
    ask = `Only the Human waives this: ask with AskUserQuestion, the question "${question}", the options "Wait for the review" ` +
      '(first, recommended) and "Merge anyway", and merge only when the Human picks "Merge anyway". ';
  }
  const shell = unattended ? 'Or the Human merges in their own shell.' : handOver(project, pr, head, mergeRepoArg(repo, hosts));
  const blocked = (note, route) => `Blocked: this merges pull request #${pr} at ${sha7}, and ${problem}${note}. ${ask}${shell}${route}`;
  if (waiver.allow) {
    // A project run's waived merge is taken from its budget only after every other check of the merge passed (takeWaived).
    if (waiver.take) {
      memo.take = () => {
        const why = waiver.take();
        return why ? blocked('', ` A judge's verdict cannot stand for this head: ${why}.`) : null;
      };
    }
    return null;
  }
  return blocked(waiver.note, `${waiver.route}${delegation.route}${filed.route}`);
}

// The deny's ask in a session no Human attends, where no question has anyone to answer it: at a review stopped at its
// round limit, the waiting check's own route, then the stop, unless a judge's verdict stands under the unattended waiver,
// whose switches it names (`local`, the main checkout's local file); at any other denial, the review to finish.
const unattendedCap = ({ pr, last, local }) => {
  const route = last?.status === 'judging'
    ? ` The check at round ${last.round} waits for its judge: run again the review command that reached the cap, with the options it ran with, run the \`dispatch\` it prints as its read-only agent, and record its word with the \`record\` command of that dispatch, \`aidrian pr extend ${pr} --verdict ...\`.`
    : '';
  return `No Human attends this session to answer, so do not ask with AskUserQuestion.${route} ` +
    'While the review stays stopped and no judge\'s verdict stands for this head, do not merge: file what the review left open as a follow-up issue, ' +
    'report the pull request as stopped at its round limit with that issue, and stop. A verdict stands only under the unattended waiver: ' +
    `github.unattendedWaiver.allow true on the default and base branches, and github.unattendedWaiver "on" in ${local} (docs/config.md, Unattended waiver). `;
};
const UNATTENDED_WAIT = 'No Human attends this session to waive this, so do not ask with AskUserQuestion: finish the review, or report the pull request unmerged. ';

// The deny's last route in a session a Human attends: the Human's own shell, with the one merge command to hand over when
// the Human already gave the decision in their own words, so the Human never answers it twice. It names the merge's
// repository when the merge did, and the working copy's `github.autoMerge.strategy` when it sets one.
function handOver(project, pr, head, repoArg) {
  let strategy = null;
  try {
    strategy = loadConfig(project).config.github.autoMerge.strategy ?? null;
  } catch {}
  const flag = typeof strategy === 'string' && /^[a-z]+$/u.test(strategy) ? ` --${strategy}` : '';
  return 'Or the Human merges in their own shell (`!` in the prompt): when the Human already gave this decision in their own words in this session, ' +
    `do not ask it again; hand over \`gh pr merge ${pr}${repoArg}${flag} --match-head-commit ${head}\`${flag ? '' : ', with the team\'s merge-strategy flag,'} for the Human to run.`;
}

// The session the hook payload names, or null.
const sessionOf = (input) => (typeof input?.session_id === 'string' && input.session_id !== '' ? input.session_id : null);

// Takes the waived merge judgeMerge let through from its project run's budget (waiver.mjs readWaiver `take`), once the
// merge passed every other check, so a merge a trust check refuses spends none of it: the deny reason when the budget
// refuses it, or null. Each merge's take is asked once.
function takeWaived(memo) {
  const take = memo.take;
  memo.take = null;
  return take ? take() : null;
}

const FULL_SHA = /^[0-9a-f]{40}$/iu;

// The repository a session no Human attends merges in, { host, owner, name }, or null: the one its project run pinned at
// init, read from the run's ledger, which no such session writes, when its mark names a run (closing-words.mjs runIn);
// else the one the origin of the main checkout `home` gives. A driver's hold (run-driver.mjs driverHold, `driving`) is pinned by its run's ledger in
// the state folder its driver mark names, never by the origin, which may have changed since the run began: a hold whose
// run or ledger cannot be read pins nothing.
export function pinnedFor(home, mark) {
  if (mark && Object.hasOwn(mark, 'driving')) {
    if (typeof mark.driving !== 'string' || typeof mark.state !== 'string') return null;
    const found = readRun(mark.state, mark.driving);
    return found.problem ? null : found.init.repository;
  }
  if (!mark?.project) return pinnedRepository(home);
  return runIn(home, mark.project)?.init.repository ?? null;
}

// Why a session no Human attends, held by `hold` (its unattended mark, or the one its driver mark stands for), may not
// take a verdict on pull request `pr` ({ repo, host }) when it makes no merge from another project, or null: the repository
// it works in, read as this guard reads it (markProjects, pinnedFor), is another, or cannot be told. `aidrian pr auto-merge`
// asks it, so an issue session, a driver that handed its run over, or a hold of another main checkout is refused there
// as the merge guard refuses its merge, rather than judged under another checkout's switch and records. Null for no hold.
// An issue session whose sandbox denies it the main checkout takes the repository its run pinned from the ledger its
// attempt lies beside (attempt-clone.mjs confinedRun); a checkout that is gone, or any other it cannot read, refuses.
export function heldElsewhere(hold, pr) {
  if (hold === null || hold === undefined) return null;
  const confined = confinedRun(hold);
  const places = confined ? null : markProjects(hold);
  if (!confined && !places) return 'no Human attends this session, and the main checkout its hold names cannot be read, so the repository it works in cannot be told';
  let pinned = null;
  try {
    pinned = confined ? readRun(confined.state, confined.run).init?.repository ?? null : pinnedFor(places.home, hold);
  } catch {}
  const works = pinned && typeof pinned.owner === 'string' && typeof pinned.name === 'string' ? repoName(`${pinned.owner}/${pinned.name}`) : null;
  if (works === null || typeof pinned.host !== 'string') return 'no Human attends this session, and the repository it works in cannot be told: no project run of its hold pinned one, and the main checkout\'s origin names none';
  if (works === repoName(pr.repo) && pinned.host.toLowerCase() === String(pr.host).toLowerCase()) return null;
  return `no Human attends this session, and it is a pull request of ${pr.repo} on ${pr.host}, while this session works in ${works} on ${pinned.host}: ` +
    'only a project run\'s current driver merges in another repository, when that repository lists the run\'s in github.autoMerge.fromProjects';
}

// The projects a session no Human attends is held to, from its unattended mark alone, never from the folder a call runs
// in, which such a session may make a project of its own (`git init` in a folder of its clone): `project`, the one the
// gate started it in (the mark's `cwd`), for its folder in the repository and its record folders, else its main
// checkout's; and `home`, the main checkout's (`root`), whose policy and switches hold. Null when the main checkout is
// itself no project (closing-words.mjs markedProject), whatever the start folder or a project above it, and when the
// start folder's own read cannot answer.
export function markProjects(mark) {
  const home = markedProject(mark?.root);
  if (!home) return null;
  // Read here rather than outside the rule's try. This read sat outside every one, so a git call that cannot start left
  // `markProjects` and the whole `merge-review` rule with it, and hook-bash.mjs's `catch { continue; }` then let the
  // merge through that rule alone: a fail-open on the one rule that stops a merge no Human asks for. A mark that names
  // no start folder stands in its main checkout's project, that mark's own safe answer, but a read that failed is no
  // such mark: the folder is unknown, so this answers no project, which every caller already refuses on (checkCommand
  // and checkTool with NO_PROJECT, heldElsewhere with its own sentence, and pr-auto-merge.mjs reads the attempt's own
  // switch). Standing in `home` instead would judge the merge against record folders this call never read.
  let start = null;
  try {
    start = typeof mark.cwd === 'string' && mark.cwd !== '' ? findProject(mark.cwd) : null;
  } catch {
    return null;
  }
  return { project: start ?? home, home };
}

// What a merge no Human asks for needs of the team's policy, as `aidrian pr auto-merge` asks it, from the review trail
// `trail` and the policies read with it, or null: the team's auto-merge on both branches, the machine's switch on in the
// main checkout `home`, the default branch's required checks named, every changed file through the paths check (with
// `includeGuardedPaths`, `includePolicyFiles`, and the policy files), the pull request the gh user's own, no comment or review by an outsider,
// no changes requested, not a draft, and every check of exactly the head finished and passed (pr-checks.mjs
// computeVerdict), so gh merges it at once rather than leave it to auto-merge or a queue.
// `reads` is the forge the guard reads through, for headPolicyProblem's read of the head's config, and `repo` and `host`
// the pull request's repository, and `pr` its number, for wholeTrail's read of a rename's old path. For a merge from another project (`from`), no policy file is lifted, whatever the
// team commits, so no pull request changes the list that lets it merge; the plugin's own repository's release script is
// refused even under `includeGuardedPaths`, as the gate's paths check does; and the switch must be set on in the run's
// main checkout `home`, since an unset one would follow the other repository's default (pr-auto-merge.mjs mergeSwitch).
// `elsewhere` is a boolean or a reader of one, called at most once and only where the machine's switch refuses.
export function policyProblem({ trail, head, policies, base, prefix, docs, home, reads = null, repo = null, host = null, pr = null, from = null, elsewhere = false }) {
  const refusing = refusingBranches(policies, base ?? policies.main, 'autoMerge');
  // A config.json that does not parse reads as the defaults: the read failed, and that is never the team's refusal.
  if (refusing.length && policies.unread) return `the team's github.autoMerge.allow could not be read (${policies.unread}), which a merge no Human asks for needs`;
  if (refusing.length) return `the team does not allow auto-merge (github.autoMerge.allow on ${refusing.join(' and ')}), which a merge no Human asks for needs`;
  const team = { ...policies.policy.github.autoMerge, allow: true };
  const local = mergeSwitch(home, team, from);
  // A merge from another project names the run's main checkout, whose switch it reads, apart from the repository it merges in.
  // `unattended`: a merge no Human asks for needs this machine's own "on", so an absent local file is off here whatever
  // the team's `default` says, and deleting that file withdraws the machine's consent on this path (config-local.mjs
  // resolveAutoMerge). The refusal names the team's default where that is what the machine was leaning on, so the
  // sentence says which file to write rather than which key the team already set.
  if (!resolveAutoMerge({ autoMerge: team }, local, { unattended: true }).effective) {
    // Read here and nowhere else, since this sentence alone asks it. `elsewhere` may be a reader: the guard's own
    // answers from the path (runsInside), costing none of the project read it once did, which `at`'s reader still does.
    const atAnother = typeof elsewhere === 'function' ? elsewhere() : elsewhere;
    return `this machine has not opted in to auto-merge (github.autoMerge in ${localFileOf(home, from, { elsewhere: atAnother })}${teamDefaultTail(local, team)})`;
  }
  const github = policies.policy.github;
  if (!github.requiredChecks.length) return 'the default branch names no required checks (github.requiredChecks), so a check that has not registered would read as passed';
  const pluginRepository = from !== null && isPluginTarget(from);
  // Accepted residual: on a merge from another project, B's `includeGuardedPaths` still lifts the guarded paths, so a
  // listed project's driver may merge a change to B's hooks and merge guard; a team lists only projects it trusts with
  // those paths (docs/config.md, github.autoMerge.fromProjects). No lift releases a workflow or an action on this route
  // either (project.mjs WORKFLOW_PATHS). The route exists to merge plugin fixes. The plugin repository's release script
  // and release workflow, which reach its write token, stay refused with their own sentence (`holdRelease`).
  const listed = wholeTrail(reads, trail, { repo, host, number: pr });
  const paths = listed.filesProblem ?? pathsProblem({ files: listed.files ?? [], changedFiles: listed.filesTotal ?? -1 }, prefix, { includeGuardedPaths: includesGuardedPaths(policies), includePolicyFiles: !from && includesPolicyFiles(policies), policyFiles: policies.policyFiles, startDocs: docs, pluginRepository, holdRelease: from !== null });
  if (paths) return paths;
  const headPolicy = from ? null : headPolicyProblem(reads, { repo, host, head, base: base ?? policies.main, baseOid: trail.baseOid ?? null }, policies, listed.files ?? [], prefix);
  if (headPolicy) return headPolicy;
  if (typeof trail.author !== 'string' || typeof trail.viewer !== 'string' || trail.author.toLowerCase() !== trail.viewer.toLowerCase()) return `it is ${trail.author ?? 'nobody'}'s pull request, not ${trail.viewer ?? 'the gh user'}'s`;
  if (trail.commentsComplete !== true || trail.reviewsComplete !== true) return `the forge gave only part of its ${trail.commentsComplete !== true ? 'comments' : 'reviews'}, so who commented cannot be told`;
  const outsider = [...(trail.comments ?? []), ...(trail.reviews ?? [])].find((each) => !isTrustedCommenter({ author_association: each.association }) && !(each.bot && sameBot(each.login, github.reviewer)));
  if (outsider) return `${outsider.login ?? 'a deleted account'} commented, and is no member of the repository`;
  const changes = changesRequested({ reviewDecision: trail.reviewDecision ?? '', latestReviews: trail.latestReviews ?? [] });
  if (changes) return changes;
  if (trail.draft) return 'it is a draft';
  if (typeof trail.checks?.head !== 'string' || trail.checks.head.toLowerCase() !== head.toLowerCase() || trail.checks.complete !== true) return `the forge did not give every check of head ${head.slice(0, 7)}`;
  const verdict = computeVerdict(trail.checks.rows ?? [], github);
  return verdict.verdict === 'ready' ? null : `its checks on head ${head.slice(0, 7)} are ${verdict.verdict} (${verdict.reason}), and a merge no Human asks for runs only on finished, passing checks`;
}

// The deny reason, or null, for a merge `merge` ({ pr, head, repo, auto?, graphql? }) that the record's checks let
// through, made by a session no Human attends, whose unattended mark (lib/unattended-mark.mjs) is `mark`, held to the
// projects `project` and `home` (markProjects). The record is this machine's word, which a project run's confined session
// can write, so the merge also rests on the forge and the sign-off store: the merge must be `gh pr merge`, never `gh api`,
// whose endpoint and body the guard reads only in part, name its number and its full head, so gh merges the commit the
// forge was asked about, and neither leave the merge to GitHub (`--auto`, a GraphQL mutation) nor read as no record
// through a record file it cannot read (state.mjs recordProblem); its repository is the pinned one (pinnedFor), passed to
// every forge read, named with its host in the merge's own words (readMerge `hostGiven`), and a merge naming another is
// refused, as is one the merge tool makes, which names no host. Then git's project folder,
// and one forge read, the review trail, which also gives both branches' policy files and the knowledge folder; only a
// pointer to another folder reads branchPolicies and startDocs as well, through the policies the waiver read when it read
// them (`memo`), and only a trail that lists a rename reads the changed files with their old paths, and
// the head and base after them (wholeTrail). A trail the waiver read for the same repository, host, pull request, and folder (`memo.trail`) is not
// read again. It then asks policyProblem, merge-trust.mjs mergeQueueProblem, and trustProblem. Every read is on budgetedForge's clock, the
// waiver's: none begins at WAIVER_DEADLINE_MS from `startedAt`; one that fails or runs out of time keeps the merge
// refused. `forge` is budgetedForge's `make`, the test seam.
// A merge from another project (`from`, review/from-projects.mjs fromProject) is held to that repository instead of the
// pinned one: its records alone, its project at its root, its team's `github.autoMerge.fromProjects` naming the run's
// repository on both branches (fromProjectsProblem), its policy files regular files on both (policyLinkProblem) and
// never lifted, and then every check above, the main checkout `home`'s switch included, and its review record as
// `aidrian pr auto-merge` decides it (pr-auto-merge.mjs reviewProblem).
export function unattendedProblem({ project, home = project, at = project, atElsewhere = null, merge, mark, forge = null, startedAt, now = Date.now, memo = {}, planted = null, from = null }) {
  // Whether the switch this guard reads sits in a checkout other than the one the call runs in, for the refusal's own
  // sentence. `at` is the project at the call's own folder and is the only thing that answers it: `project` is the
  // mark's start folder, which a driver hold does not set, so for such a hold it is `home` itself and the clone the
  // call runs in never reaches this comparison. Compared by resolved path through the helper the gate uses, never by
  // object identity: every reader of a project builds its own object, so two objects of one checkout are still one
  // checkout. No project at the call's folder at all means the held checkout is certainly elsewhere.
  // `atElsewhere`, when a caller gives one, answers it outright: both guard entry points do, from path containment alone
  // (runsInside), since the folder a Bash call runs in is the command's own word and must buy no read. `at` is the
  // older form, a project or a reader of one, kept for a caller that has the project already.
  const switchFromElsewhere = atElsewhere ?? (() => {
    const here = typeof at === 'function' ? at() : at;
    return !here || switchElsewhere(home, here);
  });
  const { pr, head } = merge;
  const deny = (why) => `Blocked: no Human attends this session, and this ${merge.unsure ? 'may merge' : 'merges'} ${pr === null ? 'a pull request' : `pull request #${pr}`}, but ${why}. ` +
    'A merge no Human asks for rests on the forge as well as this machine\'s review record: the team\'s auto-merge policy, the review bot\'s verdict on exactly the head, ' +
    'and the Human\'s sign-off, from the sign-off store, of every flow that asks for one (docs/review.md, Merge trust). Or the Human merges in their own shell.';
  // The one form a session no Human attends merges with, its host and repository written out (`where`) when known.
  const how = (where = from ? `${from.source.host}/${from.repo}` : null) => `merge with \`${mergeHint({ where, pr })}\``;
  if (merge.graphql) return deny(`it ${graphqlCall(merge.unreadable)}: ${how()}`);
  // `gh api` sends a body and an endpoint the guard reads only in part: an absolute URL to its own host, whatever
  // --hostname says, a query or fragment after the path, a body from --input in place of the fields, or words the
  // shell fills in. `gh pr merge` sends the head it names to the host and repository it names.
  if (merge.api) {
    const what = merge.unsure ? 'is a `gh api` call that may merge a pull request, as a word the shell fills in, its method, or its path may make it' : 'merges through `gh api`';
    // A call that only writes elsewhere, such as a reply to a review comment by a variable id, has a form that passes.
    const other = merge.unsure ? '. A call that does not merge passes with every word written out, its owner and repository included, never gh\'s `{owner}`, `{repo}`, or `{branch}`, which gh fills unchecked, or with a number in its path kept a variable only as a whole segment `${NAME//[^0-9]/}` in a double-quoted endpoint, which the shell fills with digits alone, as `gh api "repos/OWNER/REPO/pulls/<n>/comments/${ID//[^0-9]/}/replies" -f body=...` (docs/hooks.md, Merge guard). To merge' : '';
    return deny(`it ${what}, and a session no Human attends merges only through \`gh pr merge\`, which sends the head it names to the host and repository it names${other}: ${how()}, every word written out`);
  }
  if (merge.auto) return deny(`\`--auto\` leaves the merge to GitHub once the checks pass, at whatever head the branch has then, and this command gives it, or holds a word the shell fills in that may be it: ${how()}, every other word written out, once every check passed`);
  if (pr === null || typeof head !== 'string' || !FULL_SHA.test(head)) {
    return deny(`it does not name both its number and its full head commit, so the guard cannot confirm what gh merges: ${how()}`);
  }
  const records = from?.records ?? project;
  const unreadable = planted ?? from?.problem ?? recordProblem(records, pr, { pastDeadline: () => now() >= startedAt + WAIVER_DEADLINE_MS });
  if (unreadable) return deny(unreadable);
  let pinned = null;
  try {
    pinned = from ? { host: from.source.host } : pinnedFor(home, mark);
  } catch {}
  if (!pinned) return deny('the repository it merges in cannot be told: no project run of its mark pinned one, and the main checkout\'s origin names none');
  const repo = from ? from.repo : `${pinned.owner}/${pinned.name}`;
  if (merge.hostUnread) return deny('it names its repository or its host in a word the shell builds, which the guard cannot read: name both as written, or none');
  const elsewhere = (merge.hosts ?? []).find((host) => host !== String(pinned.host).toLowerCase());
  if (elsewhere) return deny(`it names the host ${elsewhere}, and this session works in ${from ? from.source.repo : repo} on ${pinned.host}`);
  if (!from && merge.repo !== null && merge.repo !== undefined && repoName(merge.repo) !== repo.toLowerCase()) return deny(`it names ${merge.repo}, and this session works in ${repo}`);
  // gh resolves a number alone against the checkout's remotes, which may name another repository since the run began,
  // and where an upstream remote or gh's own default outranks origin; a bare owner/name on the shell's GH_HOST or gh's
  // default host; and the merge tool names no host at all. So the merge names both in its own words (readMerge `hostGiven`).
  if (merge.hostGiven !== true) {
    const where = `${pinned.host}/${repo}`;
    return deny(`it ${from ? `merges in ${from.repo}, another repository than this project run's, and ` : ''}does not name its host and repository in its own words, so where gh or the merge tool sends it cannot be told: ` +
      `${how(where)}, or with \`-R ${where}\``);
  }
  const deadline = startedAt + WAIVER_DEADLINE_MS;
  const reads = budgetedForge(forge ?? ((options) => forgeFor(project.root, options)), deadline, now);
  try {
    const left = Math.floor(deadline - now());
    // A merge from another project takes that repository's project at its root: no folder of this checkout's applies.
    let prefix = '';
    if (!from) prefix = left > 0 ? knownPrefix(project.root, { timeout: Math.min(READ_TIMEOUT_MS, left) }) : null;
    if (prefix === null) return deny('git could not give the project\'s folder in the repository in time; running the merge once more is safe');
    // The waiver's read of the same trail, when it made one this command (waiver.mjs readWaiver): read once.
    const kept = memo.trail?.key === trailKey(repo, pinned.host, pr, prefix) ? memo.trail.value : null;
    const trail = kept ?? reads.reviewTrail(repo, pr, { host: pinned.host, paths: trailPaths(prefix) });
    const base = typeof trail?.base === 'string' && trail.base !== '' ? trail.base : null;
    const target = { repo, host: pinned.host, base };
    const remembered = memo.policies?.key === `${repo}|${base}|${prefix}` ? memo.policies.value : null;
    const unreadPointer = (pointer) => deny(`the team's github.autoMerge could not be read (${pointer}), which a merge no Human asks for needs`);
    let policies;
    try {
      policies = trailPolicies(trail, target, prefix) ?? remembered ?? policiesOrPointer(() => branchPolicies(reads, target, prefix));
    } catch (error) {
      // A trail this cannot stand in for, as when the default branch's pointer names another folder, is read again over
      // REST; when that read fails, its deadline included, a pointer the trail held that does not read strictly is why.
      const held = trailPointerProblem(trail, target, prefix);
      if (held) return unreadPointer(held);
      throw error;
    }
    // A pointer file on either branch that does not read strictly (pr-auto-merge.mjs pointerProblem) left the default
    // folder's config in `policies`, which may be stale: refused before any read or check that uses it, the knowledge
    // folder beside it, a merge from another project's lists, and the flows trustProblem asks a sign-off for included.
    const pointer = pointerProblem(policies, base ?? policies.main);
    if (pointer) return unreadPointer(pointer);
    const docs = trailDocs(trail, policies.configFile, prefix) ?? startDocs(reads, target, policies.main, policies.configFile, prefix);
    // The record, read once and only when a check reaches it.
    let read;
    const state = () => (read ??= { value: scoped(recordFor(records, pr, repo), records, repo) }).value;
    // The trail with its renames judged by both paths, as policyProblem judged them, for every check after it.
    const judged = () => wholeTrail(reads, trail, { repo, host: pinned.host, number: pr });
    const problem = (from ? fromProjectsProblem(policies, base, from) ?? policyLinkProblem((sha) => reads.tree(repo, sha, { host: pinned.host }), policies, base, repo) : null)
      ?? policyProblem({ trail, head, policies, base, prefix, docs, home, reads, repo, host: pinned.host, pr, from, elsewhere: switchFromElsewhere })
      ?? mergeQueueProblem(trail, base ?? policies.main)
      ?? (from ? routeReviewProblem({ state: state(), head, trail: judged(), policies, base, prefix, docs, reads, repo, host: pinned.host, from }) : null)
      // A finished review of the head planned under other review settings than both branches hold now, as `aidrian pr
      // auto-merge` refuses it (pr-auto-merge.mjs settingsProblem). The route of another project's merge reads it in
      // routeReviewProblem, with the rest of that record's judgement.
      ?? (from ? null : plannedProblem(state(), head, { policies, base }))
      ?? trustProblem({
        trail, head, reviewer: policies.policy.github.reviewer, files: Array.isArray(trail?.files) ? judged().files : [], complete: trail?.filesComplete === true,
        configs: [policies.policy, policies.basePolicy], prefix, policyFiles: policies.policyFiles, state: state(), signoffs: readHumanSignoffs({ repo, pr }),
      })
      // Product feedback, as `aidrian pr auto-merge` reads it (pr-product-feedback.mjs feedbackHold), from the trail, a rename by both its paths.
      ?? feedbackHold(trailForge(reads, trail, prefix), project, { number: pr, repo, host: pinned.host, view: trailView(judged(), { number: pr, repo, host: pinned.host }), main: policies.main, ...(from ? { at: { state: from.records.recordsAt.state, prefix } } : {}) })
      // A merge from another project is of no issue of the run, so B's own closing words are B's to keep.
      ?? (from ? null : mergeClosesProblem({ trail, merge, mark, home, pr: { repo, host: pinned.host } }));
    return problem ? deny(problem) : null;
  } catch (error) {
    return deny(`the forge could not confirm it in time (${String(error?.message ?? error).split('\n')[0]}); running the merge once more is safe`);
  }
}

// Why B's review record keeps a merge from another project off, as `aidrian pr auto-merge` decides it (pr-auto-merge.mjs
// reviewProblem), or null: a `none_needed` review the two branches' github.autoMerge.unreviewedPaths do not let stand, a
// waiver above low, or a finding a residual line of the body accepted, any of which waits for the Human. judgeMerge alone
// passes any finished review on the head, which the route, resting on B's own review, does not. The body is the review
// trail's, of exactly `head`, under the default branch's residuals section; the head's tree is read through `reads`.
function routeReviewProblem({ state, head, trail, policies, base, prefix, docs, reads, repo, host, from }) {
  const unreviewed = {
    files: Array.isArray(trail?.files) ? trail.files : null, prefix, review: policies.policy.review, errors: policies.policyErrors,
    ...unreviewedLists(policies, { repo, base: base ?? policies.main }), startDocs: docs, tree: (sha) => reads.tree(repo, sha, { host }), pluginRepository: isPluginTarget(from),
    settings: { policies, base },
  };
  let matches = null;
  const accepts = (entry, raised) => {
    if (typeof trail?.head !== 'string' || trail.head.toLowerCase() !== head.toLowerCase()) throw new Error(`the forge gives its head as ${String(trail?.head ?? 'none').slice(0, 7)}, not ${head.slice(0, 7)}`);
    matches ??= bodyAccepts(typeof trail.body === 'string' ? trail.body : '', policies.policy.github.pullRequest?.residuals?.section);
    return matches(entry, raised);
  };
  return reviewProblem(state, head, unreviewed, { accepts });
}

// Why the finished review on record for `head` (`received` or `none_needed`) may not stand, having been planned under
// other review settings than `settings` gives the branches now (pr-auto-merge.mjs settingsProblem), or null. Any other
// outcome is judgeMerge's to refuse, before this runs.
function plannedProblem(state, head, settings) {
  const outcome = state?.outcome;
  if (!outcome || !sameCommit(outcome.head, head) || !FINISHED.has(outcome.status)) return null;
  const planned = settingsProblem(outcome, settings);
  return planned ? `the review of head ${head.slice(0, 7)} is \`${outcome.status}\`, and ${planned}` : null;
}

// The pull request as gh's view gives it, read off the review trail, for the product feedback check, or null when the
// trail's file list is not whole, or its address is not this pull request's, which then views it once. The address is
// GitHub's own spelling, since the feedback commands keep records under it and a record's folder keeps its case.
export function trailView(trail, { number, repo, host }) {
  if (trail?.filesComplete !== true || !Array.isArray(trail.files) || !Number.isInteger(trail.filesTotal)) return null;
  const url = typeof trail.url === 'string' ? trail.url : '';
  const match = /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)$/u.exec(url);
  if (!match || match[1].toLowerCase() !== String(host).toLowerCase() || match[2].toLowerCase() !== String(repo).toLowerCase() || Number(match[3]) !== number) return null;
  return {
    number, headRefOid: trail.head, baseRefName: trail.base, baseRefOid: trail.baseOid, author: { login: trail.author }, url,
    files: trail.files, changedFiles: trail.filesTotal, reviewDecision: trail.reviewDecision ?? '', latestReviews: trail.latestReviews ?? [],
  };
}

// The forge `reads`, with the branches' pointer and config files served from the review trail, which read them with it:
// a text is the file, null is no file (a 404), and any other file, or one the trail did not read, is read from the forge.
function trailForge(reads, trail, prefix) {
  const paths = trailPaths(prefix);
  const branches = [trail?.branches?.default, trail?.branches?.base].filter((branch) => typeof branch?.name === 'string' && branch.name !== '');
  return {
    ...reads,
    contents: (repo, file, ref, options) => {
      const branch = branches.find(({ name }) => ref === `refs/heads/${name}`);
      const text = branch ? { [paths.pointer]: branch.pointer, [paths.config]: branch.config }[file] : undefined;
      if (typeof text === 'string') return { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') };
      if (text === null) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
      return reads.contents(repo, file, ref, options);
    },
  };
}

// The unattended mark of `session`, or, for a project run's driver, the one its driver mark stands for (run-driver.mjs
// driverHold): a driver is held as a session no Human attends here too, and one whose run cannot be read names no
// project, which refuses.
const heldMark = (session, options = {}) => readUnattendedMark(session, options) ?? driverHold(session, options);

// The deny for a session no Human attends whose mark names no project the guard can read: it cannot tell whose policy holds.
const NO_PROJECT = 'Blocked: no Human attends this session, and this merges a pull request, but the project its unattended mark names cannot be read, ' +
  'so the merge guard cannot tell whose review and policy hold it. Or the Human merges in their own shell.';

// The note for a session a Human attends whose only project read failed: it reads as no project, so this rule judged
// the merge against nothing, and until now said nothing either. It refuses nothing — a hook lets the action run when it
// cannot read its input (docs/working-agreement.md), and a Human is present to see the note — and it names the folder
// whose read failed and nothing else: the rule never read a record, a policy, or a head, so whether it would have
// refused is not something it can say. A session no Human attends gets no note: there the mark's own projects decide,
// and one of those the guard cannot read refuses with NO_PROJECT.
const unreadableProject = (folder) => `Note: the merge guard could not read the project at ${folder}, so it did not judge this merge.`;

// fromProject's `spelled` for the guard: B's name as GitHub spells it, read off the review trail of pull request `pr`,
// asked only when B's lower-case state folder holds no record of it. The trail is kept in `memo` for unattendedProblem,
// which reads it no second time. A read that fails or runs out of the hook's time gives no spelling: B's lower-case
// folder stands, and unattendedProblem refuses on its own read.
const trailSpelling = (pr, { project, forge, startedAt, now, memo }) => ({ repo, host }) => {
  const reads = budgetedForge(forge ?? ((options) => forgeFor(project.root, options)), startedAt + WAIVER_DEADLINE_MS, now);
  const trail = reads.reviewTrail(repo, pr, { host, paths: trailPaths('') });
  memo.trail = { key: trailKey(repo, host, pr, ''), value: trail };
  return githubSpelling(trail?.url);
};

// Whether a call running in `folder` runs inside the checkout `home`, for a refusal's sentence alone: the switch this
// guard reads is `home`'s, so a call from anywhere else must be told the file's full path, and one running in `home`
// finds it beside itself. It is path containment and nothing more, because on the Bash path `folder` comes from the
// command line this guard is judging: answering it opens no project, starts no child process, reads no config, and
// cannot throw, since resolvedPath resolves the existing part of a path and answers null rather than raising. A folder
// that resolves to nothing is read as elsewhere, the stricter answer of the two.
const runsInside = (home, folder) => {
  const here = resolvedPath(folder);
  const root = home?.root ? resolvedPath(home.root) : null;
  if (here === null || root === null || !isWithin(root, here)) return false;
  // Inside that folder is not yet in that checkout. A linked worktree of the same repository sits inside the main
  // checkout in this project's own layout, `<main>/.worktrees/<task>`, and is a checkout of its own whose copy of the
  // file turns nothing on or off, so the operator reading the refusal there finds nothing beside them that decides
  // anything: the sentence must give the held checkout's path. A folder between `here` and the held root that holds a
  // `.git` entry is such a checkout. Existence alone answers it, at most once per folder from the call's own up to the
  // held root, so this stays what the sentence may cost: no project opened, no config read, no child process, and
  // existsSync raises nothing. A stray `.git` reads as a checkout, which is the stricter answer of the two.
  for (let at = here; at !== root && at !== path.dirname(at); at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return false;
  }
  return true;
};

// The deny reason for `command`, or null. On inside a project, and, for a session no Human attends, wherever it runs.
// `input` is the hook payload, for its transcript and the host's session id. `startedAt` is when the hook's process
// started (hook-bash passes it); without it, when this check began. `unattendedMark` reads the session's unattended mark,
// else the one its driver mark stands for (heldMark; `home` is a test's), asked once a merge, or text naming one, is
// found: with one, the projects come from the mark (markProjects), and its record files are checked before any is
// parsed (state.mjs recordProblem), and the merge must pass unattendedProblem too, whose forge reads go through
// `trustForge` (a test's). Each record file is parsed once a call (withRecordMemo). `source` gives the repository the
// session's project run is pinned to when it is that run's driver (review/from-projects.mjs driverSource), asked only
// for a merge a session no Human attends makes of another repository than its own (fromProject).
// `note` takes a non-blocking line for the session, such as unreadableProject's: the hook prints what it collects as the
// call's additional context, so a host that shows the agent none loses the note alone and never a refusal.
// `project` is the project at `cwd` when the caller has read it already, as hook-bash.mjs does once for its rules, null
// for no project; left undefined, as the hook leaves it for a read that threw, this rule reads it itself.
export function check(command, { cwd = process.cwd(), project, env = process.env, input = {}, viewPr = viewPrAt(cwd), waiverForge = null, startedAt = Date.now(), now = Date.now, home, unattendedMark = () => heldMark(input?.session_id, home ? { home } : {}), trustForge = null, source = () => driverSource(input?.session_id, home ? { home } : {}), note = () => {} } = {}) {
  return withRecordMemo(() => checkCommand(command, { cwd, project, env, input, viewPr, waiverForge, startedAt, now, unattendedMark, trustForge, source, note }));
}

function checkCommand(command, { cwd, project, env, input, viewPr, waiverForge, startedAt, now, unattendedMark, trustForge, source, note }) {
  // The project at the folder the call runs in, read ahead of the loop and so outside every try this rule has: a git
  // call that cannot start left the rule altogether, before it read the mark at all, and hook-bash.mjs's
  // `catch { continue; }` let the merge through that rule alone. A read that cannot answer reads as no project here,
  // which costs no refusal: for a session no Human attends the folder decides nothing — the mark's projects do
  // (markProjects), and an unreadable one of those still refuses with NO_PROJECT — and an attended call outside a
  // project was never this rule's, as one in a folder with no project is not.
  let found = null;
  // Whether that read failed, rather than answering that the folder holds no project: for a session a Human attends the
  // two decide alike and the note tells them apart, so it is still set for the merge this call turns out to hold.
  let unreadable = false;
  try {
    // A read the caller made already is taken as it stands; one that failed there reaches this rule undefined, so
    // this read fails again here and the note below still says so.
    found = project !== undefined ? project : findProject(cwd);
  } catch {
    // A folder whose project cannot be read is no project here; the mark, if there is one, still holds the call.
    unreadable = true;
  }
  let answers = null;
  let held;
  const markOf = () => (held ??= { mark: unattendedMark() }).mark;
  const memo = {};
  for (const { invocation, unread, chained } of walkCommands(command, cwd)) {
    // The folder this command really runs in, for the refusal's sentence alone (unattendedProblem `elsewhere`). A
    // leading `cd <dir> &&` moves it, so a call that starts in the held checkout and merges in a second clone is judged
    // from the clone: there the operator stands beside a file of the same name that may well say "on", which is the
    // whole reason the sentence names a path. `chained` is the folder the command runs in whenever it runs at all
    // (shell-lex walkCommands), so a `cd` this rule cannot follow leaves it null and the call's own folder stands.
    const where = chained ?? cwd;
    if (unread !== undefined) {
      // Read as the shell reads its words, so `pr m\<newline>erge` or `pr "merge"` names a merge too.
      const plain = shellPlain(unread);
      if ((found && MERGE_TEXT.test(plain)) || ((MERGE_TEXT.test(plain) || MUTATION_TEXT.test(plain)) && markOf())) return UNREAD_REASON;
      continue;
    }
    const merge = readMerge(invocation, env, { cwd });
    if (!merge) continue;
    const mark = markOf();
    // A `gh api` call that may merge only as the shell fills in its words: a session no Human attends alone is held to it.
    if (merge.unsure && !mark) continue;
    const places = mark ? markProjects(mark) : null;
    if (mark && !places) return NO_PROJECT;
    const project = places?.project ?? found;
    if (!project) {
      // A Human attends, and the one project read this call had failed: the merge runs, and the session is told which
      // folder went unread. Once a call, however many merges the command holds: the folder is the same for each.
      if (!mark && unreadable) {
        unreadable = false;
        note(unreadableProject(cwd));
      }
      continue;
    }
    if (merge.outright) return CURL_REASON;
    if (merge.graphql && !mark) return graphqlReason(merge.unreadable);
    if (mark && (merge.graphql || merge.auto || merge.api)) return unattendedProblem({ project, home: places.home, atElsewhere: () => !runsInside(places.home, where), merge, mark, startedAt, now });
    // A session of a project run is held to the run's budget of waived merges (waiver.mjs budgetProblem).
    if (mark) Object.assign(memo, { run: runOf(mark), home: places.home });
    // A project run's driver merging in another repository than its run's: that repository's records and policy hold.
    const from = mark ? fromProject({ repo: merge.repo, home: places.home, source, pr: merge.pr, spelled: trailSpelling(merge.pr, { project, forge: trustForge, startedAt, now, memo }) }) : null;
    // Before any record is parsed: a session no Human attends is refused on record files planted to stall or mislead.
    const planted = mark && merge.pr !== null ? from?.problem ?? recordProblem(from?.records ?? project, merge.pr, { pastDeadline: () => now() >= startedAt + WAIVER_DEADLINE_MS }) : null;
    if (planted) return unattendedProblem({ project, home: places.home, atElsewhere: () => !runsInside(places.home, where), merge, mark, startedAt, now, planted, from });
    answers ??= transcriptAnswers(readTranscript(input?.transcript_path));
    memo.take = null;
    // The whole decision reads record files of this user alone (withOwnRecords), the keyed one, the old name, and the
    // ones another repository's owed entries come from, whichever of its checks reaches them. The precheck above sees
    // the folder as it stands before the decision; this is the decision's own reads, so a file put there or swapped in
    // after it, which no check by name can see, refuses the merge instead of supplying it.
    const [decided, refused] = withOwnRecords(() => {
      const reason = judgeMerge({ project, ...merge, viewPr, answers, waiverForge, startedAt, now, memo, session: sessionOf(input), unattended: Boolean(mark), from });
      if (reason) return reason;
      const trust = mark ? unattendedProblem({ project, home: places.home, atElsewhere: () => !runsInside(places.home, where), merge, mark, forge: trustForge, startedAt, now, memo, from }) : null;
      return trust ?? takeWaived(memo);
    });
    // A refused record outranks what the decision made of the rest: it read none where one may be there.
    if (refused) return foreignRecordDenial(merge.pr, refused);
    if (decided) return decided;
  }
  return null;
}

// The deny reason for one MCP merge call's `toolInput` ({ owner, repo, pullNumber, sha?, expectedHeadSha? }), or null:
// the head is the call's `sha`, as a host's connector maps it, or `expectedHeadSha`, the GitHub MCP server's own name for
// the head it passes to GitHub's merge. A session no Human attends meets unattendedProblem too, held to the projects its
// mark names, as in check.
export function checkMcp(toolInput, { cwd = process.cwd(), input = {}, viewPr = viewPrAt(cwd), waiverForge = null, startedAt = Date.now(), now = Date.now, home, unattendedMark = () => heldMark(input?.session_id, home ? { home } : {}), trustForge = null, source = () => driverSource(input?.session_id, home ? { home } : {}), note = () => {} } = {}) {
  return withRecordMemo(() => checkTool(toolInput, { cwd, input, viewPr, waiverForge, startedAt, now, unattendedMark, trustForge, source, note }));
}

function checkTool(toolInput, { cwd, input, viewPr, waiverForge, startedAt, now, unattendedMark, trustForge, source, note }) {
  const mark = unattendedMark();
  const places = mark ? markProjects(mark) : null;
  if (mark && !places) return NO_PROJECT;
  // The project at the call's own folder, for an unmarked call, which has no other: `project` may be the mark's
  // instead, and a marked call has one already. Read at most once and only when something asks, since the read costs a
  // git child process of its own (git.mjs checkoutRoots) plus the config and local-file reads of openProject. The
  // refusal's sentence no longer asks it: it takes `atElsewhere`, which is path containment alone (runsInside), so a
  // marked call makes no lookup at all. The read is caught as checkCommand's at its own start is: a folder whose
  // project cannot be read is no project here, the answer below already decides on, so a read that cannot answer leaves
  // this rule by that decision rather than by a throw out of checkMcp and hook-mcp-github.mjs's handle().
  let folderRead = false;
  let folder = null;
  // Whether that read failed rather than answering, as checkCommand's `unreadable`.
  let unreadable = false;
  const at = () => {
    if (!folderRead) {
      folderRead = true;
      try {
        folder = findProject(cwd);
      } catch {
        // A folder whose project cannot be read is no project here, as in checkCommand.
        unreadable = true;
      }
    }
    return folder;
  };
  const project = places?.project ?? at();
  if (!project) {
    // As in checkCommand: a Human attends, the one project read this call had failed, and the merge tool's call runs.
    if (!mark && unreadable) note(unreadableProject(cwd));
    return null;
  }
  const n = Number(toolInput?.pullNumber);
  const repo = typeof toolInput?.owner === 'string' && typeof toolInput?.repo === 'string' ? `${toolInput.owner}/${toolInput.repo}` : null;
  const given = [toolInput?.sha, toolInput?.expectedHeadSha].find((each) => typeof each === 'string' && each !== '');
  const head = typeof given === 'string' && SHA.test(given) ? given : null;
  const pr = Number.isInteger(n) && n > 0 ? n : null;
  const how = `Merge with \`gh pr merge <PR> ${STRATEGY_FLAG} --match-head-commit <sha>\` instead, which names the head.`;
  if (pr === null) return unresolved(null, how);
  const text = { subject: typeof toolInput?.commit_title === 'string' ? toolInput.commit_title : null, body: typeof toolInput?.commit_message === 'string' ? toolInput.commit_message : null, unreadable: false };
  const memo = mark ? { run: runOf(mark), home: places.home } : {};
  const from = mark ? fromProject({ repo, home: places.home, source, pr, spelled: trailSpelling(pr, { project, forge: trustForge, startedAt, now, memo }) }) : null;
  const planted = mark ? from?.problem ?? recordProblem(from?.records ?? project, pr, { pastDeadline: () => now() >= startedAt + WAIVER_DEADLINE_MS }) : null;
  if (planted) return unattendedProblem({ project, home: places.home, atElsewhere: () => !runsInside(places.home, cwd), merge: { pr, head, repo }, mark, startedAt, now, planted, from });
  // The decision's own reads, held to this user's files as in check: a refused record refuses the merge.
  const [decided, refused] = withOwnRecords(() => {
    const reason = judgeMerge({ project, pr, head, repo, viewPr, answers: transcriptAnswers(readTranscript(input?.transcript_path)), how, waiverForge, startedAt, now, memo, session: sessionOf(input), unattended: Boolean(mark), from });
    if (reason) return reason;
    const trust = mark ? unattendedProblem({ project, home: places.home, atElsewhere: () => !runsInside(places.home, cwd), merge: { pr, head, repo, text }, mark, forge: trustForge, startedAt, now, memo, from }) : null;
    return trust ?? takeWaived(memo);
  });
  return refused ? foreignRecordDenial(pr, refused) : decided;
}
