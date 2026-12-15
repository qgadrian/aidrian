// What a project run's issue session hands its run's gate of a pull request's product feedback: the product-manager read
// alone, as data in its attempt's drop folder, which the gate records outside the session's sandbox
// (lib/project-feedback.mjs). docs/config.md#in-an-issue-session describes the hand-over.
//
// The session writes it (`aidrian pr product-feedback record` in an issue session), through checkHandOver, and the gate reads
// it again as untrusted, through the same check: it keeps the run, the issue, the attempt, the pull request's number, the
// repository, head, and base branch the read is of, its time, each item's title and kind, and, for the team's
// product-manager opt-in alone (review.productFeedback.decidedBy), each item's verdict and each re-check of a fix. Any other field, such as an answer's
// `by` or `limited`, is dropped, so no session data can name the Human or move what the post rule trusts; the gate records
// a verdict as the product manager's, and drops it with the opt-in off. The repository, head, and base only refuse a
// hand-over that is not of what the forge shows now, and are never recorded: the record takes the forge's.

import { createHash } from 'node:crypto';

import { decisionProblem, FINAL } from './audits.mjs';
import { cleanTitle, KINDS, PRODUCT_MANAGER } from './feedback-record.mjs';
import { isObject } from './fs.mjs';

// The hand-over, and the gate's receipt of it, each in the attempt's drop folder.
export const FEEDBACK_DROP = 'product-feedback.json';
export const FEEDBACK_RECEIPT = 'product-feedback-taken.json';
// The most items one hand-over gives.
export const MAX_ITEMS = 50;
// The decisions a verdict may take: FINAL, without `covered`, which no finding takes. `decided` is never final.
const VERDICTS = FINAL.filter((decision) => decision !== 'covered');
const RECHECKS = ['confirmed', 'reopened'];
const ITEM_ID = /^PF[1-9]\d*$/u;
// The longest text a verdict keeps in each field.
const TEXT_LIMIT = 300;
const REPOSITORY = /^[^\s/]{1,255}(?:\/[^\s/]{1,255}){2}$/u;
const HEAD = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const BASE = /^[^\s\p{C}]{1,255}$/u;
const RUN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const KEY = /^(?:[A-Z][A-Z0-9]{0,15}-)?[1-9][0-9]{0,8}$/u;

// Which hand-over `value`, the parsed file, is: the hash its receipt names, so a receipt ends that hand-over alone.
export const handOverId = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);

// `value`, the parsed receipt, when it is a whole receipt of the hand-over `id` (handOverId), else null: taken, with what
// the record holds, or refused, with why. Anything less answers nothing, for the session or the gate.
export function receiptOf(value, id) {
  if (!isObject(value) || value.hand_over !== id) return null;
  const { taken, pr, head, base, items, decided_by: decider, why } = value;
  if (taken === false) return typeof why === 'string' && why ? value : null;
  return taken === true && Number.isInteger(pr) && matches(HEAD, head) && matches(BASE, base) && Number.isInteger(items) && ['human', PRODUCT_MANAGER].includes(decider) ? value : null;
}

// A verdict as the gate keeps it: { decision, reason, issue, url, doc }, each text one clean line, or { problem }. No `by`:
// the gate records it as the product manager's.
function checkVerdict(given) {
  if (!isObject(given)) return { problem: 'a verdict is { decision, reason, issue, url, doc }' };
  const text = (value) => (typeof value === 'string' && cleanTitle(value) ? [...cleanTitle(value)].slice(0, TEXT_LIMIT).join('') : null);
  const verdict = { decision: given.decision, reason: text(given.reason), issue: text(given.issue), url: text(given.url), doc: text(given.doc) };
  if (!VERDICTS.includes(verdict.decision)) return { problem: `a verdict's decision is one of ${VERDICTS.join(', ')}` };
  const problem = decisionProblem({ ...verdict, by: PRODUCT_MANAGER });
  return problem ? { problem: `a verdict: ${problem}` } : { verdict };
}

// The hand-over `value` as the gate keeps it: { handOver: { run, key, attempt, pr, repository, head, base, at, items, rechecks, none_found } }
// with `items` a list of { source, title, kind, verdict }, each title once at its highest kind, `verdict` null when none is given, and
// `rechecks` a list of { id, outcome }, or { problem }. Its own output passes unchanged, so the session writes just that.
// Every hand-over is a read of the whole diff: it lists what it found, or says `none_found: true`, beside any re-checks.
export function checkHandOver(value) {
  if (!isObject(value)) return { problem: 'the hand-over is not a JSON object' };
  const { run, key, attempt, pr, repository, head, base, at } = value;
  if (!matches(RUN, run) || !matches(KEY, key) || !Number.isInteger(attempt) || attempt < 1) return { problem: 'the hand-over names no run, issue, or attempt' };
  if (!Number.isInteger(pr) || pr < 1 || pr > 1e9) return { problem: 'the hand-over names no pull request number' };
  if (!matches(REPOSITORY, repository)) return { problem: 'the hand-over names no repository its read is of' };
  if (!matches(HEAD, head)) return { problem: 'the hand-over names no head commit its read is of' };
  if (!matches(BASE, base)) return { problem: 'the hand-over names no base branch its read is of' };
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return { problem: 'the hand-over names no time' };
  const given = value.items ?? [];
  if (!Array.isArray(given) || given.length > MAX_ITEMS) return { problem: `"items" is not a list of at most ${MAX_ITEMS}` };
  const kept = new Map();
  for (const item of given) {
    const title = isObject(item) && typeof item.title === 'string' ? cleanTitle(item.title) : '';
    if (!title || item.source !== PRODUCT_MANAGER || !KINDS.includes(item.kind)) {
      return { problem: `an item is { source: "${PRODUCT_MANAGER}", title, kind, verdict? }, with kind one of ${KINDS.join(', ')}` };
    }
    const checked = item.verdict === undefined || item.verdict === null ? { verdict: null } : checkVerdict(item.verdict);
    if (checked.problem) return { problem: `${JSON.stringify(title)}: ${checked.problem}` };
    const earlier = kept.get(title);
    const kind = earlier && KINDS.indexOf(earlier.kind) < KINDS.indexOf(item.kind) ? earlier.kind : item.kind;
    kept.set(title, { source: PRODUCT_MANAGER, title, kind, verdict: earlier?.verdict ?? checked.verdict });
  }
  const rechecks = value.rechecks ?? [];
  if (!Array.isArray(rechecks) || rechecks.length > MAX_ITEMS || rechecks.some((each) => !isObject(each) || !matches(ITEM_ID, each.id) || !RECHECKS.includes(each.outcome))) {
    return { problem: `"rechecks" is a list of at most ${MAX_ITEMS} { id: "PF<n>", outcome: "confirmed" or "reopened" }` };
  }
  const noneFound = value.none_found === true;
  if (noneFound && kept.size) return { problem: 'a read that found nothing lists no item' };
  if (!noneFound && !kept.size) return { problem: 'a read lists what it found, or says none_found' };
  return { handOver: { run, key, attempt, pr, repository, head, base, at, items: [...kept.values()], rechecks: rechecks.map(({ id, outcome }) => ({ id, outcome })), none_found: noneFound } };
}
