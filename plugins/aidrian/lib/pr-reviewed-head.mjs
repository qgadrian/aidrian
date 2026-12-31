// `aidrian pr reviewed-head PR [--repo [HOST/]OWNER/NAME]`: whether this machine's review record certifies the pull request's
// current head, the first step before `gh pr ready` (pr-product-feedback/references/in-a-flow.md). CI green and a
// reviewed head are different facts, and `aidrian pr checks` reads only the first. Read-only.
// Exit 0 when the record certifies a review of the head (pr-auto-merge.mjs coverageProblem): its last outcome on the head
// is `received` or `none_needed`, or `round_limit` after a pass completed on it; 2 for any other outcome, another head, or no
// record; 3 on a usage error or a read that fails.

import { forgeFor } from './forges/index.mjs';
import { coverageProblem, scopedReview } from './pr-auto-merge.mjs';
import { repoName } from './review-gate.mjs';
import { recordProblem, withOwnRecords } from './review/state.mjs';

const USAGE = 'usage: aidrian pr reviewed-head PR [--repo [HOST/]OWNER/NAME]';
const SHA = /^[0-9a-f]{40}$/u;

export function runReviewedHead(argv, project, { forge = forgeFor(project.root), log = console.log, error = console.error } = {}) {
  const [target, flag, given, ...rest] = argv;
  if (!/^#?[1-9]\d*$/u.test(target ?? '') || rest.length || (flag !== undefined && (flag !== '--repo' || !given))) {
    error(`aidrian pr reviewed-head: ${USAGE}`);
    return 3;
  }
  const fail = (why) => {
    error(`aidrian pr reviewed-head: ${why}`);
    return 3;
  };
  let view;
  try {
    view = forge.change(target.replace(/^#/u, ''), 'number,url,headRefOid', { repo: given ?? null });
  } catch (failure) {
    return fail(`could not read the pull request with gh (${String(failure?.message ?? failure).split('\n')[0]})`);
  }
  const repo = repoName(view?.url ?? null);
  if (!Number.isInteger(view?.number) || !repo || !SHA.test(view?.headRefOid ?? '')) return fail('gh returned no number, URL, or full head commit');
  const unreadable = recordProblem(project, view.number);
  if (unreadable) return fail(unreadable);
  const [state, refused] = withOwnRecords(() => scopedReview(project, { number: view.number, repo }));
  if (refused) return fail('a review record file belongs to another user');
  const head = view.headRefOid;
  const problem = coverageProblem(state, head);
  if (problem) {
    log(`not covered: pull request #${view.number} is at ${head.slice(0, 7)}, and ${problem}. Run a review round on this head before \`gh pr ready\`.`);
    return 2;
  }
  log(`covered: the review record certifies head ${head.slice(0, 7)} of pull request #${view.number} (\`${state.outcome.status}\`)`);
  return 0;
}
