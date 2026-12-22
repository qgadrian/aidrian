// The product-mode checks of `aidrian quorum check`: the decide checks with no rebuttal round, the premise, the persona,
// and the provisional record.

import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { MAX_PLAN_OBJECTIONS } from '../config.mjs';
import { isDecisionId } from '../decisions.mjs';
import { insidePath, joinedInside, readRegularFile } from '../fs.mjs';
import { runGit } from '../git.mjs';
import { loadKnowledge } from '../knowledge.mjs';
import { ACCESS_DOC, personaDocs, personaProblems } from '../personas.mjs';
import { findProject, projectAt } from '../project.mjs';
import { passing, refParts, shown } from './citations.mjs';
import { checkDecideLedger, decideIdProblems, decideVerdictProblems, firstRulingEntries } from './decide-check.mjs';
import { sameModelProblems, saysText, schemaProblems } from './ledger.mjs';
import { MAX_PRODUCT_POSITIONS, paired, PRODUCT_CROSS_ID, PRODUCT_LEDGER_SCHEMA } from './product-schema.mjs';
import { continueGap, rulingGap } from './route.mjs';

// A product ledger as the decide rules see it: no rebuttal round, and no final ruling.
const decideView = (ledger) => ({ ...ledger, rebuttals: [], final_ruling: null });

function pairProblems(ledger) {
  const { witness, second_witness: second, interview_questions: questions, persona_docs: docs } = ledger;
  if (!witness || !second) return ['paired personas require witness and second_witness'];
  if (!questions?.length || !questions.every(saysText)) return ['interview_questions: expected nonblank Prepare questions'];
  const problems = [];
  if (ledger.trigger !== 'the Human asked') problems.push('trigger: only the Human starts a two-persona discussion');
  if (ledger.provisional !== undefined) problems.push('provisional: paired personas require a Human answer');
  if (ledger.human_answer !== null && (ledger.status !== 'complete' || !saysText(ledger.human_answer))) problems.push('human_answer: only a complete pair can hold a nonblank answer');
  if (ledger.loops.length) problems.push('loops: paired personas have no second pass');
  if (ledger.status === 'complete' && !saysText(ledger.draft?.walkthrough)) problems.push('draft.walkthrough: a complete pair needs the proposal shown to both personas');
  const selected = [witness.persona, second.persona];
  if (selected.some((doc, at) => docs[at] !== doc || docs.lastIndexOf(doc) !== at)) problems.push('persona_docs: put both selected personas first, once each in order');
  if (docs.some((doc) => joinedInside('', doc) !== doc)) problems.push('persona_docs: expected normalized repository-relative paths');
  for (const role of ['witness', 'second_witness']) {
    const { interview, walkthrough } = ledger[role];
    if (interview.length !== questions.length || interview.some(({ question, answer }, i) => question !== questions[i] || !saysText(answer))) {
      problems.push(`${role}.interview: answer each interview_questions entry exactly once in order`);
    }
    if (ledger.status === 'complete' && !saysText(walkthrough)) problems.push(`${role}.walkthrough: missing response`);
  }
  return problems;
}

// Only the prefix can declare a pair. Context can quote an entire other question.
const context = /^## Context\r?$/mu;
export const hasPersonaHeader = (plan) => /^[ \t]*#{2,}[ \t]*Personas\b/imu.test(plan.split(context, 1)[0]);

export function checkProductQuestion(ledger, { cwd, root, plan, bytes, env }) {
  if (!paired(ledger)) {
    if (hasPersonaHeader(plan)) return { problems: ['Personas header requires both paired fields'] };
    return ledger.ruling?.decision === 'rule' ? indexedPersonas(findProject(cwd), root) : { problems: [] };
  }
  const [header, body] = plan.split(context, 2);
  const lines = header.split(/\r?\n/u).filter((line) => line.trim());
  const pair = [ledger.witness.persona, ledger.second_witness.persona];
  const malformed = { problems: ['Personas: expected the two ordered paths immediately after the title and before Context'] };
  if (body === undefined || lines.length !== 3 || !/^# \S/u.test(header) || lines[1] !== '## Personas') return malformed;
  try {
    if (JSON.stringify(JSON.parse(lines[2])) !== JSON.stringify(pair)) return malformed;
  } catch {
    return malformed;
  }
  const hash = runGit(['hash-object', '--stdin'], root, { env, input: bytes });
  if (hash.status !== 0 || hash.stdout.trim() !== ledger.plan_hash) return { problems: ['plan_hash: cannot verify the full paired question'] };

  return indexedPersonas(projectAt(cwd), root, pair);
}

// All known repository personas limit backing. Only a selected pair needs a fully verifiable index.
export function indexedPersonas(project, root, pair) {
  if (!project) return { problems: [], currentPersonas: [] };
  const { buckets, errors } = loadKnowledge(project);
  if (pair && errors.length) return { problems: ['personas: cannot verify the knowledge index'] };
  const docs = personaDocs(project.root, buckets);
  const currentPersonas = docs.filter(({ id, shown }) => id !== ACCESS_DOC && !path.isAbsolute(shown))
    .map(({ file }) => path.relative(root, file));
  const problems = pair ? eligibilityProblems(root, pair, docs, currentPersonas) : [];
  return { problems, currentPersonas };
}

// Compare the same physical file across symlinks, case aliases and hard links. Use the same contained
// spelling as the citation reader, which accepts a trailing slash even for a file.
function fileKey(root, relative) {
  try {
    const stat = statSync(path.join(root, relative), { bigint: true });
    return stat.isFile() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

function eligibilityProblems(root, pair, docs, currentPersonas) {
  const identities = new Set();
  for (const [at, doc] of pair.entries()) {
    const invalid = [`Personas[${at}]: expected a unique, eligible repository persona`];
    const id = path.basename(doc, '.md');
    if (!id || id === 'all' || !currentPersonas.includes(doc) || docs.filter((entry) => entry.id === id).length !== 1) return invalid;
    if (insidePath(root, '', doc) !== doc) return invalid;
    const key = fileKey(root, doc);
    if (!key || identities.has(key)) return invalid;
    identities.add(key);
    const file = path.join(root, doc);
    try {
      // The question pins the canonical name. A link retargeted to a different valid persona must not pass.
      if (realpathSync(file) !== file || personaProblems(readRegularFile(file)).length) return invalid;
    } catch {
      return invalid;
    }
  }
  return [];
}

// Why a count does not say what it found, as the end of a line, or null: it holds a result with its source, or why it was not run.
function countGap(count) {
  if (!count || (!saysText(count.result) && !saysText(count.not_run))) return 'holds neither a result nor why it was not run';
  if (saysText(count.result) && saysText(count.not_run)) return 'holds both a result and why it was not run';
  return saysText(count.result) && !saysText(count.source) ? 'holds a result with no source' : null;
}

// The counts a product ledger owes, as lines that stop the check. An open ledger says how often the problem happens before
// anyone argues it, and a complete one, the state in which the Human is asked, has run or explained the count of each
// flipping fact that real data could settle: one that does not say counts as one, as its brief tells the judge, on a ledger
// with `sizing`. Only an ordinary ledger can predate these fields; one with `counts` owes a `sizing`.
function countProblems(ledger) {
  const { status, sizing, counts, outcome } = ledger;
  const problems = [];
  const older = !paired(ledger) && status !== 'open' && sizing === undefined && counts === undefined;
  const sized = older ? null : countGap(sizing);
  if (sized) problems.push(`sizing ${sized}: before the debate, count how often this happens and to whom, or say why not`);
  for (const [at, count] of (counts ?? []).entries()) {
    const gap = countGap(count);
    if (gap) problems.push(`counts[${at}] ${gap}: say what "${shown(count.question)}" found, or why it was not run`);
  }
  for (const [at, { fact, settles_from_data: countable, count }] of (outcome?.flips_if ?? []).entries()) {
    const gap = count !== undefined || (status === 'complete' && (countable ?? !older)) ? countGap(count) : null;
    if (gap) problems.push(`outcome.flips_if[${at}].count ${gap}: count "${shown(fact)}" in real data, or say why not, before the Human is asked`);
  }
  return problems;
}

// Why a product ledger does not fit, as lines that stop the check: the decide id rules on its positions, cases, and
// ruling; at most three positions; griller points U1 to E5, each once, by the id's letter, against a position; a draft
// for a position; an outcome only with a rule; a Human answer only to a ruling; and a provisional record only on a ledger
// `route --ledger` could continue on, naming an id a marker can hold. A complete ledger has a
// case per position, a ruling, and, on a rule, an outcome; countProblems says what it owes in counts. Its ruling never
// stands without `human_answer`, so an unanswered one is complete and deferred.
export function productProblems(ledger, maxLoops = MAX_PLAN_OBJECTIONS) {
  const problems = decideIdProblems({ ...decideView(ledger), cross: [], human_answer: null });
  if (ledger.positions.length > MAX_PRODUCT_POSITIONS) problems.push(`product mode holds at most ${MAX_PRODUCT_POSITIONS} positions, not ${ledger.positions.length}`);
  const known = new Set(ledger.positions.map(({ id }) => id));
  const seen = new Set();
  for (const point of ledger.cross) {
    if (!PRODUCT_CROSS_ID.test(point.id)) problems.push(`cross id "${shown(point.id)}" is not U1 to U5 or E1 to E5`);
    else if (seen.has(point.id)) problems.push(`cross id ${point.id} is used more than once`);
    seen.add(point.id);
    if (point.by !== point.id[0]) problems.push(`cross ${shown(point.id)} is by ${point.by}, not ${shown(point.id[0])}`);
    if (!known.has(point.against)) problems.push(`cross ${shown(point.id)} is against ${point.against}, not a position in this ledger`);
  }
  if (ledger.premise.citations.some(({ kind }) => kind === 'plan')) problems.push('premise cites the question file, which only repeats it');
  const persona = ledger.witness?.persona;
  if (paired(ledger)) problems.push(...pairProblems(ledger));
  if (persona !== undefined && (path.isAbsolute(persona) || path.normalize(persona).startsWith('..'))) problems.push(`witness.persona "${shown(persona)}" is not a path inside the repository`);
  if (ledger.loops.length > maxLoops) problems.push(`loops: ${ledger.loops.length}, more than the ${maxLoops} allowed`);
  if (ledger.witness === null && ledger.loops.some(({ back_to }) => back_to === 'interview')) problems.push('loops: back to an interview, but no end user took part');
  if (ledger.draft && !known.has(ledger.draft.winner)) problems.push(`draft names ${ledger.draft.winner}, not a position in this ledger`);
  if (ledger.outcome !== null && ledger.ruling?.decision !== 'rule') problems.push('outcome: set but no ruling rules');
  if (ledger.human_answer !== null && ledger.ruling === null) problems.push('human_answer: set but nothing was ruled');
  if (ledger.provisional !== undefined) {
    const gap = rulingGap(ledger) ?? continueGap(ledger);
    if (gap) problems.push(`provisional: ${gap}`);
    if (!isDecisionId(ledger.provisional.marker)) problems.push(`provisional: marker ${JSON.stringify(ledger.provisional.marker)} is no decision marker's id`);
  }
  problems.push(...countProblems(ledger));
  if (ledger.status === 'complete') {
    const cased = new Set(ledger.cases.map(({ position }) => position));
    for (const id of known) if (!cased.has(id)) problems.push(`position ${id} has no case in a complete ledger`);
    if (ledger.ruling === null) problems.push('ruling is null in a complete ledger');
    if (ledger.ruling?.decision === 'rule' && ledger.outcome === null) problems.push('outcome is null under a rule in a complete ledger');
  }
  return problems;
}

// A first ruling's faults no code change can cause, since they read only what it wrote: verdicts that miss what it rules on,
// and a rule with no verdict supporting its winner. Implementing a recommendation cannot excuse them.
function verdictFaults(ledger) {
  const { ruling } = ledger;
  if (!ruling) return [];
  const faults = decideVerdictProblems(ruling, firstRulingEntries(ledger));
  if (ruling.decision === 'rule' && !ruling.tested.some((verdict) => verdict.of === ruling.winner && verdict.supports === true)) faults.push("no verdict on the winner's case supports it");
  return faults.map((reason) => `ruling: invalid: ${reason}`);
}

// The marker statuses that keep a provisional ledger's stale exemption. Rejected or off the record, as after the Human's undo,
// the recommendation no longer stands, so a rerun must not ask on dead citations. A marker the writer has yet to see written reads as off the record.
const MARKER_KEEPS_EXEMPTION = Object.freeze(['unconfirmed', 'confirmed']);

// Checks a product ledger in place: the decide checks with no rebuttal round; the premise needs a passing citation;
// and a persona is a hypothesis, so a rule whose winner rests only on the persona's own doc goes back.
// `ctx.markerStatus` is what the docs on record say of a provisional ledger's marker, or null with none.
export function checkProductLedger(ledger, ctx) {
  // Two buckets can list the same doc. pairProblems already rejected repeated witnesses.
  if (paired(ledger)) ledger.persona_docs = [...new Set(ledger.persona_docs)];
  const { problems, escapes, stale: decideStale } = checkDecideLedger(decideView(ledger), ctx);
  // The Human's answer settles a product ledger, and acting on it often changes the code a case quoted. So does
  // implementing a provisional recommendation, which settles nothing and yet must not void itself, while its marker stands.
  const exempt = ledger.provisional !== undefined && MARKER_KEEPS_EXEMPTION.includes(ctx.markerStatus);
  const holdsToEvidence = ledger.human_answer === null && !exempt;
  const stale = holdsToEvidence ? decideStale : [];
  const complete = ledger.status === 'complete';
  const invalid = (line) => {
    problems.push(line);
    if (complete && holdsToEvidence) stale.push(line);
  };
  if (!passing(ledger.premise.citations, 'premise', ctx, problems, escapes).length) invalid('premise: invalid: no citation passes');
  const personas = new Set([...ledger.persona_docs, ...(ctx.currentPersonas ?? []), ledger.witness?.persona, ledger.second_witness?.persona]
    .map((doc) => insidePath(ctx.root, '', doc)).filter(Boolean));
  const { ruling } = ledger;
  if (ruling?.decision === 'rule' && ledger.outcome === null && !complete) problems.push('ruling: invalid: a rule has no outcome');
  if (personas.size && ruling?.decision === 'rule') {
    const won = ledger.cases.find(({ position }) => position === ruling.winner);
    const held = passing(won?.citations ?? [], `case ${ruling.winner}`, ctx, [], []);
    const backing = ruling.tested
      .filter((verdict) => verdict.of === ruling.winner && verdict.supports)
      .map((verdict) => won?.citations[verdict.citation])
      .filter((citation) => held.includes(citation));
    const identities = new Set([...personas].map((doc) => fileKey(ctx.root, doc)).filter(Boolean));
    const hypothesis = (citation) => {
      const doc = insidePath(ctx.root, '', refParts(citation).path);
      return doc && (personas.has(doc) || identities.has(fileKey(ctx.root, doc)));
    };
    if (backing.length && backing.every(hypothesis)) invalid('ruling: invalid: the winner rests only on the persona doc, which is a hypothesis');
  }
  // A deferred question must not be asked again on dead evidence, under a rule or an escalation alike.
  if (complete && holdsToEvidence) {
    // Only a coordinator-written escalate, with no verdicts, keeps the exemption from covering what it rules on.
    const hasVerdicts = ledger.ruling?.tested.length > 0;
    // One bad citation beside a passing one leaves a case or point standing: only an entry left with none is dead.
    const dead = (line) => /^(?:ruling|final ruling|premise)\.citations\[\d+\]/u.test(line) || /^(?:case|cross) \S+: no citation passes/u.test(line) || (line.startsWith('ruling: invalid: ') && (hasVerdicts || !/^ruling: invalid: (?:tested names|inference untested)/u.test(line)));
    stale.push(...problems.filter((line) => dead(line) && !stale.includes(line)));
  }
  // The exemption covers what implementing the recommendation can change, and only the Human's answer lifts the rest.
  if (complete && ledger.human_answer === null && ledger.provisional !== undefined) stale.push(...verdictFaults(ledger).filter((line) => !stale.includes(line)));
  return { ledger, problems, escapes, stale };
}

// A product ledger's lines that stop `check` before it reads a citation. `maxLoops` is asked for only on a ledger that fits its
// schema, since reading it can read config.json.
function productStops(ledger, maxLoops = () => undefined) {
  const stops = schemaProblems(ledger, PRODUCT_LEDGER_SCHEMA);
  if (!stops.length) stops.push(...productProblems(ledger, maxLoops()));
  if (!stops.length) stops.push(...sameModelProblems(ledger));
  return stops;
}

export { productStops };
