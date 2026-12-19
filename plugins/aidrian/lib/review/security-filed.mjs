// What full autonomy's stand-in asks of a security finding alone, beside the machinery it shares with the residuals
// (residual-filed.mjs, its SECURITY kind): no file a security flow selects, a citation code checks for each acceptance,
// and a follow-up issue of fixed text where the repository does not read as private. Each answer is why the stand-in may
// not go on, or null; whatever it cannot tell is a why, and a git read that fails throws. No why holds a finding's text or a path: a
// run may post it where it parks.

import { isObject } from '../fs.mjs';
// A cycle (pr-auto-merge.mjs → residual-filed.mjs → this file), benign while neither uses the other's exports as it loads.
import { signoffClassOf } from '../pr-auto-merge.mjs';
import { flowsFloor } from './merge-trust.mjs';

// The shortest quote a citation may give of a longer line: less, such as a brace, points at nothing.
const QUOTE_CHARS = 8;

// Why one of `findings` ({ id, file }, from the project's folder `prefix`) lies where a security flow of either branch's
// config (`policies`) may select it, or null. The flows are the ones a missing sign-off counts as `security` for
// (pr-auto-merge.mjs signoffClassOf), whoever signs them, matched as the merge matches the Human's flows
// (merge-trust.mjs flowsFloor): a flow changed content or the project's plan command may select matches any file. A file
// of such a flow the pull request deletes (`files`, the whole changed list) holds every finding, since the code of a
// finding may have moved out of it.
export function securityFlowProblem({ findings, policies, files, prefix }) {
  const configs = [policies.policy, policies.basePolicy].map((config) => {
    const { ignore, nonBehaviour, planCommand, flows } = config?.review ?? {};
    const classed = Object.entries(isObject(flows) ? flows : {}).filter(([id]) => signoffClassOf(config, id) === 'security');
    return { review: { ignore, nonBehaviour, planCommand, flows: Object.fromEntries(classed.map(([id, flow]) => [id, { ...flow, signoff: 'human' }])) } };
  });
  const selects = (file) => {
    const { flows, reasons } = flowsFloor({ files: [file], configs, prefix });
    const id = [...flows].find((each) => configs.some((config) => Object.hasOwn(config.review.flows, each)));
    return id === undefined ? null : `security flow ${id} (${reasons.get(id)})`;
  };
  for (const { id, file } of findings) {
    const flow = selects({ path: `${prefix}${file}`, changeType: 'MODIFIED' });
    if (flow) return `finding ${id} is in a file of ${flow}, which only the Human lets merge`;
  }
  for (const file of files.filter((each) => each.changeType === 'DELETED')) {
    const flow = selects(file);
    if (flow) return `the pull request deletes or moves a file of ${flow}, so whether a security finding's code came from it cannot be told`;
  }
  return null;
}

// The citation of one answer of the judge, { file, line, quote }, or null when it is not one.
export function citationOf(value) {
  if (!isObject(value) || typeof value.file !== 'string' || !Number.isSafeInteger(value.line) || value.line < 1 || typeof value.quote !== 'string') return null;
  const quote = value.quote.trim();
  return /[\p{L}\p{N}]/u.test(quote) && !/[\r\n]/u.test(quote) ? { file: value.file, line: value.line, quote } : null;
}

// Why the head's tree does not bear `findings` ({ id, file }) and `citations` ({ id, file, line, quote }) out, or null,
// each file from the project's folder `prefix`: every one is a regular file there, no link followed, and each quote
// stands on its line. `reads` is residual-filed.mjs gitDecisionReads.
export function headProblem({ reads, head, prefix, findings, citations = [] }) {
  const regular = new Set(reads.tree(head).filter((each) => each.mode.startsWith('100')).map((each) => each.path));
  const lost = findings.find(({ file }) => !regular.has(`${prefix}${file}`));
  if (lost) return `the file of finding ${lost.id} is no regular file at this head, so what it holds cannot be told`;
  for (const { id, file, line, quote } of citations) {
    const cites = `the citation for finding ${id} does not check:`;
    if (!regular.has(`${prefix}${file}`)) return `${cites} its file is no regular file at this head`;
    const content = reads.show(head, `${prefix}${file}`);
    const cited = content.includes(0) ? undefined : content.toString('utf8').split(/\r?\n/u)[line - 1]?.trim();
    if (!cited?.includes(quote)) return `${cites} its file does not hold the quote on the line it names`;
    if (quote !== cited && quote.length < QUOTE_CHARS) return `${cites} it quotes fewer than ${QUOTE_CHARS} characters of a longer line`;
  }
  return null;
}

// The whole text of a follow-up issue that files a security finding of pull request `pr` of `repo` on `host`, with the
// findings `ids`: { title, body, read }; or null where the forge says now that the repository is PRIVATE, which lets the
// session write it. `read` is false when the forge did not answer, which counts as not private. Nothing judges whether a
// text shows a finding: code builds this one, before the session files it, and compares it (issueProblem), for the writers
// and again at each merge. `review.publish.publicSecurity` changes nothing here: neither value ever posts a finding's text.
export function fixedIssue({ forge, repo, host, pr, ids }) {
  let visibility = null;
  try {
    visibility = forge.visibility(repo, { host });
  } catch {}
  if (visibility === 'PRIVATE') return null;
  return {
    title: `Follow-up of the review of #${pr}`,
    body: `The review of #${pr} left these findings unfixed: ${[...ids].sort().join(', ')}. What they say stays in the local review record, because this repository does not read as private.`,
    read: typeof visibility === 'string',
  };
}

// The words that tell a session to file `fixed` (fixedIssue), after "issue", or '' where it writes the text itself.
export const issueAsk = (fixed) => (fixed ? `, with exactly the title ${JSON.stringify(fixed.title)} and the body ${JSON.stringify(fixed.body)}, and nothing of a finding there or in a comment on it` : '');

// Why the issue `issue` (delegation.mjs followUp) is not exactly `fixed`, line endings and outer whitespace aside, or null.
export function issueProblem(issue, fixed) {
  const plain = (text) => text.replace(/\r\n/gu, '\n').trim();
  if (!fixed || (plain(issue.title) === fixed.title && plain(issue.body) === fixed.body)) return null;
  if (!fixed.read) return `issue ${issue.ref} holds more than the pull request and the ids, and whether the repository is private could not be read: running this once more is safe`;
  return `issue ${issue.ref} files a security finding on a repository that is not private, and holds other text than it may: file one new open issue${issueAsk(fixed)}, and tell the Human to delete ${issue.ref}, since an edited issue still shows what it held`;
}

// issueProblem as a writer gives it to followUp: with what to do next.
export const refusedIssue = (fixed) => (issue) => {
  const problem = issueProblem(issue, fixed);
  return problem && `${problem}. Nothing is recorded: run this again with the new issue`;
};
