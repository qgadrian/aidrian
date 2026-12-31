// What a pull request's product feedback record holds, and where each item stands: the part of `aidrian pr
// product-feedback` (pr-product-feedback.mjs) that the answer rule reads too. Every Bash call loads that rule, so this file
// imports neither gh nor the knowledge loader. docs/config.md#product-feedback describes the record.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { allowedDecisions, FINAL, held, humanDecision } from './audits.mjs';
import { isObject, isWithin } from './fs.mjs';

export const RECORD_VERSION = 1;
// Highest first: a later run may raise a kind, never lower it.
export const KINDS = ['choice', 'defect', 'minor'];
export const PERSONA = 'persona';
export const PRODUCT_MANAGER = 'product-manager';
export const AUDIT_KEY = /^([^#\s]+\.md)#(F[1-9]\d*)$/u;
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
const TITLE_LIMIT = 200;
// The fields that make a decision, apart from a priority or a verdict, which are set apart from it.
const DECISION_FIELDS = ['decision', 'by', 'reason', 'issue', 'url', 'doc', 'date', 'at'];

// A title as a record keeps it: one line, no control or format character, at most TITLE_LIMIT characters. It reaches a
// person, a terminal, and a deny, and the rule matches it against the question the Human answered.
export const cleanTitle = (title) => [...String(title).replace(/\s+/gu, ' ').replace(new RegExp(HIDDEN, 'gu'), '').trim()].slice(0, TITLE_LIMIT).join('');

// The decision as an option label reads it: `fix-now` as "Fix now".
export const labelOf = (decision) => decision.charAt(0).toUpperCase() + decision.slice(1).replace('-', ' ');

// The question that asks the Human about one item, as `items` prints it and the answer rule matches it (titleSpans). A
// double quote inside the title is written as a single one, since it would end the quoted title early for a reader.
export const askQuestion = ({ pr, id, title }) => `Pull request #${pr}, item ${id}: what should happen with "${title.replace(/["“”]/gu, "'")}"?`;

// Where `text` names `title` in double quotes, straight or curly: [start, end] of each place. Only the title's own quotes
// may differ: a double one may be dropped or be another quote mark, and a single one or an apostrophe straight or curly.
// A run of quotes is one bounded repeat, so a title made of quotes costs no backtracking.
export function titleSpans(text, title) {
  const pattern = title.split(/(["“”'‘’]+)/u).map((part, at) => {
    if (at % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const single = part.replace(/["“”]/gu, '').length;
    return `[${single === part.length ? '' : '"“”'}'‘’]{${single},${part.length}}`;
  }).join('');
  return [...text.matchAll(new RegExp(`(?=(["“”]${pattern}["“”]))`, 'gu'))].map((match) => [match.index, match.index + match[1].length]);
}

// The fields of a decision that `record` found under a key it did not copy there, as an item keeps them.
export const decisionFields = (entry) => Object.fromEntries(DECISION_FIELDS.map((field) => [field, entry[field] ?? null]));
const sameDecision = (entry, kept) => DECISION_FIELDS.every((field) => (entry?.[field] ?? null) === (kept[field] ?? null));

// The `via` of an answer or a re-check the run's gate wrote from an issue session's hand-over (project-feedback.mjs), and
// the record's `read_via` while its last read is one. The record's `handed` lists the hand-overs the gate took in, oldest
// first, each { line, receipt }: what it printed, and the receipt it gives the session.
export const HANDED = 'hand-over';
// The most hand-overs a record lists: past it the gate takes no more in, so it never loses one that could come again.
export const HANDED_MOST = 200;

// The hand-over `id` (feedback-handover.mjs handOverId) that `record` lists as applied, { line, receipt }, or undefined.
export const appliedHandOver = (record, id) => record?.handed.find(({ receipt }) => receipt.hand_over === id);

// Whether what hand-overs gave `record` counts for the pull request `pr`, { head, base }: only while the last one's read
// is of that head against that base branch. So a push, or a new base, owes a new read, which settles it again.
export const handedStands = (record, { head, base }) => record?.handed.at(-1)?.receipt.head === head && record.handed.at(-1).receipt.base === base;

// The verdict that holds this item's decision back, or null: audits `held`, and also one whose settle is no answer the
// Human gave on this item. A settle with no time, or none that can be read, still holds. On an item `record` adopted with
// its time (`adopted_at`), so does a settle not after it, whatever decision stands under the key now: only a `decided --by
// human` given through the commands after adoption releases it. An item of an older record, with no such time, is held
// by a settle that matches the `decided --by human` it found under the key (`unasked_decision`), by its time.
export function heldFor(item, entry) {
  const verdict = entry?.verdict;
  if (held(entry)) return verdict.value;
  if (!['conforms', 'silent'].includes(verdict?.value) || !isObject(verdict.settled)) return null;
  const settledAt = Date.parse(typeof verdict.settled.at === 'string' ? verdict.settled.at : '');
  if (Number.isNaN(settledAt)) return verdict.value;
  if (typeof item?.adopted_at === 'string') return settledAt > Date.parse(item.adopted_at) ? null : verdict.value;
  const word = item?.unasked_decision;
  return isObject(word) && word.decision === 'decided' && word.at === verdict.settled.at ? verdict.value : null;
}

// The decisions this item can take now: allowedDecisions, with a verdict heldFor finds held as it would be unsettled.
export function openDecisions(item, entry) {
  const verdict = heldFor(item, entry);
  return allowedDecisions({ decision: verdict ? { ...entry, verdict: { value: verdict } } : entry });
}

// The answer the Human gave on this item, which only the Human replaces, or null: the Human's own decision
// (humanDecision) where it answers this item, by the table of itemState. So it is never one the item does not count,
// such as a decision the record found under the item's key and did not copy there (`unasked_decision`), or a `defer`
// on a minor item with no reason: an item still owed is still open for whoever the team lets decide it.
// Both write paths read it before they write: `answer` refuses any other answerer over it (replacedProblem), and a
// hand-over's verdicts leave it alone (applyVerdicts). Delegating who decides an open item never delegates the Human's.
export const humanAnswer = (item, entry) => (humanDecision(entry) && itemState(item, entry) !== 'unanswered' ? entry : null);

// A re-check confirmed at another head than the one the item was found at. It reads no ancestry.
const confirmedElsewhere = ({ rechecked, head }) => rechecked?.status === 'confirmed' && typeof rechecked.head === 'string' && rechecked.head !== head;

// Where an item stands, from its kind and its decision: `answered`, `unanswered`, `superseded`, or `not_rechecked`, a
// fix-now that otherwise counts and has no confirmed re-check. A decision with no `by` is the session's. A decision the record found
// under the item's key when it adopted it, and did not copy there itself, is no answer until another replaces it, and a
// verdict it settled still holds (heldFor): a session's decision a held item cannot take, such as fix-now, does not count.
// `decidedBy` is the team's review.productFeedback.decidedBy, as `status` reads it from GitHub: with `product-manager`,
// a `by: product-manager` decision counts as the Human's would, but where a held verdict waits for the Human's own word;
// with anything else, it counts as a session's. On a defect, the product manager's verdict counts only as fix-now or a
// defer with a reason: any other decision on a defect stays the Human's. A `defer` answers nothing without a reason,
// whatever the kind and whoever gave it: on a defect that reason is what says a real finding was accepted unfixed.
// A decision or re-check a hand-over wrote
// (HANDED) counts only with `product-manager`, so the opt-in off lets no session data answer, and with `handed` (handedStands).
// `superseded` is a product-manager item no input of a later read of the same pull request matched by title, which
// `record --supersede` marked with that read (`superseded`, { at, head }). It is owed no answer, and the mark says
// nothing of whether that read weighed it: a reworded finding and a missed one leave the same mark.
// A decision outranks the mark, on every path: the mark is read only where there is no final decision, so it hides no
// answer, keeps none from being written, and changes what humanAnswer reads for no item, which needs one to get this far.
export function itemState(item, entry, { decidedBy = 'human', handed = false } = {}) {
  const decision = entry?.decision;
  if (!FINAL.includes(decision)) return isObject(item.superseded) ? 'superseded' : 'unanswered';
  if (isObject(item.unasked_decision) && sameDecision(entry, item.unasked_decision)) return 'unanswered';
  const manager = decidedBy === PRODUCT_MANAGER;
  const counts = ({ via }) => via !== HANDED || (manager && handed);
  if (!counts(entry)) return 'unanswered';
  const human = entry.by === 'human' || (manager && entry.by === PRODUCT_MANAGER);
  if (entry.by !== 'human' && !openDecisions(item, entry).includes(decision)) return 'unanswered';
  const reasonedDefer = decision === 'defer' && Boolean(entry.reason?.trim());
  // A defer puts an item off, so it says why, whatever its kind and whoever deferred it, the Human included. On a
  // defect that reason is the one record of a real finding accepted unfixed, which the feedback comment prints beside
  // the re-check that found it still showing. Without it the item is still open, and whoever decides it may answer again.
  if (decision === 'defer' && !reasonedDefer) return 'unanswered';
  if (item.kind === 'minor') return human || reasonedDefer ? 'answered' : 'unanswered';
  if (item.kind === 'choice' ? !human : decision !== 'fix-now' && !human) return 'unanswered';
  if (item.kind === 'defect' && entry.by === PRODUCT_MANAGER && decision !== 'fix-now' && !reasonedDefer) return 'unanswered';
  return decision === 'fix-now' && !(confirmedElsewhere(item) && counts(item.rechecked)) ? 'not_rechecked' : 'answered';
}

// The decision entry of an item: for a persona item from triage.json, and for a product-manager item its answer.
export function decisionOf(item, triage) {
  if (item.source !== PERSONA) return item.answer ?? null;
  const [, report, id] = AUDIT_KEY.exec(item.audit_key ?? '') ?? [];
  return report ? triage?.reports?.[report]?.[id] ?? null : null;
}

// `<state>/product-feedback/<owner>/<name>/pr-<n>/record.json`. Accepted residual: the GitHub host is not part of the
// identity, so the same owner/name and number on two hosts share one record. That needs two hosts on one machine.
export function recordPath(state, repo, number) {
  const base = path.join(state, 'product-feedback');
  const file = path.join(base, ...repo.split('/'), `pr-${number}`, 'record.json');
  if (!isWithin(base, file)) throw new Error(`the record of ${repo}#${number} would leave the state folder`);
  return file;
}

// `<root>/feedback-folders/<hash>`: one file per state folder outside `<root>/projects/` (a config.json `state.dir`) that
// has held product feedback, holding that folder's path. The answer and post rules read these when they cannot read which
// project a call runs in, so a record kept in a moved state folder still holds such a call (heldFolders).
const FOLDERS = 'feedback-folders';

// Notes `state` under the state root `root` before a record or diff is written there, or a comment posted from it. A
// direct child of `<root>/projects/` needs no note: the rules list those. The note is the path alone, written to a
// temporary file and renamed over, so a reader sees a whole note or none. One that cannot be written throws, so nothing
// after it runs.
export function noteFeedbackFolder(state, root) {
  if (path.dirname(state) === path.join(root, 'projects')) return;
  const folder = path.join(root, FOLDERS);
  const note = path.join(folder, createHash('sha256').update(state).digest('hex').slice(0, 32));
  // A note already there is kept, so a write after post's forge call only reads.
  try {
    if (readFileSync(note, 'utf8') === state) return;
  } catch {}
  mkdirSync(folder, { recursive: true });
  const temporary = `${note}.${process.pid}.tmp`;
  writeFileSync(temporary, state);
  renameSync(temporary, note);
}

// The noted state folders under `root`, as written. A note that cannot be read is left out; the caller checks each folder.
export function heldFolders(root) {
  const folder = path.join(root, FOLDERS);
  let names = [];
  try {
    names = readdirSync(folder);
  } catch {}
  return names.filter((name) => !name.endsWith('.tmp')).flatMap((name) => {
    try {
      const state = readFileSync(path.join(folder, name), 'utf8');
      return path.isAbsolute(state) ? [state] : [];
    } catch {
      return [];
    }
  });
}

// An item's id as `record` gives it. It goes into commands a person pastes, so a file changed by hand gives no other text.
const ITEM_ID = /^PF[1-9]\d*$/u;

// A commit id as the record keeps one, which is how every head in it is written.
const COMMIT = /^[0-9a-f]{40}$/u;

// The mark a supersede leaves, read strictly, since it is what keeps an item off `status`: the two fields the write
// sets, in the forms the write sets them, on a product-manager item alone, which is the only source a supersede ever
// marks. A record holding any other shape throws, as one whose items cannot be read does: a `superseded: {}`, or one
// whose fields are empty strings, would otherwise retire an item, a persona item included, and read as a gate cleared
// by a run that never happened. `at` must come back from a date unchanged, as the write's `toISOString` left it, and
// `head` must be a commit id, so neither passes as a read nothing took: parsing the time alone takes `"0"`, and rolls
// a thirtieth of February into March rather than refusing it.
const sameTime = (value) => {
  if (typeof value !== 'string') return false;
  const read = new Date(value);
  return !Number.isNaN(read.getTime()) && read.toISOString() === value;
};

const supersededProblem = (item) => {
  if (item.superseded === undefined) return null;
  if (item.source !== PRODUCT_MANAGER) return `item ${item.id} is marked superseded, which only a product-manager item is`;
  const mark = item.superseded;
  const named = isObject(mark) && sameTime(mark.at) && COMMIT.test(typeof mark.head === 'string' ? mark.head : '');
  return named ? null : `the superseded mark of item ${item.id} names no read, which is an at as toISOString writes one and a head that reads as a commit`;
};

const itemProblem = (item) => {
  if (!isObject(item) || typeof item.id !== 'string' || typeof item.title !== 'string' || !KINDS.includes(item.kind)) return 'an item has no id, title, or kind';
  if (!ITEM_ID.test(item.id)) return 'an item has an id that is not PF and a number';
  if (HIDDEN.test(item.title)) return `the title of item ${item.id} holds a control or format character`;
  if (item.source === PERSONA && !AUDIT_KEY.test(item.audit_key ?? '')) return `item ${item.id} has no audit key`;
  if (![PERSONA, PRODUCT_MANAGER].includes(item.source)) return `item ${item.id} has no known source`;
  return supersededProblem(item);
};

// The record at `file` for this pull request, or null when there is none or its repo, pr, or version does not match,
// which reads as not run. One that cannot be parsed, or whose items cannot be read, throws: never replaced, never clear.
// Its `handed` is always a list, empty for one that is none, so no record stops the gate's look through them all.
export function readRecord(file, { repo, number }) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: invalid JSON (${error.message})`);
  }
  if (!isObject(value) || value.version !== RECORD_VERSION || value.pr !== number || typeof value.repo !== 'string' || value.repo.toLowerCase() !== repo.toLowerCase()) return null;
  if (!Array.isArray(value.items)) throw new Error(`${file}: items is not a list`);
  const problem = value.items.map(itemProblem).find(Boolean);
  if (problem) throw new Error(`${file}: ${problem}`);
  // No earlier format to migrate: `handed` and every `via: 'hand-over'` first ship as this list, whose writer clears the
  // re-checks an earlier hand-over gave. A record written before it has neither, and any other shape is a broken file.
  value.handed = Array.isArray(value.handed) ? value.handed.filter((each) => isObject(each?.receipt)) : [];
  return value;
}

// Every record in the state folder that can be read, each as it would be for its own path: what the answer rule scans,
// since a hook runs no gh. A broken one is left out.
export function listRecords(state) {
  const names = (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const base = path.join(state, 'product-feedback');
  const found = [];
  for (const owner of names(base)) {
    for (const name of names(path.join(base, owner))) {
      for (const folder of names(path.join(base, owner, name))) {
        const number = Number(/^pr-([1-9]\d*)$/u.exec(folder)?.[1]);
        if (!number) continue;
        try {
          const record = readRecord(recordPath(state, `${owner}/${name}`, number), { repo: `${owner}/${name}`, number });
          if (record) found.push(record);
        } catch {}
      }
    }
  }
  return found;
}
