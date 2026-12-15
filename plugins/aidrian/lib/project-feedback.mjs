// The run's gate takes in the product feedback an issue's session handed over (lib/feedback-handover.mjs), as the driver's
// `wait` reads the running issues (lib/project-run-gate.mjs waitPass), and records it outside the session's sandbox,
// which grants no feedback folder (docs/config.md#in-an-issue-session). So a pull request whose feedback holds nothing
// owed leaves draft with no person.
//
// What the gate trusts, and from where:
//   - From the hand-over: the pull request's number, and each product-manager item's title and kind; and, only where the
//     team lets the product manager decide, each item's verdict and each re-check of a fix. checkHandOver keeps nothing
//     else but the repository and the head the read is of, so a session's `by` or `limited` is dropped before any read.
//     Those two are only compared: a read, verdict, or re-check of another repository than the run's, or of another head
//     than the forge's now, is refused, so none counts for a revision nobody read. A confirmed re-check counts at that head
//     alone, so a later push owes another (feedback-record.mjs confirmedElsewhere).
//   - From the forge: that the pull request is the issue's own, open, in the pinned repository, from the issue's branch,
//     and not from another repository; its head; whether it comes from outside the team (`limited`), by the reads and rule
//     of `aidrian pr resolve` (pr-resolve.mjs fromOutside); and review.productFeedback.decidedBy, from GitHub's config at
//     the default branch and the base (pr-product-feedback.mjs teamDecider).
//   - The record's own merge (pr-product-feedback.mjs recordHandedRead): every earlier item stays, none lowers its kind,
//     a verdict is written as the product manager's (`by: product-manager`, `via: hand-over`), never the Human's, and
//     never over the Human's answer. With the opt-in off, no verdict or re-check is written, so the session's data
//     answers nothing.
// A forge that cannot answer now leaves the hand-over for the next read; anything else ends it, taken in or refused, with
// a receipt in the drop folder for the session and one line for the driver. A config GitHub gives that cannot be read,
// such as an unknown decidedBy, refuses it: no later read mends it until a branch changes.
// The receipt is written before the hand-over is removed, and a receipt that cannot be written leaves the hand-over, so a
// session that finds its hand-over gone finds the receipt. What was recorded is noted in the run's own folder first
// (noteRecorded), so the next read delivers the receipt of a hand-over it recorded and never records it again, over what
// the Human decided since. A receipt that cannot be written is said once per attempt, as a closed folder is.
// A drop folder the gate cannot write or remove the hand-over from refuses it, and never fails the driver's `wait`; a
// receipt that names the hand-over beside it (handOverId) says the gate ended that one, so the gate leaves it. Anything
// else at the receipt's path, such as a folder or an older hand-over's receipt, ends nothing. A drop folder the session
// made unwritable is refused once per attempt (firstNotice), so a refusal that repeats on every pass ends no `wait` on its own.

import { accessSync, constants, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { readDrop, writeDrop } from './drop-file.mjs';
import { checkHandOver, FEEDBACK_DROP, FEEDBACK_RECEIPT, handOverId } from './feedback-handover.mjs';
import { changeNotFound } from './forges/index.mjs';
import { LOCKED } from './jsonl.mjs';
import { notFound } from './pr-auto-merge.mjs';
import { recordHandedRead, teamDecider } from './pr-product-feedback.mjs';
import { fromOutside, parseTarget, projectFolder } from './pr-resolve.mjs';
import { issueBranch, runFolder, SHA } from './project-run.mjs';
import { latestStart } from './project-run-guard.mjs';
import { stateRoot } from './project.mjs';
import { hostOf, repoName } from './remotes.mjs';

const VIEW = 'state,headRefName,headRefOid,baseRefName,url,isCrossRepository';
const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

// Takes in each hand-over of the running issues of `found`, run `run` of `project` in the state folder `state`: the
// lines, one per hand-over ended, `feedback KEY #N recorded ...` or `feedback KEY refused: ...`. `env` gives the state
// root a moved state folder is noted under.
export function ingestFeedback({ project, state, run, found, forge, env, now }) {
  const lines = [];
  for (const [key, { state: issueState }] of found.states) {
    if (issueState !== 'running') continue;
    const start = latestStart(found, key);
    if (typeof start?.drop !== 'string') continue;
    const read = readDrop(start.drop, FEEDBACK_DROP);
    if (read.missing) continue;
    const id = handOverId(read.problem ?? read.value);
    if (readDrop(start.drop, FEEDBACK_RECEIPT).value?.hand_over === id) continue;
    const closed = closedFolder(start.drop);
    if (closed) {
      if (firstNotice(state, run, key, start.attempt)) lines.push(`feedback ${key} refused: ${closed}`);
      continue;
    }
    const noted = recordedNote(state, run, key, start.attempt);
    const taken = noted?.hand_over === id ? noted : takeIn({ project, state, run, key, start, read, branch: issueBranch(found, key), repository: found.init.repository, forge, env, now });
    if (taken.retry) continue;
    if (taken !== noted && taken.receipt.taken) noteRecorded(state, run, key, start.attempt, { hand_over: id, ...taken });
    const { unwritten, unremoved } = endHandOver(start.drop, { ...taken.receipt, hand_over: id });
    if (unwritten) {
      if (firstNotice(state, run, key, start.attempt)) lines.push(`feedback ${key} kept: ${unwritten}, so the next wait tries its receipt again`);
    } else if (!unremoved) lines.push(taken.line);
    else if (taken.receipt.taken) lines.push(`feedback ${key} refused: ${unremoved}, though the record of #${taken.receipt.pr} holds its read`);
    else lines.push(`${taken.line}; ${unremoved}`);
  }
  return lines;
}

// Why the gate cannot end a hand-over in the drop folder `drop`, or null: it must write the receipt there and remove the
// hand-over. Asked before any forge read or record write, so a folder that refuses both costs neither.
function closedFolder(drop) {
  try {
    accessSync(drop, constants.W_OK);
    return null;
  } catch (error) {
    return `the drop folder cannot be written, so the hand-over cannot be ended (${error.code ?? 'no code'})`;
  }
}

// Whether the gate says now that it cannot end the hand-over of attempt `attempt` of issue `key`: only the first time,
// which a marker in the run's own folder records, outside the session's sandbox. The folder may stay unwritable on every
// later pass, and a line there would end each driver's `wait` at once. A marker that cannot be written prints nothing,
// for the same reason.
function firstNotice(state, run, key, attempt) {
  try {
    writeFileSync(marker(state, run, `${key}.${attempt}`), '', { flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// The marker `name` of the run's own folder, its folder made first.
function marker(state, run, name) {
  const folder = path.join(runFolder(state, run), 'feedback-refused');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return path.join(folder, name);
}

// The last hand-over of attempt `attempt` of issue `key` the gate recorded, { hand_over, line, receipt }, beside the
// notice's marker: noted once it is recorded, before its receipt is tried. recordedNote gives it, or null. Accepted
// residual: one that cannot be noted, or a gate that stops between the record and the note, is recorded again by the
// next read when its receipt is missing too.
const RECORDED = (key, attempt) => `${key}.${attempt}.recorded`;
function noteRecorded(state, run, key, attempt, note) {
  try {
    writeFileSync(marker(state, run, RECORDED(key, attempt)), JSON.stringify(note), { mode: 0o600 });
  } catch {}
}
function recordedNote(state, run, key, attempt) {
  try {
    return JSON.parse(readFileSync(marker(state, run, RECORDED(key, attempt)), 'utf8'));
  } catch {
    return null;
  }
}

// Ends the hand-over in the drop folder `drop`: writes `receipt`, then removes the hand-over. {} once ended;
// { unwritten }, why the receipt cannot be written, with the hand-over left; or { unremoved }, why it cannot be removed.
function endHandOver(drop, receipt) {
  const unwritten = writeDrop(drop, receipt, FEEDBACK_RECEIPT);
  if (unwritten) return { unwritten };
  try {
    rmSync(path.join(drop, FEEDBACK_DROP), { force: true });
  } catch (error) {
    return { unremoved: `the hand-over cannot be removed from the drop folder (${error.code ?? 'no code'})` };
  }
  return {};
}

// The team's review.productFeedback.decidedBy for `pr` (teamDecider): { decidedBy }, { retry: true } when a forge call
// failed to answer, or { problem } when GitHub answered with a config that cannot be read.
function deciderOf(forge, pr, prefix) {
  let failed = false;
  const watched = (call) => (...args) => {
    try {
      return call(...args);
    } catch (error) {
      if (!notFound(error)) failed = true;
      throw error;
    }
  };
  try {
    return { decidedBy: teamDecider({ ...forge, repository: watched(forge.repository), contents: watched(forge.contents) }, pr, prefix) };
  } catch (error) {
    return failed ? { retry: true } : { problem: `the team's config cannot be read (${firstLine(error)})` };
  }
}

// One hand-over of issue `key`, read from its latest start's drop: { retry: true } while the forge or the record's lock
// cannot answer now, else { line, receipt }.
function takeIn({ project, state, run, key, start, read, branch, repository, forge, env, now }) {
  const refuse = (why) => ({ line: `feedback ${key} refused: ${why}`, receipt: { taken: false, why } });
  if (read.problem) return refuse(read.problem);
  const { handOver, problem } = checkHandOver(read.value);
  if (problem) return refuse(problem);
  if (handOver.run !== run || handOver.key !== key || handOver.attempt !== start.attempt) return refuse('the hand-over names another run, issue, or attempt');
  const pinned = `${repository.host}/${repository.owner}/${repository.name}`.toLowerCase();
  if (handOver.repository !== pinned) return refuse(`the read is of a pull request of another repository than the run's, ${pinned}`);
  const pull = ownPull({ forge, repository, branch, number: handOver.pr });
  if (pull.retry || pull.problem) return pull.retry ? pull : refuse(pull.problem);
  if (handOver.head !== pull.pr.head) return refuse(`the head moved: the read is of ${handOver.head.slice(0, 7)}, and the forge shows #${handOver.pr} at ${pull.pr.head.slice(0, 7)} now, so run diff and read it again`);
  const prefix = projectFolder(project.root);
  if (prefix === null) return refuse('git could not give the project\'s folder in the repository');
  const decider = deciderOf(forge, pull.pr, prefix);
  if (decider.retry) return decider;
  if (decider.problem) return refuse(decider.problem);
  const { decidedBy } = decider;
  const at = new Date(now).toISOString();
  let written;
  try {
    written = recordHandedRead({ state, root: stateRoot(env), pr: pull.pr, limited: pull.limited, handOver, decidedBy, at });
  } catch (error) {
    if (error?.code === LOCKED) return { retry: true };
    return refuse(`the record cannot be written (${firstLine(error)})`);
  }
  const count = `${written.items.length} item${written.items.length === 1 ? '' : 's'}`;
  return { line: `feedback ${key} #${handOver.pr} recorded ${count} at ${pull.pr.head.slice(0, 7)}, decided by ${decidedBy}`, receipt: { taken: true, pr: handOver.pr, head: pull.pr.head, items: written.items.length, decided_by: decidedBy } };
}

// The pull request `number` as the gate records it, from the forge alone: { pr: { repo, number, head, host, base }, limited }
// when it is the issue's own, open, in the pinned `repository`, from `branch`, and not from another repository;
// { problem } when the forge says it is not; { retry: true } when the forge cannot answer now.
function ownPull({ forge, repository, branch, number }) {
  const named = `${repository.owner}/${repository.name}`;
  let view;
  try {
    view = forge.change(String(number), VIEW, { repo: `${repository.host}/${named}` });
  } catch (error) {
    return changeNotFound(error) ? { problem: `the forge has no pull request #${number} in ${repository.host}/${named}` } : { retry: true };
  }
  const inRepository = repoName(view?.url) === named.toLowerCase() && hostOf(view.url)?.toLowerCase() === repository.host.toLowerCase();
  if (!inRepository) return { problem: `pull request #${number} is not in ${repository.host}/${named}` };
  if (view.isCrossRepository !== false || view.headRefName !== branch) return { problem: `pull request #${number} is not from the issue's branch ${branch}` };
  if (view.state !== 'OPEN') return { problem: `the forge says pull request #${number} is ${typeof view.state === 'string' ? view.state.toLowerCase() : 'not open'}` };
  if (typeof view.headRefOid !== 'string' || !SHA.test(view.headRefOid)) return { problem: `the forge gives no head commit for pull request #${number}` };
  const spelled = parseTarget(view.url);
  if (spelled.refusal || spelled.number !== number) return { problem: `the forge answered for no pull request #${number}` };
  let answer;
  try {
    answer = forge.pull(named, number, { host: repository.host });
  } catch {
    return { retry: true };
  }
  const limited = fromOutside(view.isCrossRepository, answer);
  if (limited === null) return { problem: `the forge did not say whether #${number} comes from outside the team` };
  if (typeof view.baseRefName !== 'string' || view.baseRefName === '') return { problem: `the forge gives no base branch for pull request #${number}` };
  return { pr: { repo: `${spelled.owner}/${spelled.name}`, number, head: view.headRefOid, host: repository.host, base: view.baseRefName }, limited };
}
