// The run's gate takes in the product feedback an issue's session handed over (lib/feedback-handover.mjs), as the driver's
// `wait` reads the running issues (lib/project-run-gate.mjs waitPass), and records it outside the session's sandbox,
// which grants no feedback folder (docs/config.md#in-an-issue-session). So a pull request whose feedback holds nothing
// owed leaves draft with no person.
//
// What the gate trusts, and from where:
//   - From the hand-over: the pull request's number, and each product-manager item's title and kind; and, only where the
//     team lets the product manager decide, each item's verdict and each re-check of a fix. checkHandOver keeps nothing
//     else, so a session's `by`, head, or `limited` is dropped before any read.
//   - From the forge: that the pull request is the issue's own, open, in the pinned repository, from the issue's branch,
//     and not from another repository; its head; whether it comes from outside the team (`limited`), by the reads and rule
//     of `aidrian pr resolve` (pr-resolve.mjs fromOutside); and review.productFeedback.decidedBy, from GitHub's config at
//     the default branch and the base (pr-product-feedback.mjs teamDecider).
//   - The record's own merge (pr-product-feedback.mjs recordHandedRead): every earlier item stays, none lowers its kind,
//     a verdict is written as the product manager's (`by: product-manager`, `via: hand-over`), never the Human's, and
//     never over the Human's answer. With the opt-in off, no verdict or re-check is written, so the session's data
//     answers nothing.
// A forge that cannot answer now leaves the hand-over for the next read; anything else ends it, taken in or refused, with
// a receipt in the drop folder for the session and one line for the driver.

import { rmSync } from 'node:fs';
import path from 'node:path';

import { readDrop, writeDrop } from './drop-file.mjs';
import { checkHandOver, FEEDBACK_DROP, FEEDBACK_RECEIPT } from './feedback-handover.mjs';
import { changeNotFound } from './forges/index.mjs';
import { LOCKED } from './jsonl.mjs';
import { recordHandedRead, teamDecider } from './pr-product-feedback.mjs';
import { fromOutside, parseTarget, projectFolder } from './pr-resolve.mjs';
import { issueBranch, SHA } from './project-run.mjs';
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
    const taken = takeIn({ project, state, run, key, start, read, branch: issueBranch(found, key), repository: found.init.repository, forge, env, now });
    if (taken.retry) continue;
    rmSync(path.join(start.drop, FEEDBACK_DROP), { force: true });
    writeDrop(start.drop, taken.receipt, FEEDBACK_RECEIPT);
    lines.push(taken.line);
  }
  return lines;
}

// One hand-over of issue `key`, read from its latest start's drop: { retry: true } while the forge or the record's lock
// cannot answer now, else { line, receipt }.
function takeIn({ project, state, run, key, start, read, branch, repository, forge, env, now }) {
  const refuse = (why) => ({ line: `feedback ${key} refused: ${why}`, receipt: { taken: false, why } });
  if (read.problem) return refuse(read.problem);
  const { handOver, problem } = checkHandOver(read.value);
  if (problem) return refuse(problem);
  if (handOver.run !== run || handOver.key !== key || handOver.attempt !== start.attempt) return refuse('the hand-over names another run, issue, or attempt');
  const pull = ownPull({ forge, repository, branch, number: handOver.pr });
  if (pull.retry || pull.problem) return pull.retry ? pull : refuse(pull.problem);
  const prefix = projectFolder(project.root);
  if (prefix === null) return refuse('git could not give the project\'s folder in the repository');
  let decidedBy;
  try {
    decidedBy = teamDecider(forge, pull.pr, prefix);
  } catch {
    return { retry: true };
  }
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
