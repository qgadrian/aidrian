// Only the Human's flow sign-offs. No switch, review outcome, or host capability grants a merge here.
import { strictConfigFromText } from './config.mjs';
import { forgeFor } from './forges/index.mjs';
import { knownPrefix, withGitFacts } from './git.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { branchPolicies, holdOf, readView, scopedReview, signoffClassOf, signoffInputs, VIEW_FIELDS, wholeFiles } from './pr-auto-merge.mjs';
import { pinnedRepository } from './project-run.mjs';
import { strictConfigPathIn } from './project.mjs';
import { signoffHost } from './remotes.mjs';
import { FLOW_ID } from './review/config.mjs';
import { KNOWN_CHANGES, signoffVerdict } from './review/merge-trust.mjs';
import { recordProblem, withOwnRecords } from './review/state.mjs';
import { heldElsewhere } from './rules/github/merge-review.mjs';

// branchPolicies can fall back to defaults. Check its exact inputs, without a second forge read.
function completePolicies(policies, base, prefix) {
  for (const ref of new Set([policies.main, base])) {
    const read = (name) => policies.texts.find(({ branch, file }) => branch === ref && file === prefix + name)?.text;
    const file = strictConfigPathIn(read);
    const text = read(file);
    if (typeof text !== 'string') return false;
    strictConfigFromText(text, file, () => true);
  }
  return true;
}

function status(argv, project, { forge = forgeFor(project.root), held = () => holdOf(sessionIdentity(process.env).session) }) {
  const [target, flag, head, json] = argv;
  const unverified = (why) => ({ signoffs: 'unverified', why });
  if (argv.length !== 4 || !/^[1-9]\d*$/u.test(target) || !Number.isSafeInteger(Number(target)) ||
      flag !== '--head' || !/^[a-f0-9]{40}$/u.test(head) || json !== '--json') {
    return unverified('expected signoff-status PR --head FULL_SHA --json');
  }
  const view = forge.change(target, VIEW_FIELDS);
  const pr = readView(view);
  const pin = pinnedRepository(project);
  if (typeof pr === 'string' || !pin || pr.number !== Number(target) || signoffHost(view.url, pr.repo, pr.number) !== pr.host ||
      pr.repo !== `${pin.owner}/${pin.name}`.toLowerCase() ||
      pr.host !== pin.host.toLowerCase() || heldElsewhere(held(), pr)) {
    return unverified('cannot confirm the pull request in this checkout and session');
  }
  if (pr.head !== head || !pr.baseOid) return unverified('head moved or base commit unavailable');
  const identity = { host: pr.host, repo: pr.repo, pr: pr.number, head, base: pr.base };
  const prefix = knownPrefix(project.root);
  if (prefix === null) return unverified('unknown project folder');
  const policies = branchPolicies(forge, pr, prefix);
  if (!completePolicies(policies, pr.base, prefix)) return unverified('incomplete branch policy');
  const listed = wholeFiles(forge, pr);
  if (typeof listed === 'string' || !listed.files.length || listed.files.length !== listed.changedFiles ||
      pr.files.length > pr.changedFiles || new Set(pr.files.map((file) => file.path)).size !== pr.files.length ||
      new Set(listed.files.map((file) => file.path)).size !== listed.files.length ||
      listed.files.some(({ path, changeType }) => !KNOWN_CHANGES.has(changeType) || !path.startsWith(prefix) ||
        path.split('/').some((part) => !part || part === '.' || part === '..'))) {
    return unverified('incomplete or out-of-project file list');
  }
  if (recordProblem(project, pr.number)) return unverified('unreadable review record');
  // The record this check rests on is read from files this user owns alone, and a file of another user refuses the
  // check rather than counting as no record: this says whether the Human's sign-offs are in, so it may rest on no file
  // another account could have put there or swapped in after the check above.
  const [state, refusedRecord] = withOwnRecords(() => scopedReview(project, pr));
  if (refusedRecord) return unverified('review record file of another user');
  const list = state?.signoffable;
  if (state?.repo !== pr.repo || state.pr !== pr.number || list?.head !== head || !Array.isArray(list.flows) ||
      !list.flows.every((id) => typeof id === 'string' && FLOW_ID.test(id))) {
    return unverified('no complete flow list for this reviewed head');
  }
  const inputs = signoffInputs(pr, listed, policies, prefix, state, { strict: true });
  if (inputs.signoffs.problem) return unverified('unreadable sign-off store');
  // The store is keyed by owner/name and number, not host. Never count an unbound or foreign approval,
  // or turn uncertainty about a required flow into a request for a new sign-off.
  // Strict store validation accepts either hex case. Only approvals of this commit can be ambiguous.
  const entries = Object.fromEntries(Object.entries(inputs.signoffs.flows)
    .filter(([, entry]) => entry.head.toLowerCase() === head)
    .map(([id, entry]) => [id, { ...entry, head }]));
  const flows = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.host === pr.host));
  const missing = signoffVerdict({ ...inputs, signoffs: { flows } });
  if (missing?.unsigned.some((id) => Object.hasOwn(entries, id) && !Object.hasOwn(flows, id))) {
    return unverified('required sign-off belongs to an unknown or different forge host');
  }
  const now = forge.change(target, 'number,url,headRefOid,baseRefName,baseRefOid');
  if (now?.url !== view.url || now.number !== pr.number || now.headRefOid !== head ||
      now.baseRefName !== pr.base || now.baseRefOid !== pr.baseOid) {
    return unverified('pull request changed or became unavailable during the sign-off check');
  }
  if (!missing) return { ...identity, signoffs: 'clear' };
  const { flow, unsigned } = missing;
  const security = inputs.configs.some((policy) => signoffClassOf(policy, unsigned) === 'security');
  return { ...identity, signoffs: 'pending', flow, unsigned, signoffClass: security ? 'security' : 'product' };
}

export function runSignoffStatus(argv, project, options = {}) {
  let result;
  try {
    result = withGitFacts(() => status(argv, project, options));
  } catch {
    result = { signoffs: 'unverified', why: 'could not read or validate sign-off evidence' };
  }
  (options.out ?? console).log(JSON.stringify(result));
  return { clear: 0, pending: 1, unverified: 3 }[result.signoffs];
}
