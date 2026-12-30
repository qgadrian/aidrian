// The repositories a checkout's remotes name, as `owner/name`. It loads no forge, so a hook that only asks which
// repository a checkout is pays for no gh; lib/review-gate.mjs re-exports these for its own callers.

import { readOriginUrl, readRemoteUrls } from './git.mjs';
import { normalizeRemote } from './project.mjs';

// `owner/name`, lower-cased, from any spelling gh takes: `[HOST/]OWNER/REPO`, a URL, a `.git` suffix; or null. A `.`
// or `..` owner or name is no repository: `../x` would otherwise match a remote at a path such as `/tmp/a/../x`.
export function repoName(value) {
  if (typeof value !== 'string') return null;
  const parts = normalizeRemote(value.replace(/\/(?:pull|issues)\/.*$/u, '')).toLowerCase().split('/').filter(Boolean);
  const name = parts.slice(-2);
  return name.length === 2 && !name.some((part) => part === '.' || part === '..') ? name.join('/') : null;
}

// The host of a forge URL, such as a pull request's, or null when it is no URL.
export function hostOf(url) {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

// The repository a `--repo` value names, as `owner/name`: the first step of every command's resolution of its pull
// request's repository (lib/review-gate.mjs prRepo), and all of it a hook reads, since a hook reads no forge. A value
// that is not OWNER/NAME throws.
export function givenRepo(given) {
  const name = repoName(given);
  if (!name) throw new Error(`--repo ${given} is not OWNER/NAME`);
  return name;
}

// Whether `text` names pull request `pr` of `repo` as `owner/name#pr`, with no word, path, or URL glued before it and no
// digit after it. The rules read a question with it, and `aidrian pr delegate` a follow-up issue.
export const namesChange = (text, repo, pr) => new RegExp(`(?<![\\w./-])${repo.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}#${pr}(?!\\d)`, 'iu').test(text);

// ` --repo <repo>` for a command aidrian prints about pull request repository `repo`, when a remote of this checkout
// names another repository, as a fork's only one does, else ''. There the sign-off and round-raise rules count the Human's
// answer only on a command that names its repository (lib/rules/review-signoff.mjs approvalTarget), so the printed command
// runs as it is on the Human's answer, and acts on the repository it was printed for rather than the forge's default.
// `options` are the git read's, such as a hook's bounded `timeout`.
export const repoFlag = (project, repo, options) =>
  (typeof repo === 'string' && repo !== '' && remoteRepos(project, options).some((each) => each !== repoName(repo)) ? ` --repo ${repo}` : '');

// This repository's `owner/name`, from its origin, or null. `options` are the git read's, such as a hook's bounded
// `timeout`, as repoFlag's are.
export function originRepo(project, options) {
  const { status, stdout } = readOriginUrl(project.root, options);
  return status === 0 ? repoName(stdout) : null;
}

// The names of this checkout's remotes whose URL names repository `repo`, in git's order, or [] when none does or git
// cannot answer. A remote name may hold dots: `remote.<name>.url` is split at its last `.url`.
export function remotesNaming(project, repo, options) {
  const target = repoName(repo);
  if (target === null) return [];
  const { status, stdout } = readRemoteUrls(project.root, options);
  if (status !== 0) return [];
  return stdout.split('\n').flatMap((line) => {
    const match = /^remote\.(.+)\.url (.*)$/u.exec(line);
    return match && repoName(match[2]) === target ? [match[1]] : [];
  });
}

// The `owner/name` of every remote of this checkout, so a fork's parent counts with its origin. Empty when it has none.
export function remoteRepos(project, options) {
  const { status, stdout } = readRemoteUrls(project.root, options);
  if (status !== 0) return [];
  return stdout.split('\n').map((line) => repoName(line.slice(line.indexOf(' ') + 1))).filter(Boolean);
}

// The placeholder for the strategy flag of a merge command a message names where the team's github.autoMerge.strategy
// is not read: gh refuses a merge with none, outside a merge queue, when it cannot ask.
export const STRATEGY_FLAG = '<the team\'s strategy flag, such as --squash>';

// The merge command a message names for pull request `pr` at `head`, by its URL on the host and in the repository
// `where` (`host/owner/name`), each a placeholder when unknown: gh merges where the URL says, whatever its config, the
// checkout's remotes, or the shell say, the form a session no Human attends must use (merge-review.mjs unattendedProblem).
export function mergeHint({ where = null, pr = null, head = null }) {
  return `gh pr merge https://${where ?? '<host>/<owner>/<name>'}/pull/${pr ?? '<PR>'} ${STRATEGY_FLAG} --match-head-commit ${head ?? '<the 40-character head>'}`;
}

// A host gh may reach, with a port for an enterprise one, and one owner or repository name as GitHub allows it.
const HOST_PART = '[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\\d{1,5})?';
const NAME_PART = '[A-Za-z0-9._-]+';
const PULL_URL = new RegExp(`^https://(${HOST_PART})/(${NAME_PART})/(${NAME_PART})/pull/(\\d+)/?$`, 'u');
const SELECTOR = new RegExp(`^(?:https://(${HOST_PART})/(${NAME_PART})/(${NAME_PART})/?|(?:(${HOST_PART})/)?(${NAME_PART})/(${NAME_PART}))$`, 'u');
const dotted = (...parts) => parts.some((part) => part === '.' || part === '..');
// The host gh takes from a URL: its hostname with no port, a leading lowercase `www.` dropped, then lower-cased.
const urlHost = (host) => host.replace(/:\d+$/u, '').replace(/^www\./u, '').toLowerCase();

// The pull request a URL names, { host, owner, name, number }, the host as gh takes it (urlHost), or null unless the URL is in the one
// form gh and the merge guard read alike: `https://<host>/<owner>/<name>/pull/<digits>`, an optional trailing slash, and
// nothing else. A percent escape, a backslash, a dot segment, userinfo, another segment, a query, or a fragment is null:
// gh resolves a pull request from the URL's decoded path, which such a URL may make another than the one its text shows.
export function pullUrl(text) {
  const match = typeof text === 'string' ? PULL_URL.exec(text) : null;
  if (!match || dotted(match[2], match[3]) || Number(match[4]) < 1) return null;
  return { host: urlHost(match[1]), owner: match[2], name: match[3], number: Number(match[4]) };
}

// For sign-off provenance the forge URL must bind the exact repository and number, without a host rewrite.
export function signoffHost(url, repo, pr) {
  const pull = pullUrl(url);
  if (!pull || pull.number !== pr || `${pull.owner}/${pull.name}`.toLowerCase() !== repo.toLowerCase()) return null;
  return url.split('/')[2].toLowerCase() === pull.host ? pull.host : null;
}

// A selector's host gh may rewrite, once or twice (its URL read, then its repository's): any upper-case letter, a
// port, or a `www.` prefix in any case. Such a spelling is refused rather than its rewrite guessed.
const reshapedHost = (host) => /[A-Z:]/u.test(host) || /^www\./iu.test(host);

// The repository a gh selector names, `-R` or GH_REPO, { host, owner, name }, its host null when it names none, or null
// unless it is in a form gh and the merge guard read alike: `OWNER/NAME`, `HOST/OWNER/NAME`, or `https://HOST/OWNER/NAME`
// with an optional trailing slash, each name as GitHub allows it, and a host in lower case with no port and no `www.`.
export function repoSelector(text) {
  const match = typeof text === 'string' ? SELECTOR.exec(text) : null;
  if (!match) return null;
  const [host, owner, name] = match[2] ? [match[1], match[2], match[3]] : [match[4] ?? null, match[5], match[6]];
  return dotted(owner, name) || (host !== null && reshapedHost(host)) ? null : { host, owner, name };
}
