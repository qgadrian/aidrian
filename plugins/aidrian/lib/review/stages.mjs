// The second half of one `aidrian pr review` step: run the plan's stages in order, each as far as this step can take
// it (an exec reviewer, the review bot, an agent dispatch), judge each finished stage, then the evidence beyond the
// reviewers. Every return goes through the step's outcome writers on `s`, which lib/review/run.mjs defines.

import { markerFor } from '../review-gate.mjs';
import { ANSWERED, cleanBotAnswer, keepsRecordedCap } from '../pr-await-review.mjs';
import { sameCommit } from './state.mjs';
import { computeVerdict } from '../pr-checks.mjs';
import { namesCheck } from '../check-names.mjs';
import { isClean, resolve } from './diff.mjs';
import { blocks, execReading, recordFindings, repeatStands, rereadAt } from './findings.mjs';
import { withEndedWaivers } from './settled.mjs';
import { CUTTABLE, dedupe } from './split.mjs';
import { approveLine } from './approvals.mjs';
import { HARNESS_FLOW } from './plan.mjs';
import * as quota from './quota.mjs';
import { captureKeys, capturedUnder } from './visual.mjs';
import { inBaseWorktree } from './base-worktree.mjs';
import { captureAndAttach, closingRange, dispatchFor, listedFor, passInput, planPasses } from './dispatch.mjs';
import { refusedAtHead } from './in-force.mjs';

export const MAX_ATTEMPTS = 3;

// The check runs of one commit as `gh pr checks` rows: the evidence must be for the head under review.
const checkRows = (runs) => runs.map((run) => ({ name: run.name, state: run.status === 'completed' ? String(run.conclusion ?? 'unknown').toUpperCase() : 'PENDING' }));

// A pass that can still run as two halves: a slice pass splitPasses made, since only those are rebuilt from the record's
// `halved`. A plan command's own slice pass is never cut, so its timeout is never promised halves and the attempt
// limit stops it.
const canHalve = (state, pass) => pass[CUTTABLE] === true && (pass.files?.length ?? 0) > 1 && !state.halved?.[pass.id];

// Counts a step's failed passes on the record and cuts the ones that should run as two halves: the step's first failure
// of any kind, and every other timeout that can be cut, or that slice would run whole once more for nothing.
// A timeout cuts at once, since the same input again costs another full time limit; any other failure may pass on a
// retry, so it cuts at the second. Returns each counted failure's { halve, attempts, reason }.
function countFailures(state, head, failures) {
  const counted = failures.filter(([pass, outcome], index) => index === 0 || (outcome.status === 'timed_out' && canHalve(state, pass)));
  return counted.map(([pass, outcome, seconds]) => {
    const key = `${head}:${pass.id}`;
    state.failures[key] = (state.failures[key] ?? 0) + 1;
    const strikes = outcome.status === 'timed_out' ? 1 : 2;
    const halve = canHalve(state, pass) && state.failures[key] >= strikes;
    if (halve) state.halved = { ...(state.halved ?? {}), [pass.id]: true };
    const next = halve ? '; it runs as two halves next' : '';
    return { halve, attempts: state.failures[key], reason: `${pass.id}: ${outcome.reason} after ${seconds} s${next}` };
  });
}

// Runs the stages of the step that lib/review/step.mjs planned into `s`, and returns the step's result.
export async function runStages(s) {
  const { opts, config, env, forge, exec, awaitBot, root, cleanEnv, repo, repoArg, n, head, baseTip, review, state, plan, map, resultFor, quietSince, dispositionTable, fallbacks, keptSignoffs, visualEntries, isVisual, passes, removedTests, maxRounds, grantFloor, flowStatus, finish, capReached, quotaStop } = s;

  // The stage the last round runs first: the last one that needs no earlier result, so never the review bot, whose
  // answer is awaited after every earlier pass.
  const finalStage = [...plan.stages].reverse().find((stage) => stage.passes.every((pass) => map[pass.reviewer]?.kind !== 'remote')) ?? null;
  // A stop after the proportion stop passed a stage on (run.mjs proportionStop) lists that stage's open work first, so
  // nothing it found is dropped from the round or the result.
  const carried = (extra) => (s.overflow?.length ? { ...extra, open: [...s.overflow, ...(extra.open ?? [])] } : extra);
  // The review settings every result and dispatch note this step records was planned under (step.mjs prepareStep), which
  // a later step reuses it under alone (state.mjs keepPlannedUnder).
  const planned = s.settings?.digest ? { settings: s.settings.digest } : {};
  const current = state.rounds.at(-1);
  // A head that only caught up with the base at the cap (step.mjs `catchUp`) runs no pass: the cap carries to it.
  if (s.catchUp && state.rounds.length >= maxRounds) return capReached({ max_rounds: maxRounds });
  // A quiet push since the round's head keeps the round: it moves to this head, its number, cap, and last-round flag
  // as they were, and the heads it moved from go in its `quiet` list. The passes it touches still re-review it.
  const quiet = Boolean(current) && current.head !== head && quietSince(current.head);
  const newRound = current?.head !== head && !quiet;
  // The last round runs the final stage first, so an independent review always happens before the cap. A round that
  // started as the last one stays the last one on every later call for the same head, unless an extra round was
  // granted since: then a fix may have a new head again.
  const lastRound = newRound ? state.rounds.length + 1 === maxRounds : Boolean(current?.final) && state.rounds.length >= maxRounds;
  const roundsBefore = state.rounds.length;
  const roundBefore = current ? { head: current.head, at: current.at, quiet: current.quiet } : null;
  let opened = current?.head === head;
  let recorded = false;
  const openRound = () => {
    if (opened) return null;
    if (quiet) {
      current.quiet = [...(current.quiet ?? []), { from: current.head, at: current.at }];
      Object.assign(current, { head, at: new Date().toISOString() });
      opened = true;
      return null;
    }
    if (state.rounds.length >= maxRounds) return 'round_limit';
    state.rounds.push({ head, at: new Date().toISOString(), ...(lastRound ? { final: true } : {}) });
    if (lastRound && plan.stages.length > 1 && finalStage) state.overrides = [...new Set([...state.overrides, `round ${maxRounds} ran the ${finalStage.name} stage first`])];
    opened = true;
    return null;
  };
  // A run that produced nothing (a failure, a quota stop) gives its round back.
  const undoRound = () => {
    if (newRound && !recorded) state.rounds.length = roundsBefore;
    if (quiet && !recorded) {
      Object.assign(current, roundBefore);
      if (roundBefore.quiet === undefined) delete current.quiet;
      delete s.roundKept;
    }
  };
  // A quiet push moves the round to this head before any pass runs, so a step whose passes all carry still moves it.
  // The step's output says so in `round_kept`, beside its round number.
  if (quiet) {
    openRound();
    const reason = `a comment, doc, or test-only change since ${roundBefore.head.slice(0, 7)}: the round stays open; the passes it touches re-review it`;
    s.roundKept = { from: roundBefore.head, reason };
    plan.reasons = [...plan.reasons, reason];
  }
  // A pass `aidrian pr attest` recorded on this head before any step opened its round, as a session does that reviews
  // a push and attests it with no step between, is a review of this head all the same: its round opens here, or the
  // cap stops it. Only a result the step would use counts (resultFor), and it keeps the round, a quiet one too, when
  // another pass then fails.
  if (passes.some((pass) => sameCommit(resultFor(pass)?.head, head))) {
    const wasOpen = opened;
    if (openRound() === 'round_limit') return capReached({ max_rounds: maxRounds });
    recorded = true;
    // An attestation made before this round opened read its findings at the round before: read them again at this one.
    // The index takes the new readings too, as the step's own call gives ids to findings attest stored without one.
    if (!wasOpen) {
      for (const pass of passes) {
        const result = resultFor(pass);
        if (sameCommit(result?.head, head) && rereadAt(result, state.rounds.length)) recordFindings(state, pass.id, result, { mint: state.floored === true, kept: true });
      }
    }
  }

  // The review bot's request: the gate's marker sums every code-reviewer pass that counts for this head (a
  // carried-forward one too); with the gate on and none on record, nothing is posted. The plan's cap (the base branch's,
  // plus valid extra rounds) is the bot's too: a cap an earlier request recorded counts only under the Human's override
  // with no --max-rounds, so an approved raise runs at exactly its --max-rounds.
  // A request past the base branch's cap uses an extra round, granted on the signals of this head: the wait posts
  // nothing for another head (head_moved), and the next step reads the grant again on it.
  const gate = () => {
    if (!config.github.reviewGate.enabled) return {};
    const reviewed = passes.filter((pass) => pass.kind === 'agent' && pass.reviewer === 'code-reviewer').map(resultFor).filter(Boolean);
    if (!reviewed.length) return { reason: 'the review gate needs the code-reviewer pass on record before the bot is asked' };
    const findings = reviewed.reduce((total, result) => total + result.findings, 0);
    const open = reviewed.reduce((total, result) => total + result.open, 0);
    return { marker: markerFor({ pr: n, repo, head, reviewer: 'code-reviewer', findings, fixed: findings - open }) };
  };
  const wait = awaitBot ?? (await import('../pr-await-review.mjs')).awaitReview;
  const botWait = (extra) => wait({ pr: String(n), repo, head, request: true, reviewer: config.github.reviewer, timeoutSec: opts.timeoutSec ?? 840, intervalSec: 60, maxRounds, keepRecordedCap: keepsRecordedCap(env, opts.maxRounds !== undefined), validHead: head, grantFloor, notBefore: state.startedOver ?? null, ...extra }, { gate });
  const headMoved = (bot) => finish('incomplete', { reason: `the pull request moved to ${String(bot.head_sha).slice(0, 7)} before the request on an extra round: run the step again, which reads the grant on the new head`, retry_recommended: true });
  // The bot's answer for this head, recorded as its pass's result. A 👍, or the clean comment it answers a draft with
  // (pr-await-review.mjs latestBotSignal `clean`), leaves nothing open; any other answer holds at least one finding.
  // `holds_finding`: a receipt beside the bot's status card that still holds one of its findings at this head, kept on
  // the record so `fix_required` says the open work is the bot's earlier threads, not this answer. `threads_open` and
  // `settled_finding` stay on it too: an answer held open is read again below, and the second is what the step reports (run.mjs finish).
  const recordBot = (pass, bot) => {
    // An approving review with no inline comment is clean too, as the bot history reads it (extension.mjs botRounds).
    const clean = cleanBotAnswer(bot.signal);
    const open = clean ? 0 : Math.max(1, bot.signal?.line_comments ?? 0);
    const holds = !clean && bot.signal?.holds_finding === true;
    // With no inline comment to count, the one open finding is a floor: the answer may hold more (extension.mjs signals).
    const floor = !clean && !(bot.signal?.line_comments >= 1);
    const settled = clean && bot.signal?.settled_finding === true;
    const threadsOpen = holds && bot.signal?.threads_open === true;
    const signal = { kind: bot.signal?.kind ?? null, review_id: bot.signal?.review_id ?? null, ...(holds ? { holds_finding: true } : {}), ...(threadsOpen ? { threads_open: true } : {}), ...(settled ? { settled_finding: true } : {}) };
    state.passes[pass.id] = { head, reviewer: pass.reviewer, findings: open, open, ...(floor ? { floor: true } : {}), bot: signal, at: new Date().toISOString(), ...planned };
    recorded = true;
    reread.delete(pass.id);
  };
  // The bot's answers on this head that its card or its open threads hold: no push is needed to resolve a thread, and the
  // bot can update its card later, so the step reads each again, with no new request, and the result on record stands
  // until it has. Not one from before a usage limit the Human chose a fallback for: that choice is acted on instead.
  const reread = new Set(passes.filter((pass) => {
    const result = resultFor(pass);
    return !pass.beforeQuota && map[pass.reviewer]?.kind === 'remote' && result?.head === head && result.bot?.holds_finding === true;
  }).map((pass) => pass.id));
  // A request a wait posted, from either call, is on record for the head it asked about (`requested_head`), never
  // the last head the wait saw: the pull request may have moved past either since. Returns whether it asked about
  // this step's head.
  const noteRequest = (bot) => {
    if (!bot.requested) return false;
    const asked = typeof bot.requested_head === 'string' ? bot.requested_head : head;
    state.botRequest = { head: asked, at: new Date().toISOString() };
    return sameCommit(asked, head);
  };

  // The bot is asked as soon as a round opens on a head and the gate allows it, so it reviews while this machine's
  // passes, the agents, and CI run. Its stage still comes last: the step awaits its answer only once every earlier
  // stage passed, so nothing reads as reviewed before the bot answers. One request per head (`botRequest`): the wait
  // later only waits. A round the bot was asked on is kept, even when a local reviewer then fails. Every stop the
  // request can meet but a moved head (the cap, a usage limit) is left to the bot's stage, where it always was.
  const bot = passes.find((pass) => map[pass.reviewer]?.kind === 'remote' && !resultFor(pass));
  if (bot && !sameCommit(state.botRequest?.head, head) && !gate().reason && openRound() !== 'round_limit') {
    const asked = await botWait({ timeoutSec: 0 });
    if (asked.status === 'head_moved') {
      undoRound();
      return headMoved(asked);
    }
    // A request for a newer head: this step's head is no longer the pull request's, so no reviewer runs on it.
    if (asked.requested && !noteRequest(asked)) {
      undoRound();
      return finish('incomplete', { reason: `the pull request moved to ${String(asked.requested_head).slice(0, 7)}, and the review bot was asked about that head: run the step again`, retry_recommended: true });
    }
    if (ANSWERED.has(asked.status) && (!asked.head_sha || sameCommit(asked.head_sha, head))) recordBot(bot, asked);
    else if (asked.requested) recorded = true;
  }

  // In the last round the final stage runs first and is judged last, once the earlier stages' verdicts are in.
  const order = lastRound && plan.stages.length > 1 && finalStage ? [{ stage: finalStage, runOnly: true }, ...plan.stages.map((stage) => ({ stage }))] : plan.stages.map((stage) => ({ stage }));
  for (const { stage, runOnly } of order) {
    const unfinished = stage.passes.filter((pass) => !resultFor(pass) || reread.has(pass.id));
    // A pass runs once the passes it comes after have results: the cross-cutting pass waits for every slice.
    const pending = unfinished.filter((pass) => (pass.after ?? []).every((id) => resultFor(stage.passes.find((each) => each.id === id) ?? { id })));
    if (unfinished.length && !pending.length) return finish('incomplete', { reason: `${unfinished.map((pass) => pass.id).join(', ')} wait for passes that cannot finish`, retry_recommended: false });
    if (pending.length) {
      if (openRound() === 'round_limit') return capReached({ max_rounds: maxRounds });
      // At most `parallel` local reviewers per step: each runs up to its time limit, and a step must end inside one
      // shell call. The rest run on the next step, which `running` asks for.
      const ready = pending.filter((pass) => map[pass.reviewer]?.kind === 'exec');
      const execs = ready.slice(0, review.split?.parallel ?? 4);
      if (execs.length) {
        if (resolve(root, 'HEAD') !== head || !isClean(root)) {
          undoRound();
          const refused = refusedAtHead(s.project, baseTip, head, s.codex);
          if (refused) return finish('incomplete', { reason: refused, retry_recommended: false });
          return finish('incomplete', { reason: `a local reviewer reads the checkout: check out ${head.slice(0, 7)} with a clean working tree first`, checkout_head: head, retry_recommended: true });
        }
        // Codex reads the checkout at the head; a project's own reviewer runs as the base has it, and reads the head
        // through git (its input names both commits).
        // What each pass's input lists, kept for its write: the only ids a finding it returns may take.
        const listed = new Map(execs.map((pass) => [pass.id, listedFor(s, pass)]));
        const run = (tree) => Promise.all(execs.map((pass) => {
          const reviewer = map[pass.reviewer];
          const started = Date.now();
          // A repeat of a settled finding counts as ruled only when its own rating would let the step accept it now.
          const securityPass = state.planNote?.passes?.[pass.id]?.security === true;
          const stands = (finding) => repeatStands(finding, { round: state.rounds.length, table: dispositionTable, securityPass });
          return exec(reviewer, passInput(s, pass, stage), { root: reviewer.builtIn ? root : tree, env: cleanEnv, stands }).then((outcome) => [pass, outcome, Math.round((Date.now() - started) / 1000)]);
        }));
        const outcomes = execs.some((pass) => !map[pass.reviewer].builtIn) ? await inBaseWorktree(root, baseTip, run) : await run(root);
        for (const [pass, outcome, seconds] of outcomes) {
          if (outcome.status !== 'done') continue;
          // From review round N, the disposition table makes a low finding a residual, and in any round it rules on a
          // finding of medium severity or lower, no security finding, that carries the reviewer's own likelihood and
          // affects (findings.mjs execReading): one it accepts is recorded accepted, blocks nothing, and `residuals` names
          // it for the pull request body. cleanOutput (reviewers.mjs) already limits a reviewer's output to the schema's
          // keys; this strip is the step's own rule for any exec outcome, so the three these rules set are dropped first:
          // a printed `state: 'fixed'` closes nothing. So is a printed `pre_existing`: whether a finding lies outside the
          // change is the step's to say (findings.mjs scopeFindings), from `s.ownPaths`.
          const securityPass = state.planNote?.passes?.[pass.id]?.security === true;
          const list = outcome.findings.map(({ state: _state, disposition: _disposition, accepted_by: _acceptedBy, pre_existing: _preExisting, ...finding }) => execReading(finding, { round: state.rounds.length, table: dispositionTable, securityPass }));
          // A finding the reviewer returned as already ruled (lib/review/settled.mjs) counts among the findings, never as
          // open, and stays on the record as `ruled`, which the summary comment lists and the next head reads as settled.
          // The carried rulings the pass was offered, an anchored residual's among them, stay as `carried` whether or not
          // it repeated them, so a head with no repeat does not end them. A waiver above low it was no longer offered stays
          // there too, marked ended, so the hold on auto-merge outlives the anchor.
          const ruled = Array.isArray(outcome.ruled) ? outcome.ruled : [];
          const carried = withEndedWaivers(state, ruled, Array.isArray(outcome.carried) ? outcome.carried : []);
          // Every finding gets its id, its security mark, and its checked file and line from the one function that
          // writes them (findings.mjs recordFindings), which stores the pass's result. `exec` tells it from a counts-form
          // attest, so a residual line of the body may accept its findings (settled.mjs acceptByBody).
          recordFindings(state, pass.id, {
            head, exec: true, reviewer: pass.reviewer, seconds, files: Array.isArray(pass.files) ? [...pass.files].sort() : null, findings: list.length + ruled.length, open: list.filter(blocks).length, list, verdicts: outcome.verdicts,
            ...(ruled.length ? { ruled } : {}), ...(carried.length ? { carried } : {}),
            ...(pass.role ? { contracts: outcome.contracts ?? [], cross_notes: outcome.cross_notes ?? [] } : {}), dropped: outcome.dropped, ...planned,
          }, { mint: state.floored === true, securityPass, paths: s.paths.at(head), listed: listed.get(pass.id), plan: planPasses(plan), stage: stage.name, reviewer: pass.reviewer, range: closingRange(root, s.base), changed: s.ownPaths });
          recorded = true;
        }
        const outOfQuota = outcomes.find(([, outcome]) => outcome.status === 'quota');
        if (outOfQuota) {
          undoRound();
          return quotaStop(outOfQuota[0], stage, outOfQuota[1].reason);
        }
        const failures = outcomes.filter(([, outcome]) => outcome.status !== 'done');
        if (failures.length) {
          const counted = countFailures(state, head, failures);
          const stuck = counted[0].attempts >= MAX_ATTEMPTS && !counted[0].halve;
          undoRound();
          return finish(stuck ? 'stuck' : 'incomplete', { reason: counted.map((each) => each.reason).join('; '), attempts: counted[0].attempts, retry_recommended: !stuck });
        }
        // Passes still without a result, a cross pass included, keep the stage open: a partial review never passes.
        const left = stage.passes.filter((pass) => !resultFor(pass) && map[pass.reviewer]?.kind === 'exec');
        if (left.length) return finish('running', { stage: stage.name, done: stage.passes.filter((pass) => resultFor(pass)).length, total: stage.passes.length });
      }
      const remote = pending.find((pass) => map[pass.reviewer]?.kind === 'remote');
      if (remote) {
        // The bot's answer is awaited only after every earlier pass has a result, under the plan's own cap: nothing here
        // raises the cap the request records. A head already asked about is only waited for, never asked about again.
        const waiting = plan.stages.slice(0, plan.stages.indexOf(stage)).flatMap((each) => each.passes).filter((pass) => !resultFor(pass));
        if (waiting.length) return finish('incomplete', { reason: `the review bot waits for ${waiting.map((pass) => pass.id).join(', ')}`, retry_recommended: true });
        const bot = await botWait({ request: !reread.has(remote.id) && !sameCommit(state.botRequest?.head, head) });
        noteRequest(bot);
        if (bot.status === 'head_moved') {
          undoRound();
          return headMoved(bot);
        }
        if (bot.status === 'review_required') {
          undoRound();
          return finish('incomplete', { reason: bot.reason, retry_recommended: false });
        }
        if (bot.status === 'timed_out' || bot.status === 'blocked_quota' || bot.status === 'round_limit') {
          if (!bot.requested) undoRound();
          if (bot.status === 'blocked_quota') return quotaStop(remote, stage, bot.reason ?? 'the review bot posted a usage-limit notice', { bot });
          return bot.status === 'round_limit' ? capReached({ bot }) : finish(bot.status, { bot });
        }
        // A push during the wait: the bot's answer is for another commit, so it counts for nothing here.
        if (bot.head_sha && bot.head_sha !== head) return finish('incomplete', { reason: `the pull request moved to ${String(bot.head_sha).slice(0, 7)} during the wait: run the step again`, retry_recommended: true });
        recordBot(remote, bot);
      }
      const agents = pending.filter((pass) => map[pass.reviewer]?.kind === 'agent' || pass.kind === 'agent');
      if (agents.length) {
        recorded = true;
        if (visualEntries.length && agents.some(isVisual) && !capturedUnder(s.manifest, s.settings?.digest)) await captureAndAttach(s);
        // What each dispatched pass covers, so its attest records the same files, its stage and whether the head's plan
        // requires the security reviewer for it, which its attest's findings take, the delta base its input named, and
        // the ids it listed, the only ids a finding it returns may take (findings.mjs recordFindings).
        const dispatch = agents.map((pass) => dispatchFor(s, pass, stage));
        state.dispatched = { ...(state.dispatched ?? {}), ...Object.fromEntries(agents.map((pass, i) => [pass.id, { head, files: Array.isArray(pass.files) ? [...pass.files].sort() : null, stage: stage.name, security: state.planNote?.passes?.[pass.id]?.security === true, base: dispatch[i].base, listed: listedFor(s, pass), ...planned }])) };
        return finish('dispatch', { stage: stage.name, dispatch });
      }
    }
    // Every pass of this stage has its result: what the stages whose every pass has one left out closes as not reported
    // again, through the one writer of finding ids (findings.mjs recordFindings).
    recordFindings(state, null, null, { plan: planPasses(plan), head, complete: new Set(plan.stages.filter((each) => each.passes.every((pass) => resultFor(pass))).map((each) => each.name)), range: closingRange(root, s.base) });
    if (runOnly) continue;
    const open = stage.passes.map((pass) => [pass, resultFor(pass)]).filter(([, result]) => result?.open > 0);
    const unsigned = plan.flows.filter((flow) => stage.passes.some((pass) => (pass.flows ?? []).includes(flow.id))).map((flow) => [flow, flowStatus(flow)]).filter(([, status]) => !status.signed);
    // A stage the Human chose to review in place of an out-of-quota reviewer waits for their sign-off before the next.
    const unsignedStage = fallbacks.find((stop) => stop.stage === stage.name && stop.choice === quota.HUMAN && !stop.signoff);
    if (open.length || unsigned.length) {
      const extra = {
        stage: stage.name,
        open: open.map(([pass, result]) => ({ pass: pass.id, reviewer: pass.reviewer, head: result.head, open: result.open, findings: result.list ?? null, ...(result.floor === true ? { floor: true } : {}), ...(result.bot?.holds_finding ? { holds_finding: true } : {}), ...(result.bot?.threads_open ? { threads_open: true } : {}), ...(result.dropped?.length ? { dropped: result.dropped } : {}) })),
        // One entry per mistake when slices and the cross pass report the same one.
        ...(stage.passes.some((pass) => pass.role) ? { findings_merged: dedupe(open.map(([pass, result]) => [pass.id, result.list ?? []])) } : {}),
        flows: unsigned.map(([flow, status]) => flowEntry(s, flow, status)),
      };
      // The proportion stop (lib/review/proportion.mjs): a stage whose every open finding is overflow the stop files is
      // passed on, so every later stage reviews the head too. Never in the last round, whose cap files them as before,
      // and never past a stage the Human took over and has not signed off: that sign-off comes first.
      if (!lastRound && await s.proportionStop(extra, { advance: !unsignedStage })) continue;
      // A fix needs a new head, and in the last round there is none left: that is the cap, with the work named.
      return (lastRound ? capReached : (more) => finish('fix_required', more))(carried(extra));
    }
    if (unsignedStage) return finish('human_required', carried({ stage: stage.name, flows: [], command: [quota.signoffCommand(n, unsignedStage, repoArg)] }));
  }
  // Evidence beyond the reviewers: no flow test deleted without the Human's word, and the required checks of the
  // flows the change touches passed on this head.
  const unaccepted = removedTests.filter((each) => state.signoffs[each.flow]?.head !== head);
  if (unaccepted.length) return lastRound ? capReached({ stage: 'evidence', tests_removed: unaccepted }) : finish('fix_required', carried({ stage: 'evidence', tests_removed: unaccepted }));
  const wanted = [...new Set(plan.flows.flatMap((flow) => review.flows[flow.id]?.checks ?? []))];
  if (wanted.length) {
    // A flow's `checks` entries are read by check-names.mjs here too, the same as the verdict reads them below: a part
    // of a name filters the matrix's rows in, and a `=` entry filters in the one row it names. Raw `includes` filtered
    // every row out for a `=` entry and the verdict then read it as never reported, so the evidence step pended for good.
    const rows = checkRows(forge.checkRuns(repo, head)).filter((row) => wanted.some((part) => namesCheck(row.name, part)));
    const verdict = computeVerdict(rows, { requiredChecks: wanted });
    if (verdict.verdict === 'pending') return finish('checks_pending', { checks: verdict.pending });
    if (verdict.verdict === 'failing') {
      const extra = { stage: 'evidence', checks_failing: [...verdict.failing, ...(verdict.unexpected_skips ?? [])] };
      return lastRound ? capReached(extra) : finish('fix_required', carried(extra));
    }
  }
  const human = plan.flows.filter((flow) => flow.signoff === 'human' && !keptSignoffs.has(flow.id));
  if (human.length) return finish('human_required', carried({ flows: human.map((flow) => flow.id), command: human.map((flow) => `aidrian pr signoff ${n} --flow ${flow.id} --head ${head}${repoArg}`) }));
  // Every stage passed but the overflow the proportion stop passed on: the review stops on this head (run.mjs proportionCap).
  if (s.overflow?.length) return s.proportionCap({ stage: 'proportion', open: s.overflow });
  return finish('received', {});
}

// One flow left unsigned on this head, as a result's `flows` lists it.
function flowEntry(s, flow, status) {
  const disputed = status.disputed.filter((id) => status.open.includes(id));
  return {
    flow: flow.id, violated: status.open, unverified: status.unverified,
    // Reviewers disagree: the Human decides, and the invariant then passes on the evidence.
    ...(disputed.length ? { disputed, overrule: disputed.map((id) => overruleCommand(s, flow, id)) } : {}),
    next: nextSteps(s, flow, status),
  };
}

// The flows a result at the round cap lists: `listed`, those of the stage that stopped it, then every other flow of the
// plan with a violated verdict that counts on this head. The last round runs the final stage first, so that stage may have
// found a violation an earlier stage's stop would leave out, and no later round would show it. Undefined when there is
// none to add.
// SHORTCUT: on a head pushed past the cap that no round reviewed, a verdict whose files the push touched does not count,
// so its reason is not shown. It is enough that the cause still names the flow in `unsigned`, with the head it was
// reviewed at, and still blocks; showing the reason needs the verdicts kept on the round's cause (run.mjs capCause).
export function capFlows(s, listed = []) {
  const held = new Set(listed.map((entry) => entry.flow));
  const others = s.plan.flows.filter((flow) => !held.has(flow.id)).map((flow) => [flow, s.flowStatus(flow)]);
  const added = others.filter(([, status]) => status.open.length).map(([flow, status]) => flowEntry(s, flow, status));
  return added.length ? [...listed, ...added] : undefined;
}

// The Human's way out of a dispute on this head.
function overruleCommand({ n, head, repoArg = '' }, flow, id) {
  return `aidrian pr signoff ${n} --flow ${flow.id} --overrule ${id} --head ${head} --reason "<why>"${repoArg}`;
}

// What closes each open invariant of a flow on this head, so no session has to invent a command: a violated one is
// fixed in the code, or, when another reviewer disputes it, overruled by the Human. An unverified one closes on
// evidence: an approver's review when the invariant names approvers and both switches are on, the Human's
// acceptance, and, for a flow a visual reviewer judges with no capture of this head, the capture's own status line.
// `commands` holds only `aidrian pr signoff` commands, for the Human's shell once `--check` passes; `notes` holds
// the rest: the fix to make, the approval to ask for, the capture's status. A violated or disputed entry's `verdicts`
// holds what each reviewer wrote. That text is untrusted, so it stays in those fields, as a finding's does in its own,
// and never enters a note, which the session follows.
function nextSteps(s, flow, status) {
  const { n, head, repoArg = '', passes, visualEntries, manifest, isVisual, approvalPath, rejectedVerdicts, violatedVerdicts, settle } = s;
  const judged = settle?.on && flow.id !== HARNESS_FLOW;
  const violated = status.open.map((id) => {
    const verdicts = violatedVerdicts(flow.id, id);
    const missing = verdicts.filter((each) => each.reason === null).map((each) => `the reason is missing: the record holds none for the violated verdict of ${each.reviewer}, which still blocks. Check the invariant against the change yourself`);
    if (!status.disputed.includes(id)) return { invariant: id, state: 'violated', verdicts, commands: [], notes: ['fix the code', ...missing] };
    return { invariant: id, state: 'disputed', verdicts, commands: [overruleCommand(s, flow, id)], notes: missing, ...(judged ? { settle: `aidrian pr settle ${n} --flow ${flow.id} --overrule ${id} --head ${head} --judge <agent> --reason "<why>"${repoArg}` } : {}) };
  });
  const visualFlow = visualEntries.length > 0 && passes.some((pass) => isVisual(pass) && (pass.flows ?? []).includes(flow.id));
  const capture = visualFlow && captureKeys(manifest).size === 0
    ? (manifest ? `the visual capture of ${head.slice(0, 7)} is ${manifest.status}${manifest.reason ? `: ${manifest.reason}` : ''}` : `no visual capture of ${head.slice(0, 7)} ran`)
    : null;
  const unverified = status.unverified.map((id) => {
    const approvers = flow.invariants.find((each) => each.id === id)?.approvers ?? [];
    return {
      invariant: id,
      state: 'unverified',
      commands: [`aidrian pr signoff ${n} --flow ${flow.id} --accept ${id} --evidence "<URL of a comment or review of this pull request>" --reason "<what it shows>" --head ${head}${repoArg}`],
      ...(judged ? { settle: `aidrian pr settle ${n} --flow ${flow.id} --accept ${id} --evidence "<URL of a comment or review of this pull request>" --reason "<what it shows>" --head ${head} --judge <agent>${repoArg}` } : {}),
      notes: [
        ...(rejectedVerdicts?.(flow.id, id) ?? []).map((each) => `${each.reviewer} answered ${each.verdict}, but its evidence does not count (${each.problem}): dispatch that reviewer again to cite path:line, test:<name>, or capture:<key>, which closes this with no sign-off`),
        ...(approvers.length && approvalPath?.on ? [`ask for an approving review of ${head} by ${approvers.join(' or ')}, whose body holds the line: ${approveLine(flow.id, id)}`] : []),
        ...(capture ? [capture] : []),
      ],
    };
  });
  return [...violated, ...unverified];
}
