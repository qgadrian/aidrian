import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import * as awaitReview from '../plugins/aidrian/lib/pr-await-review.mjs';
import { raiseAsk } from '../plugins/aidrian/lib/review/extension.mjs';
import { noAskReason } from '../plugins/aidrian/lib/rules/review-extend.mjs';
import { EXIT as reviewExit } from '../plugins/aidrian/lib/review/run.mjs';
import { humanShellRuns } from '../plugins/aidrian/lib/hosts/index.mjs';
import { ASK_ROUTE, check, OVERRIDE_REASON, RAISE_RAN, raiseForm, shellGrantOf } from '../plugins/aidrian/lib/rules/github/review-rounds.mjs';

// The deny of `command`, which must start with the rule's message: what follows it is the miss the rule names.
const missOf = (command, context) => {
  const denied = check(command, context) ?? '';
  assert.ok(denied.startsWith(OVERRIDE_REASON), `${command}: ${denied}`);
  return denied.slice(OVERRIDE_REASON.length);
};

// A project with one remote, `o/r`, and a transcript of `answers`, one AskUserQuestion answer an entry, then `entries`
// as they are, in a Claude Code session.
function setup(t, answers, entries = []) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-rounds-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], { cwd: dir });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { reviewer: 'bot[bot]' } }));
  const file = path.join(dir, 't.jsonl');
  const lines = [...answers.map((one) => ({ type: 'user', toolUseResult: { answers: one } })), ...entries];
  writeFileSync(file, lines.map((one) => JSON.stringify(one)).join('\n'));
  return { cwd: dir, env: { CLAUDECODE: '1' }, input: { transcript_path: file } };
}

test('the round override runs only as the exact raise the Human approved in the session', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve (Recommended)' }]);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4', context), null);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 4', context), null);
  for (const command of [
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 5',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 1 --max-rounds 4',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds "$N"',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr attest 12 --max-rounds 4',
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 npm test',
    'export AIDRIAN_ALLOW_EXTRA_ROUNDS=1',
  ]) missOf(command, context);
});

test('with no Approve answer the round override stays denied', (t) => {
  const command = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4';
  missOf(command, setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Deny' }]));
  missOf(command, setup(t, []));
});

test('a raise approved for another repository does not run here', (t) => {
  const context = setup(t, [{ 'Raise the cap on fork/r#12 to --max-rounds 4?': 'Approve' }]);
  missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4', context);
});

test('an approved raise aimed elsewhere, or in a checkout with several remotes, stays denied', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }]);
  const raise = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4';
  for (const aimed of [`cd /other && ${raise}`, `env -C /other ${raise}`, `GH_REPO=x/y ${raise}`]) missOf(aimed, context);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: context.cwd });
  missOf(raise, context);
});


test('in a checkout with several remotes, the first deny names the `--repo` route and the Human`s own shell', (t) => {
  // 2026-11-10: an approved answer naming <owner>/<name>#<PR> and --max-rounds <N> was refused three times, each with the
  // same message, which sent the session back to the question it had already asked. Two remotes were the cause.
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve --max-rounds 4 (Recommended)' }]);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: context.cwd });
  for (const command of ['AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4', 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 env -C "$W" aidrian pr review 12 --with-bot --max-rounds 10']) {
    const miss = missOf(command, context);
    assert.match(miss, /This checkout's remotes name more than one repository \(o\/r, up\/r\)/u, command);
    assert.match(miss, /only on a raise that ends in `--repo <owner>\/<name>`, the one the question or grant names/u, command);
    assert.match(miss, new RegExp(`\`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 ${command.includes('--with-bot') ? '--with-bot ' : ''}--max-rounds <N> --repo <owner>/<name>\``, 'u'), 'the raise to run, for this pull request');
    assert.match(miss, /in their own shell/u, command);
    assert.match(miss, /`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 (?:--with-bot )?--max-rounds <N>` to run in their own shell/u, 'the command to hand over, for this pull request');
    assert.equal(miss.includes('--with-bot'), command.includes('--with-bot'), 'the handover keeps the bot stage the command asked for');
    assert.match(miss, /^ Stop at round_limit.*`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N> --repo <owner>\/<name>`/su, 'the ask route, with the `--repo` the raise ends in');
  }
  const bot = missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 5', context);
  assert.match(bot, /`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds <N>`/u, 'the bot`s own count, not the plan`s');
});

test('in a checkout with several remotes, an answer counts on the raise whose `--repo` it names, and only there', (t) => {
  // The checkout of #251: two remotes of one repository, a third remote of it, and a remote of another repository.
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }]);
  for (const [name, url] of [['origin-https', 'https://github.com/o/r'], ['mirror', 'git@github.com:o/r.git'], ['other', 'https://github.com/qg/voila.git']]) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: context.cwd });
  }
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo o/r', context), null, 'the repository the answer names');
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo O/R', context), null, 'in any letter case, as the forge reads it');
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 4 --repo o/r', context), null, 'the bot`s raise');
  assert.match(missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4', context), /remotes name more than one repository \(o\/r, qg\/voila\)/u, 'no --repo: the forge default may be either');
  assert.match(missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo qg/voila', context), /No answered question names `qg\/voila#12`/u, 'the other remote`s repository, which the answer does not name');
  for (const aimed of ['--repo x/y', '--repo https://github.com/o/r', '--repo github.com/o/r', '--repo o/r.git']) {
    assert.match(missOf(`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 ${aimed}`, context), /`--repo` must name, written out as `<owner>\/<name>`, one of the repositories this checkout's remotes name \(o\/r, qg\/voila\)/u, aimed);
  }
  for (const shape of ['--repo o/r --repo o/r', '--repo "$R"', '--repo']) missOf(`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 ${shape}`, context);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --repo o/r --max-rounds 4', context), null, 'right after the pull request, as the review step prints its rerun');
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --repo o/r --request --max-rounds 4', context), null, 'the bot`s rerun as printed');
  missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --repo o/r --max-rounds 4 --repo o/r', context);
  missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds --repo o/r 4', context);
  for (const aimed of ['cd /other && AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo o/r', 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 env -C /other aidrian pr review 12 --max-rounds 4 --repo o/r', 'GH_REPO=qg/voila AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo o/r']) {
    missOf(aimed, context);
  }
});

test('in a checkout with one remote, a `--repo` must name it', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }, { 'Raise the cap on fork/r#12 to --max-rounds 4?': 'Approve' }]);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo o/r', context), null);
  assert.match(missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4 --repo fork/r', context), /one of the repositories this checkout's remotes name \(o\/r\)/u, 'an answer naming a repository that is no remote');
});

test('every deny of the round override names what the transcript or the command missed', (t) => {
  const raise = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4';
  assert.match(missOf(raise, setup(t, [])), /^ Stop at round_limit.* The transcript holds no AskUserQuestion answer\.$/su, 'one remote, nothing waiting: the ask, then the miss');
  assert.match(missOf(raise, setup(t, [{ 'Grant round 5 on #12?': 'Approve' }])), /No answered question names `o\/r#12`/u);
  assert.match(missOf(raise, setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 5?': 'Approve' }])), /The questions naming `o\/r#12` do not name `--max-rounds 4`/u);
  assert.match(missOf(raise, setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Deny' }])), /The Human picked "Deny"/u);
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }]);
  for (const aimed of [`cd /other && ${raise}`, `env -C /other ${raise}`, `${raise} && echo done`]) assert.match(missOf(aimed, context), /one plain command/u, aimed);
  for (const shape of ['AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds "$N"', 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --depth deep --max-rounds 4', 'export AIDRIAN_ALLOW_EXTRA_ROUNDS=1']) {
    assert.match(missOf(shape, context), /only `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N>`/u, shape);
  }
});

test('an approved raise runs on the review step that also runs the bot', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }]);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --with-bot --max-rounds 4', context), null);
  assert.ok(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --with-bot --max-rounds 4', context), 'await-review takes --request, not --with-bot');
});

test('while a check at the cap waits for the judge or the Human, the override deny names that route first', (t) => {
  const context = setup(t, [{ 'Grant round 5 on #12?': 'Grant round 5 (Recommended)' }]);
  const project = projectAt(context.cwd);
  const state = emptyState(12, 'o/r');
  state.extensions = [{ source: 'plan', round: 4, head: 'd', status: 'judging' }];
  writeLocalState(project, state);
  // Every case's checkout is o/r, so the record would reach the cases after this one. A t.after hook would run once
  // setup's has removed the checkout, where the project's state folder can no longer be found.
  try {
  const judging = missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 5', context);
  assert.match(judging, /The check at round 4 on pull request #12 waits for the judge/u);
  assert.match(judging, /`aidrian pr extend 12 --verdict extend\|stop/u);
  assert.match(judging, /with the options it ran with, such as its `--with-bot` and `--max-rounds`/u, 'a rerun with other options plans another review');
  assert.ok(judging.indexOf('waits for the judge') < judging.indexOf('No answered question'), 'the route comes before the miss');
  state.extensions = [{ source: 'bot', round: 4, head: 'd', status: 'asking', judge: { verdict: 'extend', reason: 'r', at: '2026-11-01T10:00:00.000Z' } }];
  writeLocalState(project, state);
  const asking = missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 5', context);
  assert.match(asking, /waits for the Human.*`aidrian pr extend 12 --human approve`/su);
  } finally {
    writeLocalState(project, emptyState(12, 'o/r'));
  }
});

// Issue #235: the Human's typed grant of review rounds. `typed` is a prompt the Human typed, as Claude Code writes it.
const typed = (content, extra = {}) => ({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content }, ...extra });
const answer = (question, label, timestamp) => ({ type: 'user', toolUseResult: { answers: { [question]: label } }, ...(timestamp ? { timestamp } : {}) });
const GRANT = 'grant up to 6 review rounds on o/r#12';
const raises = (pr, max) => [
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review ${pr} --max-rounds ${max}`,
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review ${pr} --with-bot --max-rounds ${max}`,
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review ${pr} --request --max-rounds ${max}`,
];
const runs = (context, max = 5) => check(`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds ${max}`, context) === null;

test('a typed grant runs every --max-rounds up to its count on the three command forms, and refuses one above it', (t) => {
  const context = setup(t, [], [typed(GRANT)]);
  for (const max of [1, 4, 6]) for (const command of raises(12, max)) assert.equal(check(command, context), null, command);
  for (const command of raises(12, 7)) {
    assert.match(missOf(command, context), /The Human's typed grant on `o\/r#12` allows `--max-rounds` up to 6, not 7\. The transcript holds no AskUserQuestion answer\.$/u, command);
  }
  assert.match(missOf(raises(13, 4)[0], context), /A typed grant in this session names another pull request, or no repository, not `o\/r#13`\./u);
});

test('the latest typed grant decides, and a queued prompt counts as a typed one', (t) => {
  const later = setup(t, [], [typed('grant up to 10 review rounds on o/r#12'), typed('grant up to 3 review rounds on o/r#12')]);
  assert.match(missOf(raises(12, 5)[0], later), /allows `--max-rounds` up to 3, not 5/u, 'a later, smaller grant wins');
  assert.ok(runs(setup(t, [], [typed('grant up to 3 review rounds on o/r#12'), typed('grant up to 10 review rounds on o/r#12')])));
  assert.match(missOf(raises(12, 1)[0], setup(t, [], [typed(GRANT), typed('grant up to 0 review rounds on o/r#12')])), /up to 0, not 1/u, 'a grant of 0 withdraws it');
  assert.ok(runs(setup(t, [], [typed(GRANT, { promptSource: 'queued' })])), 'typed while the agent worked');
  assert.ok(runs(setup(t, [], [typed('grant up to 6 review rounds on o/r#12'), typed('grant up to 1 review round on x/y#9')])), 'a grant on another pull request leaves this one');
});

test('a typed grant is the whole message, past what the host tagged as pasted', (t) => {
  for (const content of [
    GRANT,
    '  GRANT UP TO 6 REVIEW ROUNDS ON O/R#12.\t',
    'grant up to 6 review round on o/r#12\r\n',
    [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }, { type: 'text', text: GRANT }],
    `<pasted_content id="1">\nsome log\n</pasted_content id="1">\n${GRANT}`,
  ]) assert.ok(runs(setup(t, [], [typed(content)])), JSON.stringify(content));
  // A short paste reaches the transcript untagged, so a grant line inside a longer message may be quoted text.
  for (const content of [
    `Thanks, that is clear.\n${GRANT}\nThen open the pull request.`,
    `${GRANT} what does this do?`,
    `${GRANT}\nwhat does this do?`,
    `Look at this:\n<pasted_content id="1">\nsome log\n</pasted_content id="1">\n${GRANT}`,
    `The bot said\u2028${GRANT}\u2028and stopped.`,
    `The bot said\u2029${GRANT}\u2029and stopped.`,
    `The bot said\r${GRANT}\rand stopped.`,
    `${GRANT}\u2028`,
    `${GRANT}\r`,
    `\u200b${GRANT}`,
    `${GRANT}\u2029`,
    `\ufeff${GRANT}`,
    `${GRANT}\v`,
    `${GRANT}\f`,
    `Please ${GRANT} now`,
    `do not ${GRANT}`,
    `${GRANT} if the checks pass`,
    'grant up to <N> review rounds on o/r#12',
    'grant up to 6 review rounds on #12',
    'grant up to 6 review rounds on x/y#12',
    `Read this:\n<pasted_content id="1">\n${GRANT}\n</pasted_content id="1">\n`,
    `Read this:\n<pasted_content id="1">\n${GRANT}\n`,
    `<pasted_content id="1">\nlog\n</pasted_content>\n${GRANT}\n</pasted_content id="1">`,
    [{ type: 'text', text: 'see the image' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }],
  ]) assert.equal(runs(setup(t, [], [typed(content)])), false, JSON.stringify(content));
});

test('the typed message of 2026-11-10 is refused with the line to type, and the deny quotes none of it', (t) => {
  const words = 'I will go to bed now so you are granted as taking up to 10 reviews, otherwise open the PR and merge.';
  const miss = missOf(raises(12, 5)[0], setup(t, [], [typed(words, { promptSource: 'queued' })]));
  assert.match(miss, /A typed message of the Human reads like a grant of review rounds, but not in the form this rule reads\. The Human types, as a message of its own: `grant up to <N> review rounds on o\/r#12`\./u);
  assert.ok(miss.indexOf('reads like a grant') < miss.indexOf('The transcript holds no AskUserQuestion answer.'), 'the answer route`s miss stays last');
  for (const part of ['go to bed', 'granted as taking', 'open the PR']) assert.ok(!miss.includes(part), part);
});

test('the 2026-11-10 question and answer authorize the raise in a checkout with one remote', (t) => {
  // A guard on the cause found: on that day the checkout had two remotes, which the case for several remotes covers.
  const question = 'Pull request o/r#12 is at its review round cap (4). Run `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 5` for one more round?';
  assert.ok(runs(setup(t, [{ [question]: 'Approve --max-rounds 5 (Recommended)' }])));
});

test('a grant line in anything but the Human typing at the prompt grants nothing', (t) => {
  assert.ok(runs(setup(t, [], [typed(GRANT)])), 'control: the same line, typed, runs');
  const entries = {
    'an assistant text block': { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: GRANT }] } },
    'a tool result': { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: GRANT }] }, toolUseResult: { stdout: GRANT } },
    'a plain string with no origin, as a peer session writes': { type: 'user', message: { role: 'user', content: GRANT } },
    'a peer message': { type: 'user', origin: { kind: 'peer' }, promptSource: 'system', isMeta: true, message: { role: 'user', content: GRANT } },
    'a peer marked typed': typed(GRANT, { origin: { kind: 'peer' } }),
    'a task notification': typed(GRANT, { origin: { kind: 'task-notification' }, promptSource: 'system' }),
    'a compact summary': typed(GRANT, { isCompactSummary: true }),
    'a reminder': typed(GRANT, { isMeta: true }),
    'a subagent`s prompt': typed(GRANT, { isSidechain: true }),
    'an entry with a tool result': typed(GRANT, { toolUseResult: { stdout: GRANT } }),
    'a tool_result block beside the text': typed([{ type: 'text', text: GRANT }, { type: 'tool_result', tool_use_id: 't', content: GRANT }]),
    'no content': typed(undefined),
  };
  for (const [what, entry] of Object.entries(entries)) assert.equal(runs(setup(t, [], [entry])), false, what);
  assert.equal(runs(setup(t, [{ [`${GRANT}?`]: 'Approve' }])), false, 'a question that holds the line');
  for (const promptSource of ['sdk', 'suggestion_accepted', undefined]) {
    const miss = missOf(raises(12, 5)[0], setup(t, [], [typed(GRANT, { promptSource })]));
    assert.match(miss, /A grant on `o\/r#12` reached this session by another route than the Human typing it at the prompt/u, String(promptSource));
    assert.match(miss, /a client that sends prompts as sdk, such as the desktop app/u, String(promptSource));
  }
});

test('a later denial of a --max-rounds question withdraws a typed grant, until the Human grants again', (t) => {
  const deny = (at, question = 'Raise the cap on o/r#12 to --max-rounds 5?') => answer(question, 'Stop here', at);
  const withdrawn = setup(t, [], [typed(GRANT, { timestamp: '2026-11-10T20:00:00.000Z' }), deny('2026-11-10T21:00:00.000Z')]);
  const miss = missOf(raises(12, 4)[0], withdrawn);
  assert.match(miss, /The Human's typed grant on `o\/r#12` was withdrawn by a later answer, "Stop here", to a question about its `--max-rounds`\./u);
  assert.ok(miss.indexOf('was withdrawn') < miss.indexOf('do not name `--max-rounds 4`'), 'the answer route`s miss stays last');
  assert.ok(runs(setup(t, [], [deny('2026-11-10T21:00:00.000Z'), typed(GRANT, { timestamp: '2026-11-10T22:00:00.000Z' })]), 4), 'a grant after the denial counts');
  assert.equal(runs(setup(t, [], [deny(), typed(GRANT)]), 4), false, 'without timestamps the denial wins');
  assert.ok(runs(setup(t, [], [typed(GRANT, { timestamp: '2026-11-10T20:00:00.000Z' }), deny('2026-11-10T21:00:00.000Z', 'Raise the cap on o/r#13 to --max-rounds 5?')]), 4), 'another pull request');
  assert.ok(runs(setup(t, [], [typed(GRANT, { timestamp: '2026-11-10T20:00:00.000Z' }), deny('2026-11-10T21:00:00.000Z', 'Keep reviewing o/r#12?')]), 4), 'a question with no --max-rounds');
});

test('an unreadable transcript is named by its cause, with the command to hand over and no ask', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }], [typed(GRANT)]);
  const causes = {
    'The hook payload names no session transcript': { cwd: context.cwd, input: {} },
    'The session transcript could not be read': { cwd: context.cwd, input: { transcript_path: path.join(context.cwd, 'gone.jsonl') } },
    'This host writes no transcript this rule reads': { cwd: context.cwd, input: { ...context.input, turn_id: 'turn-1' } },
  };
  for (const [cause, unread] of Object.entries(causes)) {
    for (const [command, handover] of [
      ['AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 4', 'aidrian pr review 12 --max-rounds 4'],
      ['AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --with-bot --max-rounds 4', 'aidrian pr review 12 --with-bot --max-rounds 4'],
      ['AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds 4', 'aidrian pr await-review 12 --request --max-rounds 4'],
    ]) {
      const miss = missOf(command, unread);
      assert.ok(miss.startsWith(` ${cause}, so no answer or typed grant counts here: hand the Human \`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 ${handover}\` to run in their own shell`), `${cause}: ${miss}`);
      assert.doesNotMatch(miss, /AskUserQuestion/u, cause);
    }
  }
});

test('an approval a later answer replaced is called replaced', (t) => {
  const question = 'Raise the cap on o/r#12 to --max-rounds 4?';
  const miss = missOf(raises(12, 4)[0], setup(t, [{ [question]: 'Approve' }, { [question]: 'Deny' }]));
  assert.match(miss, /The Human picked "Deny", not the option that starts with "Approve"\. That later answer replaced an earlier approval of the same question\.$/u);
  assert.doesNotMatch(missOf(raises(12, 4)[0], setup(t, [{ [question]: 'Deny' }])), /replaced/u);
});

test('in a checkout with several remotes a typed grant authorizes only the raise ending in its `--repo`', (t) => {
  const context = setup(t, [], [typed(GRANT)]);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: context.cwd });
  const miss = missOf(raises(12, 4)[0], context);
  assert.match(miss, /This checkout's remotes name more than one repository \(o\/r, up\/r\), so an answer or a typed grant lets an agent set AIDRIAN_ALLOW_EXTRA_ROUNDS only on a raise that ends in `--repo <owner>\/<name>`/u);
  assert.match(miss, /in their own shell/u);
  assert.match(miss, /Or the Human types, as a message of its own, `grant up to <N> review rounds on <owner>\/<name>#<PR>`/u, 'the typed route stays offered');
  assert.equal(check(`${raises(12, 4)[0]} --repo o/r`, context), null, 'the grant names o/r#12');
  missOf(`${raises(12, 4)[0]} --repo up/r`, context);
});

test('every route to a raise names the typed grant beside the answer', () => {
  const form = awaitReview.TYPED_GRANT_FORM;
  assert.equal(form, 'grant up to <N> review rounds on <owner>/<name>#<PR>');
  assert.ok(ASK_ROUTE.includes(`Or the Human types, as a message of its own, \`${form}\`, which approves that command for every \`--max-rounds\` up to <N>.`), ASK_ROUTE);
  assert.ok(awaitReview.roundCapProblem(5, 3, {}).includes(`or on the Human's typed \`${form}\``));
  const stopped = { source: 'plan', round: 4, status: 'stopped', by: 'judge' };
  assert.match(noAskReason(12, { last: stopped, next: 5 }), /or the Human types `grant up to <N> review rounds on <owner>\/<name>#12` as a message of its own/u);
  const several = noAskReason(12, { last: stopped, next: 5, several: true });
  assert.match(several, /or the Human types `grant up to <N> review rounds on <owner>\/<name>#12` as a message of its own/u, 'several remotes: the typed route too');
  assert.match(several, /run exactly `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds 5 --repo <owner>\/<name>`/u, 'several remotes: the raise ends in --repo');
  // The Human's own run names its repository whatever the remotes (SHELL_GRANT_FORM); the raise the agent runs does not.
  assert.doesNotMatch(noAskReason(12, { last: stopped, next: 5 }), /run exactly `[^`]*--repo/u, 'one remote: no --repo');
});

test('a typed grant counts only on a host whose transcript the rule reads, never on an unknown one', (t) => {
  const context = setup(t, [], [typed(GRANT)]);
  assert.ok(runs(context), 'Claude Code');
  assert.equal(runs({ ...context, env: {} }), false, 'an unknown host');
  const unknown = missOf(raises(12, 5)[0], { ...context, env: {} });
  assert.match(unknown, /This host is not one whose typed prompts the rule reads, so a typed grant does not count here; the answer route does\./u);
  assert.doesNotMatch(unknown, /Or the Human types/u, 'the route offers no typed grant there');
  assert.match(unknown, /^ Stop at round_limit/u, 'the ask route still leads');
  assert.ok(runs({ ...setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 5?': 'Approve' }]), env: {} }), 'the answer route is as it was');
});

test('a typed grant not earlier than an approving answer bounds it', (t) => {
  const question = 'Raise the cap on o/r#12 to --max-rounds 5?';
  const approve = (at) => answer(question, 'Approve --max-rounds 5', at);
  const zero = missOf(raises(12, 5)[0], setup(t, [], [approve(), typed('grant up to 0 review rounds on o/r#12')]));
  assert.match(zero, /The Human's typed `grant up to 0 review rounds on o\/r#12`, not earlier than the approving answer, withdrew it\./u);
  const three = setup(t, [], [approve('2026-11-10T20:00:00.000Z'), typed('grant up to 3 review rounds on o/r#12', { timestamp: '2026-11-10T21:00:00.000Z' })]);
  assert.match(missOf(raises(12, 5)[0], three), /The Human's typed grant on `o\/r#12`, not earlier than the approving answer, allows `--max-rounds` up to 3, not 5\./u);
  assert.ok(runs(three, 3));
  const same = '2026-11-10T20:00:00.000Z';
  assert.equal(runs(setup(t, [], [approve(same), typed('grant up to 3 review rounds on o/r#12', { timestamp: same })])), false, 'equal timestamps: the grant bounds');
  assert.equal(runs(setup(t, [], [approve('later'), typed('grant up to 3 review rounds on o/r#12', { timestamp: same })])), false, 'an unparseable timestamp: the grant bounds');
  assert.ok(runs(setup(t, [], [typed('grant up to 3 review rounds on o/r#12', { timestamp: '2026-11-10T19:00:00.000Z' }), approve('2026-11-10T20:00:00.000Z')])), 'an answer after the grant stands');
  assert.ok(runs(setup(t, [], [approve('2026-11-10T20:00:00.000Z'), typed('grant up to 5 review rounds on o/r#12', { timestamp: '2026-11-10T21:00:00.000Z' })])), 'a later grant of the same count bounds nothing');
  assert.match(ASK_ROUTE, /`grant up to 0 review rounds on <owner>\/<name>#<PR>` withdraws a raise/u, 'the ask route names the withdrawal');
});

test('a denial with the same or an unreadable timestamp withdraws a typed grant', (t) => {
  const deny = (at) => answer('Raise the cap on o/r#12 to --max-rounds 5?', 'Stop here', at);
  const same = '2026-11-10T20:00:00.000Z';
  assert.equal(runs(setup(t, [], [typed(GRANT, { timestamp: same }), deny(same)]), 4), false, 'the same timestamp');
  assert.equal(runs(setup(t, [], [typed(GRANT, { timestamp: same }), deny('not a time')]), 4), false, 'the denial`s unparseable');
  assert.equal(runs(setup(t, [], [typed(GRANT, { timestamp: 'not a time' }), deny(same)]), 4), false, 'the grant`s unparseable');
});

test('a checkout whose only remote is not origin names that, and offers no ask', (t) => {
  const context = setup(t, [{ 'Raise the cap on o/r#12 to --max-rounds 4?': 'Approve' }], [typed(GRANT)]);
  execFileSync('git', ['remote', 'rename', 'origin', 'upstream'], { cwd: context.cwd });
  const miss = missOf(raises(12, 4)[0], context);
  assert.match(miss, /^ This checkout has no origin, so no answer or typed grant can name its repository: the Human runs the command in their own shell\.$/u);
});

test('the waiting route comes from the record of the repository the raise acts on, never another`s of that number', (t) => {
  const context = setup(t, []);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: context.cwd });
  const project = projectAt(context.cwd);
  const upstream = emptyState(77, 'up/r');
  upstream.extensions = [{ source: 'plan', round: 4, head: 'd', status: 'judging' }];
  writeLocalState(project, upstream);
  try {
    const own = missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 77 --max-rounds 5 --repo up/r', context);
    assert.match(own, /The check at round 4 on pull request #77 waits for the judge: run again the review command that reached the cap, `aidrian pr review 77 --repo up\/r`/u, 'the upstream`s own check, its rerun naming the repository');
    assert.match(own, /`aidrian pr extend 77 --verdict extend\|stop --reason "<evidence>" --head <sha> --repo up\/r`/u);
    assert.doesNotMatch(missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 77 --max-rounds 5 --repo o/r', context), /waits for the judge/u, 'origin`s #77 has no check of its own');
    assert.doesNotMatch(missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 77 --max-rounds 5', context), /waits for the judge/u, 'no --repo with several repositories: no record is read');
  } finally {
    writeLocalState(project, emptyState(77, 'up/r'));
  }
});

// The round_limit question at the cap is the one this rule reads: the Human's one answer to it, its first option,
// approves exactly the raise it prints, one more round, and no second question follows.
test('the Human`s answer to a round_limit question approves its raise, for exactly one more round', (t) => {
  for (const [source, round, granted, next] of [['plan', 3, 0, 4], ['bot', 3, 1, 3]]) {
    const ask = raiseAsk({ pr: 12, repo: 'o/r', source, round, granted });
    assert.match(ask.question, new RegExp(`o/r#12 .*--max-rounds ${next}\\?$`, 'u'));
    assert.match(ask.options[0], /^Approve /u);
    const context = setup(t, [{ [ask.question]: ask.options[0] }]);
    assert.equal(check(ask.raise, context), null, `${source}: ${ask.raise}`);
    missOf(ask.raise.replace(`--max-rounds ${next}`, `--max-rounds ${next + 1}`), context);
    missOf(ask.raise, setup(t, [{ [ask.question]: ask.options[1] }]));
  }
  // The raise always names the repository, so with several remotes the same answer approves it.
  const several = raiseAsk({ pr: 12, repo: 'o/r', source: 'plan', round: 3 });
  assert.match(several.raise, / --repo o\/r$/u);
  const context = setup(t, [{ [several.question]: several.options[0] }]);
  execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/r.git'], { cwd: context.cwd });
  assert.equal(check(several.raise, context), null);
  // A step that ran the bot raises with it, past the bot's rounds when its cap stopped the step.
  const withBot = raiseAsk({ pr: 12, repo: 'o/r', source: 'plan', round: 3, withBot: true });
  assert.equal(withBot.raise, 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --with-bot --max-rounds 4 --repo o/r');
  assert.equal(check(withBot.raise, setup(t, [{ [withBot.question]: withBot.options[0] }])), null);
  assert.deepEqual(raiseAsk({ pr: 12, repo: null, source: 'plan', round: 3 }), {}, 'no repository, no question the rule could read');
});

// The Human's own run of the raise in the session's prompt. A project run's driver reported it: the Human ran
// `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds 16 --repo <owner>/<name>` with `!`, which
// opened round 16, and every later call of that round was refused, since the transcript held no answer or typed grant.
// `shellRun` is that run as Claude Code 2.1.351 writes it: the input entry, then the output entry that names it, with
// `printed`, by default the result the raise prints when it runs and exits 0 (`resultOf`). The host writes `<`, `>`, and
// `&` in the output as entities, and a run that exits nonzero with its output under stderr and an empty stdout.
const resultOf = (command, status) => {
  const [, sub, pr] = /aidrian pr (review|await-review) (\d+)/u.exec(command) ?? [];
  const repo = /--repo (\S+)/u.exec(command)?.[1];
  if (!sub || !repo) return { stdout: '' };
  return { stdout: JSON.stringify({ status: status ?? (sub === 'review' ? 'dispatch' : 'received'), pr: Number(pr), repo, round: 16 }, null, 2) };
};
const entities = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
let runIds = 0;
const shellRun = (command, extra = {}, output = {}, printed = resultOf(command)) => {
  runIds += 1;
  const uuid = `run-${runIds}`;
  const marks = { isSidechain: false, type: 'user', userType: 'external', entrypoint: 'cli', cwd: '/w', sessionId: 's', version: '2.1.351' };
  const content = `<bash-stdout>${entities(printed.stdout ?? '')}</bash-stdout><bash-stderr>${entities(printed.stderr ?? '')}</bash-stderr>`;
  return [
    { parentUuid: 'p', ...marks, promptId: `q-${runIds}`, message: { role: 'user', content: `<bash-input>${command}</bash-input>` }, uuid, timestamp: '2026-12-17T10:00:00.000Z', ...extra },
    { parentUuid: uuid, ...marks, promptId: `q-${runIds}`, message: { role: 'user', content }, uuid: `${uuid}-out`, timestamp: '2026-12-17T10:00:05.000Z', turnOrigin: 'human', ...output },
  ];
};
const HUMAN_RAISE = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds 16 --repo o/r';
const agentRaises = (pr, max) => [
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review ${pr} --with-bot --max-rounds ${max} --repo o/r`,
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review ${pr} --max-rounds ${max}`,
  `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review ${pr} --request --max-rounds ${max}`,
];
// The same project, with its transcript rewritten to `entries`: one git checkout a test.
const withEntries = (context, entries) => {
  writeFileSync(context.input.transcript_path, entries.map((one) => JSON.stringify(one)).join('\n'));
  return context;
};
const ranGrants = (context, entries, max = 16, pr = 37) => check(agentRaises(pr, max)[0], withEntries(context, entries)) === null;

test('the Human`s own run of the raise grants the later calls of its round, up to its --max-rounds, on its pull request', (t) => {
  const context = withEntries(setup(t, []), shellRun(HUMAN_RAISE));
  for (const max of [15, 16]) for (const command of agentRaises(37, max)) assert.equal(check(command, context), null, command);
  for (const command of agentRaises(37, 17)) {
    assert.match(missOf(command, context), /The Human's own run of the raise on `o\/r#37` allows `--max-rounds` up to 16, not 17\./u, command);
  }
  assert.match(missOf(agentRaises(38, 16)[0], context), /The Human's own run of the raise in this session names another pull request or repository, not `o\/r#38`\./u, 'another pull request');
  missOf(agentRaises(38, 16)[1], context);
  assert.equal(ranGrants(context, shellRun(HUMAN_RAISE.replace('o/r', 'x/y'))), false, 'another repository');
  assert.equal(ranGrants(context, shellRun(HUMAN_RAISE.replace('--repo o/r', '--repo O/R'))), true, 'the repository in any letter case, as the forge reads it');
  assert.equal(ranGrants(context, shellRun(`cd /srv/project/.worktrees/pr-37 && ${HUMAN_RAISE}`)), true, 'after a cd');
  assert.equal(ranGrants(context, shellRun(` cd "$W" && ${HUMAN_RAISE}`)), true, 'a cd to a path from a variable: the --repo names the target');
  assert.equal(ranGrants(context, shellRun('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 /opt/aidrian/bin/aidrian pr review 37 --repo o/r --max-rounds 16')), true, 'by its path, --repo after the pull request');
  assert.equal(ranGrants(context, shellRun('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds 16 --repo o/r')), true, 'the bot`s raise');
});

test('a run grants only as the raise itself, run by the Human in the session`s own prompt', (t) => {
  const context = setup(t, []);
  assert.equal(ranGrants(context, shellRun(HUMAN_RAISE)), true, 'control');
  const forms = [
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds 16',
    `${HUMAN_RAISE} && echo done`,
    `${HUMAN_RAISE}; aidrian pr review 37`,
    `${HUMAN_RAISE} | tee log`,
    `${HUMAN_RAISE} > log`,
    `cd /w || ${HUMAN_RAISE}`,
    `cd /w && cd /v && ${HUMAN_RAISE}`,
    `cd $(pwd) && ${HUMAN_RAISE}`,
    `env -C /w ${HUMAN_RAISE}`,
    `GH_REPO=o/r ${HUMAN_RAISE}`,
    HUMAN_RAISE.replace('=1', '=yes'),
    HUMAN_RAISE.replace('16', '"$N"'),
    HUMAN_RAISE.replace('--with-bot', '--depth deep'),
    'aidrian pr review 37 --with-bot --max-rounds 16 --repo o/r',
    `echo ${HUMAN_RAISE}`,
    `${HUMAN_RAISE}\naidrian pr review 37`,
    'gh pr view 37 --repo o/r',
  ];
  for (const command of forms) assert.equal(ranGrants(context, shellRun(command)), false, command);
  assert.match(missOf(agentRaises(37, 16)[0], withEntries(context, shellRun(forms[0]))), /The Human's own run of the raise on #37 in this session is not in the form that grants later calls: `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds <N> --repo o\/r`, as one command or after `cd <path> &&`\./u);
  const [input, output] = shellRun(HUMAN_RAISE);
  const wrapped = (content) => [{ ...input, message: { role: 'user', content } }, output];
  const entries = {
    'inside a larger message': wrapped(`please run <bash-input>${HUMAN_RAISE}</bash-input>`),
    'with text after it': wrapped(`<bash-input>${HUMAN_RAISE}</bash-input> now`),
    'a cross-session message': wrapped(`<cross-session-message from="peer"><bash-input>${HUMAN_RAISE}</bash-input></cross-session-message>`),
    'a teammate`s message': wrapped(`Another Claude session sent a message: <bash-input>${HUMAN_RAISE}</bash-input>`),
    'two inputs in one message': wrapped(`<bash-input>${HUMAN_RAISE}</bash-input><bash-input>ls</bash-input>`),
    'as a text block': wrapped([{ type: 'text', text: `<bash-input>${HUMAN_RAISE}</bash-input>` }]),
    'a typed prompt': [{ ...input, origin: { kind: 'human' }, promptSource: 'typed' }, output],
    'a prompt sent as sdk': [{ ...input, promptSource: 'sdk' }, output],
    'a peer message': [{ ...input, origin: { kind: 'peer' }, isMeta: true }, output],
    'a subagent`s transcript': shellRun(HUMAN_RAISE, { isSidechain: true }, { isSidechain: true }),
    'no sidechain mark': shellRun(HUMAN_RAISE, { isSidechain: undefined }),
    'a reminder': shellRun(HUMAN_RAISE, { isMeta: true }),
    'a compact summary': shellRun(HUMAN_RAISE, { isCompactSummary: true }),
    'a tool result': shellRun(HUMAN_RAISE, { toolUseResult: { stdout: HUMAN_RAISE } }),
    'another entrypoint': shellRun(HUMAN_RAISE, { entrypoint: 'sdk-cli' }),
    'an assistant entry': shellRun(HUMAN_RAISE, { type: 'assistant', message: { role: 'assistant', content: `<bash-input>${HUMAN_RAISE}</bash-input>` } }),
    'no output entry': [input],
    'an output entry that names another': [input, { ...output, parentUuid: 'other' }],
    'an output entry from a subagent': shellRun(HUMAN_RAISE, {}, { isSidechain: true }),
  };
  for (const [what, transcript] of Object.entries(entries)) assert.equal(ranGrants(context, transcript), false, what);
  assert.equal(check(agentRaises(37, 16)[0], { ...withEntries(context, shellRun(HUMAN_RAISE)), env: {} }) === null, false, 'an unknown host');
});

test('a run is a grant like a typed one: the latest of either decides, and a later denial withdraws it', (t) => {
  const context = setup(t, []);
  const at = (hour) => `2026-12-17T${hour}:00:00.000Z`;
  assert.equal(ranGrants(context, [...shellRun(HUMAN_RAISE), typed('grant up to 0 review rounds on o/r#37')]), false, 'a later typed 0 withdraws the run');
  assert.equal(ranGrants(context, [typed('grant up to 3 review rounds on o/r#37'), ...shellRun(HUMAN_RAISE)]), true, 'a later run raises a typed grant');
  assert.equal(ranGrants(context, [...shellRun(HUMAN_RAISE), ...shellRun(HUMAN_RAISE.replace('16', '12'))]), false, 'a later, lower run wins');
  const deny = answer('Raise the cap on o/r#37 to --max-rounds 17?', 'Stop here', at('11'));
  assert.match(missOf(agentRaises(37, 16)[0], withEntries(context, [...shellRun(HUMAN_RAISE, { timestamp: at('10') }), deny])),
    /The Human's own run of the raise on `o\/r#37` was withdrawn by a later answer, "Stop here"/u);
  assert.equal(ranGrants(context, [deny, ...shellRun(HUMAN_RAISE, { timestamp: at('12') })]), true, 'a run after the denial counts');
  const approve = answer('Raise the cap on o/r#37 to --max-rounds 17?', 'Approve', at('10'));
  assert.match(missOf(agentRaises(37, 17)[0], withEntries(context, [approve, ...shellRun(HUMAN_RAISE, { timestamp: at('11') })])),
    /The Human's own run of the raise on `o\/r#37`, not earlier than the approving answer, allows `--max-rounds` up to 16, not 17\./u, 'a later run bounds an answer');
});

test('every route to a raise names the Human`s own run of it', () => {
  const form = awaitReview.SHELL_GRANT_FORM;
  assert.equal(form, 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N> --repo <owner>/<name>');
  assert.ok(ASK_ROUTE.includes(`Or the Human runs \`${form}\` with \`!\` in this session's prompt, which approves the same.`), ASK_ROUTE);
  assert.ok(awaitReview.roundCapProblem(16, 15, {}).includes(`or after the Human ran \`${form}\` with \`!\` in this session's prompt`));
  assert.match(noAskReason(12, { last: { source: 'plan', round: 4, status: 'stopped', by: 'judge' }, next: 5 }),
    /or runs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --max-rounds <N> --repo <owner>\/<name>` \(with `--with-bot` before `--max-rounds` when the step runs the bot\) with `!` in this session's prompt/u);
});

// Review round 1 of the pull request that added the run's grant: the bot path's texts handed the Human the plan's raise,
// `aidrian pr review`, which counts other rounds than `aidrian pr await-review --request`, so the bot stayed capped.
test('on the bot`s path, every text that hands the Human the raise names the bot`s raise', (t) => {
  const bot = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds <N> --repo <owner>/<name>';
  const denied = noAskReason(12, { last: { source: 'bot', round: 4, status: 'stopped', by: 'judge' }, next: 5, bot: true });
  assert.ok(denied.includes(`or runs \`${bot}\` with \`!\` in this session's prompt`), denied);
  assert.doesNotMatch(denied, /aidrian pr review/u, 'no plan raise on the bot`s path');
  assert.equal(awaitReview.shellGrantForm('aidrian pr await-review 12 --request'), bot);
  const capped = awaitReview.roundCapProblem(16, 15, {}, 'aidrian pr await-review 12 --request');
  assert.ok(capped.includes(`or after the Human ran \`${bot}\` with`), capped);
  assert.ok(awaitReview.roundCapProblem(16, 15, {}, 'aidrian pr review 12 --with-bot').includes('ran `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 12 --with-bot --max-rounds <N> --repo <owner>/<name>` with'));
  // The hook's ask route and its miss, for the bot's raise and for the review step that runs the bot.
  const context = setup(t, []);
  const awaitMiss = missOf('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds 16', withEntries(context, shellRun('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds 16')));
  assert.ok(awaitMiss.includes('Or the Human runs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds <N> --repo <owner>/<name>` with `!`'), awaitMiss);
  assert.ok(awaitMiss.includes('not in the form that grants later calls: `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds <N> --repo o/r`'), awaitMiss);
  const withBotMiss = missOf(agentRaises(37, 16)[0], withEntries(context, []));
  assert.ok(withBotMiss.includes('Or the Human runs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds <N> --repo <owner>/<name>` with `!`'), withBotMiss);
});

// Review round 2 of the pull request that added the run's grant: the cap error of `aidrian pr await-review` handed the
// Human `... --request` for a wait that requested nothing, so following it posted a bot review, and dropped a
// `--reviewer`, so it requested the configured bot. The rule grants only a run that requests the configured reviewer.
test('the await-review cap error hands the Human a run only for a wait that requests the configured reviewer', async () => {
  const config = { github: { reviewer: 'bot[bot]', maxReviewRounds: 15, reviewGate: { enabled: false } } };
  const forge = new Proxy({}, { get: () => () => {
    throw new Error('gh must not run');
  } });
  const capError = async (args) => {
    const errors = [];
    const error = console.error;
    console.error = (line) => errors.push(line);
    try {
      assert.equal(await awaitReview.runAwaitReview(args, config, null, { forge, env: {} }), 1, args.join(' '));
    } finally {
      console.error = error;
    }
    const text = errors.join('\n');
    assert.match(text, /--max-rounds 16 goes past config\.json github\.maxReviewRounds \(15\)/u, args.join(' '));
    return text;
  };
  const bot = '`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds <N> --repo <owner>/<name>` with `!`';
  assert.ok((await capError(['12', '--request', '--max-rounds', '16'])).includes(`after the Human ran ${bot}`), 'a request names its own pull request');
  assert.ok((await capError(['012', '--request', '--max-rounds', '16'])).includes(`after the Human ran ${bot}`), 'a zero-padded pull request');
  for (const args of [['12', '--max-rounds', '16'], ['12', '--request', '--reviewer', 'other[bot]', '--max-rounds', '16']]) {
    const text = await capError(args);
    assert.doesNotMatch(text, /--request/u, `${args.join(' ')}: no request it did not make`);
    assert.doesNotMatch(text, /after the Human ran/u, `${args.join(' ')}: no run that grants`);
  }
});

// The await-review command's run on `args` under `config.github.reviewer` = `reviewer`, with no gh, project, or override:
// { code, out, err }, its exit code, stdout, and stderr.
const awaitRun = async (args, reviewer = 'bot[bot]') => {
  const config = { github: { reviewer, maxReviewRounds: 15, reviewGate: { enabled: false } } };
  const forge = new Proxy({}, { get: () => () => {
    throw new Error('gh must not run');
  } });
  const out = [];
  const err = [];
  const { log, error } = console;
  console.log = (line) => out.push(line);
  console.error = (line) => err.push(line);
  try {
    const code = await awaitReview.runAwaitReview(args, config, null, { forge, env: {} });
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    Object.assign(console, { log, error });
  }
};
const APPROVES = /goes inline on this exact command/u;
const REPORTS = /stop and report the cap to the Human, who may run this exact command with `AIDRIAN_ALLOW_EXTRA_ROUNDS=1` in their own shell/u;

// Review round 3: with no run to hand over, the cap error still said an approval or a typed grant lets the agent set the
// override on this exact command, which the rule refuses for a wait that requests nothing or names another `--reviewer`.
test('the await-review cap error offers only a route that works for the command it refused', async () => {
  const capError = async (args) => {
    const run = await awaitRun(args);
    assert.equal(run.code, 1, args.join(' '));
    return run.err;
  };
  assert.match(await capError(['12', '--request', '--max-rounds', '16']), APPROVES, 'control: the raise an answer approves');
  const refused = {
    'a wait that requests nothing': ['12', '--max-rounds', '16'],
    'a wait on another reviewer': ['12', '--request', '--reviewer', 'other[bot]', '--max-rounds', '16'],
  };
  for (const [what, args] of Object.entries(refused)) {
    const text = await capError(args);
    assert.doesNotMatch(text, APPROVES, `${what}: no approval the rule refuses`);
    assert.doesNotMatch(text, /typed `grant up to|after the Human ran/u, `${what}: no grant that cannot approve it`);
    assert.match(text, REPORTS, what);
  }
});

// Review round 4: the cap error chose its route by its own reading of the reviewer, so a request the rule refuses, such as
// one naming the configured `--reviewer` or giving `--head`, was still told an answer lets the agent set the override on
// it. The route now follows the rule's own grammar (raiseForm) on the command as the agent would write it.
test('the await-review cap error offers an answer`s route exactly for a request the rule accepts as a raise', async () => {
  // The rule's grammar on `aidrian pr await-review <args>`: the pull request's digits, then a raise form.
  const ruleAccepts = (args) => /^\d+$/u.test(args[0]) && raiseForm('await-review', args.slice(1)) !== null;
  const accepted = [
    ['12', '--request', '--max-rounds', '16'],
    ['012', '--request', '--max-rounds', '16'],
    ['12', '--repo', 'o/r', '--request', '--max-rounds', '16'],
    ['12', '--request', '--max-rounds', '16', '--repo', 'o/r'],
  ];
  const rejected = [
    ['12', '--request', '--reviewer', 'bot[bot]', '--max-rounds', '16'],
    ['12', '--request', '--head', 'abc1234', '--max-rounds', '16'],
    ['12', '--request', '--timeout-sec', '60', '--max-rounds', '16'],
    ['12', '--request', '--interval-sec', '30', '--max-rounds', '16'],
    ['--pr', '12', '--request', '--max-rounds', '16'],
    ['https://github.com/o/r/pull/12', '--request', '--max-rounds', '16'],
    ['12', '--max-rounds', '16', '--request'],
  ];
  for (const args of accepted) {
    assert.equal(ruleAccepts(args), true, `the rule accepts ${args.join(' ')}`);
    const { code, err } = await awaitRun(args);
    assert.equal(code, 1, args.join(' '));
    assert.match(err, APPROVES, args.join(' '));
    assert.ok(err.includes('after the Human ran `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 12 --request --max-rounds <N> --repo <owner>/<name>`'), args.join(' '));
  }
  for (const args of rejected) {
    assert.equal(ruleAccepts(args), false, `the rule refuses ${args.join(' ')}`);
    const { code, err } = await awaitRun(args);
    assert.equal(code, 1, args.join(' '));
    assert.doesNotMatch(err, APPROVES, `${args.join(' ')}: no approval the rule refuses`);
    assert.doesNotMatch(err, /typed `grant up to|after the Human ran/u, `${args.join(' ')}: no grant that cannot approve it`);
    assert.match(err, REPORTS, args.join(' '));
  }
});

// Review round 4: with the reviewer disabled, the cap error asked the Human to run the command with the override, which
// then ends as `no_reviewer` without a request: a no-op. A wait with no reviewer reads no cap and ends at once.
test('with no reviewer, a wait past the cap ends at once as no_reviewer, with no cap error', async () => {
  const cases = {
    'the reviewer set to null': [['12', '--request', '--max-rounds', '16'], null],
    'the reviewer set to none': [['12', '--request', '--max-rounds', '16'], 'none'],
    '--reviewer none': [['12', '--request', '--reviewer', 'none', '--max-rounds', '16'], 'bot[bot]'],
    'a wait that requests nothing': [['12', '--max-rounds', '16'], null],
  };
  for (const [what, [args, reviewer]] of Object.entries(cases)) {
    const { code, out, err } = await awaitRun(args, reviewer);
    assert.equal(code, 0, `${what}: ${err}`);
    assert.equal(err, '', `${what}: no cap error`);
    assert.equal(JSON.parse(out).status, 'no_reviewer', what);
  }
});

// Review round 3: the rule read the pull request of the command without leading zeros, but compared it with the number an
// answered question names as written, so an approval on `o/r#037` approved nothing, and a later denial on `o/r#037` left
// a grant on 37 in force.
test('a question naming a pull request with leading zeros approves and withdraws on the same pull request', (t) => {
  const context = setup(t, []);
  const at = (hour) => `2026-12-17T${hour}:00:00.000Z`;
  const approve = answer('Raise the cap on o/r#037 to --max-rounds 16?', 'Approve', at('10'));
  assert.equal(ranGrants(context, [approve]), true, 'an approval on #037, a call on 37');
  assert.equal(ranGrants(context, [approve], 16, '037'), true, 'an approval on #037, a call on 037');
  const run = shellRun(HUMAN_RAISE, { timestamp: at('10') });
  assert.equal(ranGrants(context, [...run, answer('Raise the cap on o/r#037 to --max-rounds 17?', 'Stop here', at('11'))]), false, 'a denial on #037 withdraws a run on 37');
  assert.equal(ranGrants(context, [...run, answer('Raise the cap on o/r#0370 to --max-rounds 17?', 'Stop here', at('11'))]), true, 'control: a denial on another pull request');
});

// Review round 2: the command reads `037` as pull request 37 and prints `"pr": 37`, but the grant compared the words, so
// the Human's run of a zero-padded number granted nothing, and a grant on 37 did not reach a call that wrote `037`.
test('a pull request number with leading zeros is the same pull request to every grant', (t) => {
  const context = setup(t, []);
  const padded = HUMAN_RAISE.replace(' 37 ', ' 037 ');
  assert.equal(ranGrants(context, shellRun(padded)), true, 'a run on 037, a call on 37');
  assert.equal(ranGrants(context, shellRun(padded), 16, '037'), true, 'a run on 037, a call on 037');
  assert.equal(ranGrants(context, shellRun(HUMAN_RAISE), 16, '037'), true, 'a run on 37, a call on 037');
  assert.equal(ranGrants(context, [typed('grant up to 16 review rounds on o/r#037')]), true, 'a typed grant on 037, a call on 37');
  assert.equal(ranGrants(context, [typed('grant up to 16 review rounds on o/r#37')], 16, '037'), true, 'a typed grant on 37, a call on 037');
  assert.equal(ranGrants(context, shellRun(padded), 16, 38), false, 'control: another pull request');
});

// Review round 1: the grant read the raise from its words joined by spaces, so one quoted word that holds a space, which
// the command refuses (`unknown argument: --max-rounds 16`), read as the flag and its value.
test('a raise whose words differ from the command`s own arguments grants nothing, run by the Human or the agent', (t) => {
  const context = setup(t, []);
  const forms = [
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot '--max-rounds 16' --repo o/r",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds 16 '--repo o/r'",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 '--repo o/r' --max-rounds 16",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 '--with-bot --max-rounds' 16 --repo o/r",
    'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds\\ 16 --repo o/r',
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request '--max-rounds 16' --repo o/r",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 '--request --max-rounds' 16 --repo o/r",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds 16 '--repo o/r'",
    "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 '--repo o/r' --request --max-rounds 16",
  ];
  // Each with the output of a raise that ran, so only its words decide. The parser alone, which reads no checkout.
  const ran = (command) => resultOf(command.replaceAll("'", '').replaceAll('\\', '')).stdout;
  assert.deepEqual(shellGrantOf(HUMAN_RAISE, resultOf(HUMAN_RAISE).stdout), { count: 16, on: 'o/r#37' }, 'control');
  for (const command of forms) assert.deepEqual(shellGrantOf(command, ran(command)), { miss: '37' }, command);
  assert.equal(ranGrants(context, shellRun(forms[0], {}, {}, { stdout: ran(forms[0]) })), false, 'through the hook');
  // The agent's own raise on a typed grant: the same word, which the command refuses, is no approved raise.
  withEntries(context, [typed('grant up to 16 review rounds on o/r#37')]);
  assert.equal(check('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --max-rounds 16', context), null, 'control');
  for (const command of ["AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 '--max-rounds 16'", "AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 '--request --max-rounds 16'"]) {
    assert.match(missOf(command, context), /An answer or a typed grant approves only/u, command);
  }
});

// Review round 1: any output entry counted as the run, so a `cd` that failed, which runs no aidrian, granted the rounds.
test('a run grants only when the output the host recorded holds the raise`s own result for its pull request', (t) => {
  const context = setup(t, []);
  const cd = `cd /srv/gone && ${HUMAN_RAISE}`;
  const bot = 'AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 37 --request --max-rounds 16 --repo o/r';
  assert.equal(ranGrants(context, shellRun(cd)), true, 'control: a cd and the raise that ran');
  assert.equal(ranGrants(context, shellRun(bot)), true, 'control: the bot`s raise that ran');
  const refused = '--max-rounds 16 goes past config.json github.maxReviewRounds (15).';
  const outputs = {
    'a cd that failed': [cd, { stdout: '', stderr: '(eval):cd:1: no such file or directory: /srv/gone\n' }],
    'a refused raise': [HUMAN_RAISE, { stdout: '', stderr: `aidrian pr review: ${refused}\n` }],
    'a refused bot raise': [bot, { stdout: '', stderr: `aidrian pr await-review: ${refused}\n` }],
    'a nonzero exit, recorded under stderr': [HUMAN_RAISE, { stdout: '', stderr: resultOf(HUMAN_RAISE, 'extension_check').stdout }],
    'another pull request`s result': [HUMAN_RAISE, resultOf(HUMAN_RAISE.replace('37', '38'))],
    'another repository`s result': [HUMAN_RAISE, resultOf(HUMAN_RAISE.replace('o/r', 'x/y'))],
    'a status the bot`s raise exits 0 with that ran nothing': [bot, resultOf(bot, 'no_reviewer')],
    'text, not the result': [HUMAN_RAISE, { stdout: 'status: dispatch' }],
    'a result inside a longer object': [HUMAN_RAISE, { stdout: JSON.stringify({ result: JSON.parse(resultOf(HUMAN_RAISE).stdout) }) }],
    'no output': [HUMAN_RAISE, { stdout: '' }],
  };
  // The host adapter and the parser, which read no checkout, for each; the hook for the failed cd below.
  const grantOfRun = (entries) => {
    const [run] = humanShellRuns(entries.map((one) => JSON.stringify(one)).join('\n'));
    return run ? shellGrantOf(run.command, run.stdout) : null;
  };
  for (const [what, [command, printed]] of Object.entries(outputs)) assert.equal(grantOfRun(shellRun(command, {}, {}, printed))?.count, undefined, what);
  assert.deepEqual(grantOfRun(shellRun(cd, {}, {}, { stdout: `/srv/gone\n${resultOf(HUMAN_RAISE).stdout}` })), { count: 16, on: 'o/r#37' }, 'a line before the result, as a cd through CDPATH prints');
  const marked = JSON.stringify({ ...JSON.parse(resultOf(HUMAN_RAISE).stdout), reason: 'a <b> & c' }, null, 2);
  assert.equal(humanShellRuns(shellRun(HUMAN_RAISE, {}, {}, { stdout: marked }).map((one) => JSON.stringify(one)).join('\n'))[0].stdout, marked, 'entities read back');
  const [input, output] = shellRun(HUMAN_RAISE);
  const persisted = { ...output, message: { role: 'user', content: '<bash-stdout><persisted-output>\nOutput too large (63.4KB). Full output saved to: /x.txt\n</persisted-output></bash-stdout><bash-stderr></bash-stderr>' } };
  assert.equal(grantOfRun([input, persisted]), null, 'an output the host saved to a file');
  assert.match(missOf(agentRaises(37, 16)[0], withEntries(context, shellRun(cd, {}, {}, outputs['a cd that failed'][1]))),
    /The Human's own run of the raise on #37 in this session printed no result of that raise for `o\/r#37`, as a run that a failed `cd`, a refusal, or a nonzero exit ended does, so it grants nothing: the Human runs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review 37 --with-bot --max-rounds <N> --repo o\/r`, as one command or after `cd <path> &&` again\./u);
  for (const status of RAISE_RAN.review) assert.equal(reviewExit[status], 0, `review ${status} exits 0`);
  assert.deepEqual(Object.keys(reviewExit).filter((status) => reviewExit[status] === 0).sort(), [...RAISE_RAN.review].sort(), 'every status the review step exits 0 with');
  for (const status of RAISE_RAN['await-review']) assert.equal(awaitReview.exitCodeFor(status), 0, `await-review ${status} exits 0`);
});
