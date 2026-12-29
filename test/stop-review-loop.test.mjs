import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { reviewLoopOwed } from '../plugins/aidrian/lib/stop-review-loop.mjs';
import { turnActions } from '../plugins/aidrian/lib/transcript-actions.mjs';
import { reviewEvidence } from '../plugins/aidrian/lib/review-dispatch.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');

// A Claude Code transcript: the Human's prompt, a tool call and its result, and the turn's last message.
const human = (content) => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content } });
const call = (id, name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, isError = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const said = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const jsonl = (...entries) => `${entries.flat().map((each) => JSON.stringify(each)).join('\n')}\n`;

const DRAFT = [call('d1', 'Bash', { command: 'gh pr create --draft --title t --body-file b.md' }), result('d1', 'https://github.com/acme/notes/pull/40')];
const skillRun = (id, skill) => [call(id, 'Skill', { skill }), result(id, `Launching skill: ${skill}`)];
const REVIEW_COMMAND = [call('r1', 'Bash', { command: 'aidrian pr review 40 --with-bot' }), result('r1', JSON.stringify({ status: 'dispatch', pr: 40 }, null, 2))];
const DONE = said('Draft pull request #40 is open with every check green.');

function setup(t, config = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-stop-review-loop-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'project');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, names: { human: 'Adrian', ai: 'HAL9K' }, ...config }));
  const temp = path.join(base, 'tmp');
  mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp };
  delete env.AIDRIAN_SHELL_PID;
  let count = 0;
  // Runs the hook on a transcript of `entries`; `fields` replace the payload's.
  const stop = (entries, fields = {}) => {
    count += 1;
    const transcript = path.join(base, `session-${count}.jsonl`);
    writeFileSync(transcript, jsonl(...entries));
    const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 'abc-123', transcript_path: transcript, cwd: dir, stop_hook_active: false, ...fields });
    const { status, stderr } = spawnSync(process.execPath, [HOOK], { input, cwd: dir, encoding: 'utf8', env });
    return { status, stderr };
  };
  return { stop, dir, base };
}

const QUIET = { status: 0, stderr: '' };

test('the real Stop folds early file evidence and preserves payload-only send-back settlement', async t => {
  const { dir, base } = setup(t, { github: { reviewLoop: 'auto' }, session: { handoff: { mode: 'off' } } });
  const transcript = path.join(base, 'large-turn.jsonl');
  const filler = Array(80).fill({ type: 'progress', text: '界'.repeat(24000) });
  const entries = [human('go'), ...DRAFT, ...filler, DONE];
  const payload = { cwd: dir, session_id: 'streamed-turn', stop_hook_active: false, transcript_path: transcript };
  writeFileSync(transcript, jsonl(...entries));
  const first = await hookCall(HOOK, { cwd: dir, input: JSON.stringify(payload) });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /draft owed a review: #40/u);
  writeFileSync(transcript, jsonl(...entries, ...skillRun('loop', 'aidrian:pr-review-loop'), said('Done.')));
  assert.deepEqual(await hookCall(HOOK, { cwd: dir, input: JSON.stringify(payload) }), { status: 0, stdout: '', stderr: '' });
  const supplied = { cwd: dir, session_id: 'payload-turn', opencode: { version: '2.6.6' }, stop_hook_active: false,
    last_assistant_message: 'Done.', review_evidence: { kind: 'dispatch', pr: 40, head: 'a'.repeat(40) } };
  const sent = await hookCall(HOOK, { cwd: dir, input: JSON.stringify(supplied) });
  assert.equal(sent.status, 2);
  assert.match(sent.stderr, /#40/u);
  assert.deepEqual(await hookCall(HOOK, { cwd: dir, input: JSON.stringify(supplied) }), { status: 0, stdout: '', stderr: '' });
});

test('a busy idle reaches the supplied review step once: the told-once record is what bounds it', async t => {
  const { dir } = setup(t, { github: { reviewLoop: 'auto' }, session: { handoff: { mode: 'off' } } });
  const busy = { cwd: dir, session_id: 'busy-turn', opencode: { version: '2.6.6' }, stop_hook_active: false,
    last_assistant_message: 'The reviewer is dispatched.', background_tasks: [{ id: 'b1', status: 'running' }],
    review_evidence: { kind: 'dispatch', pr: 40, head: 'a'.repeat(40) } };
  const first = await hookCall(HOOK, { cwd: dir, input: JSON.stringify(busy) });
  assert.equal(first.status, 2, 'the idle where a task result lands is the one the step is owed on');
  assert.match(first.stderr, /The review workflow requested a reviewer for #40\./u);
  assert.deepEqual(await hookCall(HOOK, { cwd: dir, input: JSON.stringify(busy) }), { status: 0, stdout: '', stderr: '' },
    'the same step on a later busy idle is already in the continuation record, so it earns no second send-back');
});

test('only complete and unmixed review steps leave evidence', () => {
  const identity = { pr: 42, repo: 'acme/notes', head: 'a'.repeat(40) };
  const running = { ...identity, status: 'running', stage: 'local', done: 0, total: 3 };
  const dispatch = [{ ...identity, agent: 'critic', pass: 'local' }];
  const parse = (fields, command = 'aidrian pr review 42') =>
    reviewEvidence(command, JSON.stringify({ ...running, ...fields }));
  assert.deepEqual(parse({}), { kind: 'running', pr: 42, head: identity.head });
  for (const fields of [{ done: -1 }, { done: 3 }, { done: 4 }, { done: 1.5 }, { total: 0 },
    { total: Number.MAX_SAFE_INTEGER + 1 }, { done: '1' }, { stage: ' ' }, { stage: undefined },
    { repo: '' }, { head: 'short' }, { dispatch }, { dispatch: null }, { status: 'dispatch', dispatch },
    { status: 'checks_pending' }, { status: 'received' }]) assert.equal(parse(fields), null);
  assert.equal(parse({}, 'aidrian pr review 42 && true'), null);
  assert.equal(parse({}, 'aidrian pr review 41'), null);
});

const reviewIdentity = { pr: 42, repo: 'acme/notes', head: 'a'.repeat(40) };
const reviewBody = name => ({ ...human(`Base directory for this skill: /p/skills/${name}\n\nInstructions`), isMeta: true });
const typedReview = (args = '#42') => human(`<command-message>aidrian:pr-review-loop</command-message>\n<command-name>/aidrian:pr-review-loop</command-name>\n<command-args>${args}</command-args>`);
const load = name => [...skillRun(name, `aidrian:${name}`), reviewBody(name)];
for (const status of ['dispatch', 'running']) {
  const fields = status === 'dispatch' ? { dispatch: [{ ...reviewIdentity, agent: 'critic', pass: 'local' }] }
    : { stage: 'local', done: 1, total: 3 };
  const output = JSON.stringify({ ...reviewIdentity, status, ...fields });
  const plain = 'aidrian pr review 42';
  const bot = `${plain} --with-bot`;
  const step = (before, command = plain, failed = false) => {
    const actions = turnActions(jsonl(...before, call('r', 'Bash', { command }), result('r', output, failed), DONE));
    assert.equal(reviewLoopOwed({ stop_hook_active: true }, actions, { reviewLoop: 'auto' }), null);
    return reviewLoopOwed({ stop_hook_active: false }, actions, { reviewLoop: 'auto' });
  };
  const loop = [human('review'), ...load('pr-review-loop')];
  const body = reviewBody('pr-review-loop');
  test(`direct typed ${status} requires the current command envelope and matching skill body`, () => {
    assert.match(step([typedReview(), body]), /#42/);
    assert.match(step([typedReview(''), body]), /#42/);
    assert.match(step([typedReview('42 --await-codex'), body, ...load('knowledge'), ...load('pr-product-feedback')], bot), /#42/);
    const text = typedReview().message.content;
    for (const before of [[typedReview()], [human('review'), body], [typedReview('41'), body], [typedReview('42 43'), body], [typedReview(), reviewBody('knowledge')],
      [human(`Example: ${text}`), body], [human(text.replaceAll('aidrian:', 'other:')), body],
      [human(`${text}\n${text}`), body], [typedReview(), body, human('pause')], [typedReview(), { subtype: 'compact_boundary' }, body]]) {
      assert.equal(step(before), null);
    }
    assert.equal(step([typedReview(), body], plain, true), null);
    assert.equal(step([typedReview('41'), body, ...load('knowledge')], bot), null);
  });
  test(`only the documented direct bot command preserves ${status}`, () => {
    assert.match(step(loop, bot), /#42/);
    for (const command of [`${bot} --with-bot`, `${bot} --repo x/y`, `env ${bot}`, `${bot} && true`, `${bot} > out`, bot.replace('42', '41')]) {
      assert.equal(reviewEvidence(command, output), null);
    }
  });
  test(`successful preflight skills preserve but never start ${status}`, () => {
    for (const name of ['knowledge', 'pr-product-feedback']) {
      const support = load(name);
      assert.match(step([...loop, ...support]), /#42/);
      assert.equal(step([human('inspect'), ...support]), null);
      assert.equal(step([...loop, support[0], result(name, 'failed', true), support[2]]), null);
      assert.equal(step([...loop, ...support.slice(0, 2), reviewBody('pr-write')]), null);
      assert.equal(step([...loop, ...skillRun('other', `other:${name}`), reviewBody(name)]), null);
      assert.equal(step([...loop, ...support, ...support]), null);
      const after = turnActions(jsonl(...loop, call('r', 'Bash', { command: plain }), result('r', output), ...support, DONE));
      assert.equal(reviewLoopOwed({ stop_hook_active: false }, after, { reviewLoop: 'auto' }), null);
      for (const boundary of [load('pr-write'), call('a', 'Agent', {}), human('pause'), { subtype: 'compact_boundary' }]) {
        assert.equal(step([...loop, boundary, ...support]), null);
      }
    }
  });
}

test('a split review reminder expires with the current successful step', () => {
  const loop = [human('review'), skillRun('k', 'aidrian:pr-review-loop'), call('r', 'Bash', { command: 'aidrian pr review 42' })];
  const step = JSON.stringify({ status: 'running', pr: 42, repo: 'private/repo', head: 'a'.repeat(40), stage: 'local', done: 1, total: 3 });
  const owed = (entries, active = false) => reviewLoopOwed({ stop_hook_active: active },
    turnActions(jsonl(...entries)), { reviewLoop: 'auto' });
  const turn = [...loop, result('r', step), DONE];
  assert.match(owed(turn), /split review.*#42/i);
  const review_evidence = { kind: 'running', pr: 42, head: 'a'.repeat(40) };
  assert.deepEqual(turnActions(jsonl(...turn)).at(-1), review_evidence);
  assert.equal(reviewLoopOwed({ review_evidence, stop_hook_active: false }, null, { reviewLoop: 'auto' }), owed(turn));
  assert.ok(owed(turn).includes(review_evidence.head));
  assert.doesNotMatch(owed(turn), /private|poll/i);
  // Siblings are named only where the payload's own evidence is the step: a transcript step is read from the turn, and
  // the record governs supplied evidence alone.
  const supplied = (siblings) => reviewLoopOwed({ review_evidence, stop_hook_active: false }, null,
    { reviewLoop: 'auto', siblings });
  assert.equal(supplied([]), owed(turn));
  assert.equal(reviewLoopOwed({ stop_hook_active: false }, turnActions(jsonl(...turn)),
    { reviewLoop: 'auto', siblings: [{ kind: 'dispatch', pr: 7, head: 'b'.repeat(40) }] }), owed(turn));
  const beside = supplied([{ kind: 'dispatch', pr: 7, head: 'b'.repeat(40) }, { kind: 'running', pr: 42, head: 'c'.repeat(40) }]);
  assert.ok(beside.startsWith(owed(turn)), 'the obligation of this payload is still named first, unchanged');
  assert.match(beside, /told of #7 earlier/u);
  // The sibling of the same pull request is superseded by the step, and no sibling's own head is named.
  assert.doesNotMatch(beside, /#42 earlier|b{40}|c{40}/u);
  // The brief this session issued rides the same send-back, is recorded only once that send-back is returned, and is
  // named with the ones it may supersede, oldest first (lib/continuation.mjs earlierDispatches).
  const sent = { child: 'ses_child', marker: '/state/dispatch/one.json' };
  const earlier = { child: 'ses_old', marker: '/state/dispatch/old.json' };
  const also = { child: 'ses_other', marker: '/state/dispatch/other.json' };
  const told = [];
  const issued = (dispatches, earlierOnes = []) => reviewLoopOwed({ review_evidence, stop_hook_active: false }, null,
    { reviewLoop: 'auto', dispatches, earlier: earlierOnes, announcedDispatch: (each) => told.push(each) });
  for (const none of [[], null, undefined]) {
    assert.equal(issued(none), owed(turn), 'no dispatch names nothing and records nothing');
  }
  const one = issued([sent]);
  assert.ok(one.startsWith(owed(turn)), 'the obligation of this payload is still named first, unchanged');
  assert.match(one, /dispatched ses_child \(\/state\/dispatch\/one\.json\)\. Read the handoff file of it/u);
  assert.match(issued([sent], [earlier]),
    /dispatched ses_old \(\/state\/dispatch\/old\.json\) and ses_child \(\/state\/dispatch\/one\.json\)\./u);
  // Two dispatches made before one idle are both named, in the order they were made, after the ones they may supersede.
  assert.match(issued([sent, also], [earlier]),
    /dispatched ses_old \([^)]+\), ses_child \([^)]+\) and ses_other \(\/state\/dispatch\/other\.json\)\. Read the handoff file of each/u);
  // A brief replaced by resuming the child it already launched: both files are named, oldest first, and the sentence
  // says the resume replaced neither the child's own handoff file nor the work owed at it, so the replacement needs a
  // fresh child (#587 criterion 9, scripts/opencode-interrupted-correction-proof.mjs).
  const replacement = { child: 'ses_child', marker: '/state/dispatch/two.json' };
  const replaced = issued([replacement], [sent]);
  assert.match(replaced,
    /dispatched ses_child \(\/state\/dispatch\/one\.json\) and ses_child \(\/state\/dispatch\/two\.json\)\./u);
  assert.match(replaced, /resumed with a newer brief/u);
  assert.match(replaced, /fresh child/u);
  // Distinct children carry no such clause: nothing there was resumed, so no launch marker was left behind.
  assert.doesNotMatch(issued([sent, also], [earlier]), /resumed with a newer brief|fresh child/u);
  // Every dispatch this send-back named is recorded, and no dispatch it did not: the earlier ones are already there.
  assert.deepEqual(told, [[sent], [sent], [sent, also], [replacement], [sent, also]]);
  // A transcript step reads the whole turn, so it names no dispatch and records none.
  assert.equal(reviewLoopOwed({ stop_hook_active: false }, turnActions(jsonl(...turn)),
    { reviewLoop: 'auto', dispatches: [sent], announcedDispatch: () => told.push([sent]) }), owed(turn));
  assert.deepEqual(told.at(-1), [sent, also], 'a transcript step recorded no dispatch of its own');
  assert.equal(owed(turn, true), null);
  assert.equal(owed([...loop, result('r', step, true), DONE]), null);
  for (const boundary of [human('pause'), call('a', 'Agent', {}), { subtype: 'compact_boundary' }, sentBack(owed(turn))]) {
    assert.equal(owed([...turn, boundary]), null);
  }
});

test('a review workflow stopping on an unconsumed dispatch gets one check, regardless of report wording', t => {
  const { stop } = setup(t);
  const identity = { pr: 40, repo: 'acme/notes', head: 'a'.repeat(40) };
  const pass = { ...identity, pass: 'local', agent: 'critic' };
  const dispatch = { ...identity, status: 'dispatch', dispatch: [pass] };
  const loop = [human('review'), skillRun('k', 'aidrian:pr-review-loop')];
  const command = call('r', 'Bash', { command: 'aidrian pr review 40' });
  const output = result('r', JSON.stringify(dispatch));
  const turn = [...loop, command, output, said('Status recorded.')];
  // process-proof: check that a real Stop hook reads the structured result and refuses the premature stop.
  const first = stop(turn);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /reviewer.*#40/i);
  assert.doesNotMatch(first.stderr, /acme|critic|merge/i);
  // process-proof: the hook must recognize its dispatch feedback and still handle a later gate refusal.
  const next = stop([...turn, sentBack(first.stderr), REFUSED, NOT_MERGED], { stop_hook_active: true });
  assert.match(next.stderr, MERGE_SENT);
  const owed = (entries, fields = {}, reviewLoop = 'auto') =>
    reviewLoopOwed({ stop_hook_active: false, ...fields }, turnActions(jsonl(...entries)), { reviewLoop });
  assert.match(owed(turn), /reviewer.*#40/i);
  const body = { ...human('Base directory for this skill: /p/skills/pr-review-loop\n\nInstructions'), isMeta: true };
  assert.match(owed([...loop, body, command, output, DONE]), /reviewer.*#40/i);
  for (const boundary of [sentBack(first.stderr), { subtype: 'compact_boundary' },
    { ...human('Base directory for this skill: /p/skills/pr-write'), isMeta: true }]) {
    assert.equal(owed([...loop, boundary, command, output, DONE]), null);
  }
  const earlier = said('Earlier reply');
  earlier.message.stop_reason = 'end_turn';
  assert.equal(owed([...loop, earlier, command, output, DONE]), null);
  assert.equal(owed([...loop, command, output, command, output, DONE]), null);
  assert.equal(owed(turn, { stop_hook_active: true }), null);
  assert.match(owed(turn, { background_tasks: [{ id: 'a', status: 'running' }] }), /reviewer.*#40/i,
    'a busy idle is the turn the check exists for, not one it stays silent on');
  assert.equal(owed([...turn, human('pause')]), null);
  assert.equal(owed([...turn, call('a', 'Agent', {})]), null);
  assert.equal(owed([human('inspect'), command, output, DONE]), null);
  assert.equal(owed(turn, {}, 'ask'), null);
  for (const change of [{ status: 'checks_pending' }, { pr: 41 }, { repo: 'other/repo' },
    { dispatch: [] }, { head: 'b'.repeat(40) }, { status: 'human_required' }]) {
    assert.equal(owed([...loop, command, result('r', JSON.stringify({ ...dispatch, ...change })), DONE]), null);
  }
});

test('one send-back covers an outstanding draft and a different review dispatch', t => {
  const { stop } = setup(t);
  const identity = { pr: 42, repo: 'acme/notes', head: 'a'.repeat(40) };
  const turn = [human('review both'), DRAFT[0], result('d1', 'https://github.com/acme/notes/pull/41'),
    call('k', 'Skill', { skill: 'aidrian:pr-review-loop', args: '42' }), result('k', 'Launching skill: aidrian:pr-review-loop'),
    call('r', 'Bash', { command: 'aidrian pr review 42' }),
    result('r', JSON.stringify({ ...identity, status: 'dispatch', dispatch: [{ ...identity, agent: 'critic', pass: 'local' }] })), DONE];
  // process-proof: the hook must return both obligations in one blocking exit.
  const first = stop(turn);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /draft owed a review: #41/);
  assert.match(first.stderr, /reviewer for #42/);
  // process-proof: replay the emitted feedback through the active Stop entry point to verify the shared marker.
  assert.deepEqual(stop([...turn, sentBack(first.stderr), DONE], { stop_hook_active: true }), QUIET);
});

test('a turn that opened a draft and ran no review is sent back once, and the stop the hook caused ends', (t) => {
  const { stop } = setup(t);
  const first = stop([human('implement #400'), DRAFT, DONE]);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^This turn opened or updated a draft pull request and ran no review after it\./u);
  assert.match(first.stderr, /`github\.reviewLoop` is "auto"/u);
  assert.match(first.stderr, /run the `pr-review-loop` skill on it now, as the session's own step/u);
  assert.match(first.stderr, /`pr-auto-merge`, which merges only when `aidrian pr auto-merge <n> --check` exits 0/u);
  assert.match(first.stderr, /when Adrian asked the run to stop at the draft/u);
  assert.deepEqual(stop([human('implement #400'), DRAFT, DONE], { stop_hook_active: true }), QUIET, 'the stop this hook caused');
});

// The entry Claude Code writes into the transcript when a Stop hook sends the turn back: the hook's stderr, as a `user`
// entry marked isMeta. The tests build it from the stderr the hook printed, so the hook reads its own reasons.
const sentBack = (stderr, command = 'node "/p/aidrian/scripts/hook-stop.mjs"') =>
  ({ type: 'user', isMeta: true, message: { role: 'user', content: `Stop hook feedback:\n[${command}]: ${stderr.trim()}` } });
const REFUSED = [call('g1', 'Bash', { command: 'aidrian pr auto-merge 40' }),
  result('g1', 'Exit code 1\nauto-merge off for #40: it changes "AGENTS.md", which instructs AI sessions, or decides CI\'s verdict or auto-merge', true)];
const NOT_MERGED = said('The loop signed off and #40 is ready, not merged.');
const MERGE_SENT = /^This turn's `aidrian pr auto-merge` run refused #40 at its path check/u;

test('after the review-loop send-back, the stop that ends the loop still checks its report, once per check', (t) => {
  const { stop, dir } = setup(t);
  const first = [human('implement #400'), skillRun('p1', 'aidrian:pr-write'), DRAFT, DONE];
  const one = stop(first);
  assert.equal(one.status, 2);
  assert.match(one.stderr, /^This turn opened or updated a draft pull request and ran no review after it\./u);
  const ready = [call('y1', 'Bash', { command: 'gh pr ready 40' }), result('y1', 'ok')];
  const loop = [...first, sentBack(one.stderr), skillRun('k1', 'aidrian:pr-review-loop'), ready, skillRun('m1', 'aidrian:pr-auto-merge'), REFUSED];
  const two = stop([...loop, NOT_MERGED], { stop_hook_active: true });
  assert.equal(two.status, 2, 'the continuation leaves the path refusal out of its report');
  assert.match(two.stderr, MERGE_SENT);
  assert.deepEqual(stop([...loop, NOT_MERGED, sentBack(two.stderr), said('Still ready, not merged.')], { stop_hook_active: true }), QUIET,
    'the merge hand-back check sent this turn back already');
  const item = said("**For Adrian**\n- High: needs Adrian's review and merge: #40 touches `AGENTS.md`, which auto-merge never merges.");
  assert.deepEqual(stop([...loop, item], { stop_hook_active: true }), QUIET, 'the report holds the item');
  assert.deepEqual(stop([...first, sentBack(one.stderr), said('Adrian asked the run to stop at the draft.')], { stop_hook_active: true }), QUIET,
    'the review-loop check sent this turn back already');
  assert.deepEqual(stop([...loop, sentBack('Run the linter first.', 'node other-hook.mjs'), NOT_MERGED], { stop_hook_active: true }), QUIET,
    'the last send-back is another hook\'s');
  assert.deepEqual(stop([...first, skillRun('k1', 'aidrian:pr-review-loop'), ready, REFUSED, NOT_MERGED], { stop_hook_active: true }), QUIET,
    'no send-back the transcript shows');
  assert.deepEqual(stop([...loop, NOT_MERGED], { stop_hook_active: undefined }), QUIET, 'a payload without stop_hook_active');
  const codex = { session_id: '019a-codex', turn_id: 'turn-7', model: 'gpt-5.5', permission_mode: 'default', cwd: dir, stop_hook_active: true };
  assert.deepEqual(stop([...loop, NOT_MERGED], codex), QUIET, 'a Codex payload: its rollout is not read');
});

test('after the announce send-back, a continuation that opens a draft and runs no review is sent back', (t) => {
  const { stop } = setup(t);
  const first = [human('implement #400'), said('HAL9K will now implement #400, unless Adrian says otherwise.')];
  const one = stop(first);
  assert.equal(one.status, 2);
  assert.match(one.stderr, /^The last message announces work and ends the turn without doing it/u);
  const draft = [...first, sentBack(one.stderr), skillRun('p1', 'aidrian:pr-write'), DRAFT, DONE];
  const two = stop(draft, { stop_hook_active: true });
  assert.equal(two.status, 2);
  assert.match(two.stderr, /^This turn opened or updated a draft pull request and ran no review after it\./u);
  assert.deepEqual(stop([...draft, sentBack(two.stderr), said('Adrian asked the run to stop at the draft.')], { stop_hook_active: true }), QUIET,
    'each check sent this turn back once');
});

test('the review-loop check passes under "ask", after a review run, and with no pull request opened', (t) => {
  const { stop } = setup(t);
  const { stop: asking } = setup(t, { github: { reviewLoop: 'ask' } });
  assert.deepEqual(asking([human('go'), DRAFT, DONE]), QUIET, 'github.reviewLoop "ask"');
  assert.deepEqual(stop([human('go'), DRAFT, skillRun('k1', 'aidrian:pr-review-loop'), DONE]), QUIET, 'a pr-review-loop run after the draft');
  assert.deepEqual(stop([human('go'), DRAFT, REVIEW_COMMAND, DONE]), QUIET, 'an aidrian pr review call that printed its JSON');
  assert.deepEqual(stop([human('go'), call('b1', 'Bash', { command: 'npm test' }), result('b1', 'ok'), said('Done.')]), QUIET, 'no pull request opened');
});

test('a review before the draft, a pr-write run, and a task notification after the draft still send the turn back', (t) => {
  const { stop } = setup(t);
  assert.equal(stop([human('implement #400'), DRAFT, skillRun('k1', 'aidrian:pr-review'), DONE]).status, 2,
    'the integration review issue-implement runs after the draft is no review loop');
  assert.equal(stop([human('go'), skillRun('k1', 'aidrian:pr-review-loop'), DRAFT, DONE]).status, 2, 'the only review ran before the draft');
  const edit = [call('e1', 'Bash', { command: 'gh pr edit 40 --body-file b.md' }), result('e1', 'https://github.com/acme/notes/pull/40')];
  assert.equal(stop([human('go'), skillRun('p1', 'aidrian:pr-write'), edit, DONE]).status, 2, 'a pr-write run that updated a pull request, with no review after it');
  const notification = { type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>done</task-notification>' } };
  assert.equal(stop([human('go'), DRAFT, notification, DONE]).status, 2, 'a task notification is not the Human');
  assert.deepEqual(stop([human('go'), DRAFT, said('Draft #40 is open.'), human('stop at the draft'), said('Stopped.')]), QUIET,
    'the Human wrote after the draft');
});

test('a message the Human typed mid-turn, a pr-write run that published nothing, and a body update after the loop pass', (t) => {
  const { stop } = setup(t);
  const queued = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', humanTurn: true, origin: { kind: 'human' }, prompt: 'stop at the draft' } };
  assert.deepEqual(stop([human('implement #400'), DRAFT, queued, call('x', 'Bash', { command: 'git status' }), result('x', 'clean'), said('Stopped at the draft.')]), QUIET,
    'the Human asked to stop while the agent worked');
  const failedAuth = [call('a', 'Bash', { command: 'gh auth status' }), result('a', 'not logged in', true)];
  assert.deepEqual(stop([human('open the pull request'), skillRun('p1', 'aidrian:pr-write'), failedAuth, said('pr-write stopped: gh auth status fails.')]), QUIET,
    'pr-write drafted a body and published nothing');
  const received = [call('r', 'Bash', { command: 'aidrian pr review 40' }), result('r', '{\n  "status": "received",\n  "pr": 40,\n  "residuals": [1]\n}')];
  const edit = [call('e', 'Bash', { command: 'gh pr edit 40 --body-file b.md' }), result('e', 'https://github.com/acme/notes/pull/40')];
  const ready = [call('g', 'Bash', { command: 'gh pr ready 40' }), result('g', 'ok')];
  assert.deepEqual(stop([human('go'), DRAFT, skillRun('k1', 'aidrian:pr-review-loop'), received, skillRun('p2', 'aidrian:pr-write'), edit, ready, said('Marked ready.')]), QUIET,
    'the loop copied its residuals into the body through pr-write, then marked the draft ready');
  const typedLoop = human('<command-message>aidrian:pr-review-loop</command-message>\n<command-name>/aidrian:pr-review-loop</command-name>\n<command-args>40</command-args>');
  assert.deepEqual(stop([typedLoop, received, skillRun('p2', 'aidrian:pr-write'), edit, ready, said('Marked ready.')]), QUIET,
    'a typed loop on a pull request from an earlier turn, with its residual update');
  assert.deepEqual(stop([human('run the review loop on #40'), skillRun('k1', 'aidrian:pr-review-loop'), received, skillRun('p2', 'aidrian:pr-write'), edit, ready, said('Marked ready.')]),
    QUIET, 'a loop asked for in plain words, with its residual update');
});

test('a new draft opened after the loop ran on another pull request is sent back', (t) => {
  const { stop } = setup(t);
  const received = [call('r', 'Bash', { command: 'aidrian pr review 40' }), result('r', '{\n  "status": "received",\n  "pr": 40\n}')];
  const second = [call('d2', 'Bash', { command: 'gh pr create --draft --title t2 --body-file c.md' }), result('d2', 'https://github.com/acme/notes/pull/41')];
  assert.equal(stop([human('go'), DRAFT, skillRun('k1', 'aidrian:pr-review-loop'), received, second, said('Opened #41.')]).status, 2);
  const publish = [call('e2', 'Bash', { command: 'gh pr edit 41 --body-file c.md' }), result('e2', 'https://github.com/acme/notes/pull/41')];
  assert.equal(stop([human('go'), DRAFT, received, skillRun('p2', 'aidrian:pr-write'), publish, said('Published #41.')]).status, 2,
    'a pr-write update of another pull request after the loop on #40');
  const loop41 = [call('k2', 'Skill', { skill: 'aidrian:pr-review-loop', args: '41' }), result('k2', 'Launching skill: aidrian:pr-review-loop')];
  assert.deepEqual(stop([human('go'), DRAFT, received, skillRun('p2', 'aidrian:pr-write'), publish, loop41, said('Looped #41.')]), QUIET,
    'each draft has its own loop');
  assert.equal(stop([human('go'), DRAFT, second, loop41, said('Looped #41.')]).status, 2, 'two drafts, one loop: #40 is still owed');
  const both = stop([human('go'), DRAFT, second, said('Opened #40 and #41.')]);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /^This turn opened or updated a draft pull request and ran no review after it\. The drafts owed a review: #40, #41\./u,
    'one send-back names every draft still owed');
  assert.match(both.stderr, /run the `pr-review-loop` skill on each now/u);
});

test('the review-loop check runs while a background task runs, and is quiet on Codex, outside a project, and without a transcript', (t) => {
  const { stop, dir, base } = setup(t);
  const owed = [human('go'), DRAFT, DONE];
  // process-proof: the whole hook decides this, and a draft is read from a real transcript file.
  const busy = stop(owed, { background_tasks: [{ id: 'b1', status: 'running' }] });
  assert.equal(busy.status, 2, 'a background task still running: its end discharges no review the turn owes');
  assert.match(busy.stderr, /when a background task of this session is already running the review/u,
    'the reminder names the running task among the reasons to end the turn again instead');
  assert.equal(stop(owed, { background_tasks: [{ id: 'b1', status: 'completed' }] }).status, 2, 'a background task that ended');
  assert.deepEqual(stop(owed, { stop_hook_active: undefined }), QUIET, 'a payload without stop_hook_active');
  assert.deepEqual(stop(owed, { cwd: base }), QUIET, 'outside a project');
  assert.deepEqual(stop(owed, { transcript_path: path.join(base, 'missing.jsonl') }), QUIET, 'no transcript');
  const codex = { session_id: '019a-codex', turn_id: 'turn-7', model: 'gpt-5.5', permission_mode: 'default', last_assistant_message: 'Draft #40 is open.', cwd: dir };
  assert.deepEqual(stop(owed, codex), QUIET, 'a Codex payload: its rollout is not read');
});

// The precedence between a folded turn and a payload step, which no case held either way before the Stop hook could
// supply a step on a host whose transcript it reads (lib/dispatch-owed.mjs). The turn's own step still wins; a turn
// that ends on anything else no longer shadows the payload's.
test('a turn that ends on its own review step keeps it, and a turn that ends on a reply yields to the payload', () => {
  const step = { kind: 'dispatch', pr: 40, head: 'a'.repeat(40) };
  const payload = { kind: 'running', pr: 77, head: 'c'.repeat(40) };
  const siblings = [{ kind: 'dispatch', pr: 9, head: 'd'.repeat(40) }];
  const dispatches = [{ child: 'ses_child', marker: '/state/dispatch/one.json' }];
  const calls = { announced: [], announcedDispatch: [] };
  const owed = (actions, input = {}) => reviewLoopOwed({ stop_hook_active: false, ...input }, actions,
    { reviewLoop: 'auto', siblings, dispatches,
      announced: (each) => calls.announced.push(each), announcedDispatch: (each) => calls.announcedDispatch.push(each) });
  // The turn ends on its own review step: turnActions appends it after the actions it folded, so it is the last one.
  const transcript = owed([{ kind: 'reply', text: 'Dispatching now.' }, step], { review_evidence: payload });
  assert.match(transcript, /requested a reviewer for #40\./u);
  assert.doesNotMatch(transcript, /#77|#9/u, 'the turn it reads is the whole evidence: no sibling, and no payload step');
  assert.doesNotMatch(transcript, /ses_child/u, 'and no brief: the record names those for a supplied step alone');
  // The obligation it named is recorded all the same, because the same obligation can reach the next stop from a
  // `dispatch_owed` row of the log instead of from the turn, and that stop must not repeat this reminder.
  assert.deepEqual(calls, { announced: [step], announcedDispatch: [] });
  // The same turn without that step ends on the reply, which every settled turn normally does. The payload's step is
  // read, named, and recorded, with the siblings and briefs the record adds.
  calls.announced.length = 0;
  const supplied = owed([{ kind: 'reply', text: 'The reviewer is up next.' }], { review_evidence: payload });
  assert.match(supplied, /unfinished split review for #77\./u);
  assert.match(supplied, /told of #9 earlier/u);
  assert.match(supplied, /dispatched ses_child/u);
  assert.deepEqual(calls, { announced: [payload], announcedDispatch: [dispatches] });
  // A turn whose last action is no step and a payload with none leaves the check silent, as it did before.
  assert.equal(owed([{ kind: 'reply', text: 'Done.' }]), null);
  // An action that is no complete review step never passes as one, whichever side it comes from.
  for (const partial of [{ kind: 'dispatch', pr: 40 }, { kind: 'dispatch', pr: 0, head: 'a'.repeat(40) },
    { kind: 'received', pr: 40, head: 'a'.repeat(40) }, { kind: 'dispatch', pr: 40, head: 'short' }]) {
    assert.equal(owed([partial]), null, JSON.stringify(partial));
    assert.equal(owed(null, { review_evidence: partial }), null, JSON.stringify(partial));
  }
});

test('reviewLoopOwed: a reason only under "auto", with a transcript, and for a draft no review follows', () => {
  const draft = { kind: 'draft' };
  const review = { kind: 'review' };
  const owed = (actions, options = {}, input = {}) => reviewLoopOwed(input, actions, { reviewLoop: 'auto', human: 'Adrian', ...options });
  assert.ok(owed([draft]));
  assert.ok(owed([review, draft]));
  assert.ok(owed([draft, review, draft]), 'a draft counted after the review, such as a second new pull request');
  assert.equal(owed([draft, review]), null);
  assert.equal(owed([]), null);
  assert.equal(owed(null), null, 'no transcript');
  assert.equal(owed([draft], { reviewLoop: 'ask' }), null);
  assert.equal(owed([draft], { reviewLoop: undefined }), null);
  assert.ok(owed([draft], {}, { background_tasks: [{ id: 'b1', status: 'running' }] }), 'a running background task holds nothing');
  assert.match(reviewLoopOwed({}, [draft], { reviewLoop: 'auto' }), /when the Human asked the run to stop at the draft/u, 'the default name');
  const of = (kind, pr) => ({ kind, pr });
  assert.ok(owed([of('draft', 40), of('review', 41)]), 'a review of another pull request');
  assert.ok(owed([of('draft', 40), of('draft', 41), of('review', 41)]), 'a second draft reviewed, the first not');
  assert.equal(owed([of('draft', 40), of('review', null)]), null, 'a review of no known pull request may be of any');
  assert.equal(owed([of('draft', null), of('review', 41)]), null, 'a draft of no known pull request, and a review');
  assert.equal(owed([of('draft', 40), of('draft', 41), of('review', 41), of('review', 40)]), null);
  assert.equal(owed([of('draft', 40), of('merge', 40)]), null, 'a merged pull request owes no review');
  assert.equal(owed([of('draft', 40), of('merge', 0)]), null, 'a merge of the current branch may be of any');
  assert.ok(owed([of('draft', 40), of('merge', 41)]), 'a merge of another pull request');
  assert.ok(owed([of('merge', 40), of('draft', 40)]), 'a draft after the merge, such as a new pull request');
  assert.match(owed([of('draft', 40)]), /after it\. The draft owed a review: #40\. .* skill on it now/u, 'one draft');
  assert.match(owed([of('draft', 40), of('review', 40), of('draft', 41), of('draft', 41), of('draft', null)]),
    /The drafts owed a review: #41, a draft with no number shown\. .* skill on each now/u, 'each owed draft once, and one with no number');
  assert.match(owed([of('draft', null), of('draft', null)]), /The drafts owed a review: 2 drafts with no number shown\./u);
  assert.match(owed([draft]), /The draft owed a review: a draft with no number shown\./u, 'a draft action with no pr');
});
