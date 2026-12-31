// Why a command that reads a pull request to answer about its branch's next commit has nothing to answer, or null:
// the pull request is merged or closed (docs/review.md#a-closed-pull-request). A merged pull request freezes its head
// for good, and a closed one while it stays closed, so a later push to its branch does not become its head, gets no
// check run, and reaches no base; checks, a review round, or a ready wait read for it would answer about that frozen
// head, or about a commit it does not adopt.
// `view` is the forge's view with `state` and `headRefOid`; `branchHead` the commit the caller would otherwise answer for.

const ENDED = new Map([['MERGED', 'merged'], ['CLOSED', 'closed']]);

export function endedProblem(view, { branchHead = null } = {}) {
  const ended = ENDED.get(String(view?.state ?? '').toUpperCase());
  if (!ended) return null;
  const { frozen, adopt, next } = WORDS[ended];
  const at = String(view?.headRefOid ?? '').slice(0, 9) || 'its last head';
  const number = Number.isInteger(view?.number) ? `#${view.number}` : 'the pull request';
  const branch = branchHead && !String(branchHead).startsWith(String(view?.headRefOid ?? '\0'))
    ? `; the branch is at ${String(branchHead).slice(0, 9)}, which it ${adopt}` : '';
  return `pull request ${number} is ${ended}, and its head is frozen${frozen} at ${at}${branch}. ${next}`;
}

// How long the head stays frozen, and what to do next. A merged pull request's own commits reached the base; a closed
// one's never did, so carrying only the commits after its head would drop its whole change, and reopening it ends the freeze.
const WORDS = {
  merged: {
    frozen: '', adopt: 'will never adopt',
    next: 'A push to its branch reaches neither it nor its base: carry commits made after it in a new pull request from the current base.',
  },
  closed: {
    frozen: ' while it stays closed', adopt: 'does not adopt while closed',
    next: 'A push to its branch reaches neither it nor its base: reopen it, or carry every commit of its branch the base lacks, '
      + 'its own included, in a new pull request from the current base.',
  },
};
