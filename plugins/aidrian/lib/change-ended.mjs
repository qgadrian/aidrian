// Why a command that reads a pull request to answer about its branch's next commit has nothing to answer, or null:
// the pull request is merged or closed (docs/review.md#a-closed-pull-request). A closed pull request freezes its head,
// so a later push to its branch never becomes its head, gets no check run, and reaches no base; checks, a review round,
// or a ready wait read for it would answer about that frozen head, or about a commit it can never adopt.
// `view` is the forge's view with `state` and `headRefOid`; `branchHead` the commit the caller would otherwise answer for.

const ENDED = new Map([['MERGED', 'merged'], ['CLOSED', 'closed']]);

export function endedProblem(view, { branchHead = null } = {}) {
  const ended = ENDED.get(String(view?.state ?? '').toUpperCase());
  if (!ended) return null;
  const frozen = String(view?.headRefOid ?? '').slice(0, 9) || 'its last head';
  const number = Number.isInteger(view?.number) ? `#${view.number}` : 'the pull request';
  const branch = branchHead && !String(branchHead).startsWith(String(view?.headRefOid ?? '\0'))
    ? `; the branch is at ${String(branchHead).slice(0, 9)}, which it will never adopt` : '';
  return `pull request ${number} is ${ended}, and its head is frozen at ${frozen}${branch}. ${NEXT[ended]}`;
}

// What to do next. A merged pull request's own commits reached the base; a closed one's never did, so carrying only
// the commits after its head would drop its whole change.
const NEXT = {
  merged: 'A push to its branch reaches neither it nor its base: carry commits made after it in a new pull request from the current base.',
  closed: 'A push to its branch reaches neither it nor its base: reopen it, or carry every commit of its branch the base lacks, '
    + 'its own included, in a new pull request from the current base.',
};
