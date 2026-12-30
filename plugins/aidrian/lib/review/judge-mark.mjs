// The grammar of a stand-in judge's brief mark, and the two kinds of stand-in it names. A leaf of the review stand-in
// (residual-filed.mjs), which re-exports every name here, so each stays one definition and one object: the merge gate
// reads a kind by object identity and by its stored `type` pattern, so a second copy of RESIDUALS, SECURITY or STAND_INS
// would read as another kind, and a second MARK or readJudgeMark as another grammar.
//
// It is a module of its own so a hook can read a mark without loading the stand-in's graph: forges/index.mjs,
// pr-auto-merge.mjs, review/state.mjs and project-run-guard.mjs are every one of them reachable from
// residual-filed.mjs and from none of them does a hook learn which pull request and head a mark names.
// Its only import outside node's own is `repoName` (remotes.mjs), which loads no forge either.
//
// What it does not claim: this is a leaf of the stand-in, not of the plugin. `remotes.mjs` reaches `project.mjs` and so
// `config-local.mjs` and `decisions.mjs`, and the Stop hook loads those anyway through `config.mjs`, so they cost that
// path nothing. The unreachable set above is what the move buys, and a transitive walk in
// test/judge-row-confined.test.mjs holds it.

import { repoName } from '../remotes.mjs';

export const RESIDUAL_FILED = 'residual-filed';
// The two kinds of stand-in. `judge` is the judge's agent, the plugin's or a project's, whose name a host gives in the
// dispatch log as `type`; `accepts` the word of an acceptance; `label` a label of the issue beside SUBSTITUTE_LABEL.
export const RESIDUALS = Object.freeze({ kind: RESIDUAL_FILED, name: 'residual', noun: 'residuals', flag: '', judge: 'product-manager', type: /^(?:aidrian[:-])?product-manager$/u, accepts: 'accept', label: null });
export const SECURITY = Object.freeze({ kind: 'security-filed', name: 'security', noun: 'security findings', flag: ' --security', judge: 'security-engineer', type: /^(?:aidrian[:-])?security-engineer$/u, accepts: 'acceptable', label: 'security' });
// The security kind first: the gate names one route at a time, and a refusal there leaves no other judge to spend.
export const STAND_INS = Object.freeze([SECURITY, RESIDUALS]);

// The brief's first line: the dispatch log keeps it as the row's `brief_mark` (dispatch-rows.mjs briefMark).
export const judgeMark = (kind, repo, pr, head) => `${kind.name}-judge ${String(repo).toLowerCase()}#${pr} ${String(head).toLowerCase()}`;

// What judgeMark spells, and nothing else: the kind's own name, one `owner/name` repository, a pull request number with
// no leading zero and within a safe integer, and a 40- or 64-hex lower-case head.
const MARK = /^([a-z]+)-judge ([\w.-]+\/[\w.-]+)#([1-9]\d{0,14}) ((?:[0-9a-f]{40}|[0-9a-f]{64}))$/u;

// What a judge's mark names, { kind, repo, pr, head }, or null for any other text.
export function readJudgeMark(mark) {
  const [, name, repo, number, head] = MARK.exec(mark ?? '') ?? [];
  const kind = STAND_INS.find((each) => each.name === name);
  if (!kind || repoName(repo) !== repo) return null;
  const pr = Number(number);
  return judgeMark(kind, repo, pr, head) === mark ? { kind, repo, pr, head } : null;
}
