// A pass's findings one by one, for `aidrian pr attest --pass <id> --findings-file <file>`: each finding carries its
// axes (severity, likelihood, affects, cost) and its state (open, fixed, accepted), and finding-disposition.json
// decides which still block. Counts alone let a reviewer call anything accepted; per-finding axes let the table
// decide. A finding whose `already_ruled` names an entry of the settled list its caller passes (settledMatch), and
// whose own disposition can be accepted, repeats a ruling, so it never blocks and counts as accepted.
// docs/review.md#findings describes the file.

import { randomBytes } from 'node:crypto';

import { isObject } from '../fs.mjs';
import { decideDisposition, lateRoundResidual, loadTable } from '../finding-disposition.mjs';

export const FINDING_STATES = Object.freeze(['open', 'fixed', 'accepted']);
// The dispositions an accepted finding may close with. fix_now never closes until it is fixed, unless a residual line of
// the pull request body accepts it (BODY_ACCEPTED), and a finding with no axes, or words the table does not know, stays
// open until it is classified.
const ACCEPTABLE = new Set(['accepted_residual', 'acceptable_as_is', 'drop_unless_cited']);
export const ACCEPTABLE_DISPOSITIONS = Object.freeze([...ACCEPTABLE]);
export const MAX_FINDINGS = 200;

const { severities: SEVERITIES, severitySynonyms: SYNONYMS = {} } = loadTable();

// A severity word as the disposition table names it, synonyms resolved, or null for a word the table does not know.
export function severityOf(value) {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const known = SYNONYMS[word] ?? word;
  return SEVERITIES.includes(known) ? known : null;
}

// The badge of each severity on the engine's posts, the finding threads and the summary's findings table alike: an
// emoji and a priority. Emoji only, so no post loads an image from another host.
export const SEVERITY_BADGES = Object.freeze({ critical: '🔴 P0', high: '🟠 P1', medium: '🟡 P2', low: '🟢 P3' });

// A severity as a post shows it: its badge and its word, such as `🟠 P1 · high`, or a white circle and the word as
// given for one the table does not know. Callers pass the engine's own word (severityOf, or `unknown`), never a
// reviewer's.
export function severityBadge(word) {
  const known = severityOf(word);
  return known && SEVERITY_BADGES[known] ? `${SEVERITY_BADGES[known]} · ${known}` : `⚪ ${String(word ?? 'unknown')}`;
}

// Whether severity `a` is no higher than `b`: the table lists them most severe first. An unknown word never is.
export function noHigher(a, b) {
  const [rankA, rankB] = [a, b].map((value) => SEVERITIES.indexOf(severityOf(value)));
  return rankA >= 0 && rankB >= 0 && rankA >= rankB;
}

// The highest severity an accepted residual settles when it names no raised finding: it is then the pull request author's
// word alone, not a ruling on the record, so it waives only a low repeat. One that names a raised finding
// (settled.mjs anchoredResiduals) is held as a prior finding instead.
export const RESIDUAL_CAP = 'low';
// The highest severity a prior finding settles, whatever its own: an accepted high or critical finding is a judgment
// one round made, and a repeat that severe is weighed again instead of waived.
export const PRIOR_CAP = 'medium';

// { entry, note } for a finding's `already_ruled`: the settled entry it names, or null with why, a note the caller
// reports (null when the value is absent or empty). `settled` holds { title, file, severity } for a prior finding, or a
// residual that names a raised finding, which only a finding in the same file, no more severe, and of PRIOR_CAP at most
// can repeat, and { title } for any other residual, matched by its text alone and settling a finding of RESIDUAL_CAP
// only. A prior finding of the name takes precedence: no residual of the same text can lift its file or its severity cap.
export function settledMatch(finding, value, settled) {
  if (typeof value !== 'string') return { entry: null, note: value === undefined ? null : 'is not a string' };
  const name = value.trim();
  if (!name) return { entry: null, note: null };
  const quoted = `("${name.slice(0, 60)}")`;
  const named = settled.filter((entry) => entry.title === name);
  const priors = named.filter((entry) => 'file' in entry);
  if (priors.length) {
    const here = priors.filter((entry) => entry.file === finding.file);
    const within = here.filter((each) => noHigher(finding.severity, each.severity));
    if (within.length && noHigher(finding.severity, PRIOR_CAP)) return { entry: within[0], note: null };
    if (within.length) return { entry: null, note: `names a settled finding, which settles a finding of ${PRIOR_CAP} severity at most ${quoted}` };
    return { entry: null, note: here.length ? `names a settled finding less severe than it ${quoted}` : `names a settled finding in another file ${quoted}` };
  }
  const residual = named[0];
  if (!residual) return { entry: null, note: `names no settled finding ${quoted}` };
  if (noHigher(finding.severity, RESIDUAL_CAP)) return { entry: residual, note: null };
  return { entry: null, note: `names an accepted residual, which settles only a ${RESIDUAL_CAP} finding ${quoted}` };
}

// The `accepted_by` of a finding a residual line of the pull request body names and may accept (bodyAcceptable): a
// fix_now one a reviewer recorded as accepted, or an uncited dropped low (droppedLow). Only the review step sets it, from the body it reads (settled.mjs acceptByBody), and clears it once the body
// drops the line. A findings file or a reviewer's output never gives it.
export const BODY_ACCEPTED = 'residual';

// The `accepted_by` of an exec reviewer's finding the step accepted: from review round `lateRoundFrom`, a low one
// (LATE_ACCEPTED), and, in any round, one the disposition table accepts on the reviewer's own axes (TABLE_ACCEPTED,
// execReading). Only the step sets either: it strips the key from a reviewer's output first.
export const LATE_ACCEPTED = 'late-round';
export const TABLE_ACCEPTED = 'table';

// Whether an acceptance short of a fix may close a finding: of a severity the table knows at PRIOR_CAP at most, and no
// security finding, by its mark or by a critical or high severity.
export const waivable = (finding) => isObject(finding) && severityOf(finding.severity) !== null && noHigher(finding.severity, PRIOR_CAP)
  && !securitySeverity(finding.severity) && !flagged(finding.security);

// Whether a finding is an uncited dropped low: of low severity, citing no rule, not fixed, and given drop_unless_cited
// by its stored disposition (a findings file's, which folds in `cites` and the round), or else by the table on its
// reviewer's own axes (an exec reviewer's, tableReading, read with no round). One with no axes has no reading, so it is none.
export const droppedLow = (finding) => isObject(finding) && severityOf(finding.severity) === 'low'
  && !(typeof finding.cites === 'string' && finding.cites.trim() !== '') && finding.state !== 'fixed'
  && (typeof finding.disposition === 'string' ? finding.disposition : tableReading(finding)) === 'drop_unless_cited';

// Whether a finding is one a body's residual line may accept, when waivable: one its reviewer recorded as accepted that
// the table rates fix_now, or an uncited dropped low (droppedLow), open or accepted, an exec reviewer's included. A
// finding with no axes yet (needs_axis) is classified first; a high, critical, or security one, and an open fix_now, is fixed.
export const bodyAcceptable = (finding) => isObject(finding) && waivable(finding)
  && ((finding.state === 'accepted' && finding.disposition === 'fix_now') || droppedLow(finding));

// The dispositions of the table that close an exec reviewer's finding on its own axes with no fix. drop_unless_cited is
// not one: it is a low finding's, which blocks until the late-round rule takes it, or a residual line of the body names
// it (bodyAcceptable), as one with no axes does until it is classified.
const TABLE_ACCEPTS = new Set(['accepted_residual', 'acceptable_as_is']);

// The disposition the table gives a finding on its reviewer's own likelihood, affects, and cost, read as a bot finding of
// review round `round` when that is a round number, or null when the finding lacks likelihood or affects.
export function tableReading(finding, round, table = loadTable()) {
  if (!isObject(finding) || typeof finding.likelihood !== 'string' || typeof finding.affects !== 'string') return null;
  const { severity, likelihood, affects, cost } = finding;
  return decideDisposition({ severity, likelihood, affects, cost, source: 'bot', ...(Number.isInteger(round) && round >= 1 ? { round } : {}) }, table).disposition;
}

// Whether the table lets a finding stand without a fix on its reviewer's own axes: yes for one without them, which keeps
// the rules it had before reviewers rated them, else only when tableReading closes it (repeatStands).
export const axesAllow = (finding, round, table = loadTable()) => {
  const disposition = tableReading(finding, round, table);
  return disposition === null || TABLE_ACCEPTS.has(disposition);
};

// Whether an exec reviewer's repeat of a settled finding may count as ruled (settled.mjs splitRuled), on its own current
// rating. Never one marked security or on a pass the plan holds to the security reviewer (`securityPass`), rated or not.
// Else yes for one without likelihood and affects, which keeps the rules it had before reviewers rated findings, and
// for a rated one only when the step would accept it afresh at review round `round` (execReading): waivable and closed
// by the table on its axes. A repeat that fails stays a new finding, which then blocks.
export const repeatStands = (finding, { round, table = loadTable(), securityPass = false } = {}) => !securityPass && !flagged(finding.security)
  && (tableReading(finding, round, table) === null || (waivable(finding) && axesAllow(finding, round, table)));

// One exec reviewer's finding as the review step records it at review round `round` (stages.mjs), from a copy with no
// state, disposition, or accepted_by of the reviewer's. A low one from round `lateRoundFrom` is accepted by the
// late-round rule, with or without axes, whatever its security mark, as on main. Any other is accepted by the table on its reviewer's own axes when it carries
// likelihood and affects, the table closes it (TABLE_ACCEPTS), and it is waivable and on no pass the head's plan holds
// to the security reviewer (`securityPass`): a high, critical, or security finding blocks whatever its axes. An accepted
// finding is recorded `accepted` with the disposition and its `accepted_by`; every other is returned as it came, and blocks.
export function execReading(finding, { round, table = loadTable(), securityPass = false } = {}) {
  // Accepted residual: a late low already marked security, or on a security pass, is accepted here before its mark is
  // read, as on main. Whether it should stay open is issue #808.
  const late = lateRoundResidual({ severity: finding.severity, source: 'bot', round }, table);
  if (late) return { ...finding, disposition: late.disposition, state: 'accepted', accepted_by: LATE_ACCEPTED };
  if (securityPass || !waivable(finding)) return finding;
  const disposition = tableReading(finding, round, table);
  return TABLE_ACCEPTS.has(disposition) ? { ...finding, disposition, state: 'accepted', accepted_by: TABLE_ACCEPTED } : finding;
}

// Whether one classified finding still blocks its pass: open and not acceptable as-is, or accepted with a disposition
// that cannot be accepted, unless the step found a residual line of the body that accepts it (BODY_ACCEPTED). One the
// table accepted on its reviewer's axes (TABLE_ACCEPTED) blocks again once it is no longer waivable, such as one a
// security twin marked since. One that repeats a settled finding never does: `already_ruled` survives parseFindings
// only when it names an entry of the settled list and the finding's own disposition can be accepted (ruling). Nor does
// one outside the pull request's own change (isOutside: `pre_existing`, which scopeFindings alone sets, on a finding
// that does not stay blocking anywhere, so a mark or a fix_now a later write gives blocks at once).
export function blocks(finding) {
  if (typeof finding.already_ruled === 'string' && finding.already_ruled.trim() !== '') return false;
  if (finding.state === 'fixed') return false;
  if (isOutside(finding)) return false;
  if (finding.accepted_by === BODY_ACCEPTED && bodyAcceptable(finding)) return false;
  if (finding.accepted_by === TABLE_ACCEPTED && !waivable(finding)) return true;
  if (!ACCEPTABLE.has(finding.disposition)) return true;
  return finding.state === 'open' && finding.disposition !== 'acceptable_as_is';
}

// { entry, note } for one --findings-file finding's `already_ruled`: settledMatch's answer, unless the finding's own
// `disposition` cannot be accepted, such as fix_now: a repeat the table says to fix blocks, whatever it repeats.
function ruling(finding, disposition, settled) {
  const match = settledMatch(finding, finding.already_ruled, settled);
  if (!match.entry || ACCEPTABLE.has(disposition)) return match;
  return { entry: null, note: `names a settled finding, but its own disposition, ${disposition}, cannot be accepted` };
}

const text = (value, max) => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null);

// { list, findings, fixed, accepted, open, notes } from the file's text, or throws on a malformed file. The list keeps
// each finding with its disposition, so `fix_required` shows the reviewer's words and the table's decision together.
// An `already_ruled` that is not a string, names nothing in `settled`, or fails settledMatch's file or severity test is
// left out, and noted: the finding is read as it stands. So is one on a finding whose own disposition cannot be accepted
// (ruling).
// A finding's `id` is the id of the priorFindings entry it reports again, kept as `returned_id` for recordFindings to
// check; a mint mark is never read.
// SHORTCUT: `aidrian pr attest` (lib/review/record.mjs recordPass) passes no `settled` list yet, so on that path every
// `already_ruled` is left out and the finding read as it stands: safe, since nothing is waived, and enough while only
// exec reviewers return repeats. Wiring recordSettled and residualTexts into recordPass would replace it.
// `round` is the record's review round, when the caller knows it: an agent's finding is no person's, so it is read as
// the review loop reads it, `--source bot --round`, late rounds included. A finding with no likelihood or affects keeps
// the reading with no source, needs_axis, so it still blocks until it is classified, except a late low one, which
// `lateRound` takes with or without axes, as it does an exec reviewer's.
export function parseFindings(raw, settled = [], { round } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('--findings-file must be a JSON file');
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.findings;
  if (!Array.isArray(list)) throw new Error('--findings-file must hold a list of findings, or { "findings": [...] }');
  if (list.length > MAX_FINDINGS) throw new Error(`--findings-file holds ${list.length} findings, past ${MAX_FINDINGS}`);
  const notes = [];
  const out = list.map((finding, i) => {
    const at = `--findings-file[${i}]`;
    if (!isObject(finding)) throw new Error(`${at} must be an object`);
    const title = text(finding.title, 200);
    if (!title) throw new Error(`${at} needs a title`);
    if (!FINDING_STATES.includes(finding.state)) throw new Error(`${at}.state must be ${FINDING_STATES.join(', ')}`);
    if (finding.line !== undefined && !(Number.isInteger(finding.line) && finding.line >= 1)) throw new Error(`${at}.line must be a line number`);
    const axes = { severity: finding.severity, likelihood: finding.likelihood, affects: finding.affects, cost: finding.cost };
    // The written project rule the finding cites, which turns a drop_unless_cited into fix_now; an empty or non-string
    // value is no citation. Reviewers return it as `cites` (knowledge skill's handoff reference); `violated_rule` is a
    // rule or lens label, such as the critic's `simpler`, and is never read as one.
    const cites = text(finding.cites, 300);
    const decided = agentReading({ ...axes, cites }, round);
    if (decided.disposition === 'invalid') throw new Error(`${at}: ${decided.reason} (\`aidrian pr disposition --vocab\` lists the words)`);
    const { entry: ruled, note } = ruling({ file: text(finding.file, 300), severity: finding.severity, already_ruled: finding.already_ruled }, decided.disposition, settled);
    if (note) notes.push(`${at}.already_ruled ${note}: read as it stands`);
    return {
      title,
      ...(text(finding.file, 300) ? { file: text(finding.file, 300) } : {}),
      ...(finding.line ? { line: finding.line } : {}),
      ...(text(finding.body, 2000) ? { body: text(finding.body, 2000) } : {}),
      ...Object.fromEntries(Object.entries(axes).filter(([, value]) => typeof value === 'string')),
      ...(text(finding.evidence, 300) ? { evidence: text(finding.evidence, 300) } : {}),
      ...(cites ? { cites } : {}),
      ...(ruled ? { already_ruled: ruled.title } : {}),
      ...(flagged(finding.security) ? { security: true } : {}),
      // The id of a priorFindings entry the reviewer reports again: recordFindings checks it, and never stores it.
      ...(finding.id !== undefined && finding.id !== '' ? { returned_id: finding.id } : {}),
      state: finding.state,
      disposition: decided.disposition,
    };
  });
  const fixed = out.filter((finding) => finding.state === 'fixed').length;
  const open = out.filter(blocks).length;
  return { list: out, findings: out.length, fixed, accepted: out.length - fixed - open, open, notes };
}

// An agent finding's disposition from its axes and citation, read at review round `round` as the review loop reads it
// (`--source bot --round`), or with no source when the round is unknown. A finding with no likelihood or affects keeps
// the reading with no source, needs_axis, unless `lateRound` takes it.
function agentReading({ severity, likelihood, affects, cost, cites }, round) {
  const given = Object.fromEntries(Object.entries({ severity, likelihood, affects, cost, cites }).filter(([, value]) => value !== undefined && value !== null && value !== ''));
  const plain = decideDisposition(given);
  if (round === undefined || plain.disposition === 'invalid') return plain;
  const asAgent = decideDisposition({ ...given, source: 'bot', round });
  return asAgent.rule === 'botSourceWithoutAxis' ? plain : asAgent;
}

// A pass result `aidrian pr attest` recorded with its findings one by one, read again at review round `round`: the
// round the step opens for the result's head, which an attestation made before that step could not know. Each
// finding's disposition and the result's open count follow the table at that round. Whether it changed anything:
// only a result whose last attestation gave the list (`itemized`, record.mjs) is read again; counts attested over a
// kept list stand.
export function rereadAt(result, round) {
  if (!isObject(result) || result.itemized !== true || !Array.isArray(result.list)) return false;
  let changed = false;
  for (const finding of result.list) {
    if (!isObject(finding) || typeof finding.severity !== 'string') continue;
    const decided = agentReading(finding, round);
    if (decided.disposition === 'invalid' || decided.disposition === finding.disposition) continue;
    finding.disposition = decided.disposition;
    changed = true;
  }
  result.open = result.list.filter(blocks).length;
  return changed;
}

// A reviewer's `security` flag (--findings-file, and an exec reviewer's key): absent or false is no flag, and any other
// value, one that is not a boolean included, is one.
export const flagged = (value) => value !== undefined && value !== false;

// Finding identity (docs/review.md#the-record). Every finding a pass records gets an id, `R<round>-<n>`: the round it was
// first recorded in and the record's one counter (`idCounter`), which is never reset and never reused, so an id is
// unique in the pull request. With each id it mints, recordFindings sets a mint mark, 8 hex digits from the engine's
// random source: two machines that mint one id for different findings tell them apart by it. Neither is ever read from a
// reviewer's output or a findings file. The digit limits are the ones a marker reader holds to.
export const FINDING_ID = /^R(\d{1,3})-(\d{1,6})$/u;
const MINT = /^[0-9a-f]{8}$/u;
const MAX_ROUND = 999;
export const MAX_COUNTER = 999_999;
export const isFindingId = (value) => typeof value === 'string' && FINDING_ID.test(value);
// A returned value a reviewer meant as a finding's id, as `R1-2`, ` r1-2`, or `R1-2x`: one refused is worth a note.
// Any other, such as a label of its own like `missing-qualifier`, names a new finding, which is minted with no note.
const idLike = (value) => typeof value === 'string' && /^\s*R\d+-\d+/iu.test(value);
export const isMint = (value) => typeof value === 'string' && MINT.test(value);
// The longest file path a finding keeps.
export const MAX_PATH = 300;
// The severities that make a finding a security finding by themselves.
const SECURITY_SEVERITIES = new Set(['critical', 'high']);
// Whether a severity makes a finding a security finding by itself: critical or high.
export const securitySeverity = (severity) => SECURITY_SEVERITIES.has(severityOf(severity));
// A finding that seeds the stored mark: marked already, or critical or high.
const securitySeed = (finding) => finding.security === true || securitySeverity(finding.severity);

// Whether a recorded finding lies outside the pull request's own change (docs/review.md#findings-outside-the-change): it
// names a file, which recordResult kept only as a path git tracks at the reviewed head, so in git's root-relative form;
// `changed` is the Set of the files of the change against the current base, read from commits; and the file is not in
// it. A fixed finding, one with no file, and one that stays blocking anywhere (staysBlocking) never is, nor is any
// finding when `changed` is no Set, as when the read failed: every doubt keeps the finding open.
export const outsideChange = (finding, changed) => changed instanceof Set && isObject(finding) && finding.state !== 'fixed'
  && typeof finding.file === 'string' && finding.file !== '' && !changed.has(finding.file)
  && !staysBlocking(finding);

// A security finding: marked security, or rated critical or high.
const securityFinding = (finding) => flagged(finding.security) || securitySeverity(finding.severity);

// The dispositions that keep a medium-or-higher finding blocking outside the change: one the table says to fix, and one
// not rated yet (needs_axis), since every doubt keeps a finding open.
const HELD_DISPOSITIONS = new Set(['fix_now', 'needs_axis']);

// Whether a finding's disposition keeps it blocking at medium or higher: held (HELD_DISPOSITIONS), or none at all, as an
// exec reviewer's finding the table did not accept is stored (execReading), read as not rated.
const heldDisposition = (disposition) => typeof disposition !== 'string' || HELD_DISPOSITIONS.has(disposition);

// A finding that stays blocking wherever its file is: a security finding, or one of medium severity or higher that the
// table says to fix or has not rated (heldDisposition). Only a low finding, or a medium one the table rated and does
// not say to fix, may lie outside the change.
const staysBlocking = (finding) => securityFinding(finding)
  || (heldDisposition(finding.disposition) && noHigher('medium', finding.severity));

// Whether a recorded finding, or an index entry, reads as outside the pull request's own change: flagged `pre_existing`
// and not one that stays blocking. A mark or a disposition can arrive after the classifier ran, as a security twin's
// (tieTwins) or a later round's reading (rereadAt) does, and such a finding blocks from that write on, whatever its flag
// says, until the next step's scopeFindings takes it off.
export const isOutside = (finding) => isObject(finding) && finding.pre_existing === true && !staysBlocking(finding);

// The one place `pre_existing` is set or cleared: on each finding of `result.list` that outsideChange names it is set,
// and on every other one it is taken off. The result's `open` moves by the change in how many block, never by a recount,
// so a count attested over a kept list keeps its meaning, and never below the listed findings that block (boundOpen).
// A result with no list, such as the bot's, is left as it is. Returns whether any finding changed.
export function scopeFindings(result, changed) {
  if (!isObject(result) || !Array.isArray(result.list)) return false;
  let moved = false;
  let delta = 0;
  for (const finding of result.list) {
    if (!isObject(finding)) continue;
    const outside = outsideChange(finding, changed);
    if (outside ? finding.pre_existing === true : !Object.hasOwn(finding, 'pre_existing')) continue;
    const before = blocks(finding);
    if (outside) finding.pre_existing = true;
    else delete finding.pre_existing;
    delta += Number(blocks(finding)) - Number(before);
    moved = true;
  }
  if (delta !== 0 && Number.isInteger(result.open)) result.open = Math.max(0, result.open + delta);
  if (moved) boundOpen(result);
  return moved;
}

// Raises `result.open` to the listed findings that block. Its callers call it only on a result whose list holds or held
// a `pre_existing` finding, so any other result's count is left as it is. The delta scopeFindings applies is not idempotent by itself: an
// attest that gives counts alone over a kept list (record.mjs) may already leave the outside finding out, and the flag,
// which that write drops, is set again by the next step, which subtracts it a second time; a finding that gains the
// security mark after it was flagged blocks again, and its subtraction is never undone by a delta. The listed blockers
// are the floor in both cases, so a finding inside the change never reads as not open. Returns whether it raised it.
function boundOpen(result) {
  if (!isObject(result) || !Array.isArray(result.list) || !Number.isInteger(result.open)) return false;
  const floor = result.list.filter(isObject).filter(blocks).length;
  if (result.open >= floor) return false;
  result.open = floor;
  return true;
}

// Two findings this many lines apart in one file are at the same place, as split reviews dedupe them.
export const NEAR_LINES = 3;

// A text's distinct words of at least `shortest` letters: no markup, badges, links, or case.
function termsOf(text, shortest) {
  if (typeof text !== 'string') return new Set();
  const plain = text
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]*>/gu, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ');
  return new Set(plain.split(/\s+/u).filter((word) => word.length >= shortest));
}

// A finding's title as words: no markup, badges, links, or case, words of four letters or more, sorted. Two titles that
// differ only in wording order or markup are the same title.
export function normalizeTitle(title) {
  return [...termsOf(title, 4)].sort().join(' ');
}

// Two bodies say the same thing when, in one file, each body's `excerpt`, which a round keeps (run.mjs noteFindings),
// holds at least BODY_MIN_TERMS distinct words of BODY_SHORTEST letters or more, and the words they share are at least
// BODY_SHARE of the smaller excerpt's. Words under five letters
// ("this", "that", "when") would inflate the overlap; a body of a line or two matches nothing. A word counts its letters
// alone, so ids and numbers two unrelated reports both list ("12345") never pair them.
const BODY_SHORTEST = 5;
const BODY_MIN_TERMS = 6;
const BODY_SHARE = 0.6;
const bodyTerms = (text) => new Set([...termsOf(text, BODY_SHORTEST)].filter((word) => word.replace(/\P{L}+/gu, '').length >= BODY_SHORTEST));
const sameBody = (a, b) => {
  if (typeof a.file !== 'string' || a.file === '' || a.file !== b.file || typeof a.excerpt !== 'string' || typeof b.excerpt !== 'string') return false;
  const ours = bodyTerms(a.excerpt);
  const theirs = bodyTerms(b.excerpt);
  if (ours.size < BODY_MIN_TERMS || theirs.size < BODY_MIN_TERMS) return false;
  const shared = [...ours].filter((word) => theirs.has(word)).length;
  return shared >= BODY_SHARE * Math.min(ours.size, theirs.size);
};

const samePlace = (a, b) => typeof a.file === 'string' && a.file === b.file && Number.isInteger(a.line) && Number.isInteger(b.line) && Math.abs(a.line - b.line) <= NEAR_LINES;
// The same title, only where both titles are held: a finding without its text matches no title.
const sameTitle = (a, b) => {
  const title = normalizeTitle(a.title);
  return title !== '' && title === normalizeTitle(b.title);
};
// A finding's id links: its id, its aliases, and for a ruling the id of the finding it repeats (`ruled_id`), so a
// reworded ruling is its finding's twin, both ways.
const idsOf = (finding) => [finding.id, finding.ruled_id, ...(Array.isArray(finding.aliases) ? finding.aliases : [])].filter(isFindingId);

// How two findings are twins, or null, in this order: `id` when they share an id, an alias, or the id a ruling names,
// `place` at the same file and lines within NEAR_LINES, `title` under the same normalized title where both titles are
// held, `body` in the same file with bodies that share most of their words (sameBody), so a finding reworded at a moved
// line still pairs. The looping signal (lib/review/extension.mjs) and § Proportion's returned loops read this match;
// the security mark's reach (twinClosure) pairs by id, place, and title alone.
export function twinMatch(a, b) {
  const theirs = new Set(idsOf(b));
  if (idsOf(a).some((id) => theirs.has(id))) return 'id';
  if (samePlace(a, b)) return 'place';
  if (sameTitle(a, b)) return 'title';
  if (sameBody(a, b)) return 'body';
  return null;
}

// Every finding of `findings` that `seed` picks, and every twin of one by id, place, or title (twinMatch's pairings
// but `body`), to a fixed point: a twin of a twin counts too.
export function twinClosure(findings, seed) {
  const out = new Set(findings.filter(seed));
  const index = { id: new Map(), file: new Map(), title: new Map() };
  const add = (map, key, finding) => map.set(key, [...(map.get(key) ?? []), finding]);
  for (const finding of findings) {
    for (const id of idsOf(finding)) add(index.id, id, finding);
    if (typeof finding.file === 'string' && Number.isInteger(finding.line)) add(index.file, finding.file, finding);
    const title = normalizeTitle(finding.title);
    if (title) add(index.title, title, finding);
  }
  const queue = [...out];
  while (queue.length) {
    const finding = queue.pop();
    const near = [
      ...idsOf(finding).flatMap((id) => index.id.get(id) ?? []),
      ...(typeof finding.file === 'string' && Number.isInteger(finding.line) ? (index.file.get(finding.file) ?? []).filter((each) => Math.abs(each.line - finding.line) <= NEAR_LINES) : []),
      ...(normalizeTitle(finding.title) ? index.title.get(normalizeTitle(finding.title)) ?? [] : []),
    ];
    for (const each of near) {
      if (out.has(each)) continue;
      out.add(each);
      queue.push(each);
    }
  }
  return out;
}

export const GROUPS = ['list', 'ruled', 'carried'];
export const listOf = (value) => (Array.isArray(value) ? value : []);

// Every finding a record holds, as the objects themselves: each pass's `list`, `ruled`, and `carried`, each round's
// `findings`, then each entry of the finding index (`index`), closed entries included, so the twin match reads them too.
export function recordedFindings(state) {
  const passes = Object.values(isObject(state?.passes) ? state.passes : {}).filter(isObject)
    .flatMap((result) => GROUPS.flatMap((key) => listOf(result[key])));
  const rounds = listOf(state?.rounds).filter(isObject).flatMap((round) => listOf(round.findings));
  const index = Object.values(isObject(state?.index) ? state.index : {});
  return [...passes, ...rounds, ...index].filter(isObject);
}

// Every finding a pass's `list` holds as accepted by a residual line of the body (BODY_ACCEPTED), ids or not, not fixed
// (isBodyAccepted), and each one above low an attest kept in
// `carried` (recordResult). Only the passes count: the step sets and clears the mark in their lists on each step
// (settled.mjs acceptByBody), while a round's copy, or the index entry of a finding a later result left out, keeps the
// mark it had.
export function bodyAccepted(state) {
  return Object.values(isObject(state?.passes) ? state.passes : {}).filter(isObject).flatMap((result) => [...listOf(result.list), ...listOf(result.carried)])
    .filter(isBodyAccepted);
}
// Whether a finding carries a residual line's acceptance the gates read: marked BODY_ACCEPTED and not fixed, whether it
// still qualifies or not, as holdUnacceptable reads the mark: one that lost an axis or gained a security mark since, such
// as in a shared copy whose text check withheld `affects`, holds for the Human (heldForHuman) until the next step takes
// the mark off. bodyAccepted and holdsMerge both read this one predicate, so what a gate holds for the Human an attest
// that replaces the result carries too.
const isBodyAccepted = (finding) => isObject(finding) && finding.accepted_by === BODY_ACCEPTED && finding.state !== 'fixed';

// The first of those above low severity, or that no longer qualifies (bodyAcceptable), such as one a security twin
// marked since, or null: the author's word on a fix_now a reviewer raised, so `aidrian pr auto-merge` and a judge's
// waiver at the round cap wait for the Human while it stands.
export const bodyAcceptedHeld = (state) => bodyAccepted(state).find(heldForHuman) ?? null;
export const heldForHuman = (finding) => severityOf(finding.severity) !== 'low' || !bodyAcceptable(finding);

// Every finding the review step accepted that only the Human may let merge, once each, by the id it holds or names: one
// above low that the table accepted on its reviewer's own axes (TABLE_ACCEPTED), by its own severity or the one it
// settled at, a word the table does not know counting as above; and a late low the late-round rule accepted
// (LATE_ACCEPTED) that is marked security, by its reviewer, a security pass, or a twin since (recordFindings, tieTwins).
// Each as a pass's listing, or a repeat a pass ruled on one or carries the ruling of. An ended entry aside. The review
// passes on them, and `aidrian pr auto-merge` and a judge's waiver at the round cap wait for the Human while one stands.
// `covered` leaves out what full autonomy's stand-ins stood for on the head (residual-filed.mjs residualStands), and a
// reader passes it only once they stood: a Set that holds the id of a table acceptance the residual stand-in covers, and
// the securedKey of any finding the security stand-in does. A late low's plain id covers nothing.
export const securedKey = (id) => `security:${id}`;
export const isSecured = (covered, finding) => covered instanceof Set && covered.has(securedKey(heldId(finding)));
// Whether `covered` holds any security finding.
export const anySecured = (covered) => covered instanceof Set && [...covered].some((key) => key.startsWith(securedKey('')));
export function stepAcceptedHeld(state, { covered = null } = {}) {
  return Object.values(isObject(state?.passes) ? state.passes : {}).flatMap(entriesOf).filter(stepHeld)
    .filter((finding) => !isSecured(covered, finding) && !(covered instanceof Set && finding.accepted_by === TABLE_ACCEPTED && covered.has(heldId(finding))))
    .filter(onceHeld());
}

export const entriesOf = (result) => GROUPS.flatMap((key) => listOf(result?.[key])).filter(isObject);
// The findings the review a result records reported: its listings not fixed, and the repeats its reviewer returned.
export const reportedIn = (result) => [...listOf(result?.list).filter((finding) => finding?.state !== 'fixed'), ...listOf(result?.ruled)].filter(isObject);
const aboveLow = (word) => word !== undefined && word !== null && severityOf(word) !== 'low';
const stepHeld = (finding) => finding.ended !== true
  && ((finding.accepted_by === TABLE_ACCEPTED && (aboveLow(finding.severity) || aboveLow(finding.settled_severity)))
    || (finding.accepted_by === LATE_ACCEPTED && flagged(finding.security)));
// The one pass record a start over leaves of the old review, and a step leaves of results it drops, of the Human's holds
// alone (settled.mjs restartHolds, state.mjs startOver, keepPlannedUnder). Its id is no plan's, since `+` is in no config
// name, so no step reuses it as a result, packs it away, or runs it; every gate reads its holds as it reads any pass's,
// and a posted copy keeps it (publish.mjs namesBy).
export const RESTART_HOLDS = 'restart+holds';
// Whether a pass's entry holds the merge for the Human: the step accepted it (stepAcceptedHeld), or a residual line of
// the body did (bodyAcceptedHeld).
export const holdsMerge = (finding) => stepHeld(finding) || (isBodyAccepted(finding) && heldForHuman(finding));
// The id of the finding a hold is for: the one it names, or its own. And a filter that passes each such finding once, by
// that id, or by title and file where it has none.
export const heldId = (finding) => [finding?.ruled_id, finding?.id].find(isFindingId);
const heldKey = (finding) => heldId(finding) ?? placeKey({ title: finding.already_ruled ?? finding.title, file: finding.file });
const onceHeld = (seen = new Set()) => (finding) => !seen.has(heldKey(finding)) && Boolean(seen.add(heldKey(finding)));

// Stores the security mark on every finding `state` holds that is marked, critical or high, or a twin of one, in every
// list that holds it and in the index (K1). The mark only widens. Every write of the record runs it (state.mjs
// writeLocalState, through recordFindings), so a twin this machine ties, after it adopts another machine's copy too,
// stays tied in the copy it posts.
export function tieTwins(state) {
  for (const finding of twinClosure(recordedFindings(state), securitySeed)) finding.security = true;
  return state;
}

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');
const placeKey = (finding) => JSON.stringify([trimmed(finding.title), trimmed(finding.file)]);
const FULL_SHA = /^[0-9a-f]{40}$/u;

// ---- The finding index (docs/review.md#finding-ids) ----

// The states an index entry closes in. Both are final: an id closed as fixed or not reported again is never reopened,
// and a finding reported after it is a new finding with a new id (B4).
export const CLOSED_STATES = Object.freeze(['fixed', 'not_reported']);
export const isClosed = (entry) => CLOSED_STATES.includes(entry?.state);
// What an index entry keeps of its finding: the title is its only text. `reviewer`, the recording pass's, stays local.
const ENTRY_KEYS = ['title', 'file', 'line', 'severity', 'likelihood', 'affects', 'cost', 'cites', 'disposition', 'accepted_by', 'pre_existing'];

const indexOf = (state) => {
  if (!isObject(state.index)) state.index = {};
  return state.index;
};

// The state an index entry takes from a finding recorded in a pass result's `group`: a listing as fixed closes it, a
// ruling or a carried ruling is accepted, and a listing is accepted only when it reads as accepted and no longer blocks,
// when a residual line of the body accepts it (BODY_ACCEPTED) and it no longer blocks, whatever its state,
// or lies outside the pull request's own change (isOutside): accepted is no closed state, so a later write of the
// finding without the flag, or with the security mark, opens the entry again.
function entryState(finding, group) {
  if (group !== 'list') return 'accepted';
  if (finding.state === 'fixed') return 'fixed';
  if (isOutside(finding)) return 'accepted';
  if (finding.accepted_by === BODY_ACCEPTED && !blocks(finding)) return 'accepted';
  return finding.state === 'accepted' && !blocks(finding) ? 'accepted' : 'open';
}

// Closes `entry` as `outcome` on head `to`, with `closed_in`, the range the closing pass reviewed, from `range(seen, to)`
// (A4): two full SHAs, or none when the range cannot be read.
function closeEntry(entry, outcome, to, range) {
  entry.state = outcome;
  const span = typeof range === 'function' && FULL_SHA.test(String(to ?? '')) ? range(entry.seen, to) : null;
  if (FULL_SHA.test(String(span?.from ?? '')) && FULL_SHA.test(String(span?.to ?? ''))) entry.closed_in = { from: span.from, to: span.to };
}

// Writes one recorded finding into the index, under its id: its title, place, and axes, its state, the pass, stage,
// and reviewer that recorded it, the head its file and line were checked at (`placed`), the head that last recorded it
// open or accepted (`seen`, where a range that closes it starts), and a security mark that never clears. A closed
// entry is final and takes nothing more.
function enter(index, finding, group, at) {
  const before = isObject(index[finding.id]) ? index[finding.id] : null;
  if (isClosed(before)) return;
  const entry = { ...(before ?? {}), id: finding.id };
  // An entry adopted from another machine's copy (publish.mjs fillWithheld) is this machine's own once it records a
  // fresh report of it, so closeOmitted reads it again; a write of the adopted finding itself keeps the mark.
  if (finding.adopted !== true) delete entry.adopted;
  for (const key of ['mint', 'aliases']) if (finding[key] !== undefined) entry[key] = Array.isArray(finding[key]) ? [...finding[key]] : finding[key];
  for (const key of ENTRY_KEYS) {
    if (finding[key] !== undefined && finding[key] !== null) entry[key] = finding[key];
    else if (key !== 'title') delete entry[key];
  }
  const state = entryState(finding, group);
  Object.assign(entry, { state, pass: at.pass });
  if (at.stage) entry.stage = at.stage;
  if (at.reviewer) entry.reviewer = at.reviewer;
  if (finding.security === true || before?.security === true) entry.security = true;
  // Every write sets the file and line together with the head they were checked at, in any state, fixed included:
  // the posted copy and the findings table check them there again. `seen` is only where a closing range starts.
  if (FULL_SHA.test(String(at.head ?? ''))) entry.placed = at.head;
  if ((state === 'open' || state === 'accepted') && FULL_SHA.test(String(at.head ?? ''))) entry.seen = at.head;
  if (state === 'fixed') closeEntry(entry, 'fixed', at.head, at.range);
  index[finding.id] = entry;
}

// Whether a ruling repeats a finding the index holds open or accepted, by the id it names (`ruled_id`): that entry is
// the finding, so the ruling takes no entry of its own, and the index lists each finding once. Only a ruling holds a
// `ruled_id`, and that id is what marks it: a private copy can withhold its `already_ruled` text and keep the id.
// A finding a fresh id moved (freshId) is found by the old id too, as it lists that id in its `aliases`.
const repeatsEntry = (index, finding) => {
  if (!isFindingId(finding.ruled_id) || finding.ruled_id === finding.id) return false;
  const named = isObject(index[finding.ruled_id]) ? index[finding.ruled_id]
    : Object.values(index).find((entry) => isObject(entry) && listOf(entry.aliases).includes(finding.ruled_id));
  return isObject(named) && named.id !== finding.id && !isClosed(named);
};

// The pass's stage and reviewer as the record notes them: the plan note's word, else the dispatch note's stage and the
// result's reviewer.
const stageOf = (state, passId) => state.planNote?.passes?.[passId]?.stage ?? state.dispatched?.[passId]?.stage ?? null;
const reviewerOf = (state, passId, result) => state.planNote?.passes?.[passId]?.reviewer ?? result?.reviewer ?? null;

// Gives an index entry to each id the record holds that has none, as on the first write over a record an earlier
// release wrote (A3): each pass's listings, then each round's findings, then each pass's rulings, so a ruling meets the
// entry of the finding it repeats and takes none (repeatsEntry).
function indexHeld(state, range) {
  const index = indexOf(state);
  const passes = Object.entries(isObject(state.passes) ? state.passes : {}).filter(([, result]) => isObject(result));
  const fromPasses = (groups) => {
    for (const [passId, result] of passes) {
      const at = { pass: passId, stage: stageOf(state, passId), reviewer: reviewerOf(state, passId, result), head: result.head, range };
      for (const group of groups) {
        for (const finding of listOf(result[group])) if (isObject(finding) && isFindingId(finding.id) && !index[finding.id] && !repeatsEntry(index, finding)) enter(index, finding, group, at);
      }
    }
  };
  fromPasses(['list']);
  for (const round of listOf(state.rounds).filter(isObject)) {
    for (const finding of listOf(round.findings)) {
      if (!isObject(finding) || !isFindingId(finding.id) || index[finding.id]) continue;
      enter(index, finding, 'list', { pass: finding.pass ?? null, stage: stageOf(state, finding.pass), reviewer: reviewerOf(state, finding.pass, null), head: round.head, range });
    }
  }
  fromPasses(['ruled', 'carried']);
}

// Whether a pass with `files` (null: every file) holds `file`.
const holds = (pass, file) => !Array.isArray(pass.files) || (typeof file === 'string' && pass.files.includes(file));

// Whether a pass result lists the finding `id` in its `list`.
const lists = (result, id) => isObject(result) && listOf(result.list).some((each) => each?.id === id);

// The one pass of `plan`, the head's plan as [{ id, reviewer, stage, files }], that each open entry of the index is
// listed to (Q2-A3), as a Map from the entry's id to that pass's id, or to null. An entry stays with the pass that
// recorded it while that pass is in the plan and holds its file, has no file list, or lists the entry's id in its latest
// result; an entry with no file stays with it too. Any other entry goes to the first pass of the same reviewer and stage
// that holds its file, so only a cut that moves or a slice that runs as two halves hands an entry on, with its id. No
// entry is listed to two passes.
export function listing(state, plan) {
  const out = new Map();
  const byId = new Map(listOf(plan).map((pass) => [pass.id, pass]));
  for (const [id, entry] of Object.entries(isObject(state?.index) ? state.index : {})) {
    if (!isObject(entry) || entry.state !== 'open') continue;
    const own = byId.get(entry.pass);
    const stays = own && (holds(own, entry.file) || typeof entry.file !== 'string' || lists(state.passes?.[own.id], id));
    const to = stays ? own : listOf(plan).find((pass) => pass.reviewer === entry.reviewer && pass.stage === entry.stage && holds(pass, entry.file));
    out.set(id, to?.id ?? null);
  }
  return out;
}

// The ids listed to pass `passId` of `plan`.
export const listedTo = (state, plan, passId) => [...listing(state, plan)].filter(([, to]) => to === passId).map(([id]) => id);

// The head's plan as the record notes it (`planNote.current`, with each pass's stage and reviewer, and its files as its
// dispatch note or its result has them), for a write that plans nothing, such as `aidrian pr attest`; null without a note.
export function notedPlan(state) {
  const note = isObject(state?.planNote) ? state.planNote : null;
  if (!note || !Array.isArray(note.current)) return null;
  return note.current.filter((id) => typeof id === 'string').map((id) => ({
    id, reviewer: note.passes?.[id]?.reviewer ?? null, stage: note.passes?.[id]?.stage ?? null,
    files: state.dispatched?.[id]?.files ?? state.passes?.[id]?.files ?? null,
  }));
}

// How a pass result holds index entry `id`: 'list' when it lists it, 'ruled' when a ruling or a carried ruling has its
// id or names it, else null.
function heldBy(result, id) {
  if (!isObject(result)) return null;
  if (listOf(result.list).some((each) => each?.id === id)) return 'list';
  return ['ruled', 'carried'].some((key) => listOf(result[key]).some((each) => each?.id === id || each?.ruled_id === id)) ? 'ruled' : null;
}

// Closes, as not reported again, every open entry this machine holds the text of whose stage is `complete` (every
// pass of it has a result for the head), and, for an entry whose stage the plan no longer has, once every stage is: an
// entry listed to a pass whose result for `head` lists findings one by one and does not hold it, and an entry listed to
// no pass that no pass of the plan holds. An entry any pass of the plan lists in its result for `head` is held, whichever
// pass it is listed to. One a pass holds as a ruling is accepted, never omitted. Nothing here closes an entry as fixed:
// nobody confirmed a fix (A1, B4, Q2-A3).
function closeOmitted(state, plan, { head, complete, range }) {
  const stages = new Set(plan.map((pass) => pass.stage));
  const everyStage = [...stages].every((name) => complete.has(name));
  const atHead = plan.map((pass) => state.passes?.[pass.id]).filter((result) => isObject(result) && result.head === head);
  for (const [id, to] of listing(state, plan)) {
    const entry = state.index[id];
    if (trimmed(entry.title) === '' || entry.adopted === true) continue;
    if (!(stages.has(entry.stage) ? complete.has(entry.stage) : everyStage)) continue;
    if (atHead.some((result) => lists(result, id))) continue;
    const holders = to === null ? plan.map((pass) => state.passes?.[pass.id]) : [state.passes?.[to]];
    const held = holders.map((result) => heldBy(result, id)).find(Boolean) ?? null;
    if (held === 'ruled') entry.state = 'accepted';
    if (held) continue;
    if (to !== null && !(holders[0]?.head === head && Array.isArray(holders[0].list))) continue;
    closeEntry(entry, 'not_reported', head, range);
  }
}

// The one writer of finding ids (A1): records `result` as pass `passId`'s result on `state`, returns it, and keeps the
// finding index. Both writers of a pass's findings call it, `aidrian pr attest` (lib/review/record.mjs recordPass) and
// the step's write of an exec reviewer's findings (lib/review/stages.mjs); the step calls it again for a pass whose
// findings attest stored without ids, and with no result at each stage's judgment, where it closes what the stage's
// passes left out; every write of the record calls it with neither, which keeps the index (state.mjs writeLocalState).
// Each finding of the result's `list`, `ruled`, and `carried`:
//   - keeps its id when the record already holds that finding, its id and mint mark together (a stored entry, such as an
//     ended waiver the step copies). Else a finding that is no ruling takes the id it returned (`returned_id`) when that
//     is exactly R<digits>-<digits>, one of `listed`, the ids the pass's input listed, and still open in the index (R4);
//     any other returned value is read as no id, and named in the result's `dropped` notes, never by its value, when it
//     reads like a finding's id (idLike); a label of the reviewer's own, such as `missing-qualifier`, gets none. Else it
//     takes the id of an entry `listed` holds with its title and file, then of a finding of the pass's prior result with
//     its title and file whose id is neither closed nor listed to another pass, then, with `plan`, of an open entry listed
//     to no pass whose pass left the plan, so the first pass to claim it keeps it. Each id once. Else it takes a new id
//     when `mint` allows it, else is stored without one. An id or a mark a reviewer printed is never read. A listing as
//     fixed takes a returned id of `released`, the holds an attest ended (holds.mjs), too.
//   - is a security finding (R5) when it is critical or high, its reviewer flagged it, `securityPass` says the head's
//     plan requires the security reviewer and the pass is in its local or independent stage, for a finding the pass
//     reports (its list or its rulings, never a carried ruling), or the finding or entry it takes its id from had the mark.
//   - keeps its `file` only as a path of at most MAX_PATH characters that `paths.tracked` says git tracks at the reviewed
//     head, and its `line` only as a positive integer at most `paths.lines` of that file (H3). Otherwise neither is
//     recorded, and the result's `dropped` notes name the finding's id, never the value. With no `paths`, the check
//     cannot run, and neither is recorded. `kept: true` skips it, for findings the record already holds as checked:
//     the step's call that gives ids to findings attest stored without one.
//   - when it is a ruling, names the finding it repeats by `ruled_id`: a raised finding the record holds by that title
//     and file (a pass's listing, then a round's entry, never another ruling), else the one its prior ruling named.
//   - never keeps a `pre_existing` it was given, unless `kept`; with `changed`, the Set of the files of the pull
//     request's own change, a listing outside it takes the flag (scopeFindings), which the step's exec writes pass.
//   - goes into the index under its id (A3): open, accepted, or closed as fixed with `closed_in` from `range(seen, to)`.
// An attest, the one caller that gives `released`, keeps in `carried` every entry of the result it replaces that holds the
// merge (holdsMerge), once a finding, unless its own result holds it too: leaving a finding out of an attest ends no hold.
// `attested` marks each with the last head a result of this pass reported it on, or `true` where none is known, which a
// release reads (holds.mjs). A step keeps the marked ones alone, and only those whose finding its own result neither
// lists, nor returns as a repeat, nor holds: a copy it offered the reviewer takes no hold's place.
// With `plan` and `complete` (the names of the stages whose every pass has a result for `head`), the open entries the
// passes left out close as not reported again (closeOmitted). Then every twin of a marked finding takes the mark (tieTwins),
// and a body acceptance that mark ends blocks again (holdUnacceptable).
export function recordFindings(state, passId, result, options = {}) {
  indexHeld(state, options.range ?? null);
  for (const [id, released] of options.released ?? []) {
    const entry = state.index[id] = { ...(state.index[id] ?? { id }), released };
    if (!isClosed(entry)) closeEntry(entry, 'fixed', result.head, options.range);
  }
  const recorded = typeof passId === 'string' && isObject(result) ? recordResult(state, passId, result, options) : null;
  if (Array.isArray(options.plan) && options.complete instanceof Set) closeOmitted(state, options.plan, options);
  normalizeFindings(state);
  return recorded;
}

// Ends each hold an attest released: its finding's index entry keeps `released`, the `at` of every result that held it
// (holds.mjs), on this machine alone. A copy of the hold that comes back with a step's older read of the record goes, in
// a result that step recorded since too, where it is only `carried`. A result the release did not read that reports the
// finding voids the release. Another finding under the same id, by its mint mark, keeps its hold.
function endReleased(state) {
  const passes = Object.entries(isObject(state.passes) ? state.passes : {});
  for (const entry of Object.values(indexOf(state)).filter((each) => isObject(each?.released))) {
    const ended = (finding) => isObject(finding) && holdsMerge(finding) && heldId(finding) === entry.id && (finding.id !== entry.id || finding.mint === entry.mint);
    if (passes.some(([pass, result]) => reportedIn(result).some(ended) && (result.at ?? null) !== entry.released[pass])) delete entry.released;
    else for (const [, result] of passes) for (const key of GROUPS) if (Array.isArray(result?.[key])) result[key] = result[key].filter((finding) => !ended(finding));
  }
}

// The part of recordFindings that a read runs too, with no index entry added: each released hold ends (endReleased),
// every twin of a marked finding takes the mark (tieTwins), and a body acceptance that mark ends blocks again
// (holdUnacceptable), and the bot's held finding stays open (holdBotFinding). A merged read (state.mjs mergeRecords) runs this alone and gives no id its index entry: a later
// write does. An attest's, or a step's once a stage of its plan completes, names the range that closes a fixed finding;
// any other write closes the entry with no range, which only its display reads.
export function normalizeFindings(state) {
  endReleased(state);
  tieTwins(state);
  holdMarkedOutside(state);
  holdUnacceptable(state);
  holdBotFinding(state);
  return state;
}

// A finding flagged outside the change that stays blocking anywhere (staysBlocking: the security mark, a critical or
// high severity, or a medium one now read fix_now) blocks (isOutside), as one a security twin marked after the step
// classified it (tieTwins) does: on every write, each result
// whose list holds such a flag counts its listed blockers at least (boundOpen), and the finding's index entry takes the
// mark and the state its finding now reads as. The flag itself stays until the next step's scopeFindings takes it off.
function holdMarkedOutside(state) {
  const index = indexOf(state);
  for (const result of Object.values(isObject(state.passes) ? state.passes : {})) {
    if (!isObject(result) || !Array.isArray(result.list)) continue;
    const marked = result.list.filter((finding) => isObject(finding) && finding.pre_existing === true && staysBlocking(finding));
    if (!marked.length) continue;
    boundOpen(result);
    for (const finding of marked) {
      const entry = isFindingId(finding.id) ? index[finding.id] : null;
      if (!isObject(entry) || isClosed(entry)) continue;
      if (finding.security === true) entry.security = true;
      if (entry.state === 'accepted') entry.state = entryState(finding, 'list');
    }
  }
}

// A finding the review bot's answer holds stays open, one at least, whatever count an attest or a list read again gives
// its pass: only the bot's next answer ends it.
function holdBotFinding(state) {
  for (const result of Object.values(isObject(state.passes) ? state.passes : {})) {
    if (result?.bot?.holds_finding === true && !(result.open > 0)) Object.assign(result, { open: 1, floor: true });
  }
}

// Counts every finding of `state` a residual line of the body accepted (BODY_ACCEPTED) that no longer qualifies for it
// (bodyAcceptable), such as one a security twin marked after its line accepted it, as blocking: each result recorded one
// by one (`itemized`, or an exec reviewer's, `exec`) that holds one sets its `open` count, and the finding's index entry opens. The mark stays, so bodyAcceptedHeld
// keeps auto-merge and a judge's waiver held on every write outside a step, until the next step's acceptByBody takes it
// off and the outcome is computed again. The count stays raised after the mark comes off, so a clean merge from the base
// branch after such a write carries no `received` review (step.mjs): a pass with `open` above 0 refuses the carry.
// So does a finding the table accepted (TABLE_ACCEPTED) that is no longer waivable, on any result that lists it: it
// blocks again, and its mark stays. A late-round acceptance is not rechecked, as on main.
function holdUnacceptable(state) {
  const bodyEnded = (finding) => isObject(finding) && finding.accepted_by === BODY_ACCEPTED && !bodyAcceptable(finding);
  const tableEnded = (finding) => isObject(finding) && finding.accepted_by === TABLE_ACCEPTED && !waivable(finding);
  for (const result of Object.values(isObject(state.passes) ? state.passes : {})) {
    if (!isObject(result)) continue;
    const list = listOf(result.list);
    if (((result.itemized === true || result.exec === true) && list.some(bodyEnded)) || list.some(tableEnded)) result.open = list.filter(isObject).filter(blocks).length;
  }
  for (const entry of Object.values(indexOf(state))) {
    if ((bodyEnded(entry) || tableEnded(entry)) && entry.state === 'accepted') entry.state = 'open';
  }
}

// A new id and mint mark on `state`, `R<round>-<n>` with the counter raised, or null past the digit limits, where nothing
// is minted.
function mintId(state) {
  const round = Math.max(1, Array.isArray(state.rounds) ? state.rounds.length : 0);
  const next = (Number.isSafeInteger(state.idCounter) && state.idCounter > 0 ? state.idCounter : 0) + 1;
  if (next > MAX_COUNTER || round > MAX_ROUND) return null;
  state.idCounter = next;
  return { id: `R${round}-${next}`, mint: randomBytes(4).toString('hex') };
}

// Gives the finding `oldId` of `state` a fresh id, for an id with no thread whose marker a comment on the pull request
// already carries, so no second comment is ever posted under one id (R4). Every copy of the finding, in each pass's
// lists, each round's findings, and the index, takes the new id and a mint mark of its own, and lists the old id in
// `aliases`; every other key stays, the security mark, the state, and the pass among them, so a hold or a waiver that
// names the old id still applies (settled.mjs). The index entry moves to the new id. Returns the new id, or null when
// `oldId` is no id or the counter is at its digit limit, where nothing changes.
export function freshId(state, oldId) {
  if (!isFindingId(oldId) || !recordedFindings(state).some((finding) => finding.id === oldId)) return null;
  const minted = mintId(state);
  if (!minted) return null;
  for (const finding of recordedFindings(state)) {
    if (finding.id !== oldId) continue;
    Object.assign(finding, { id: minted.id, mint: minted.mint, aliases: [...new Set([...listOf(finding.aliases).filter(isFindingId), oldId])] });
  }
  const index = indexOf(state);
  if (isObject(index[oldId])) {
    index[minted.id] = index[oldId];
    delete index[oldId];
  }
  return minted.id;
}

// The random id of one recording of a result. The review step gives one to a result an older release recorded with none.
export const recordingId = () => randomBytes(8).toString('hex');

function recordResult(state, passId, result, { mint = false, securityPass = false, paths = null, kept: checked = false, listed = null, plan = null, stage = null, reviewer = null, range = null, released = null, changed = null } = {}) {
  const index = indexOf(state);
  const before = isObject(state.passes?.[passId]) ? state.passes[passId] : null;
  const where = Array.isArray(plan) ? listing(state, plan) : null;
  const planIds = new Set(listOf(plan).map((pass) => pass.id));
  // A prior finding keeps its id only while that id is neither closed nor listed to another pass.
  const free = (id) => !isClosed(index[id]) && !(where?.get(id) && where.get(id) !== passId);
  const prior = before ? GROUPS.flatMap((key) => listOf(before[key])).filter((each) => isObject(each) && isFindingId(each.id) && free(each.id)) : [];
  const listedIds = new Set(listOf(listed).filter(isFindingId));
  const open = (id) => isObject(index[id]) && index[id].state === 'open' && isMint(index[id].mint);
  const shown = [...listedIds].filter(open).map((id) => index[id]);
  const orphans = where ? [...where].filter(([id, to]) => to === null && !planIds.has(index[id].pass) && open(id)).map(([id]) => index[id]) : [];
  // The raised findings a ruling may name: the record's before this write, which still holds the pass's prior result.
  const raisedBefore = recordedFindings(state).filter((each) => isFindingId(each.id) && !trimmed(each.already_ruled));
  const ruledBefore = new Map(recordedFindings(state).filter((each) => trimmed(each.already_ruled) && isFindingId(each.ruled_id))
    .map((each) => [placeKey({ title: each.already_ruled, file: each.file }), each.ruled_id]));
  const held = new Map(recordedFindings(state).filter((each) => isFindingId(each.id) && isMint(each.mint)).map((each) => [each.id, each]));
  const taken = new Set();
  const dropped = [];
  const fresh = () => mintId(state);
  const one = (raw, group) => {
    // `pre_existing` is the classifier's alone (scopeFindings): a fresh write drops the one it is given, and a re-record
    // of the engine's own stored result (`kept`) keeps it.
    const { id, mint: mark, aliases, ruled_id: _named, security, returned_id: returned, pre_existing: scoped, ...finding } = raw;
    const kept = isFindingId(id) && isMint(mark) && held.get(id)?.mint === mark ? held.get(id) : null;
    // A ruling carries a prior ruling's id, and a finding a prior finding's: a ruling never takes the id of the finding
    // it repeats, whose title it shares, nor an id it returned.
    const ruling = Boolean(trimmed(finding.already_ruled));
    const unclaimed = (each) => !taken.has(each.id) && placeKey(each) === placeKey(finding);
    const asked = !kept && !ruling && returned !== undefined && returned !== null && returned !== '';
    const ends = finding.state === 'fixed' && released?.has(returned) && isMint(index[returned]?.mint);
    const named = asked && isFindingId(returned) && (ends || (listedIds.has(returned) && open(returned))) && !taken.has(returned) ? index[returned] : null;
    const match = kept ?? named
      ?? (ruling ? null : shown.find(unclaimed))
      ?? prior.find((each) => unclaimed(each) && Boolean(trimmed(each.already_ruled)) === ruling)
      ?? (ruling ? null : orphans.find(unclaimed))
      ?? null;
    if (match) taken.add(match.id);
    const identity = match ? { id: match.id, mint: match.mint, ...(Array.isArray(match.aliases) && match.aliases.length ? { aliases: match.aliases.filter(isFindingId) } : {}) } : mint ? fresh() : null;
    // A security pass marks what it reports, its list and its rulings, never a carried ruling: that is a copy of an
    // earlier ruling the step offered it, which keeps only its own mark.
    const marked = flagged(security) || match?.security === true || securitySeverity(finding.severity) || (securityPass && group !== 'carried');
    // A saved ruling read again keeps the id it names when a private copy withheld the text that would name it again.
    const keptTarget = kept && ruling === false && isFindingId(kept.ruled_id) && kept.ruled_id === _named ? { ruled_id: kept.ruled_id } : {};
    const out = { ...(identity ?? {}), ...finding, ...keptTarget, ...(marked ? { security: true } : {}), ...(checked && scoped === true ? { pre_existing: true } : {}) };
    const name = identity?.id ?? 'a finding with no id';
    if (asked && !named && idLike(returned)) dropped.push(`${name}: its returned id is not an open finding its input listed, so it was read as no id`);
    if (checked) return out;
    const file = typeof out.file === 'string' && out.file.length <= MAX_PATH && out.file.trim() !== '' && paths?.tracked(out.file) === true ? out.file : null;
    if (out.file !== undefined && out.file !== null && file === null) dropped.push(`${name}: its file was not recorded`);
    const count = file === null ? null : paths.lines(file);
    const line = file !== null && Number.isInteger(out.line) && out.line >= 1 && Number.isInteger(count) && out.line <= count ? out.line : null;
    if (out.line !== undefined && out.line !== null && line === null) dropped.push(`${name}: its line was not recorded`);
    delete out.file;
    delete out.line;
    return { ...out, ...(file !== null ? { file } : {}), ...(line !== null ? { line } : {}) };
  };
  const groups = Object.fromEntries(GROUPS.filter((key) => Array.isArray(result[key])).map((key) => [key, result[key].filter(isObject).map((raw) => one(raw, key))]));
  // `at` is when the result was recorded, which a write that merges another's copy of the pass compares (state.mjs
  // writeState), and `recording` a random id that tells it from any other, the same words recorded again included
  // (flows.mjs violatedRecordings): a result read again (`kept`) keeps its own.
  const stamp = checked ? {} : { at: new Date().toISOString(), recording: recordingId() };
  const recorded = { ...result, ...groups, ...(dropped.length ? { dropped: [...(Array.isArray(result.dropped) ? result.dropped : []), ...dropped] } : {}), ...stamp };
  const raised = [...(groups.list ?? []).filter((each) => isFindingId(each.id)), ...raisedBefore];
  for (const ruling of [...(groups.ruled ?? []), ...(groups.carried ?? [])]) {
    if (!trimmed(ruling.already_ruled)) continue;
    const key = placeKey({ title: ruling.already_ruled, file: ruling.file });
    // A hold an attest kept keeps the finding it named: a listing of that title the attest made never takes it over.
    // A closed finding is named only when no other has that title and file: the one raised anew after it is what repeats.
    // The one the record's rulings name comes before the rest, as a past ruling's own index entry can share the title.
    const [first, ...later] = raised.filter((each) => placeKey(each) === key).map((each) => each.id);
    const named = [first, ruledBefore.get(key), ...later].filter(Boolean);
    const target = (ruling.attested ? ruledBefore.get(key) : null) ?? named.find((id) => !isClosed(index[id])) ?? named[0];
    if (target) ruling.ruled_id = target;
  }
  if (!checked) {
    const held = released ? entriesOf(before) : entriesOf({ carried: before?.carried }).filter((finding) => finding.attested);
    const named = released ? [] : [...listOf(groups.list), ...listOf(groups.ruled)];
    const own = [...named, ...Object.values(groups).flat().filter(holdsMerge)].map(heldKey);
    const reported = new Set(reportedIn(before).map(heldKey));
    const holds = held.filter(holdsMerge).filter(onceHeld(new Set(own)))
      .map((finding) => ({ ...finding, attested: (reported.has(heldKey(finding)) && before.head) || finding.attested || true }));
    if (holds.length) recorded.carried = [...listOf(recorded.carried), ...holds];
  }
  // The new findings take the mark of a twin in the record as it stood before this write, the result it replaces and
  // the index included, so a marked finding that lives only in that result or in a closed entry still ties its repeat.
  const recordedNow = new Set(Object.values(groups).flat());
  for (const finding of twinClosure([...recordedFindings(state), ...recordedNow], securitySeed)) if (recordedNow.has(finding)) finding.security = true;
  // With `changed`, the files of the pull request's own change, each listing outside it is `pre_existing`, after the
  // security mark, which keeps one open.
  if (changed instanceof Set) scopeFindings(recorded, changed);
  state.passes[passId] = recorded;
  const at = { pass: passId, stage: stage ?? stageOf(state, passId), reviewer: reviewer ?? reviewerOf(state, passId, result), head: result.head, range };
  for (const group of GROUPS) for (const finding of listOf(groups[group])) {
    // A hold an attest kept never takes the entry of a finding the same result lists: one that blocks reads open.
    if (isFindingId(finding.id) && !(finding.attested && lists(recorded, finding.id)) && !repeatsEntry(index, finding)) enter(index, finding, group, at);
  }
  return recorded;
}
