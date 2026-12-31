// The draft half of the review-loop check on a host that reads no transcript (docs/hooks.md#review-loop-check): the
// Bash rule that sees a draft `gh pr create` records a `draft_opened` row in the dispatch log, a printed review result
// of that pull request records a `draft_settled` row, and the Stop hook reads the open row where no transcript is
// folded. The stall is reproduced through both real hooks on OpenCode and Codex payloads, which carry no transcript.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import * as owed from '../plugins/aidrian/lib/dispatch-owed.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { hookCall } from './hook-call.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts');
const STOP = path.join(PLUGIN, 'hook-stop.mjs');
const POST = path.join(PLUGIN, 'hook-bash-post.mjs');
const URL = 'https://github.com/acme/widgets/pull/12';
const QUIET = { status: 0, stdout: '', stderr: '' };
// A review result as `aidrian pr review` prints it (lib/review/run.mjs finish): its status, pull request and repository.
const printed = (pr, repo = 'acme/widgets') => JSON.stringify({ status: 'none_needed', pr, repo }, null, 2);

// A project checkout whose origin is acme/widgets, with its state folder and the dispatch log in it.
function project(t, { telemetry } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-draft-owed-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'widgets');
  const state = path.join(base, 'state');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, names: { human: 'Adrian', ai: 'HAL9K' },
    state: { dir: state }, session: { handoff: { mode: 'off' } }, ...(telemetry ? { telemetry } : {}) }));
  for (const args of [['init', '-q', '-b', 'main'], ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git']]) {
    // process-proof: the Stop hook matches a row's repository against the checkout's real origin, which git must hold.
    assert.equal(spawnSync('git', args, { cwd: dir }).status, 0, args.join(' '));
  }
  const log = path.join(state, 'dispatch-log.jsonl');
  const env = { OPENCODE: '1' };
  // An OpenCode shell call, as the bridge delivers it (test/fixtures/hosts/opencode/bash-post.json).
  const shell = (session, command, output, exitCode = 0) => hookCall(POST, { cwd: dir, env, input: JSON.stringify({
    hook_event_name: 'PostToolUse', opencode: { version: '2.4.0' }, session_id: session, cwd: dir, tool_name: 'shell',
    tool_input: { command }, tool_response: { output: { output, exitCode }, content: [], metadata: { status: 'completed' } },
    tool_use_id: 'call_1' }) });
  const draft = (session, output = `Creating draft pull request\n\n${URL}\n`) =>
    shell(session, 'gh pr create --draft --title t --body-file b.md', output);
  // A settled OpenCode stop: no transcript, the turn's last message only.
  const stop = (session) => hookCall(STOP, { cwd: dir, env, input: JSON.stringify({ hook_event_name: 'Stop',
    opencode: { version: '2.4.0' }, session_id: session, cwd: dir, stop_hook_active: false, last_assistant_message: 'Done.' }) });
  const read = (session, options = {}) => {
    const found = findProject(dir);
    return owed.draftObligation(found, loadConfig(found).config, session, options);
  };
  return { dir, log, shell, draft, stop, read };
}

test('a draft opened on a host with no transcript, and no review after it, is sent back once naming it', async (t) => {
  const p = project(t);
  await p.draft('ses_draft1');
  const first = await p.stop('ses_draft1');
  assert.equal(first.status, 2, 'the stall: a draft with no review after it, on a payload with no transcript');
  assert.match(first.stderr, /^This turn opened or updated a draft pull request and ran no review after it\./u);
  assert.match(first.stderr, /The draft owed a review: #12\./u);
  assert.deepEqual(await p.stop('ses_draft1'), QUIET, 'told once, through the continuation object');
  assert.deepEqual(await p.stop('ses_other'), QUIET, 'another session\'s row');
});

test('a review command of that pull request closes it, and an unrelated dispatch does not', async (t) => {
  const p = project(t);
  await p.draft('ses_reviewed');
  await p.shell('ses_reviewed', 'aidrian pr review 12', printed(12));
  assert.deepEqual(await p.stop('ses_reviewed'), QUIET, 'a review of #12 after the draft');

  await p.draft('ses_dispatched');
  appendFileSync(p.log, `${JSON.stringify({ event: 'dispatch', ts: new Date().toISOString(), session_id: 'ses_dispatched',
    main_thread: true, agent_type: 'general' })}\n`);
  assert.equal((await p.stop('ses_dispatched')).status, 2, 'a dispatch is no review of the draft');

  await p.draft('ses_elsewhere');
  await p.shell('ses_elsewhere', 'aidrian pr review 13', printed(13));
  assert.equal((await p.stop('ses_elsewhere')).status, 2, 'a review of another pull request');

  await p.shell('ses_before', 'aidrian pr review 12', printed(12));
  await p.draft('ses_before');
  assert.equal((await p.stop('ses_before')).status, 2, 'a review before the draft');
});

test('a printed review of the same number in another repository settles no draft here', async (t) => {
  const p = project(t);
  const owedHere = { obligation: { kind: 'draft', pr: 12, head: null }, unread: null };
  await p.draft('ses_repos');
  await p.shell('ses_repos', 'aidrian pr review 12 --repo acme/other', printed(12, 'acme/other'));
  assert.deepEqual(p.read('ses_repos'), owedHere, 'a review result of acme/other#12');
  await p.shell('ses_repos', 'aidrian pr review 12', JSON.stringify({ status: 'none_needed', pr: 12 }, null, 2));
  assert.deepEqual(p.read('ses_repos'), owedHere, 'a result that prints no repository settles nothing');
  await p.shell('ses_repos', 'aidrian pr review 12 --repo acme/widgets', printed(12));
  assert.deepEqual(p.read('ses_repos'), { obligation: null, unread: null }, 'a review of acme/widgets#12 settles it');
});

test('a shell call holding more than one draft create or printed review records nothing', async (t) => {
  const p = project(t);
  await p.shell('ses_compound', 'aidrian pr review 12 && gh pr create --draft --title t --body-file b.md',
    `${printed(12)}\n${URL}\n`);
  assert.equal(existsSync(p.log) && readFileSync(p.log, 'utf8').includes('ses_compound'), false, 'no row at all');
  await p.draft('ses_compound');
  await p.shell('ses_compound', 'aidrian pr review 12 && aidrian pr review 13', `${printed(12)}\n${printed(13)}`);
  assert.deepEqual(p.read('ses_compound'), { obligation: { kind: 'draft', pr: 12, head: null }, unread: null },
    'two printed reviews in one call settle nothing either');
});

test('a merge, and a review whose output went to a file, settle nothing, and a preview or help opens nothing', async (t) => {
  const p = project(t);
  const owed = { obligation: { kind: 'draft', pr: 12, head: null }, unread: null };
  await p.shell('ses_preview', 'gh pr create --draft --dry-run --title t --body-file b.md', `Would have created a pull request\n${URL}\n`);
  await p.shell('ses_preview', 'gh pr create --draft --help', `${URL}\n`);
  await p.shell('ses_preview', 'gh pr create --draft --web', 'Opening https://github.com/acme/widgets/compare/main...feat in your browser.\n');
  assert.equal(existsSync(p.log) && readFileSync(p.log, 'utf8').includes('ses_preview'), false,
    'a preview, help or browser handoff opens nothing');
  await p.draft('ses_merged');
  await p.shell('ses_merged', 'gh pr merge 12 --squash', '✓ Squashed and merged pull request acme/widgets#12\n');
  assert.deepEqual(p.read('ses_merged'), owed, 'a merge that succeeded settles nothing');
  await p.shell('ses_merged', 'aidrian pr review 12 > r.json', '');
  assert.deepEqual(p.read('ses_merged'), owed, 'a review whose output went to a file settles nothing');
});

test('drafts told of and then settled never use up the note: a ninth draft after eight is still sent back', async (t) => {
  const p = project(t);
  for (let pr = 1; pr <= 8; pr += 1) {
    await p.draft('ses_batch', `https://github.com/acme/widgets/pull/${pr}\n`);
    const told = await p.stop('ses_batch');
    assert.match(told.stderr, new RegExp(`The draft owed a review: #${pr}\\.`, 'u'));
    await p.shell('ses_batch', `aidrian pr review ${pr}`, printed(pr));
  }
  await p.draft('ses_batch', 'https://github.com/acme/widgets/pull/9\n');
  const ninth = await p.stop('ses_batch');
  assert.equal(ninth.status, 2, 'eight settled drafts leave the cap free for the ninth');
  assert.match(ninth.stderr, /The draft owed a review: #9\./u);
  assert.deepEqual(await p.stop('ses_batch'), QUIET, 'and the ninth is told once');
});

test('the reader says which read failed, distinctly from no draft owed, and fails open', async (t) => {
  const off = project(t, { telemetry: { enabled: false } });
  await off.draft('ses_off');
  assert.deepEqual(off.read('ses_off'), { obligation: null, unread: 'telemetry' });
  assert.deepEqual(await off.stop('ses_off'), QUIET, 'telemetry off');

  const p = project(t);
  assert.deepEqual(p.read('ses_none'), { obligation: null, unread: null }, 'no log: nothing owed and no failed read');
  await p.draft('ses_unread', 'Creating draft pull request\n');
  assert.deepEqual(p.read('ses_unread'), { obligation: null, unread: 'unnumbered' },
    'a draft create whose response links no pull request is a failed read, not "no draft owed"');
  assert.deepEqual(await p.stop('ses_unread'), QUIET);
  await p.shell('ses_unread', 'aidrian pr review 13', printed(13));
  assert.deepEqual(p.read('ses_unread'), { obligation: null, unread: 'unnumbered' },
    'a review of another pull request clears no opening whose number is unknown');

  await p.draft('ses_ok');
  assert.deepEqual(p.read('ses_ok'), { obligation: { kind: 'draft', pr: 12, head: null }, unread: null });
  assert.deepEqual(p.read('ses_ok', { now: Date.now() + owed.OWED_WINDOW_MS + 60_000 }), { obligation: null, unread: null }, 'a row past its day');
  assert.deepEqual(p.read('ses_ok', { tail: 10 }), { obligation: null, unread: 'unparsable' }, 'a row outside the bounded tail');
  assert.deepEqual(p.read('ses_ok', { repo: () => { throw new Error('boom'); } }), { obligation: null, unread: 'threw' });
  appendFileSync(p.log, 'not json\n');
  assert.deepEqual(p.read('ses_ok'), { obligation: null, unread: 'unparsable' });
  rmSync(p.log);
  mkdirSync(p.log);
  assert.deepEqual(p.read('ses_ok'), { obligation: null, unread: 'not-a-file' });
});

test('a subagent\'s draft names nothing at its root session\'s stop, and a create that failed records nothing', async (t) => {
  const p = project(t);
  await hookCall(POST, { cwd: p.dir, env: { OPENCODE: '1' }, input: JSON.stringify({ hook_event_name: 'PostToolUse',
    opencode: { version: '2.4.0' }, session_id: 'ses_root', agent_id: 'sub-1', cwd: p.dir, tool_name: 'shell',
    tool_input: { command: 'gh pr create --draft' }, tool_response: { output: { output: `${URL}\n`, exitCode: 0 },
      content: [], metadata: { status: 'completed' } } }) });
  assert.deepEqual(p.read('ses_root'), { obligation: null, unread: null });
  await p.shell('ses_failed', 'gh pr create --draft', 'pull request create failed\n', 1);
  assert.deepEqual(p.read('ses_failed'), { obligation: null, unread: null });
  assert.equal(readFileSync(p.log, 'utf8').includes('ses_failed'), false);
});

test('on Codex, whose output is one string with no exit code, a draft is sent back once and a printed review settles it', async (t) => {
  const p = project(t);
  const codex = { CLAUDECODE: '', OPENCODE: '' };
  const session = '01a1f000-0000-7000-8000-00000000c0de';
  // Codex's PostToolUse payload of a Bash call (test/fixtures/hosts/codex/bash-post.json): tool_response is the output.
  const shell = (command, output) => hookCall(POST, { cwd: p.dir, env: codex, input: JSON.stringify({ session_id: session,
    turn_id: 'turn-1', transcript_path: null, cwd: p.dir, hook_event_name: 'PostToolUse', model: 'gpt-5.5',
    permission_mode: 'default', tool_name: 'Bash', tool_input: { command }, tool_response: output, tool_use_id: 'call_shell' }) });
  const stop = () => hookCall(STOP, { cwd: p.dir, env: codex, input: JSON.stringify({ session_id: session, turn_id: 'turn-2',
    model: 'gpt-5.5', permission_mode: 'default', cwd: p.dir, hook_event_name: 'Stop', stop_hook_active: false,
    last_assistant_message: 'Done.' }) });
  await shell('gh pr create --draft --title t --body-file b.md', `Creating draft pull request\n\n${URL}\n`);
  assert.deepEqual(p.read(session), { obligation: { kind: 'draft', pr: 12, head: null }, unread: null });
  const first = await stop();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /The draft owed a review: #12\./u);
  assert.deepEqual(await stop(), QUIET, 'told once');
  await shell('aidrian pr review 12', printed(12));
  assert.deepEqual(p.read(session), { obligation: null, unread: null }, 'a printed review settles it');
});

test('on a host whose transcript the Stop hook folds, the Bash rule writes no draft row', async (t) => {
  const p = project(t);
  // Claude Code's PostToolUse payload of a Bash call (test/fixtures/hosts/claude-code/bash-post.json).
  await hookCall(POST, { cwd: p.dir, env: { CLAUDECODE: '1', OPENCODE: '' }, input: JSON.stringify({ session_id: 'claude-1',
    transcript_path: path.join(p.dir, 'none.jsonl'), cwd: p.dir, hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_input: { command: 'gh pr create --draft' }, tool_response: { stdout: `${URL}\n`, stderr: '', interrupted: false } }) });
  await p.draft('ses_opencode');
  const events = readFileSync(p.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(events.map(({ event, session_id: session }) => [event, session]), [['draft_opened', 'ses_opencode']]);
});
