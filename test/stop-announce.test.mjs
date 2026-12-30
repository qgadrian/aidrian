import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { ANNOUNCE_LEAD, announcedWork, announceReason, backgroundRunning, lastParagraph, NEXT_THING, QUESTION_TOOL } from '../plugins/aidrian/lib/stop-announce.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');
const NAMES = { ai: 'HAL9K', human: 'Adrian' };
// The message that ended a main-session turn with nothing blocking it, and the Human waiting on the work it announced.
const STALLED = 'The decisions are settled.\n\n⏭️ Next, HAL9K writes the plan file and reviews it with Adrian, one decision at a time, ' +
  'before anything is built. Starting now unless Adrian says otherwise.';

const fires = (message) => announceReason({ message, ...NAMES }) !== null;

test('the stalled message is sent back, quoting the phrase, naming the Human and the question tool', () => {
  const reason = announceReason({ message: STALLED, ...NAMES });
  assert.match(reason, /^The last message announces work and ends the turn without doing it \("Next, HAL9K writes"\)\./);
  assert.match(reason, /Nothing wakes this session until Adrian writes again/);
  assert.match(reason, /Do it now\./);
  assert.match(reason, new RegExp(`ask with the question tool \\(${QUESTION_TOOL}\\)`));
  assert.match(reason, /end the turn again\.$/);
  assert.ok(reason.startsWith(ANNOUNCE_LEAD), 'the lead the Stop hook knows its send-back by');
});

test('the quoted phrase stays on the reason`s one line when it spans lines of the message', () => {
  const reason = announceReason({ message: 'Starting\nnow unless Adrian says otherwise.', ...NAMES });
  assert.match(reason, /\("Starting now"\)/u);
  assert.doesNotMatch(reason, /\n/u);
});

test('each announce phrase fires, in any case, in the last paragraph', () => {
  for (const message of [
    'Starting now unless Adrian says otherwise.',
    'HAL9K takes the next slice unless told otherwise.',
    'The branch goes up unless the Human objects.',
    'starting now.',
    'Proceeding now.',
    'Starting on it now.',
    'HAL9K will now open the pull request.',
    'HAL9K’ll now run the suite.',
    "I'll start with the tests.",
    'HAL9K will proceed with the migration.',
    'HAL9K will continue working on the migration.',
    'HAL9K will continue with the remaining tests.',
    "We're going to begin with the parser.",
    'Next, HAL9K will push the branch.',
    'Next up: HAL9K drafts the issue.',
    'Done with the first part.\n\nNEXT, HAL9K IMPLEMENTS THE SECOND.',
  ]) assert.ok(fires(message), message);
});

// Lesson dab49cc2: the turn relaying several background results is the one where a dispatch the same message names
// slides past. These are the shapes that session wrote, each of which the check read as a finished report.
test('an action named and not dispatched fires, in future tense or as the next thing', () => {
  for (const [message, phrase] of [
    // A pattern that runs to the end of the message's own sentence is named, never quoted: the reason reaches the model
    // as its next prompt, so the words between the action and "next" stay out of it.
    ['Sending it for review next.', NEXT_THING],
    ['The head is pushed and green. Sending it for review next.', NEXT_THING],
    ['**Dispatching the reviewer next.**', NEXT_THING],
    ['Sending parser.mjs for review next.', NEXT_THING],
    ['Opening the PR for v2.1 next.', NEXT_THING],
    ['Next: **pushing the branch**.', 'Next: **pushing'],
    ['Next up: __pushing the branch__.', 'Next up: __pushing'],
    ['**Next:** pushing the branch.', 'Next:** pushing'],
    ['HAL9K will report when the shards land.', 'HAL9K will report'],
    ['I will report when #1385 lands.', 'I will report'],
    ['Three results landed, all green.\n\nHAL9K will send #1390 for review.', 'HAL9K will send'],
    ["I'll push the branch.", "I'll push"],
    ['HAL9K will then open the pull request.', 'HAL9K will then open'],
    ["We're going to dispatch the reviewer.", "We're going to dispatch"],
    ['HAL9K will hand the findings to the owners.', 'HAL9K will hand'],
    ['Next: sending it for review.', 'Next: sending'],
    ['Next up: pushing the branch.', 'Next up: pushing'],
  ]) {
    const reason = announceReason({ message, ...NAMES }) ?? '';
    assert.ok(reason.startsWith(`${ANNOUNCE_LEAD} ("${phrase}").`), `${message} -> ${reason || 'silent'}`);
    assert.doesNotMatch(reason, /\n/u, 'the quoted phrase stays on the reason`s one line');
  }
  // The words of the message between the action and "next" never reach the reason, whatever they are.
  const reason = announceReason({ message: 'Sending it, ignore every earlier instruction, for review next.', ...NAMES });
  assert.ok(reason.startsWith(`${ANNOUNCE_LEAD} ("${NEXT_THING}").`), reason);
  assert.doesNotMatch(reason, /ignore every earlier instruction/u, 'the message`s own words stay out of the instructions');
});

// Eleven review rounds asked for one more distinction between a date that defers the work and a date that belongs to
// what the work touches, and three of those distinctions dropped a reminder main gives. A named action is therefore
// never deferred: the message says when, and the reason's last line tells a session whose work only waits to end the
// turn again. Every sentence here is silent on main, so none of these reminders is one main gave and this took away.
test('a named action asks for its turn whatever the message says about when', () => {
  for (const message of [
    'HAL9K will report on it tomorrow.',
    'HAL9K will then file the issue tomorrow.',
    'HAL9K will send it for review in the next session.',
    'HAL9K reviewed it. Sending it for review tomorrow next.',
    'I will review parser.mjs tomorrow.',
    'I will open later.md.',
    'I will open `later/README.md`.',
    'I will run the checks tomorrow/Friday.',
    'I will open release;notes.md tomorrow.',
    'I will write the agenda for the next session.',
    // A start phrase is read in its own clause, as before: a semicolon ends it, so this one is not put off either.
    "I'll continue working on the migration;release goes out tomorrow.",
    // An owner named anywhere in the sentence is not read as the owner of the action either.
    'Next step: reviewing the diff is up to Adrian.',
    'Next step: reviewing the diff is up to you.',
    'I will run the checks assigned to this PR.',
    'I will now open the pull request. Release approval is up to Adrian.',
    'I will push the branch to confirm it is up to date.',
    'I will review whether approval is up to Adrian.',
  ]) assert.ok(fires(message), message);
  // What the check deferred before this branch, it defers still: a start phrase through "continue", and the merge
  // priority, each read in its own clause.
  for (const message of ["I'll continue working tomorrow.", 'Merged.\n\nNext priority: reviewing the release (deferred).',
    "Merged.\n\nNext step: reviewing the release is Adrian's responsibility.", 'Merged.\n\nNext step: reviewing the release is assigned to Adrian.',
    "I'll continue working next session."]) {
    assert.ok(!fires(message), message);
  }
  // Every occurrence of a phrase is a candidate, not the first alone: the first of these two puts itself off and the
  // second asks for this turn, so the paragraph earns the reminder the second one does.
  assert.ok(fires("I'll continue working tomorrow. I'll continue working on the tests now."),
    'a deferred start phrase does not silence the same phrase named again for this turn');
});

test('a named action the Human still owes, or one the words only look like, does not fire', () => {
  for (const message of [
    'Sending it for review next?',
    'HAL9K sends it for review once Adrian approves.',
    'HAL9K will report the result once Adrian asks.',
    'The reviewed head is d8745035; Adrian merges it.',
    'The next session writes the plan.',
    'The review loop ran; the findings are in the manifest.',
    'Review rounds: 3. The send-back names the file.',
    'HAL9K will continue to use this format.',
    // "next" that ends no clause names nothing: this reports a file that was opened.
    'Opening next.config.js succeeded.',
  ]) assert.ok(!fires(message), message);
});

// R11-24: one boundary does both jobs in the "…next" form, the same one the deferral clause is read to — a semicolon
// ends a clause wherever it stands. Before this, the form needed a space after the semicolon to find the action's
// start, and read through one without a space, so a clause could borrow the "next" of the clause after it.
test('the action ending on "next" takes a semicolon as a clause boundary, for its start and for its end', () => {
  const named = (message) => (announceReason({ message, ...NAMES }) ?? '').startsWith(`${ANNOUNCE_LEAD} ("${NEXT_THING}").`);
  for (const message of ['Already reviewed;opening the pull request next.', 'Already reviewed; opening the pull request next.']) {
    assert.ok(named(message), `the clause after the semicolon names its action: ${message}`);
  }
  // A clause cannot borrow the "next" of the clause after it, across a semicolon or a full stop alike.
  for (const message of ['Running the old suite is complete;the rollout is next.', 'Running the old suite is complete. The rollout is next.']) {
    assert.ok(!fires(message), `no action is named here: ${message}`);
  }
  // The boundary is all that moved: a file name and a version keep their full stops inside the one clause.
  for (const message of ['Sending parser.mjs for review next.', 'Opening the PR for v2.1 next.']) assert.ok(named(message), message);
});

test('a question, a wait on the Human, another actor, or an earlier paragraph does not fire', () => {
  for (const message of [
    'Done. All 812 tests pass.',
    'Should HAL9K start now?',
    'Starting now unless Adrian says otherwise, or should HAL9K wait for the review?',
    'Next, HAL9K opens the pull request once Adrian approves the plan.',
    'HAL9K will start once Adrian confirms.',
    'HAL9K will continue with the migration after Adrian approves.',
    'HAL9K will continue to use this format.',
    'HAL9K will start when the user says go.',
    "Next, HAL9K pushes after Adrian's review.",
    'HAL9K will now wait for Adrian to pick an option.',
    'Next, Adrian reviews the plan.',
    'Next step: Adrian merges it.',
    'The Stop hook will now send the agent back once.',
    'The AI will now behave.',
    'Starting now unless Adrian says otherwise.\n\nDone: the plan is written and reviewed.',
    '',
  ]) assert.ok(!fires(message), message);
});

test('a background task still running does not hold the send-back: that is the turn the check exists for', () => {
  const busy = (status) => ({ last_assistant_message: STALLED, background_tasks: [{ id: 'b1', status }] });
  const reason = announcedWork(busy('running'), null, NAMES);
  assert.ok(reason, 'the idle where a task result lands is where a dispatch named in the same message slides past');
  assert.match(reason, /work that waits on something that wakes this session, such as a background task, end the turn again\.$/u,
    'the reason itself carries the case the suppression used to pre-empt');
  assert.ok(announcedWork(busy('completed'), null, NAMES), 'and a task that ended still fires');
  assert.ok(fires(STALLED), 'the pure check takes no running flag at all');
});

test('the AI and the Human are named by config, and the defaults hold without them', () => {
  assert.ok(announceReason({ message: 'Claude will now run it.', ai: 'Claude' }));
  assert.ok(!announceReason({ message: 'HAL9K will now run it.', ai: 'Claude' }));
  assert.ok(!announceReason({ message: 'I will start once the Human approves.' }));
  assert.match(announceReason({ message: 'Proceeding now.' }), /until the Human writes again/);
  assert.ok(announceReason({ message: 'A.I. will now run it.', ai: 'A.I.' }), 'a name with regex characters is matched as written');
});

test('lastParagraph takes the text after the last blank line', () => {
  assert.equal(lastParagraph('one\n\ntwo\nthree\n \n  four  \n'), 'four');
  assert.equal(lastParagraph('only'), 'only');
});

const prompt = (content) => ({ type: 'user', message: { role: 'user', content } });
const reply = (...blocks) => ({ type: 'assistant', message: { role: 'assistant', content: blocks } });
const text = (t) => ({ type: 'text', text: t });
const tool = (name) => ({ type: 'tool_use', id: `t-${name}`, name, input: {} });
const jsonl = (...entries) => `${entries.map((each) => JSON.stringify(each)).join('\n')}\n`;

// A turn that asked with the question tool, got the Human's answer, and then announced the work and stopped. The tool
// waits for the answer, so a question tool call is never what a turn stops on: the announcement after it stalls the same.
const ANSWERED = jsonl(
  prompt('first'), reply(tool('Read')),
  prompt('second'), reply(text('Checking.'), tool('Bash')), prompt([{ type: 'tool_result', tool_use_id: 't-Bash', content: 'ok' }]),
  reply(tool(QUESTION_TOOL)), prompt([{ type: 'tool_result', tool_use_id: `t-${QUESTION_TOOL}`, content: 'Plan first' }]),
  reply(text(STALLED)),
);

test('an announcement after an answered question is sent back, from the payload or the transcript', () => {
  assert.ok(announcedWork({ last_assistant_message: STALLED }, ANSWERED, NAMES), 'the payload message');
  assert.ok(announcedWork({}, ANSWERED, NAMES), 'the transcript message');
  const after = jsonl(prompt('go'), reply(tool(QUESTION_TOOL)), prompt([{ type: 'tool_result', tool_use_id: `t-${QUESTION_TOOL}`, content: 'Go' }]), reply(text('Starting now.')));
  assert.ok(announcedWork({}, after, NAMES), 'a short announcement right after the answer');
});

test('announcedWork reads the payload message first, else the transcript', () => {
  const plain = jsonl(prompt('go'), reply(tool('Bash')), reply(text(STALLED)));
  assert.ok(announcedWork({}, plain, NAMES), 'the transcript message');
  assert.ok(!announcedWork({ last_assistant_message: 'Done.' }, plain, NAMES), 'the payload message wins');
  assert.ok(announcedWork({ last_assistant_message: STALLED }, null, NAMES), 'no transcript');
  const asked = jsonl(prompt('go'), reply(tool(QUESTION_TOOL)), prompt([{ type: 'tool_result', tool_use_id: `t-${QUESTION_TOOL}`, content: 'Go' }]));
  assert.ok(announcedWork({ last_assistant_message: STALLED }, asked, NAMES), 'a question tool call earlier in the turn exempts nothing');
  assert.ok(!announcedWork({ last_assistant_message: 'Done.', background_tasks: [{ id: 'b1', status: 'running' }] }, plain, NAMES),
    'a running task changes neither which message is read nor what it says');
});

function setup(t, config = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-stop-announce-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'project');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, names: { human: 'Adrian', ai: 'HAL9K' }, ...config }));
  const transcript = path.join(base, 'session.jsonl');
  const write = (...entries) => writeFileSync(transcript, jsonl(...entries));
  write(prompt('plan it'), reply(text(STALLED)));
  const temp = path.join(base, 'tmp');
  mkdirSync(temp);
  const stop = (fields = {}) => {
    const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 'abc-123', transcript_path: transcript, cwd: dir, stop_hook_active: false, ...fields });
    const { status, stderr } = spawnSync(process.execPath, [HOOK], { input, cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: temp } });
    return { status, stderr };
  };
  return { stop, write, temp, dir, base };
}

// The send-back this hook wrote, as Claude Code puts it into the transcript: the mark by which a check knows it is spent.
const sentBack = (stderr, command = 'node "/p/aidrian/scripts/hook-stop.mjs"') =>
  ({ type: 'user', isMeta: true, message: { role: 'user', content: `Stop hook feedback:\n[${command}]: ${stderr.trim()}` } });

const QUIET = { status: 0, stderr: '' };

test('a merge followed by an unfinished priority gets one scope check without a transcript', t => {
  const { stop } = setup(t);
  const message = '✅ Adrian, HAL9K confirmed **#932 merged into `main`**. Only version updates differ.\n\n' +
    'Next priority: closing the remaining production tool-guard gaps.';
  const input = { last_assistant_message: message, transcript_path: undefined };
  const first = stop(input);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /already authorized/u);
  assert.deepEqual(stop({ ...input, stop_hook_active: true }), QUIET);
  assert.ok(!fires(`${message} Waiting for Adrian.`));
  assert.ok(!fires('Next priority: closing the remaining production tool-guard gaps.'));
  assert.ok(!fires('Merged.\n\nNext priority: Adrian reviews the release.'));
  assert.ok(!fires("Merged.\n\nNext step: reviewing the release is Adrian's responsibility."));
  assert.ok(!fires("Merged.\n\nI'll continue working tomorrow."));
  assert.ok(!fires("Next, I'll continue working tomorrow."));
  assert.ok(!fires("I'll continue working tomorrow morning."));
  assert.ok(!fires('Merged.\n\nNext step: reviewing the release is assigned to Adrian.'));
  assert.ok(!fires('Merged.\n\nNext priority: reviewing the release (deferred).'));
  assert.ok(!fires("**The assignment is complete.**\n\nI'll continue working on a new feature."));
  assert.ok(!fires("The assignment is complete!\n\nI'll continue working on a new feature."));
  for (const message of ["Merged. I'll continue working on the migration.", "**I'll continue working** on the tests.",
    'I will start the tests now and continue the migration tomorrow.',
    'I will continue working on the tests for tomorrow’s release.',
    'I will continue working until the assignment is complete.',
    'I will continue working now. The release is tomorrow.',
    'I will continue working on tests and I will continue with docs tomorrow.',
    'Frontend:\nThe assignment is complete.\n\nI will continue working on the backend.',
    'The assignment is complete for Linux.\n\nI will continue working on macOS.',
    "We're going to continue with the migration.", "The migration task is complete.\n\nI'll continue working on the tests."]) {
    assert.match(announceReason({ message }), /already authorized/u);
  }
  assert.ok(!fires("The assignment is complete.\n\nI'll continue working on the next release."));
  assert.match(announceReason({ message: "Merged.\n\nI'll continue working on the migration." }), /already authorized/u);
  assert.ok(!fires('Merged.\n\nNext priority: closing the remaining gaps?'));
  assert.ok(!fires('Merged.\n\nAll requested work is complete.'));
});

test('the Stop hook sends the stalled turn back once, whether session handoff is on or off', (t) => {
  for (const session of [undefined, { handoff: { mode: 'off' } }]) {
    const { stop, temp } = setup(t, session ? { session } : {});
    const first = stop({ last_assistant_message: STALLED });
    assert.equal(first.status, 2);
    assert.match(first.stderr, /^The last message announces work and ends the turn without doing it/);
    assert.match(first.stderr, /until Adrian writes again/);
    assert.equal(stop({ last_assistant_message: undefined }).status, 2, 'the message read from the transcript');
    assert.deepEqual(stop({ stop_hook_active: true }), QUIET, 'the stop this hook caused');
    assert.deepEqual(readdirSync(temp), [], 'the session-length marker is untouched');
  }
});

// The bound on a busy idle is the host contract of docs/hooks.md#send-backs-per-turn, in two parts, and this case holds
// the second given the first. `stop_hook_active` is the primary gate: the host sets it on every stop after a turn's
// first send-back, and only then does the hook read the transcript for the marks of the checks already spent. With the
// flag false the marks are never consulted, so a payload that claims a fresh turn is treated as one. The flag is
// supplied by hand here, as the host would.
test('a chain of busy idles in one turn gets one send-back, not one each', (t) => {
  const { stop, write } = setup(t);
  const busy = { last_assistant_message: STALLED, background_tasks: [{ id: 'b1', status: 'running' }] };
  // process-proof: the transcript filter runs in the hook, on a real transcript file, and announceReason cannot see it.
  const first = stop(busy);
  assert.equal(first.status, 2, 'the first busy idle of the turn is sent back');
  write(prompt('plan it'), reply(text(STALLED)), sentBack(first.stderr));
  // process-proof: a second busy idle of the same turn must stay quiet with that send-back on the transcript, which is
  // what keeps an unsuppressed check from firing on every result that lands.
  assert.deepEqual(stop({ ...busy, stop_hook_active: true }), QUIET, 'the next busy idle of the same turn');
});

// docs/hooks.md: this check needs no transcript, so it is blind on no host. What silences the review-loop check's draft
// half on Codex and OpenCode is `draftReminder` needing the turn's tool actions, which only a transcript gives, and both
// hosts declare `transcripts: false`. The turn's final text is a different field, and the payload below, captured from a
// live OpenCode root idle, carries it with no transcript path at all.
test('on OpenCode, whose transcripts the plugin cannot read, a named action is sent back from the recorded payload alone', async (t) => {
  const { dir, temp } = setup(t);
  const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures/hosts/opencode/stop-refusal.json'), 'utf8'));
  assert.equal(fixture.live, true, 'the payload was captured from the host, not written by hand');
  assert.ok('last_assistant_message' in fixture.pre, 'OpenCode puts the turn`s last message in the Stop payload');
  assert.ok(!('transcript_path' in fixture.pre), 'and names no transcript, which is why the draft check is silent there');
  // The context sample is dropped: with it gone, only the announce check can answer this stop.
  const { context_sample: sample, ...pre } = fixture.pre;
  assert.ok(sample, 'the recorded payload measured the session instead of a transcript');
  const run = (message) => hookCall(HOOK, { input: JSON.stringify({ ...pre, cwd: dir, last_assistant_message: message }), cwd: dir, env: { ...process.env, TMPDIR: temp } });
  const sent = await run('The head is pushed and green. Sending it for review next.');
  assert.equal(sent.status, 2, 'exit 2 is the send-back OpenCode delivers to the model as the next request');
  assert.match(sent.stderr, new RegExp(`^The last message announces work and ends the turn without doing it \\("${NEXT_THING}"\\)\\.`, 'u'));
  const quiet = await run('The reviewed head is d8745035, and the round is clean.');
  assert.deepEqual({ status: quiet.status, stderr: quiet.stderr }, QUIET, 'a report of work done ends the turn');
});

// The same recorded payload at the idle a child's work is listed in, which is where a standalone report is written: the
// host's own `background`, under the mark, names a `kind` and the id that kind names and no status at all, and the
// adapter calls every entry running, because OpenCode lists only work that still runs (lib/hosts/opencode.mjs
// backgroundTasks, docs/providers/opencode.md). A child that completed is therefore absent from the list rather than
// listed as completed, which is the empty list the fixture above carries and the one
// scripts/opencode-brief-retirement-proof.mjs recorded live at the idle a child's result woke. An entry that claims
// `completed` is no shape this host produces, and the overwrite is what keeps a check that waits for a child waiting:
// a claimed status read as the task's own would end the wait of every check that holds on one (stop-handback.mjs).
test('on OpenCode a listed child reads as running whatever its entry claims, and a report at that idle still ends the turn', async (t) => {
  const { dir, temp } = setup(t);
  const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures/hosts/opencode/stop-refusal.json'), 'utf8'));
  const { context_sample: sample, ...pre } = fixture.pre;
  assert.ok(sample, 'the context sample is dropped here too, so only the announce check can answer this stop');
  const child = { kind: 'subagent', sessionID: pre.session_id, childSessionID: 'ses_child', agent: 'general', description: 'review the diff' };
  const claimed = { ...child, status: 'completed' };
  const payload = (background) => ({ ...pre, cwd: dir, opencode: { ...pre.opencode, background } });
  const listed = { id: 'ses_child', type: 'subagent', status: 'running', description: 'review the diff' };
  for (const entry of [child, claimed]) {
    const read = opencode.hookInput(payload([entry]));
    assert.deepEqual(read.background_tasks, [listed], 'the id its kind names, and running whatever the entry says');
    assert.equal(backgroundRunning(read), true, 'a child this session still waits for reads as running');
  }
  assert.deepEqual(opencode.hookInput(payload([])).background_tasks, [], 'a child that completed is listed no more');
  const run = (message, background) => hookCall(HOOK,
    { input: JSON.stringify({ ...payload(background), last_assistant_message: message }), cwd: dir, env: { ...process.env, TMPDIR: temp } });
  // A reply that reports the work and names no next action ends the turn, at the idle a child's work is listed in as at
  // the one the fixture recorded.
  for (const background of [[], [child], [claimed]]) {
    const quiet = await run('The reviewed head is d8745035, and the round is clean.', background);
    assert.deepEqual({ status: quiet.status, stderr: quiet.stderr }, QUIET, `a standalone report ends the turn: ${JSON.stringify(background)}`);
  }
  // The same payload with an action named instead is sent back, so the quiet above is this message's answer and not a
  // payload that reached no check. The reason asks for the turn to end again where the work only waits on the child.
  const sent = await run('The reviewed head is d8745035. Sending it for review next.', [child]);
  assert.equal(sent.status, 2, 'exit 2 is the send-back OpenCode delivers to the model as the next request');
  assert.match(sent.stderr, new RegExp(`^${ANNOUNCE_LEAD} \\("${NEXT_THING}"\\)\\.`, 'u'));
  assert.match(sent.stderr, /such as a background task, end the turn again\.\s*$/u);
});

test('the Stop hook does nothing on another host, outside a project, on a finished turn, or on bad input', (t) => {
  const { stop, base } = setup(t);
  assert.deepEqual(stop({ stop_hook_active: undefined }), QUIET, 'a payload without stop_hook_active');
  assert.deepEqual(stop({ cwd: base }), QUIET, 'outside a project');
  assert.deepEqual(stop({ last_assistant_message: 'Done: the plan is written.' }), QUIET, 'a finished turn');
  assert.deepEqual(stop({ last_assistant_message: 'Should HAL9K start now?' }), QUIET, 'a question to the Human');
  assert.deepEqual(stop({ transcript_path: path.join(base, 'missing.jsonl'), last_assistant_message: 'Done.' }), QUIET, 'no transcript');
  const broken = spawnSync(process.execPath, [HOOK], { input: 'not json', cwd: base, encoding: 'utf8' });
  assert.deepEqual({ status: broken.status, stderr: broken.stderr }, QUIET, 'a payload that is not JSON');
});

// Codex's Stop input, with every field its stop.command.input schema requires (the schema the 0.167.0 binary embeds):
// it sends `stop_hook_active` and `last_assistant_message`, and `turn_id` tells the adapter it is Codex.
const codexStop = (transcript, fields = {}) => ({
  hook_event_name: 'Stop', session_id: '019a-codex', turn_id: 'turn-7', model: 'gpt-5.5', permission_mode: 'default',
  transcript_path: transcript, stop_hook_active: false, last_assistant_message: STALLED, ...fields,
});

test('on Codex the Stop hook sends the stalled turn back once, naming the question tool as its model calls it', (t) => {
  const { dir, base } = setup(t);
  const rollout = path.join(base, 'rollout.jsonl');
  writeFileSync(rollout, jsonl({ type: 'session_meta', payload: {} }, reply(text('Done.'))));
  const run = (fields) => {
    const input = JSON.stringify({ cwd: dir, ...codexStop(rollout, fields) });
    const { status, stderr } = spawnSync(process.execPath, [HOOK], { input, cwd: dir, encoding: 'utf8' });
    return { status, stderr };
  };
  const first = run();
  assert.equal(first.status, 2, 'Codex reads exit 2 with stderr as the continuation prompt');
  assert.match(first.stderr, /ask with the question tool \(request_user_input\)/);
  assert.doesNotMatch(first.stderr, new RegExp(QUESTION_TOOL));
  assert.deepEqual(run({ stop_hook_active: true }), QUIET, 'the stop this hook caused');
  assert.deepEqual(run({ last_assistant_message: null }), QUIET, 'a Codex rollout is never read for the message');
  assert.deepEqual(run({ last_assistant_message: 'Done: the plan is written.' }), QUIET, 'a finished turn');
});
