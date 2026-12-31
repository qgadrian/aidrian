// `aidrian pr checks [PR] [-R owner/repo] [--head SHA] [--wait [--timeout-sec N] [--interval-sec N]] [--json]`: one line
// and an exit code for a pull request's checks, so a watch loop costs one line per poll instead of the whole check
// table. The line and the `--json` object name the pull request and the head the verdict is about, read before the
// rows: a verdict always belongs to a commit a read of this command established, never to one a caller's shell read
// left empty. With `--wait` the command polls while the verdict is pending, every `--interval-sec` (30 by default) up
// to `--timeout-sec` (840 by default), so no skill writes that loop as prose. The policy comes from config.json `github`:
//   - FAILURE, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE, or an unknown terminal state: failing.
//   - CANCELLED: failing, unless the name contains an `ignoreCancelledChecks` entry (a routine cancel, such as a
//     preview deploy skipped by an ignored build); those are listed as skipped.
//   - SKIPPED or NEUTRAL: passes, and is named in the output so nothing skips silently. When `conditionalChecks` lists
//     anything, only a check whose name contains an entry may skip (a job a path filter turns off, say); any other skip
//     is an unexpected skip, listed under `unexpected_skips`, and failing.
//   - `requiredChecks`: every check an entry names must be SUCCESS, and at least one must exist. Checks register over
//     time, so a required entry with no check yet is pending, never ready; on a draft it is held back with the draft's
//     skips instead, since a workflow gated on the draft state never reports it there.
//   - An entry of any of these three lists is a part of a check's name, so one entry covers a matrix's rows; an entry
//     written with a leading `=` is the whole name, which is how an aggregate gate is named apart from the shards whose
//     names it is part of (check-names.mjs).
//   - On a draft, a SKIPPED check that either rule above would fail is listed under `draft_skips` instead: a workflow may
//     skip its jobs while the pull request is a draft, so they have not run yet, and the ready step must be able to mark
//     the draft ready for them to run. Once it is ready, the rules above apply again.
//   - On a draft no `requiredChecks` entry passed on, the verdict is `unproven`, never `ready`: a workflow gated on the
//     draft state runs no job there, so nothing that failed is no evidence that anything ran. `unproven` is the ready
//     step's cue to mark the draft ready, so those checks run, and judge them again after; it is never a pass, and no
//     flow reports a head it covers as checked. A draft is `unproven` too when a row a required entry names was held
//     back there: one entry covers a matrix, so a shard that passed proves the entry while its siblings never ran, and
//     off the draft those siblings fail as required checks that skipped. A draft every required row ran and passed on
//     is `ready` as before.
// A row from a superseded run of the same workflow file on the same head, and a skipped matrix template row (`${{ ... }}`
// in its name), are left out before any of these (currentRows).
// A draft whose verdict is `ready` or `unproven` has nothing left to wait for, so the line and the `--json` object add
// what it still owes under `github.reviewLoop` "auto": `review_loop_owed`, the same sentence the line ends with, present
// only then. `draft` carries the state the verdict was computed with, always, which with `--wait` is the state at the
// last poll and not at the first read. Neither changes the exit.
// The policy is this checkout's, so `-R` may name only a repository that is a remote of this checkout, by its host and
// full path (namesRemote; a bare `owner/repo`, an SSH alias remote, or a local remote compares the path alone): for a
// pull request in another repository, run the command from that repository's checkout.
// Exit 0 ready or unchecked, 1 failing, 2 pending, 4 unproven, 3 error (gh missing, no pull request, unreadable output, another repository, a
// config.json with errors, a head no read established, or a head that moved while the checks were read). The two head
// reasons are worded apart, so a caller retries the moving branch and stops on the unreadable one. A checks read that
// gives no row at all is an error too, and which one it is comes from the pull request's own mergeability, read only
// then and only of the pull request and the head the verdict is about: a pull request GitHub cannot merge has no merge
// ref, so it starts no `pull_request` workflow and that head has no check of theirs to read, which the error names
// instead of the gh call it made, carrying gh's own line with it when the read failed rather than answered empty: that
// line is what gh wrote to stderr, never the "Command failed: gh ..." the caller already knows (readFailure). A head
// that read finds moved is the moving branch again, not an error (conflictsWithBase, noChecks).
//   - Exit 0 `unchecked` is the one state with no row that is no error: a repository whose config.json declares
//     `github.checks` "none" runs its checks somewhere else, such as a pre-push hook that runs the suite, so a head the
//     forge reports no check of is its declared configuration and not a read with no answer. "Zero checks" and "the
//     checks could not be read" are different states, and exit 3 is the second one alone. The declaration is the whole
//     of how they are told apart: a project whose workflows are merely late to register has not written that key, so
//     its empty read is the error it always was. It is the one key here a branch does not decide for itself: the base
//     branch it merges into must declare it too, read from the forge as the merge gate reads its own policy
//     (baseDeclinesNoChecks), since this is the one value of the policy that lifts a refusal rather than holding a head
//     back. The zero itself is read positively,
//     never inferred from gh's failure: the same view that reads the mergeability carries `statusCheckRollup`, and only
//     a view that answers with an empty rollup for this very head is a forge reporting no check. A rollup that is not
//     empty, or a view that could not be read, keeps exit 3. The conflict is read first, so pull request GitHub cannot
//     merge still names the rebase in a repository that declares none (noChecks). No flow reads the verdict as a head
//     the forge proved: it is the word for a head the forge says nothing about.

import { endedProblem } from './change-ended.mjs';
import { namesCheck } from './check-names.mjs';
import { forgeFor, remoteIdentity, repoIdentity } from './forges/index.mjs';
import { knownPrefix, runGit } from './git.mjs';
import { findProject } from './project.mjs';

const NON_TERMINAL = new Set(['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED']);
const HARD_FAIL = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
// Exported so a skill's table of these exits is held against them rather than against a list written by hand: a skill
// that reads the verdict and has no row for an exit leaves that case to the model (`3` is the error exit, no verdict).
export const EXIT_BY_VERDICT = { ready: 0, failing: 1, pending: 2, unproven: 4, unchecked: 0 };
// The `github.checks` value that declares a repository runs no check on the forge (config-schema.mjs NO_CHECKS). The
// literal is this file's, as `reviewLoop` "auto" is below: the loader's module reaches a host adapter, and this one
// runs from a hook's process too.
const NO_CHECKS = 'none';
const SHA = /^[0-9a-f]{40}$/u;
// A foreground Claude Code Bash call stops at 900 s, as `aidrian pr ready-wait` reads it; the poll matches the 30 s the
// merge steps polled by hand.
export const WAIT_DEFAULTS = Object.freeze({ timeoutSec: 840, intervalSec: 30 });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MARK_READY = 'mark it ready for the checks a draft holds back to run, then judge them again';
// What a draft whose checks are green still owes, under config.json `github.reviewLoop` "auto" (docs/config.md#keys).
// The Stop hook's review-loop check derives the same obligation from the turn, but only where a transcript is read, so
// on Codex and OpenCode nothing sends a session back for a draft it opened (docs/hooks.md#review-loop-check). This
// command is what every host runs the same way, and a green draft is the state the session reads it in, so the line
// rides the verdict it already prints: it is a statement of what the draft owes, not a refusal, and the exit is
// unchanged. It says nothing about who opened the draft, so it reads the same inside the loop's own ready step as it
// does to a session that stopped at the draft.
// It is owed on `ready` and on `unproven` alike: `unproven` already asks for the ready step, which under
// `github.markReady` "auto" follows a review that signed off, so naming the review after it would read as the step
// after marking ready. A `failing` or `pending` draft owes its checks first, and says so itself.
const REVIEW_LOOP_OWED = 'still a draft: config.json github.reviewLoop is "auto", so this pull request owes a '
  + 'pr-review-loop run before the ready step github.markReady names; checks alone end nothing.';
// It is owed on `unchecked` too, and there it is the only thing left: a draft in a repository that runs no check on the
// forge has nothing to wait for from the moment it opens, so without this line nothing in the output would send the
// session back to the loop and the ready step at all.
const OWES_REVIEW = new Set(['ready', 'unproven', 'unchecked']);

// Whether the checkout's `github.checks` "none" counts for this pull request, as `{ declined, at }`: `declined` is why
// it does not, or null when it does, and `at` is then the commit of the branch the policy was read at, which the caller
// holds that branch to afterwards (baseMovedFrom). The branch it merges into must declare it too, read from the forge
// as that branch stands now.
// Every other value of this command's policy can only hold a head back - a check list a branch edits names more checks
// to pass, or fewer - and this one alone lifts a refusal: on a head the forge reports no check of, a checkout that
// declares the key turns exit 3 into exit 0, which no other edit of that policy does, since a head with no row at all
// never reaches the rules an empty `requiredChecks` changes. So it is read from the branch the head is judged against,
// not from the head that would benefit.
// The read is the one the merge gate already makes for its own policy (pr-auto-merge.mjs branchConfig): the branch's
// folder pointer and then its config.json, as the forge serves that branch now, which is why no local ref, no fetch
// state, and no commit of the checkout's can answer for it. `prefix` is the project's folder from the top of the
// repository, as that reader takes it, and `repo` and `host` come from the pull request's own url, so a clone with a
// fork and an upstream reads the branch of the repository the pull request is in.
// A read that failed says so and the declaration does not count: an unreadable base is never a base that agrees. A base
// that has not taken the key yet behaves as it did before, so the pull request that adds the key is judged by the old
// rule rather than every call of it refusing.
export function baseDeclinesNoChecks(forge, { url, baseRefName } = {}, { prefix = null, read, tip = (f, repo, branch, options) => f.branchHead(repo, branch, options) } = {}) {
  const no = (declined) => ({ declined, at: null });
  // The forge's own ref name, never a trimmed one: git allows a ref to end in whitespace a trim would drop, such as a
  // nonbreaking space, and the trimmed name is another ref whose declaration this would borrow.
  const base = typeof baseRefName === 'string' && baseRefName !== '' ? baseRefName : null;
  const pull = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/\d+/iu.exec(String(url ?? ''));
  if (!base || !pull) return no('the pull request named no base branch and repository to read the declaration on');
  // The project's folder in the repository, which the reader joins to every path it asks for. A lookup that failed
  // answers null, and taking that for the root would read another project's policy, so it refuses instead.
  if (typeof prefix !== 'string') return no('the project\'s folder in this repository could not be read, so no branch policy is read');
  // The pull request's own host, github.com included: dropping it lets the forge answer from whichever host the
  // environment names, which in a checkout that uses both can be another repository of the same owner and name.
  const at = { repo: pull[2], host: pull[1] };
  let committed;
  let commit;
  try {
    // One commit for every file of that policy: the reader asks for the folder pointer and then the config.json it
    // names, and a push to the branch between the two would let the pointer of one commit choose a file read from
    // another. So the branch is resolved to its commit first, and both reads name that commit, which the caller then
    // holds the branch to while it reads the pull request again (baseMovedFrom).
    commit = tip(forge, at.repo, base, { host: at.host });
    if (!SHA.test(String(commit ?? ''))) return no(`the ${base} branch of ${pull[2]} names no commit to read its policy at`);
    committed = read(forge, at, base, prefix, commit);
  } catch (error) {
    return no(`the ${base} branch of ${pull[2]} could not be read (${String(error?.message ?? error).split('\n')[0]})`);
  }
  if (committed === null) return no(`${base} of ${pull[2]} commits no config this plugin reads, so it declares nothing`);
  if (committed?.github?.checks === NO_CHECKS) return { declined: null, at: commit };
  return no(`${base} does not declare github.checks "none", and a branch does not lift this gate by itself`);
}

// baseDeclinesNoChecks bound to the merge gate's own reader and this project's folder, as a run's `confirm`. The reader
// is imported here, where a repository that declares the key is already known, so no other call of this command loads
// that module; the prefix is the project folder's path from the top of the repository, which is what the reader takes.
async function forgeConfirmer(forge, cwd = process.cwd()) {
  const { branchConfig } = await import('./pr-auto-merge.mjs');
  const { strictConfigPathIn } = await import('./project.mjs');
  const { strictConfigFromText } = await import('./config-committed.mjs');
  const root = findProject(cwd)?.root ?? cwd;
  // The strict pair of the reader's options, as the merge gate reads a head's own config: a pointer that does not name a
  // config this plugin reads, a file that does not parse, one of another version, and any value that failed its check -
  // the contradicting pair of `github.checks` and `github.requiredChecks` included - throw rather than falling back to a
  // default that would confirm a declaration the branch's own readers refuse.
  const strict = {
    locate: strictConfigPathIn,
    parse: (text, file) => (text === null ? null : strictConfigFromText(text, file, () => true)),
  };
  return (pull) => baseDeclinesNoChecks(forge, pull, {
    prefix: knownPrefix(root),
    read: (given, at, branch, prefix, ref) => branchConfig(given, at, branch, prefix, { ...strict, ref }),
  });
}

// The verdict for a head the forge reports no check of in a repository whose config.json declares `github.checks`
// "none". Its lists are empty because there is no row to list, and its exit is 0, as `github.reviewer` "none" ends
// `aidrian pr await-review` at exit 0 (docs/config.md#no-forge-checks): nothing on the forge holds this head up, and
// nothing on the forge proves it either, so the reason says where the proof is instead of calling the head checked.
// It is its own word rather than `ready` for that reason: `ready` states that the rows passed, and here there are none.
const UNCHECKED = Object.freeze({
  verdict: 'unchecked',
  reason: 'no check on the forge, which config.json github.checks "none" declares this repository runs: '
    + 'nothing here proves this head, so the project\'s own CI is the evidence',
  failing: [],
  pending: [],
  skipped: [],
  unexpected_skips: [],
  draft_skips: [],
});

// The confirmation a caller that declares nothing passes: it is never asked, since `declared` guards every call of it.
const NO_CONFIRM = () => ({ declined: 'nothing confirmed it', at: null });

// The rows that still speak for the head, before any policy: a row from an older run of the same workflow file and event
// than the newest one listed is from a superseded run, such as the run started while the pull request was a draft, and a
// skipped or neutral row whose name still holds an unexpanded `${{ ... }}` expression is a matrix job's template that a
// skipped run reported under its template name. Both stayed in gh's list beside the run that replaced them: the first as
// a stale result, the second as an unexpected skip. The workflow file is `workflowId`, which the forge reads only when
// one name has several runs: two files may share a display name, so a row without it is never taken for superseded.
// A row with no run, such as an app's status, always stays.
// Only the same workflow file supersedes: two workflows of one head are judged side by side, never one against the
// other. A head carries a matrix workflow and a single-job workflow at once, and when a shard of the matrix is
// cancelled by the infrastructure its aggregator reports FAILURE while the single-job sibling reports success for the
// same commit. A rule that took a head's newest run, or the run with a passing result, for the head's answer would then
// drop every row of the matrix: pending where `requiredChecks` names those rows, and green where it names only what the
// surviving workflow reports, the failure lost either way. Every row the matrix reported is judged here.
export function currentRows(rows) {
  const newest = new Map();
  // A workflow id is unique only within one GitHub installation, so the run's host and repository scope it.
  const group = (row) => [row.host ?? '', row.repo ?? '', row.workflowId, row.event ?? ''].join('\u0000');
  const known = (row) => Number.isInteger(row.run) && Number.isInteger(row.workflowId);
  for (const row of rows) if (known(row)) newest.set(group(row), Math.max(newest.get(group(row)) ?? row.run, row.run));
  const template = (row) => /\$\{\{/u.test(String(row.name)) && ['SKIPPED', 'NEUTRAL'].includes(String(row.state ?? '').toUpperCase());
  return rows.filter((row) => !template(row) && !(known(row) && row.run < newest.get(group(row))));
}

// The `requiredChecks` entries no row of `rows` passed on: what a verdict over these rows has no positive evidence for.
// Empty when every entry has a SUCCESS row; the whole list when there is none, an empty `requiredChecks` included, since
// a policy that names no check to pass names nothing that proves a head either.
export function unprovenRequired(rows, requiredChecks = []) {
  const passed = (part) => rows.some((row) => namesCheck(row.name, part) && String(row.state ?? '').toUpperCase() === 'SUCCESS');
  return requiredChecks.filter((part) => !passed(part));
}

// Whether the check rows `rows` prove the head they are of, by the policy `requiredChecks`: at least one check the
// policy names must pass must have passed, and every one of them must have. Nothing else is evidence a head was built
// or tested: a check name says nothing about what the job ran, so only the policy says which check proves anything.
export const proves = (rows, requiredChecks = []) => requiredChecks.length > 0 && unprovenRequired(rows, requiredChecks).length === 0;

// The verdict over the check rows (forge.checks: `name`, `state`, and the run fields currentRows reads):
// { verdict, reason, failing, pending, skipped, unexpected_skips, draft_skips }. `draft`: the pull request is a draft.
export function computeVerdict(given, { requiredChecks = [], ignoreCancelledChecks = [], conditionalChecks = [] } = {}, { draft = false } = {}) {
  const rows = currentRows(given);
  const failing = [];
  const pending = [];
  const skipped = [];
  const unexpected = [];
  const notRun = [];
  // The rows of `notRun` a `requiredChecks` entry names: held back on the draft, and off the draft each would fail as a
  // required check that skipped. One entry covers a whole matrix, so without these a sibling that passed would prove
  // the entry while the rest never ran.
  const heldRequired = [];
  const required = (name) => requiredChecks.some((part) => namesCheck(name, part));
  const maySkip = (name) => !conditionalChecks.length || conditionalChecks.some((part) => namesCheck(name, part));
  for (const row of rows) {
    const state = String(row.state ?? '').toUpperCase();
    if (NON_TERMINAL.has(state)) pending.push(row.name);
    else if (HARD_FAIL.has(state)) failing.push(`${row.name}=${state}`);
    else if (state === 'CANCELLED' && !required(row.name) && ignoreCancelledChecks.some((part) => namesCheck(row.name, part))) skipped.push(`${row.name} (cancelled)`);
    else if ((state === 'SKIPPED' || state === 'NEUTRAL') && !required(row.name) && maySkip(row.name)) skipped.push(row.name);
    else if (state === 'SKIPPED' && draft) { notRun.push(row.name); if (required(row.name)) heldRequired.push(row.name); }
    else if ((state === 'SKIPPED' || state === 'NEUTRAL') && !required(row.name)) unexpected.push(row.name);
    else if (state !== 'SUCCESS') failing.push(`${row.name}=${state || '?'}${required(row.name) ? ' (required)' : ''}`);
  }
  // A required check that has not reported: pending, since checks register over time. On a draft it is held back the
  // way a draft's skip is, and counted with those: a workflow gated on the draft state never reports it there, so
  // waiting for it on the draft waits for good, while a check that is merely late costs the ready step one more read
  // after it marks the draft ready. A row of this head that is still running keeps the verdict pending either way.
  const reported = rows.length - skipped.length - notRun.length;
  for (const part of requiredChecks) {
    if (rows.some((row) => namesCheck(row.name, part))) continue;
    if (draft) notRun.push(`${part} (required, not reported on the draft)`);
    else pending.push(`${part} (required, not reported yet)`);
  }
  const lists = { failing, pending, skipped, unexpected_skips: unexpected, draft_skips: notRun };
  const problems = [...failing, ...(unexpected.length ? [`unexpected skip: ${unexpected.join(', ')}`] : [])];
  if (problems.length) return { verdict: 'failing', reason: problems.join('; '), ...lists };
  if (pending.length) return { verdict: 'pending', reason: `${pending.length} not terminal: ${pending.join(', ')}`, ...lists };
  const passed = reported;
  const notes = [
    ...(skipped.length ? [`skipped: ${skipped.join(', ')}`] : []),
    ...(notRun.length ? [`not run on the draft, judged once it is marked ready: ${notRun.join(', ')}`] : []),
  ];
  // Nothing failed, and on a draft that is no evidence: a workflow gated on the draft state reports no row at all for
  // the jobs it holds back, so the checks here can be a label sweep and a change detector while no test, lint, type
  // check, or build has run. Only a check `requiredChecks` names and that passed proves this head (proves), and every
  // row such an entry names must have run: one entry covers a whole matrix, so a draft where one shard passed and the
  // rest were held back is proven by nothing the other shards would have shown, and off the draft those same rows fail.
  const unproven = !proves(rows, requiredChecks);
  if (draft && (unproven || heldRequired.length)) {
    const unmet = unprovenRequired(rows, requiredChecks);
    // A row held back by an entry that nothing passed on is already named as unmet, so only the rows of an entry some
    // other row did pass on are named here: the two clauses never say the same check twice.
    const held = heldRequired.filter((name) => !unmet.some((part) => namesCheck(name, part)));
    const why = [
      ...(unproven
        ? [requiredChecks.length
          ? `no check that must pass has passed here (${unmet.join(', ')})`
          : 'config.json github.requiredChecks names no check that must pass, so no check here proves anything ran']
        : []),
      ...(held.length ? [`a check that must pass did not run here (${held.join(', ')})`] : []),
    ];
    const lead = unproven ? `${passed} pass, and none proves this draft` : `${passed} pass, and they do not prove this draft`;
    return { verdict: 'unproven', reason: [lead, ...notes, ...why, MARK_READY].join('; '), ...lists };
  }
  return { verdict: 'ready', reason: [`${passed} pass`, ...notes].join('; '), ...lists };
}

// [PR] [-R owner/repo] [--head SHA] [--wait] [--timeout-sec N] [--interval-sec N] [--json]. `-R` needs an explicit
// number: a branch lookup in another repository is ambiguous. Every value is checked here, at the argument it arrives
// on and before any forge call, so a value no read of the caller's established - an empty `--head` from a `gh pr view
// -q` whose status was dropped, say - is a usage error rather than something gh is asked about.
export function parseCliArgs(argv) {
  const options = { repo: null, head: null, wait: false, usage: null, ...WAIT_DEFAULTS };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const cut = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const [flag, inline] = cut > 0 ? [arg.slice(0, cut), arg.slice(cut + 1)] : [arg, null];
    const value = () => inline ?? argv[++i] ?? null;
    if (flag === '-R' || flag === '--repo') {
      options.repo = value();
      // A missing value, or the next flag taken for one, is a usage error, not this checkout's repository.
      if (!options.repo || options.repo.startsWith('-')) options.usage ??= `${flag} needs owner/repo`;
    } else if (flag === '--head') {
      options.head = String(value() ?? '').toLowerCase();
      if (!SHA.test(options.head)) options.usage ??= '--head needs a 40-character commit SHA';
    } else if (flag === '--timeout-sec' || flag === '--interval-sec') {
      const seconds = Number(value());
      if (Number.isFinite(seconds) && seconds > 0) options[flag === '--timeout-sec' ? 'timeoutSec' : 'intervalSec'] = seconds;
      else options.usage ??= `${flag} needs a number of seconds above 0`;
    } else if (flag === '--wait') options.wait = true;
    else rest.push(arg);
  }
  const other = rest.find((arg) => arg !== '--json' && !/^#?\d+$/.test(arg));
  // A URL or `owner/repo#n` is a shape a person copies: name what the command takes instead of calling it unknown.
  if (other !== undefined && /^(?:https?:\/\/\S+\/pull\/\d+|[^\s/]+\/[^\s/]+#\d+)/u.test(other)) {
    options.usage ??= 'the pull request must be a number here: pass its number, and -R <owner>/<repo> for another checkout';
  }
  return { ...options, asJson: rest.includes('--json'), prNumber: rest.find((arg) => /^#?\d+$/.test(arg))?.replace('#', '') ?? null, unknown: other };
}

// The pull request's number, head, and draft state as `{ number, sha, draft }`, or `{ error }` saying which read failed
// and what it lacked: gh's own first line, or the field it did not give. A head the read did not return is no head
// (docs/review.md#merge-trust), so nothing downstream may read an empty value as an answer. The draft state comes from
// this same read, never a second one: it decides a skip and whether a head with nothing failing is proven at all, so a
// verdict is never given with it unknown, and a read that did not give it is an error like a head that is missing.
// A merged or closed pull request is `{ error, ended: true }`: its head is frozen, so no verdict about it answers for
// the branch's next push (change-ended.mjs).
export function headReader(forge, prNumber, repo) {
  return () => {
    let view;
    try {
      view = forge.change(prNumber ?? undefined, 'number,headRefOid,isDraft,state', { repo });
    } catch (error) {
      return { error: String(error?.message ?? error).split('\n')[0] };
    }
    const sha = String(view?.headRefOid ?? '').toLowerCase();
    if (!SHA.test(sha)) return { error: 'gh gave no 40-character commit SHA' };
    if (!Number.isInteger(view?.number)) return { error: 'gh gave no pull request number' };
    if (typeof view?.isDraft !== 'boolean') return { error: 'gh gave no draft state' };
    const ended = endedProblem(view);
    if (ended) return { error: ended, ended: true };
    return { number: view.number, sha, draft: view.isDraft };
  };
}

// Why a pull request GitHub cannot merge has no `pull_request` check to read, or null when its fields do not say that:
// GitHub computes a merge ref for every open pull request and runs each `pull_request` workflow on it, so a pull request
// that conflicts with its base has no ref for them to run on and none of them starts. It is about that event and no
// other: a `push` workflow runs on the pushed ref and a `pull_request_target` one in the base repository's context, so
// the conflict stops neither, whatever each then tests. Nor does it say nothing ever ran: a
// `pull_request` workflow that ran before the base advanced into the conflict keeps its rows. It is why the event's
// workflows cannot start now. The two fields that say so are `mergeable`
// CONFLICTING and `mergeStateStatus` DIRTY, and either alone is the answer, since GitHub fills them from the same merge
// attempt and a view may be read between the two. `mergeable` UNKNOWN is GitHub still computing that attempt, as it is
// for the first seconds after a push, so it says nothing either way and this says nothing with it: the caller then
// reports the read that failed, which is true of a conflict it could not yet see as well.
// One of these forge enums as a word, or null for a field that is no string: an array holding "CONFLICTING", say,
// would otherwise stringify into the word itself and read as the state it names.
export const enumWord = (value) => (typeof value === 'string' && value !== '' ? value.toUpperCase() : null);

// A branch name a read gave, or null for a field that is no name: an empty string names no branch, and a value of
// another type names nothing at all.
const refName = (value) => (typeof value === 'string' && value !== '' ? value : null);

// A commit a read gave, lowercased, or null: a one-element array would stringify into the id it holds.
const commitId = (value) => {
  const id = typeof value === 'string' ? value.toLowerCase() : '';
  return SHA.test(id) ? id : null;
};

export function conflictsWithBase(view) {
  const mergeable = enumWord(view?.mergeable);
  const status = enumWord(view?.mergeStateStatus);
  if (mergeable !== 'CONFLICTING' && status !== 'DIRTY') return null;
  const base = typeof view?.baseRefName === 'string' && view.baseRefName.trim() ? view.baseRefName : 'its base';
  return `the pull request conflicts with ${base}, so GitHub starts no pull_request workflow for this head: `
    + `rebase onto ${base} and push`;
}

// The line of a failed gh read that says what went wrong. gh writes its own message to stderr, such as "no checks
// reported on the <branch> branch" or an HTTP status, while the error Node raises for a non-zero exit carries "Command
// failed: gh ..." as its message, which names only the command the caller already knows. So the first line of stderr
// with text in it, and the message's first line when stderr has none, as for an error this plugin raised itself: a gh
// that did not finish in time, or one whose stdout passed the ceiling (forges/github-cli.mjs).
export function readFailure(error) {
  const lines = String(error?.stderr ?? '').split('\n').map((line) => line.trim());
  return lines.find((line) => line !== '') ?? String(error?.message ?? error).split('\n')[0];
}

// What to report when the checks read gave no row, as `{ error }`, or `{ movedTo }` when the head moved under it:
// `fallback`, the read that failed, unless the pull request's own fields name the condition behind it
// (conflictsWithBase). The mergeability is read here alone, on a read that already has no answer, so a head with checks
// costs no gh call for it; and a mergeability read that itself fails leaves `fallback`, which is what keeps a genuine gh
// or network failure saying so. The two stay distinguishable because one names a branch the operator rebases and the
// other names the command that would not run.
// `prNumber` and `sha` are the pull request and the head the verdict is about, as the caller's own read established
// them, and the view must be of both: it is asked for by number, never for the branch a second lookup would resolve
// again, since a branch may come to name another pull request and two of them may share a head, and that one's base is
// another branch to rebase onto. Without either there is no conflict to claim and `fallback` stands. A head the view
// establishes and that is not this one is the head having moved between the two reads, which is the refusal the caller
// retries rather than the hard stop an unreadable check read is, so it is reported as the move it is.
// `failedRead` is gh's own line when the checks read threw rather than answering with nothing: a conflicting pull
// request whose checks read failed for a network fault owes the operator both, so the conflict leads and that line
// rides with it, rather than one of the two being dropped for the other.
// `declared` is the checkout's config.json `github.checks` "none", the statement that this repository runs no check on
// the forge, and `confirm` is the read that says whether the branch this pull request merges into declares it too,
// called with that same view's `url` and `baseRefName` (baseDeclinesNoChecks): the confirmation is about this pull
// request, so it happens here, where its own base and repository are known. `declared` adds `statusCheckRollup`,
// `isDraft`, and `url` to this one view and nothing else: the answer is then `{ result: UNCHECKED }`, but only for a
// view that was read, that is of this head, that names no conflict, whose rollup is an empty list, and whose
// declaration that branch confirms. A rollup with a row in it means the two reads disagree, which is a checks read with
// no answer and not a forge reporting none, so it keeps the error, and the reason a declaration did not count is not
// added to that one either: it is the error it would have been with no declaration at all. `draft` is that same view's
// draft state, the freshest there is, for a verdict no draft rule entered. The declaration never reaches the three
// answers above it: a head that moved is still the move, and a conflict is still the rebase, because a pull request
// GitHub cannot merge is a condition to clear in any repository.
const noChecks = (forge, prNumber, repo, { sha, fallback, failedRead = null, declared = false, confirm = NO_CONFIRM }) => {
  if (!SHA.test(String(sha ?? '')) || !Number.isInteger(prNumber)) return { error: fallback };
  let view;
  try {
    view = forge.change(prNumber, `mergeable,mergeStateStatus,baseRefName,headRefOid${declared ? ',statusCheckRollup,isDraft,url' : ''}`, { repo });
  } catch {
    return { error: fallback };
  }
  const seen = String(view?.headRefOid ?? '').toLowerCase();
  if (seen !== String(sha).toLowerCase()) return SHA.test(seen) ? { movedTo: seen } : { error: fallback };
  const conflict = conflictsWithBase(view);
  if (conflict !== null) return { error: failedRead === null ? conflict : `${conflict} (the checks read failed too: ${failedRead})` };
  if (!declared || !Array.isArray(view?.statusCheckRollup) || view.statusCheckRollup.length !== 0) return { error: fallback };
  const { declined, at, branch } = confirm({ url: view.url, baseRefName: view.baseRefName });
  if (declined !== null) return { error: `${fallback} (config.json github.checks is "none" here, and ${declined})` };
  // The branch policy was read over the network, and the pull request can be retargeted or pushed while it is: a
  // retarget keeps this head, so nothing above would see it, and the verdict would rest on the former base's
  // declaration. So the pull request is read once more, and this verdict is given only for the same base and the same
  // head. A head that moved is the move the caller retries, and this last read's draft state is the one reported, since
  // it is the freshest of the three.
  let again;
  try {
    again = forge.change(prNumber, 'baseRefName,baseRefOid,headRefOid,isDraft,statusCheckRollup,mergeable,mergeStateStatus', { repo });
  } catch {
    return { error: `${fallback} (the pull request could not be read again, so no verdict is given for this head)` };
  }
  const now = String(again?.headRefOid ?? '').toLowerCase();
  if (now !== String(sha).toLowerCase()) return SHA.test(now) ? { movedTo: now } : { error: fallback };
  // Both names, each read before it is compared: an empty or absent one on either side names no branch, so it is no
  // destination to report a move to and no origin to report one from.
  const wasBase = refName(view.baseRefName);
  const nowBase = refName(again?.baseRefName);
  if (nowBase !== null && wasBase !== null && nowBase !== wasBase) {
    return { error: `${fallback} (the pull request moved to ${nowBase} while its policy was read: run the command again)` };
  }
  // Every state this verdict rests on, read again after the network read it waited on: a deploy app can post a check,
  // and a push to the base can make the pull request unmergeable, each with this head and this base unchanged.
  // A rollup this read did not give is no empty rollup: it is a read that said nothing, which is the error with no
  // answer, worded apart from the check that really did arrive.
  if (!Array.isArray(again?.statusCheckRollup)) {
    return { error: `${fallback} (the read that would have confirmed it gave no checks field, so no verdict is given for this head)` };
  }
  if (again.statusCheckRollup.length !== 0) {
    return { error: `${fallback} (a check arrived for this head while the branch policy was read: run the command again)` };
  }
  const conflictNow = conflictsWithBase(again);
  if (conflictNow !== null) return { error: conflictNow };
  // The branch the declaration came from, held to the commit it was read at, by the base commit of this same read: a
  // push to that branch while the policy was read would leave this verdict resting on a policy it no longer has, and a
  // read of its own for that would reopen the very window this read closes - a check posted while that read ran would
  // go unseen again.
  // Three states that read alike and are not: a pull request now merging into another branch than the one its policy
  // was read on, which a `--wait` poll can see where the within-call comparison above cannot; a read that gave no base
  // commit, which establishes nothing; and that branch having moved since.
  if (nowBase === null) return { error: `${fallback} (the read gave no base branch for this pull request, so nothing says which branch its declaration is from)` };
  // A poll whose own view gave no base branch, under a declaration a poll before it read: the comparison above has
  // nothing to compare, so the base would be taken from the last read alone and the cached policy accepted for a branch
  // this poll never established.
  if (branch !== undefined && wasBase === null) {
    return { error: `${fallback} (this read gave no base branch, and the declaration was read on ${refName(branch) ?? 'a branch this run did not name'}: run the command again)` };
  }
  // The branch the cached declaration was read on: a run whose first view gave none is the case above, so what is left
  // here is a name, and the comparison is between two names or it does not happen.
  const readOn = refName(branch);
  if (readOn !== null && readOn !== nowBase) {
    return { error: `${fallback} (the pull request now merges into ${nowBase}, and its declaration was read on ${readOn}: run the command again)` };
  }
  const baseCommit = commitId(again.baseRefOid);
  if (baseCommit === null) {
    return { error: `${fallback} (the read gave no commit for ${nowBase}, so nothing says the declaration still comes from the commit it merges into)` };
  }
  if (baseCommit !== commitId(at)) {
    return { error: `${fallback} (${nowBase} moved to ${baseCommit.slice(0, 7)} `
      + 'while this pull request was read, so the declaration came from a commit it no longer merges into: run the command again)' };
  }
  const mergeableNow = enumWord(again.mergeable);
  // A mergeability GitHub is still computing says nothing either way, and a conflict it has not computed yet is the one
  // this verdict would be given over. That is a state that has not settled, not a read with no answer, so `UNKNOWN` is
  // the `pending` verdict: a caller with `--wait` polls it out, and one without retries the call, where an error would
  // have ended both. It carries the draft state of this read as `unchecked` does, since it is the same verdict waiting.
  const draftNow = [again.isDraft, view.isDraft].find((each) => typeof each === 'boolean');
  const waiting = (reason) => ({ result: { ...UNCHECKED, verdict: 'pending', pending: ['the mergeability GitHub has not computed'], reason }, draft: typeof draftNow === 'boolean' ? draftNow : null });
  if (mergeableNow === 'UNKNOWN') {
    return waiting('GitHub has not said whether this pull request can merge, and a conflict it has not computed yet is the one this verdict would be given over');
  }
  // Any other value is a field this read did not give, or one this plugin does not know: a read with no answer, which
  // says which field it was rather than consuming a caller's whole wait budget on a poll that cannot settle.
  if (mergeableNow !== 'MERGEABLE') {
    return { error: `${fallback} (the read answered ${mergeableNow === null ? 'no mergeable field' : `mergeable ${mergeableNow}`}, which says nothing about whether this pull request can merge)` };
  }
  // The draft state of the freshest read that gave one: this last read, then the view that found no check, then the
  // head read's, which the caller falls back to. A state read once is never dropped for a later read's silence.
  return { result: UNCHECKED, draft: typeof draftNow === 'boolean' ? draftNow : null };
};

// The verdict over the pull request's check rows as `{ result }`, or `{ error }`. `draft` comes from the head read,
// which every call makes before the rows, so the draft rules cost no gh call of their own. It has no default: the
// permissive answer is `false`, which judges a draft by the rules of a pull request that is no longer one and so can
// read `ready` where the truth is `unproven`, and a caller that never read the draft state has no head either
// (headNow errors on a missing `isDraft`), so there is no case where falling back to a value beats saying which read
// failed (docs/working-agreement.md). `sha` is that read's head, which only a read with no rows uses, together with
// `prNumber` (noChecks); that read is also the one case answering `{ movedTo }` instead of either.
export function verdictNow(forge, prNumber, repo, github, { draft, sha = null, declared = false, confirm } = {}) {
  if (typeof draft !== 'boolean') return { error: 'the draft state was not read, so no verdict is given' };
  // The declaration is read on the path with no rows alone, so it changes no verdict over rows that answered: a
  // repository that declares none and whose forge reports a check anyway, such as a deploy app's status, has that check
  // judged by the lists as always, and a FAILURE there still fails. `declared` and `confirm` are the caller's: the
  // branch the declaration is confirmed on is the pull request's, and the read of it belongs to the caller's seams.
  const none = { declared, ...(confirm ? { confirm } : {}) };
  let rows;
  try {
    rows = forge.checks(prNumber, { repo });
  } catch (error) {
    const failedRead = readFailure(error);
    return noChecks(forge, prNumber, repo, { sha, failedRead, ...none, fallback: `could not read the checks with gh (${failedRead})` });
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return noChecks(forge, prNumber, repo, { sha, ...none, fallback: 'gh returned no checks for this pull request' });
  }
  return { result: computeVerdict(rows, github, { draft }) };
}

// One remote URL as `{ host, path }` to match a `-R` value against, or null. `host` is null when the remote names
// no forge host to compare: a host with no dot is an SSH config alias (`git@github-work:acme/notes.git`), and a remote on
// this machine's disk (a path git reads as a folder, a bare `vendor/mirror.git` included, or a file: URL) keeps only its
// last two path parts, as gh's `owner/repo`: remoteIdentity reads a network remote alone.
export function remoteRepo(url) {
  const identity = remoteIdentity(url);
  if (identity) return identity.host.includes('.') ? identity : { ...identity, host: null };
  if (typeof url !== 'string') return null;
  const parts = url.trim().replace(/\/+$/u, '').replace(/\.git$/u, '').split(/[/:]/u).filter(Boolean);
  return parts.length >= 2 ? { host: null, path: parts.slice(-2).join('/').toLowerCase() } : null;
}

// The repositories the checkout at `cwd` has as remotes, as remoteRepo values. A fork's upstream counts: same project.
export function checkoutRepos(cwd) {
  const { status, stdout } = runGit(['remote', '-v'], cwd);
  if (status !== 0) return [];
  const found = new Map();
  for (const line of stdout.split('\n').filter(Boolean)) {
    const remote = remoteRepo(line.split(/\s+/)[1] ?? '');
    if (remote) found.set(`${remote.host ?? ''}/${remote.path}`, remote);
  }
  return [...found.values()];
}

// Whether the `-R` value `given` names one of the `remotes` (remoteRepo values). The paths must be equal. A bare
// `owner/repo` names no host, and a remote with no host (an SSH alias, a local remote) has none to compare, so either
// matches by path alone; otherwise the hosts must be equal too. A value with spaces around it names nothing.
export function namesRemote(given, remotes) {
  if (typeof given !== 'string' || given !== given.trim()) return false;
  const wanted = repoIdentity(given);
  if (!wanted) return false;
  const bare = !given.includes(':') && given.replace(/\/+$/u, '').split('/').length === 2;
  return remotes.some((remote) => remote.path === wanted.path && (bare || remote.host === null || remote.host === wanted.host));
}

// `host/owner/repo`, lowercased, from a remote URL as remoteIdentity reads it: https, ssh, or `git@host:owner/repo.git`,
// with or without a slash after the colon, and an owner and a name alone; null for anything else, such as a folder on
// disk or a `file:` URL with a host, which name no host. `ssh.github.com`, GitHub's ssh over port 443, is github.com. No
// other alias is resolved: `ssh -G` would read this machine's config, so a refusal says so.
export function remoteKey(url) {
  const identity = remoteIdentity(url);
  return identity && identity.path.split('/').length === 2 ? `${identity.host}/${identity.path}` : null;
}

// The checkout's remotes as remoteKey values, `host/owner/repo`: the same owner and name on another host is another
// repository.
export function checkoutRemotes(cwd) {
  const { status, stdout } = runGit(['remote', '-v'], cwd);
  if (status !== 0) return [];
  return [...new Set(stdout.split('\n').filter(Boolean).map((line) => remoteKey(line.split(/\s+/)[1] ?? '')).filter(Boolean))];
}

// What is wrong with the arguments, before anything is asked of the forge, or null: a usage error from parseCliArgs, an
// argument it did not read, and a `-R` this checkout has no remote for, whose config.json would then not be the policy.
export function argumentProblem({ usage, unknown, prNumber, repo }, remotes) {
  if (usage) return usage;
  if (unknown) return `unknown argument: ${unknown}`;
  if (repo && !prNumber) return '-R/--repo needs an explicit pull request number';
  if (repo && !namesRemote(repo, remotes())) {
    return `${repo} is not a remote of this checkout, and the check policy comes from this checkout's config.json: ` +
      `run aidrian pr checks from a checkout of ${repo}`;
  }
  return null;
}

// The CLI body. `forge` and `remotes` are the test seams: the forge facade, and () → checkoutRepos; `sleep` and `now`
// are the wait's clock, and `baseDeclines` the read that confirms `github.checks` "none" on the branch the pull request
// merges into. The head is read
// before the rows, and again only when the verdict would be `ready`, since a failing or a pending verdict ends no
// merge: that keeps one extra gh read a call, and two on the call that lands.
export async function runChecks(
  argv,
  config,
  forge = forgeFor(undefined),
  remotes = () => checkoutRepos(process.cwd()),
  { sleep = pause, now = Date.now, baseDeclines = null } = {},
) {
  const options = parseCliArgs(argv);
  const { prNumber, repo, asJson } = options;
  const fail = (message) => {
    console.error(`error: ${message}`);
    return 3;
  };
  const moved = (from, to) => fail(`the head moved while the checks were read (${from} → ${to})`);
  const problem = argumentProblem(options, remotes);
  if (problem) return fail(problem);
  const first = headReader(forge, prNumber, repo)();
  if (first.error) return fail(first.ended ? first.error : `the head could not be read (${first.error})`);
  if (options.head && options.head !== first.sha) return moved(options.head, first.sha);
  // Every read after that first one asks for the pull request by the number it gave, never for the branch again: a
  // branch may come to name another pull request between two reads, and two pull requests may share a head, so a
  // second lookup of the branch could answer about the other one while every check of identity here still held.
  const head = headReader(forge, first.number, repo);
  // The declaration: the checkout's word, and the read that confirms it on the branch this pull request merges into.
  // The confirmation runs only where the checkout declares it and only where the forge reported no check at all, so no
  // other repository pays for the key, and its answer is remembered for the run: a poll cannot change a branch's policy
  // in a way this verdict is allowed to act on.
  const declared = config.github.checks === NO_CHECKS;
  const confirmer = baseDeclines ?? (declared ? await forgeConfirmer(forge) : null);
  // The policy read is remembered for the run: a poll cannot change a branch's policy in a way this verdict acts on,
  // and the commit it was read at is what the pull request's own base commit is then held to, in the read that gives
  // every other state this verdict rests on.
  let asked = false;
  let policy = null;
  const confirm = declared ? (pull) => {
    // The branch the policy was read on rides with it: a poll after a retarget reads the pull request's new base, and
    // the commit comparison below would then report that branch as moved, though it never moved at all.
    if (!asked) [policy, asked] = [{ ...confirmer(pull), branch: pull.baseRefName }, true];
    return policy;
  } : null;
  const none = { declared, ...(confirm ? { confirm } : {}) };
  const deadline = now() + options.timeoutSec * 1000;
  let latest = first;
  for (;;) {
    const read = verdictNow(forge, first.number, repo, config.github, { draft: latest.draft, sha: first.sha, ...none });
    // A head the checks read's own follow-up found instead of this one is the moving branch, told apart from an
    // unreadable read here as everywhere else in this command, so the caller retries rather than stopping.
    if (read.movedTo) return moved(first.sha, read.movedTo);
    if (read.error) return fail(read.error);
    const { result } = read;
    if (result.verdict === 'pending' && options.wait && deadline - now() > options.intervalSec * 1000) {
      await sleep(options.intervalSec * 1000);
      // The head read again: a draft marked ready, or a head pushed, during the wait would leave the next poll judging
      // this head's rows by the state it had when the wait began.
      latest = head();
      if (latest.error) return fail(latest.ended ? latest.error : `the head could not be read (${latest.error})`);
      if (latest.sha !== first.sha) return moved(first.sha, latest.sha);
      continue;
    }
    // `unchecked` needs no read of its own here, though it exits 0 too: that path reads the pull request again itself,
    // after the branch policy it waited on, and gives the verdict only for the same head and the same base (noChecks).
    if (result.verdict === 'ready') {
      const again = head();
      if (again.error) return fail(again.ended ? again.error : `the head could not be read (${again.error})`);
      if (again.sha !== first.sha) return moved(first.sha, again.sha);
    }
    // `latest.draft`, the state this verdict was computed with, not the first read's: with `--wait` a pull request can
    // be marked ready, or sent back to draft, while the checks are pending, without its head moving.
    // `unchecked` is the one verdict no draft rule entered - there are no rows for one to apply to - so its own read's
    // draft state stands instead, the freshest there is: a pull request sent back to draft, or marked ready, between
    // the head read and that read keeps the same head, and the line would otherwise owe a review loop for a draft it is
    // no longer, or stay silent about one it has become. A read that gave no draft state leaves the state above.
    const draft = typeof read.draft === 'boolean' ? read.draft : latest.draft;
    const owed = draft && OWES_REVIEW.has(result.verdict) && config.github.reviewLoop === 'auto' ? REVIEW_LOOP_OWED : null;
    const named = { ...result, number: first.number, head: first.sha, draft, ...(owed ? { review_loop_owed: owed } : {}) };
    console.log(asJson ? JSON.stringify(named)
      : `${result.verdict}: ${result.reason} (#${first.number} head ${first.sha})${owed ? ` — ${owed}` : ''}`);
    return EXIT_BY_VERDICT[result.verdict];
  }
}
