// The head a review step reviews. The forge can report the commit a push built on for a while after the push, and a
// step that reviewed that commit re-served its round's result and findings as if the push had not happened. So when
// this checkout's branch tracks the pull request's branch on a remote of its head repository, two local facts win over
// a stale report, the same rule `aidrian pr await-review` follows: an upstream commit the reported head is a strict
// ancestor of is the pull request's real head, and a local commit past that one is work not pushed yet, which the step
// names instead of reviewing the older head. The URL git fetches from, after any `insteadOf` rewrite, and every URL it
// pushes to, after any `pushurl` or `pushInsteadOf`, must name the head repository on the pull request's own host: the same owner and name on another host, or in a folder on disk, is
// another repository. A checkout on any other
// branch, such as one stacked on the pull request, or tracking a branch of the same name in another repository, such as
// a fork's, reads the report. So does one whose pull request names no head repository, as a deleted fork's does, or
// whose remote still names a renamed one, or reaches the host through an SSH config alias.

import { remoteIdentity } from '../forges/index.mjs';
import { runGit } from '../git.mjs';
import { hostOf } from '../remotes.mjs';
import { isAncestor } from './diff.mjs';

const line = (root, args) => {
  const result = runGit(args, root);
  return result.status === 0 ? result.stdout.trim() || null : null;
};

// Whether `remote` fetches from and pushes to only URLs that `names(url)` accepts, through `run(args)`, one git call
// returning its trimmed output or null. A push updates the tracking ref after pushing to the push URLs, which
// `remote.<name>.pushurl` or `url.<base>.pushInsteadOf` can point at another repository, so the tracking ref names the
// head repository's commit only when every one of them, `git remote get-url --push --all`, names that repository too.
// Both readers of the pushed head, this step and `aidrian pr await-review`'s pushedHead, ask this one rule.
export function remoteNamesOnly(run, remote, names) {
  const fetch = remote ? run(['remote', 'get-url', remote]) : null;
  const pushes = fetch ? run(['remote', 'get-url', '--push', '--all', remote])?.split('\n') ?? [] : [];
  return Boolean(fetch) && names(fetch) && pushes.length > 0 && pushes.every((url) => names(url.trim()));
}

// Whether checked-out branch `local` tracks `branch` on a remote whose URLs name `headRepo` (`host/owner/name`). The
// URLs are the ones git fetches from and pushes to, after `url.<base>.insteadOf` and `pushInsteadOf`, as
// `aidrian pr await-review`'s pushedHead reads them, and remoteIdentity reads each: a network remote alone, with its host.
function tracksHead(root, local, branch, headRepo) {
  if (line(root, ['config', `branch.${local}.merge`]) !== `refs/heads/${branch}`) return false;
  const remote = line(root, ['config', `branch.${local}.remote`]);
  const names = (url) => {
    const identity = remoteIdentity(url);
    return Boolean(identity) && `${identity.host}/${identity.path}` === headRepo.toLowerCase();
  };
  return remoteNamesOnly((args) => line(root, args), remote, names);
}

// { head, unpushed? }: `head` is the commit to review, `unpushed` this checkout's HEAD when it is past that commit.
// `headRepo` is the pull request's head repository as `host/owner/name` (headRepoOf), or null when the forge names none.
export function headToReview(root, reported, branch, headRepo) {
  const local = branch && headRepo ? line(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : null;
  if (!local || !tracksHead(root, local, branch, headRepo)) return { head: reported };
  const ahead = (from, to) => Boolean(from && to) && from !== to && isAncestor(root, from, to);
  const upstream = line(root, ['rev-parse', '--verify', '--quiet', '@{u}']);
  const head = ahead(reported, upstream) ? upstream : reported;
  const checkedOut = line(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return ahead(head, checkedOut) ? { head, unpushed: checkedOut } : { head };
}

// The pull request's head repository as `host/owner/name`: the host of its `url`, `headRepositoryOwner.login`, and
// `headRepository.name`, or null when any is missing: a deleted fork's pull request has no `headRepository`.
export function headRepoOf(info) {
  const host = typeof info?.url === 'string' ? hostOf(info.url) : null;
  const part = (value) => typeof value === 'string' && value !== '' && !value.includes('/');
  const owner = info?.headRepositoryOwner?.login;
  const name = info?.headRepository?.name;
  return host && part(owner) && part(name) ? `${host}/${owner}/${name}` : null;
}
