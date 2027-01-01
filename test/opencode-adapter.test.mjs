// OpenCode's adapter (lib/hosts/opencode.mjs): the translation layer between the payload the aidrian bridge sends and the
// standard names the hook scripts read. The bridge itself is not here; test/adapters.test.mjs holds every host to the
// conformance suite, and test/host-detect.test.mjs to the registry's two passes.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createHash } from 'node:crypto';

import claudeCode from '../plugins/aidrian/lib/hosts/claude-code.mjs';
import { GUARD_CLAIM_VAR, GUARD_SETUP_VAR, hostGuardReceipt, INSTALL_BASE, MERGE_GUARD_SCRIPTS, noteGuardFiring } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { blockingChildren, dispatchRow, runningChildren, wakingChildren } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import codex from '../plugins/aidrian/lib/hosts/codex.mjs';
import { nestedProtected as anyHostNested, credentialStores, fileEditOf, fileReadOf, HOSTS, nestedGlobs, otherPlaceholders, packagePrograms, projectAgentFolders, promptReader, protectedFile, trustedTranscript as hostTrustedTranscript, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import opencode, { NO_SESSION, PROJECT_AGENT_FOLDER } from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { laterPlugins, sessionGuardsOption } from '../plugins/aidrian/lib/hosts/opencode-setup.mjs';
import { readings, unwrapped } from '../plugins/aidrian/lib/package-runner.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { machineSwitchWriteDenial } from '../plugins/aidrian/lib/config-guard.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { snapshotPath } from '../plugins/aidrian/lib/gate-snapshot.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { trackerOfTool } from '../plugins/aidrian/lib/tracker-guard.mjs';
import { markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';

import { hookCall } from './hook-call.mjs';

const MARK = { version: '2.4.0' };
const SHELL = { hook_event_name: 'PostToolUse', opencode: MARK, session_id: 'ses_a', cwd: '/x', tool_name: 'shell', tool_input: { command: 'gh pr view 3' }, tool_use_id: 'call_1' };
const PATCH = '*** Begin Patch\n*** Add File: docs/new.md\n+one\n*** Update File: a.md\n*** Move to: b.md\n+two\n*** Delete File: c.md\n*** End Patch\n';

test('OpenCode is registered last, with the bridge delivery', () => {
  assert.equal(HOSTS.at(-1), opencode);
  assert.deepEqual([opencode.id, opencode.name, opencode.ai, opencode.delivery, opencode.modelsKey], ['opencode', 'OpenCode', 'OpenCode', 'bridge', 'opencode']);
  assert.deepEqual(opencode.modelChoices, { model: null, effort: null });
  assert.deepEqual(opencode.modelPrices.models, []);
  assert.deepEqual(opencode.modelPrices.rows.map((row) => row.match), ['openai/gpt-5.5', 'openai/gpt-6.3-astra']);
  assert.deepEqual(opencode.identityVars, ['OPENCODE_SESSION_ID']);
  assert.deepEqual(opencode.detectVars, ['OPENCODE', 'OPENCODE_SESSION_ID']);
  // The folder a project's own OpenCode roles live in, which `aidrian agents sync --opencode` generates into and the
  // lint and the review check read: the one constant, declared here.
  assert.deepEqual(opencode.projectFolders, { agents: '.opencode/agents' });
  assert.equal(opencode.projectFolders.agents, PROJECT_AGENT_FOLDER);
  assert.deepEqual(projectAgentFolders().filter(({ host }) => host === opencode.id), [{ host: 'opencode', folder: PROJECT_AGENT_FOLDER, models: opencode.modelChoices }]);
  // Claude Code names its models, so a definition in its folder is held to them; OpenCode takes free text.
  assert.deepEqual(projectAgentFolders().map(({ folder, models }) => [folder, Array.isArray(models.model)]), [['.claude/agents', true], ['.opencode/agents', false]]);
  assert.deepEqual(opencode.mainCheckoutPaths, { folders: [], settings: [] });
});

test('the payload mark is an object under the top-level key opencode, and nothing else', () => {
  for (const input of [{ opencode: {} }, { opencode: MARK }, SHELL]) assert.equal(opencode.payloadMark(input), true, JSON.stringify(input));
  const unmarked = [undefined, null, {}, { opencode: null }, { opencode: [] }, { opencode: '2.4.0' }, { opencode: 1 }, { opencode: true }, { tool_input: { opencode: {} } }, { ...SHELL, opencode: undefined }];
  for (const input of unmarked) assert.equal(opencode.payloadMark(input), false, JSON.stringify(input));
});

test('its environment rule needs both of its variables, and a marked payload is OpenCode\'s alone', () => {
  assert.equal(opencode.detect({ env: { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_a' }, input: {} }), true);
  for (const env of [{ OPENCODE: '1' }, { OPENCODE_SESSION_ID: 'ses_a' }, { OPENCODE: '0', OPENCODE_SESSION_ID: 'ses_a' }, { OPENCODE: '1', OPENCODE_SESSION_ID: '' }]) {
    assert.equal(opencode.detect({ env, input: {} }), false, JSON.stringify(env));
  }
  assert.equal(opencode.detect({ env: {}, input: { opencode: {} } }), true);
  assert.equal(opencode.detect({ env: { CLAUDECODE: '1', CODEX_THREAD_ID: 't' }, input: {} }), false, 'it names no other host\'s variable');
  for (const input of [{ hook_event_name: 'PreToolUse', tool_name: 'Bash' }, { hook_event_name: 'PostToolUse', tool_name: 'shell' }]) {
    assert.equal(opencode.detect({ env: { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_a' }, input }), false, `an unmarked hook payload: ${input.hook_event_name}`);
  }
});

test('the session comes from OPENCODE_SESSION_ID, and nothing else of a session is told', () => {
  assert.equal(opencode.sessionId({ OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_df7be4557ffeQDs22tHr3NYxUx' }), 'ses_df7be4557ffeQDs22tHr3NYxUx');
  assert.equal(opencode.sessionId({ OPENCODE: '1' }), null);
  for (const read of [opencode.agentName, opencode.effort, opencode.runEnv]) assert.equal(read({ OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_a' }), null);
});

test('a marked shell call reads as the standard Bash, and its file tools as Edit and Write, each with its own name kept', () => {
  assert.deepEqual(opencode.hookInput(SHELL), { ...SHELL, tool_name: 'Bash', raw_tool_name: 'shell' });
  assert.deepEqual(UNKNOWN_HOST.hookInput(SHELL), { ...SHELL, tool_name: 'Bash', raw_tool_name: 'shell' }, 'a payload no host claims is read the same way');
  for (const [tool, standard] of [['edit', 'Edit'], ['write', 'Write'], ['patch', 'Edit'], ['read', 'Read']]) {
    assert.deepEqual(opencode.hookInput({ ...SHELL, tool_name: tool }), { ...SHELL, tool_name: standard, raw_tool_name: tool }, tool);
  }
  for (const tool of ['linear_save_issue', 'mcp__linear__save_issue']) {
    const call = { ...SHELL, tool_name: tool };
    assert.equal(opencode.hookInput(call), call, `${tool} with no info is not mapped`);
  }
});

test('a shell call without the mark keeps its name on every host and on none', () => {
  const { opencode: _mark, ...unmarked } = SHELL;
  for (const host of [...HOSTS, UNKNOWN_HOST]) assert.deepEqual(host.hookInput(unmarked), unmarked, host.id);
  assert.deepEqual(opencode.hookInput({}), {});
});

test('its tool names: the shell tool and the file tools as OpenCode sends them, and every other name as it is', () => {
  assert.deepEqual(['Bash', 'Edit', 'Write', 'NotebookEdit', 'mcp__linear__save_issue'].map(opencode.rawToolName), ['shell', 'edit', 'write', 'NotebookEdit', 'mcp__linear__save_issue']);
  assert.deepEqual(['Bash', 'Edit', 'AskUserQuestion', 'EnterWorktree'].map(opencode.nativeToolName), ['shell', 'edit', 'question', 'EnterWorktree']);
  assert.equal(opencode.toolName('mcp__linear__save_issue'), 'mcp__linear__save_issue');
  assert.equal(opencode.serverSpelling('linear-server'), 'linear-server');
  assert.equal(opencode.serverSpelling('my linear.app'), 'my_linear_app', 'as its registry names a server`s namespace');
  assert.deepEqual(opencode.agentAliases('aidrian-explorer'), ['explorer']);
  assert.equal(opencode.pluginAgentPrefix, 'aidrian-');
});

test('a shell call\'s output is the text under output.output, completed or backgrounded, and nothing else', () => {
  const completed = { output: { output: 'https://github.com/acme/widgets/pull/12\n', exitCode: 0 }, content: [], metadata: { status: 'completed' } };
  assert.deepEqual(opencode.shellOutput(completed), { output: 'https://github.com/acme/widgets/pull/12\n', interrupted: false });
  const backgrounded = { output: { output: 'started in the background\n' }, metadata: { status: 'running' } };
  assert.deepEqual(opencode.shellOutput(backgrounded), { output: 'started in the background\n', interrupted: false });
  for (const response of [null, undefined, 'text', 7, [], {}, { output: 'text' }, { output: null }, { output: { output: 7 } }, { stdout: 'text' }]) {
    assert.deepEqual(opencode.shellOutput(response), { output: null, interrupted: false }, JSON.stringify(response));
  }
  assert.deepEqual(UNKNOWN_HOST.shellOutput(completed), { output: 'https://github.com/acme/widgets/pull/12\n', interrupted: false }, 'a host no adapter claims reads it too');
});

test('a tool response is read as the shared shapes', () => {
  assert.deepEqual(opencode.toolResponse({ url: 'x' }), [{ url: 'x' }]);
  assert.deepEqual(opencode.toolResponse({ content: [{ type: 'text', text: '{"url":"y"}' }] }), [{ content: [{ type: 'text', text: '{"url":"y"}' }] }, { url: 'y' }]);
  assert.deepEqual(opencode.toolResponse('not json'), []);
});

// The input fields come from the tool schemas embedded in the installed OpenCode 2.4.0 binary, read as text (edit: path,
// oldString, newString, replaceAll; write: path, content; patch: patchText), not from a recorded live payload.
test('its file tools say the shape of each edit, as the schemas in the 2.4.0 binary name their fields, not yet a live payload', () => {
  assert.deepEqual(opencode.fileEditTools, ['edit', 'write', 'patch']);
  assert.deepEqual(opencode.fileEdit('write', { path: 'a.md', content: 'x' }), { shape: 'write', file: 'a.md', content: 'x', targets: ['a.md'] });
  assert.deepEqual(opencode.fileEdit('edit', { path: 'a.md', oldString: 'y', newString: 'x', replaceAll: true }), {
    shape: 'edit', file: 'a.md', edits: [{ old_string: 'y', new_string: 'x', replace_all: true }], newText: 'x', replaceAll: true, targets: ['a.md'],
  });
  assert.equal(opencode.fileEdit('edit', { path: 'a.md', oldString: 'y', newString: 'x', replaceAll: 'yes' }).replaceAll, false, 'only true replaces all');
  assert.deepEqual(opencode.fileEdit('patch', { patchText: PATCH }), {
    shape: 'patch',
    text: PATCH,
    files: [{ kind: 'add', file: 'docs/new.md', added: ['one'] }, { kind: 'update', file: 'b.md', added: ['two'] }],
    operations: [
      { kind: 'add', file: 'docs/new.md', move: null, text: '*** Add File: docs/new.md\n+one\n' },
      { kind: 'update', file: 'a.md', move: 'b.md', text: '*** Update File: a.md\n*** Move to: b.md\n+two\n' },
      { kind: 'delete', file: 'c.md', move: null, text: '*** Delete File: c.md\n\n' },
    ],
    targets: ['docs/new.md', 'a.md', 'b.md', 'c.md'],
  });
  assert.deepEqual(opencode.fileEdit('patch', {}), { shape: 'patch', text: '', files: [], operations: [], targets: [] });
});

test('a patch header with a blank after it is one operation, and a move that names no path keeps its file and lines', () => {
  const blank = '*** Begin Patch\n*** Update File: a.json \n*** Move to: b.json\n+x\n*** End Patch\n';
  assert.deepEqual(opencode.fileEdit('patch', { patchText: blank }).operations, [{ kind: 'update', file: 'a.json', move: 'b.json', text: '*** Update File: a.json\n*** Move to: b.json\n+x\n\n' }]);
  const nowhere = '*** Begin Patch\n*** Update File: a.json\n*** Move to:  \n+x\n*** End Patch\n';
  assert.deepEqual(opencode.fileEdit('patch', { patchText: nowhere }).files, [{ kind: 'update', file: 'a.json', added: ['x'] }]);
});

test('the registry finds its file edits by its tool names', () => {
  assert.deepEqual(fileEditOf({ tool_name: 'patch', tool_input: { patchText: PATCH } }).targets, ['docs/new.md', 'a.md', 'b.md', 'c.md']);
  assert.equal(fileEditOf({ tool_name: 'write', tool_input: { path: 'a.md', content: 'x' } }).file, 'a.md');
});

test('its capabilities: no transcripts, the compact and background handoff routes, a push it cannot judge, and optional tracker checks and no merge guarantee', () => {
  const { capabilities } = opencode;
  assert.equal(capabilities.transcripts, false);
  const handoff = capabilities.handoffContinue;
  assert.deepEqual(handoff.routes, ['compact', 'background'], 'no clear route: it needs a person to type the clear command');
  assert.deepEqual(Object.keys(handoff.steps).sort(), ['background', 'compact']);
  for (const member of ['compact', 'startBackground', 'startFolder', 'stopBackground', 'sessionEnded', 'attachLine', 'attachCommand', 'stopLine', 'findLine']) {
    assert.equal(typeof handoff[member], 'function', member);
  }
  // Nothing here ends a session from inside it, picks a model for the start, or keeps a clear armed.
  for (const member of ['replaceTerminal', 'startChoice', 'readAsked', 'keepsArmed', 'hookHostPid']) assert.equal(handoff[member], undefined, member);
  assert.equal(handoff.attachCommand({ id: 'ses_abc123' }), 'opencode --session ses_abc123');
  assert.deepEqual(capabilities.pushPermission(), { answer: 'unknown' });
  assert.equal(capabilities.trackerGuard.verified, 'none');
  assert.equal(capabilities.mergeGuard, false);
  assert.match(capabilities.trackerGuard.evidence, /checking tracker writes requires sessionGuards: true and successful guard setup/u);
  assert.deepEqual(capabilities.trackerGuard.unguardedRoutes, [{ name: 'any MCP tool without active session guards', reason: 'the sessionGuards plugin option defaults to false' }]);
});

// The compact route's act, with `run` standing in for the service module's command line: what it says about a request
// that may have reached the service, and that only a compaction under the requested message id is the one asked for.
test('compact says sent when the request may have reached the service, and takes only the compaction it asked for', () => {
  const { compact } = opencode.capabilities.handoffContinue;
  const sha256 = 'a'.repeat(64);
  const asked = [];
  const grants = [];
  const answering = (reply, extra = {}) => (command, args, options) => {
    asked.push(JSON.parse(args.at(-1)));
    grants.push({ args, grant: options.env?.AIDRIAN_WRITE_GRANT });
    return { status: 0, stdout: reply === undefined ? '' : `${JSON.stringify(typeof reply === 'function' ? reply(asked.at(-1)) : reply)}\n`, stderr: '', ...extra };
  };
  const authorized = [];
  const authorize = (message) => {
    authorized.push(message);
    return { token: 'f'.repeat(64), folder: '/grants' };
  };
  const call = (run) => compact({ session: 'ses_gate1', sha256, env: {}, run, authorize });
  // The control: the compaction under the requested id, of this session, is taken.
  const taken = call(answering((request) => ({ ok: true, id: request.message, session: request.session })));
  assert.deepEqual(taken, { ok: true, id: asked.at(-1).message });
  // The gate authorized that message id, and its token went to the child in the environment, never as an argument.
  assert.deepEqual(authorized, [asked.at(-1).message]);
  assert.equal(grants.at(-1).grant, 'f'.repeat(64));
  assert.ok(!grants.at(-1).args.some((arg) => arg.includes('f'.repeat(64))));
  // A child the timeout killed printed nothing: it may have sent the request.
  const timedOut = { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  assert.deepEqual(call(answering(undefined, timedOut)), { ok: false, reason: 'no-answer', sent: true });
  // A failure after the request went out stays one that may have landed; one before it stays one that did not.
  assert.deepEqual(call(answering({ ok: false, reason: 'malformed', sent: true })), { ok: false, reason: 'malformed', sent: true });
  assert.deepEqual(call(answering({ ok: false, reason: 'unreachable', sent: true })), { ok: false, reason: 'unreachable', sent: true });
  assert.deepEqual(call(answering({ ok: false, reason: 'absent', sent: false })), { ok: false, reason: 'absent', sent: false });
  // An answer that omits `sent` cannot show the request stayed here.
  assert.deepEqual(call(answering({ ok: false, reason: 'refused' })), { ok: false, reason: 'refused', sent: true });
  // A compaction under another id, or of another session, is not the one asked for, and it may still have been queued.
  assert.deepEqual(call(answering({ ok: true, id: 'msg_other', session: 'ses_gate1' })), { ok: false, reason: 'malformed', sent: true });
  assert.deepEqual(call(answering((request) => ({ ok: true, id: request.message, session: 'ses_other' }))), { ok: false, reason: 'malformed', sent: true });
  // A request this file refuses never left it.
  const before = asked.length;
  assert.deepEqual(compact({ session: 'not-a-session', sha256, env: {}, run: answering(undefined), authorize }), { ok: false, reason: 'invalid', sent: false });
  assert.equal(asked.length, before);
  // A call no gate authorized runs nothing: with no authorize, or one that issued no grant.
  for (const unauthorized of [() => 'f'.repeat(64), () => ({ token: 'f'.repeat(64) }), undefined, () => null]) {
    assert.deepEqual(compact({ session: 'ses_gate1', sha256, env: {}, run: answering(undefined), authorize: unauthorized }), { ok: false, reason: 'ungranted', sent: false });
  }
  assert.equal(asked.length, before);
});

// The transcript fields this adapter declares none of, as its decision record names them. `capabilities.transcripts`
// above stays false whatever the adapter declares beside it, and the guide's citation of that boolean follows the
// boolean (test/opencode-capability-guide.test.mjs), so declaring `humanPrompt` and `ownTranscript` would turn the Stop
// hook's transcript-dependent checks on here with no case failing anywhere. The absence is the decision, so the absence
// is what is held, and the message below gives the reasoning rather than a refusal: the next session to consider
// declaring one will have found this host's own session export, and the answer to that is why each field stays off.
const TRANSCRIPT_ADR = 'docs/adr/0002-declare-no-transcript-fields-on-opencode.md';
const TRANSCRIPT_FIELDS = ['ownTranscript', 'humanPrompt', 'entryTime', 'trustedTranscript'];
const DECLARING_THEM = `${TRANSCRIPT_ADR} decided that this adapter declares none of these, and that the absence is the `
  + 'settled state rather than a gap waiting on work. Each field is about a transcript the host itself keeps: '
  + '`ownTranscript` vouches for a path the payload carried, which this bridge never carries, and for a location the '
  + 'session cannot write, which no file the plugin derives is, the more so with `state.dir` able to put that folder '
  + 'inside the repository; `trustedTranscript` finds such a path from the command`s own environment; `entryTime` is '
  + 'read only through the reader the first pair opens; and `humanPrompt` would answer over stored rows where a '
  + 'dispatched prompt is a `user` entry like a typed one, which marks an agent-dispatched session attended. A command '
  + 'that prints a session as JSON supplies neither a host-kept path nor that separator, so it reopens nothing: the '
  + 'record`s Consequences name the two things that do, and only together. Read it before declaring any of these.';

// The record's Decision section, over text in either line ending: a checkout with git's conversion on holds
// `## Decision\r\n`, and a heading matched with the carriage return still attached finds no section, which would read
// here as a record that no longer names the fields - a failure about the checkout, not about the decision.
const decisionSection = (text) => text.replace(/\r\n?/gu, '\n').split(/^## /mu).find((section) => section.startsWith('Decision\n'));

test('it declares none of the transcript fields its decision record names, so the Stop hook`s transcript checks stay off', () => {
  // The names come from the record, not from a reader of it, and from the adapter that declares all four, so a renamed
  // field fails here instead of leaving an absence pinned under a name nothing would declare again.
  const record = readFileSync(path.join(import.meta.dirname, '..', TRANSCRIPT_ADR), 'utf8');
  const decision = decisionSection(record);
  assert.ok(decision, `${TRANSCRIPT_ADR} has no Decision section, so these field names rest on nothing`);
  assert.equal(decisionSection(record.replace(/\r?\n/gu, '\r\n')), decision, 'the same section in a CRLF checkout');
  assert.deepEqual(TRANSCRIPT_FIELDS.filter((name) => !decision.includes(`\`${name}\``)), [],
    `the Decision section of ${TRANSCRIPT_ADR} no longer names every field held absent below`);
  assert.deepEqual(TRANSCRIPT_FIELDS.filter((name) => typeof claudeCode[name] !== 'function'), [],
    'Claude Code declares all four, so a name missing there is a rename, and the absence below would hold nothing');

  assert.deepEqual(TRANSCRIPT_FIELDS.filter((name) => Object.hasOwn(opencode, name)), [], DECLARING_THEM);
  assert.equal(opencode.transcriptFolders, undefined, `${TRANSCRIPT_ADR}: and it names no folder in transcriptFolders`);
  // The two readers the fields are for, each answering as the record says it does, so the pin holds the consequence and
  // not only the shape: a payload transcript reader, and the path a Stop hook would trust.
  assert.equal(promptReader(opencode, '/transcripts/ses_a.jsonl', 'ses_a'), null, 'no prompt reader for this host');
  assert.equal(hostTrustedTranscript(opencode, { session: 'ses_a', cwd: '/x', env: {}, home: '/home' }), null);
});

// The claim a setup of this installed copy publishes: both merge-guard scripts, digested as they are on disk.
const claimFor = () => JSON.stringify({ host: '2.6.6', scripts: Object.fromEntries(MERGE_GUARD_SCRIPTS
  .map((name) => [name, createHash('sha256').update(readFileSync(path.join(INSTALL_BASE, 'scripts', name))).digest('hex')])) });

// `mergeGuardReceipt` is the weaker claim this host can make where `mergeGuard` cannot be declared at all: not that
// delivery is unconditional, which is what the fifteen readers of `mergeGuard` take it to mean, but that a guard of the
// setup now running judged a call of this session lately. Nothing reads it yet.
test('its guard receipt declaration answers one of the five states, never throws, and leaves mergeGuard false', () => {
  const { capabilities } = opencode;
  assert.equal(capabilities.mergeGuard, false, 'the stronger claim stays undeclared: a receipt is no unconditional delivery');
  assert.equal(capabilities.mergeGuardReceipt, true);
  const states = ['live', 'stale', 'foreign', 'absent', 'unreadable'];
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-receipt-capability-')));
  try {
    const env = { XDG_STATE_HOME: path.join(root, 'state'), [GUARD_SETUP_VAR]: 'd'.repeat(32) };
    const stateOf = (ask) => hostGuardReceipt(opencode, ask).state;
    assert.equal(stateOf({ env, session: 'ses_root' }), 'absent', 'no judged call, no receipt');
    assert.ok(noteGuardFiring('ses_root', { env: { ...env, [GUARD_CLAIM_VAR]: claimFor() } }));
    assert.equal(stateOf({ env, session: 'ses_root' }), 'live');
    assert.equal(stateOf({ env: { ...env, [GUARD_SETUP_VAR]: 'e'.repeat(32) }, session: 'ses_root' }), 'foreign',
      'a record of a setup that is gone is not read as this one`s');
    // The hosts whose guards are unconditional declare no receipt, so the wrapper reads none for them, whatever is on
    // disk: `mergeGuard` is their claim, and this one never stands in for it.
    for (const host of [claudeCode, codex, UNKNOWN_HOST, {}, null]) {
      assert.notEqual(host?.capabilities?.mergeGuardReceipt, true, host?.id ?? 'no host');
      assert.equal(hostGuardReceipt(host, { env, session: 'ses_root' }).state, 'absent', host?.id ?? 'no host');
    }
    // It is asked in a merge path, so every shape it can be handed answers a state and none throws.
    for (const ask of [{}, { env, session: null }, { env: null, session: 'ses_root' }, { session: 'ses_root' }, undefined]) {
      assert.ok(states.includes(hostGuardReceipt(opencode, ask).state), JSON.stringify(ask ?? null));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only completed shell results with text and a numeric exit status supply check evidence', () => {
  const result = { output: { output: '', exitCode: 0 }, metadata: { status: 'completed' } };
  assert.deepEqual(opencode.shellRun(result), { output: '', finished: true, exitZero: true, exitNonzero: false });
  for (const response of [null, {}, { output: result.output }, { ...result, metadata: { status: 'running' } },
    ...[{}, { output: 1, exitCode: 0 }, ...[null, -1, 0.1, '0', undefined].map(exitCode => ({ output: '', exitCode }))]
      .map(output => ({ ...result, output }))]) {
    assert.equal(opencode.shellRun(response).finished, false);
  }
});

test('it declares no instructions, GitHub tools, or opaque shell', () => {
  for (const field of ['instructionFiles', 'githubTools', 'opaqueShellTools']) assert.equal(opencode[field], undefined, field);
});

// The command lexer's tokens of a command line's arguments; `null` stands for a word built at run time.
const tokens = (...words) => words.map((word) => (word === null ? { text: '$X', dynamic: true } : { text: word, dynamic: false }));
const { starts } = opencode.sessionStart;

test('its host files: the folder and both config files at the root, and the same at any depth of a clone', () => {
  assert.deepEqual(opencode.protectedPaths, ['.opencode', 'opencode.json', 'opencode.jsonc', '.agents']);
  assert.deepEqual(opencode.nestedGlobs, ['**/.opencode', '**/.opencode/**', '**/opencode.json', '**/opencode.jsonc', '**/.agents', '**/.agents/**']);
  assert.deepEqual(nestedGlobs(), opencode.nestedGlobs, 'the union: Claude Code keeps its own globs where they are');
  for (const each of ['pkg/.opencode/plugins/x.js', 'pkg/.OPENCODE/x', 'pkg/opencode.json', 'a/b/opencode.jsonc', 'pkg/.opencode', '.opencode', 'a//OpenCode.JSON',
    'pkg/.agents/skills/x/SKILL.md', 'pkg/.agents/skills/x/run.sh', 'pkg/.AGENTS/x', 'pkg/.agents', '.agents']) {
    assert.equal(opencode.nestedProtected(each.split('/')), true, each);
    assert.equal(anyHostNested(each.split('/')), true, each);
  }
  for (const each of ['pkg/opencode.md', 'pkg/src/opencode.json.ts', 'my-opencode.json', 'pkg/opencode/plugins/x.js', 'src/app.js', '',
    'pkg/agents/x.md', 'pkg/my.agents/x', 'pkg/agents.txt']) {
    assert.equal(opencode.nestedProtected(each.split('/')), false, each);
  }
});

test('its session start: only the info flags and the words and subcommands whose help says they start none are not starts', () => {
  assert.deepEqual(opencode.sessionStart.programs, ['opencode']);
  for (const args of [[], [null], ['run', 'x'], ['serve'], ['mini'], ['acp'], ['api', 'GET', '/x'], ['./src'], ['frobnicate'], ['--standalone'], ['--log-level', 'debug', 'models'],
    ['mcp'], ['session'], ['service'], ['service', 'start'], ['service', 'restart'], ['mcp', 'frob'], ['mcp', null], ['debug', 'nope'], ['auth', 'list'], ['pair']]) {
    assert.equal(starts(tokens(...args)), true, args.join(' '));
  }
  // A command that takes --server talks to the background service, which OpenCode discovers or starts: a start.
  for (const args of [['models'], ['stats'], ['reload'], ['debug', 'agents'], ['debug', 'config'], ['debug', 'heap-dump'], ['mcp', 'list'], ['mcp', 'auth'], ['mcp', 'logout'],
    ['plugin', 'list'], ['plugin', 'check'], ['plugin', 'update'], ['session', 'list'], ['session', 'delete'], ['session', 'export'], ['session', 'import'],
    ['machine', 'list'], ['machine', 'add'], ['machine', 'remove'], ['upgrade'], ['update'], ['uninstall']]) {
    assert.equal(starts(tokens(...args)), true, args.join(' '));
  }
  for (const flag of ['-h', '--help', '-v', '--version', '--completions']) assert.equal(starts(tokens(flag)), false, flag);
  assert.deepEqual(NO_SESSION.map((entry) => entry.join(' ')), ['debug paths', 'mcp add', 'plugin add', 'plugin remove', 'service status', 'service stop', 'service get', 'service set', 'service unset']);
  for (const entry of NO_SESSION) assert.equal(starts(tokens(...entry, 'x')), false, entry.join(' '));
});

test('its packages run as its program, Claude Code\'s too, and a package runner of one is read as that program', () => {
  assert.deepEqual(opencode.packages, { '@opencode/cli': 'opencode', 'opencode-ai': 'opencode' });
  assert.deepEqual(packagePrograms(), { '@anthropic-ai/claude-code': 'claude', '@opencode/cli': 'opencode', 'opencode-ai': 'opencode' });
  for (const [program, words, expected] of [
    ['npx', ['@opencode/cli', 'run', 'x'], ['opencode', ['run', 'x']]], ['npx', ['-y', '@opencode/cli@2.4.0', 'auth', 'login'], ['opencode', ['auth', 'login']]],
    ['pnpm', ['dlx', 'opencode-ai', 'plugin', 'add', 'x'], ['opencode', ['plugin', 'add', 'x']]], ['bunx', ['@anthropic-ai/claude-code', '-p', 'x'], ['claude', ['-p', 'x']]],
    ['npx', ['@changesets/cli', 'publish'], ['changeset', ['publish']]], ['npx', ['prettier', '.'], ['prettier', ['.']]], ['opencode', ['run'], ['opencode', ['run']]],
    // A package of a program no host owns, given as an option's value, is not the program.
    ['npx', ['--package', '@changesets/cli', 'npm', 'publish'], ['npm', ['publish']]],
    ['npm', ['exec', '--package', '@changesets/cli', '--', 'npm', 'publish'], ['npm', ['publish']]],
  ]) {
    const read = unwrapped(program, words);
    assert.deepEqual([read.program, read.args], expected, `${program} ${words.join(' ')}`);
  }
  assert.deepEqual(unwrapped('npx', [null, 'run'], (each) => each), { program: 'npx', args: [null, 'run'] }, 'a package built at run time stays the runner');
  // A host's program a later word or an option's value names is one reading; the program the runner plainly runs is
  // the other, so neither guard loses the real program's checks to a host's name.
  for (const [program, words, expected] of [
    ['npx', ['npm', 'publish', 'opencode'], [['npm', ['publish', 'opencode']], ['opencode', []]]],
    ['npx', ['--package', 'opencode-ai', 'npm', 'publish'], [['npm', ['publish']], ['opencode', ['npm', 'publish']]]],
    ['npm', ['exec', '--', 'gh', 'auth', 'login', 'claude'], [['gh', ['auth', 'login', 'claude']], ['claude', []]]],
    ['npx', ['@opencode/cli', 'run'], [['opencode', ['run']]]], ['npx', ['prettier', '.'], [['prettier', ['.']]]],
  ]) {
    assert.deepEqual(readings(program, words).map((each) => [each.program, each.args]), expected, `${program} ${words.join(' ')}`);
  }
  // A word that names a property every object has is no runner, no package of another name, and no mapped tool.
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.deepEqual(unwrapped(name, ['x']), { program: name, args: ['x'] }, `the program ${name}`);
    assert.deepEqual(unwrapped('npx', [name, 'x']), { program: name, args: ['x'] }, `the package ${name}`);
    assert.equal(opencode.nativeToolName(name), name, `the tool ${name}`);
    assert.equal(opencode.rawToolName(name), name, `the raw tool ${name}`);
    assert.equal(codex.rawToolName(name), name, `Codex's raw tool ${name}`);
  }
});

test('its logins and service state: OpenCode\'s data, state, and config folders, and Codex\'s auth.json, under the XDG folders and their defaults', () => {
  const home = '/home/u';
  const under = (...parts) => path.join(home, ...parts);
  assert.deepEqual(opencode.credentialStores({ env: {}, home }), [under('.local/share/opencode'), under('.local/state/opencode'), under('.config/opencode')]);
  const env = { XDG_DATA_HOME: '/x/data', XDG_STATE_HOME: '/x/state', XDG_CONFIG_HOME: '/x/config', OPENCODE_CONFIG_DIR: '/x/oc', CODEX_HOME: '/x/codex' };
  assert.deepEqual(opencode.credentialStores({ env, home }), [
    '/x/data/opencode', under('.local/share/opencode'), '/x/state/opencode', under('.local/state/opencode'), '/x/config/opencode', under('.config/opencode'), '/x/oc',
  ]);
  assert.deepEqual(opencode.credentialStores({ env: { XDG_DATA_HOME: 'relative' }, home })[0], under('.local/share/opencode'), 'a relative XDG folder is not read');
  assert.deepEqual(codex.credentialStores({ env, home }), ['/x/codex/auth.json', under('.codex/auth.json')]);
  assert.deepEqual(credentialStores({ env, home }), [...codex.credentialStores({ env, home }), ...opencode.credentialStores({ env, home })], 'the union, Claude Code declaring none of its own here');
});

test('its lists hold their shape: no entry of more than two words, and no lone word that is also a config command', () => {
  const config = opencode.configCommands;
  assert.deepEqual(config.programs, ['opencode']);
  for (const entry of NO_SESSION) {
    assert.ok(entry.length >= 1 && entry.length <= 2, entry.join(' '));
    if (entry.length === 1) assert.ok(!config.subcommands.some((each) => each[0] === entry[0]), `${entry[0]} alone is also a config command`);
  }
  const first = [['mcp', 'add'], ['mcp', 'auth'], ['mcp', 'logout'], ['auth', 'login'], ['auth', 'logout'], ['auth', 'import'], ['auth', 'switch'], ['plugin', 'add'], ['plugin', 'remove'], ['plugin', 'update'], ['service', 'set'], ['service', 'unset']];
  assert.deepEqual(config.subcommands.slice(0, first.length), first, 'the first draft\'s twelve, whatever the reading showed');
  assert.deepEqual(config.subcommands.slice(first.length), [['machine', 'add'], ['machine', 'remove'], ['pair'], ['auth'], ['session', 'import'], ['session', 'delete'], ['uninstall'], ['upgrade'], ['update'], ['service', 'stop']],
    'pairings, auth whole as auth export\'s help was not read, the session store, the program itself, and the shared service');
  assert.deepEqual(config.valueOptions, ['--server', '--log-level', '--completions', '--session', '-s', '--prompt']);
  assert.ok(!NO_SESSION.some((entry) => entry[0] === 'auth'), 'a word not read in full has no entry');
});

test('the other hosts\' placeholders: a folder, or a file holding {}, for each root host file the starting host does not protect', () => {
  assert.deepEqual(otherPlaceholders(claudeCode), [{ path: '.opencode', folder: true }, { path: 'opencode.json', text: '{}\n' }, { path: 'opencode.jsonc', text: '{}\n' }, { path: '.agents', folder: true }]);
  const one = { protectedPaths: ['x/skills', 'x.json'] };
  const own = { protectedPaths: ['x.json'] };
  assert.deepEqual(otherPlaceholders(own, [one, own]), [{ path: 'x/skills', folder: true }]);
  const forOpenCode = otherPlaceholders(opencode);
  for (const each of opencode.protectedPaths) assert.ok(!forOpenCode.some((placeholder) => placeholder.path === each), each);
  assert.ok(forOpenCode.some((each) => each.path === '.claude/scheduled_tasks.json'), 'the residual the plan names for a second confined host');
  assert.deepEqual(['.mcp.json', 'opencode.jsonc', 'x.JSON', '.opencode', '.claude/skills'].map(protectedFile), [true, true, false, false, false]);
  // Shared code names no OpenCode file: the placeholders and the write guard read them from the adapters.
  for (const file of ['project-run-gate.mjs', 'project-start.mjs', 'unattended-write.mjs', 'unattended-shell.mjs', 'package-runner.mjs', 'handoff-guard.mjs']) {
    assert.doesNotMatch(readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/lib', file), 'utf8'), /opencode/iu, file);
  }
  const guard = readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/lib/unattended-write.mjs'), 'utf8');
  assert.match(guard, /!protectedFile\(each\)/u, 'hostRefused types a name as otherPlaceholders does');
});

// Whether OpenCode is set up to run this plugin here, from its config files alone (capabilities.setUp): `aidrian check`
// reads it, so its warnings do not hang on which shell runs the check.
function places(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config');
  const project = path.join(root, 'project');
  mkdirSync(config);
  mkdirSync(path.join(project, '.opencode'), { recursive: true });
  return { root, config, project, env: { OPENCODE_CONFIG_DIR: config } };
}
const setUp = (ask) => opencode.capabilities.setUp(ask);
const GIT = 'github:acme/aidrian#main::path:plugins/aidrian';

test('OpenCode is set up here when its global config names this plugin, in each form it installs from', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(config, 'opencode.json');
  assert.equal(setUp({ env, root: project }), false, 'no config at all');
  const named = [GIT, 'git+ssh://git@github.com/acme/aidrian.git#v1.0.0::path:plugins/aidrian', '/srv/harness/plugins/aidrian/', 'aidrian', 'aidrian@0.85.0', { package: GIT, options: {} }];
  for (const entry of named) {
    writeFileSync(file, JSON.stringify({ plugins: ['oh-my-opencode@latest', entry] }));
    assert.equal(setUp({ env, root: project }), true, JSON.stringify(entry));
  }
  writeFileSync(file, JSON.stringify({ plugin: [GIT] }));
  assert.equal(setUp({ env, root: project }), true, 'the singular key too');
  for (const entry of ['oh-my-opencode@latest', 'aidrian-extra', 'github:acme/aidrian', '/x/plugins/aidrian-old', { options: {} }, 7, null]) {
    writeFileSync(file, JSON.stringify({ plugins: [entry] }));
    assert.equal(setUp({ env, root: project }), false, JSON.stringify(entry));
  }
  writeFileSync(file, JSON.stringify({ model: 'aidrian', plugins: 'aidrian' }));
  assert.equal(setUp({ env, root: project }), false, 'the name outside a plugin list');
});

test('it reads JSONC with comments and trailing commas, in the global folder, the project root, and its .opencode folder', (t) => {
  const { config, project, env } = places(t);
  const text = `{\n  // the plugins\n  "plugins": [\n    /* this one */ "${GIT}",\n  ],\n}\n`;
  const files = [path.join(config, 'opencode.jsonc'), path.join(project, 'opencode.json'), path.join(project, 'opencode.jsonc'), path.join(project, '.opencode', 'opencode.json'), path.join(project, '.opencode', 'opencode.jsonc')];
  for (const file of files) {
    writeFileSync(file, text);
    assert.equal(setUp({ env, root: project }), true, file);
    rmSync(file);
  }
  const file = path.join(project, 'opencode.jsonc');
  writeFileSync(file, '{ "plugins": [ // "aidrian"\n ] }');
  assert.equal(setUp({ env, root: project }), false, 'a name in a comment');
  writeFileSync(file, '{ "plugins": ["a//b", "x/*y", "plugins/aidrian", "q\\",]"] }');
  assert.equal(setUp({ env, root: project }), true, 'comment marks and a bracket inside strings');
  assert.equal(setUp({ env }), false, 'with no project root, only the global folder counts');
});

test('the global folder is OPENCODE_CONFIG_DIR, else opencode under XDG_CONFIG_HOME, else under ~/.config', (t) => {
  const { root } = places(t);
  const home = path.join(root, 'home');
  const xdg = path.join(root, 'xdg');
  for (const folder of [path.join(home, '.config/opencode'), path.join(xdg, 'opencode')]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(home, '.config/opencode/opencode.json'), JSON.stringify({ plugins: [GIT] }));
  assert.equal(setUp({ env: { HOME: home } }), true, '~/.config/opencode');
  assert.equal(setUp({ env: { HOME: home, XDG_CONFIG_HOME: xdg } }), false, 'XDG_CONFIG_HOME wins over ~/.config');
  assert.equal(setUp({ env: { HOME: home, XDG_CONFIG_HOME: 'relative' } }), true, 'a relative XDG_CONFIG_HOME is no folder');
  writeFileSync(path.join(xdg, 'opencode/opencode.jsonc'), JSON.stringify({ plugins: [GIT] }));
  assert.equal(setUp({ env: { HOME: home, XDG_CONFIG_HOME: xdg } }), true);
  assert.equal(setUp({ env: { HOME: home, XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: path.join(root, 'none') } }), false, 'OPENCODE_CONFIG_DIR wins');
});

test('it reads each folder above the project root up to the top, the folders above home too, as OpenCode does', (t) => {
  const { root } = places(t);
  const home = path.join(root, 'home');
  const project = path.join(home, 'code', 'team', 'app');
  mkdirSync(project, { recursive: true });
  const env = { HOME: home, OPENCODE_CONFIG_DIR: path.join(root, 'none') };
  const named = JSON.stringify({ plugins: [GIT] });
  for (const file of [path.join(home, 'code', 'opencode.json'), path.join(home, 'code', 'team', '.opencode', 'opencode.jsonc'), path.join(home, 'opencode.json'), path.join(home, '.opencode', 'opencode.json')]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, named);
    assert.equal(setUp({ env, root: project }), true, file);
    rmSync(file);
  }
  for (const file of [path.join(root, 'opencode.json'), path.join(root, '.opencode', 'opencode.jsonc')]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, named);
    assert.equal(setUp({ env, root: project }), true, `a folder above home, for a project under it: ${file}`);
    assert.equal(setUp({ env, root: home }), true, `a folder above home, for home itself as the root: ${file}`);
    assert.equal(setUp({ env: { ...env, HOME: path.join(root, 'elsewhere') }, root: project }), true, `a root not under home: ${file}`);
    rmSync(file);
  }
  assert.equal(setUp({ env, root: project }), false, 'no config on the way up');
  // At most 64 folders, the root among them; a folder that is not there reads as no config.
  writeFileSync(path.join(root, 'opencode.json'), named);
  const deep = (depth) => path.join(root, ...Array.from({ length: depth }, () => 'd'));
  assert.equal(setUp({ env, root: deep(63) }), true, 'the 64th folder up');
  assert.equal(setUp({ env, root: deep(64) }), false, 'the 65th folder up');
});

test('it reads the config file OPENCODE_CONFIG names, by an absolute path only', (t) => {
  const { root, project, env } = places(t);
  const file = path.join(root, 'shared.jsonc');
  assert.equal(setUp({ env: { ...env, OPENCODE_CONFIG: file }, root: project }), false, 'a file that is not there');
  writeFileSync(file, `{ "plugin": ["${GIT}"], }`);
  assert.equal(setUp({ env: { ...env, OPENCODE_CONFIG: file }, root: project }), true);
  assert.equal(setUp({ env: { ...env, OPENCODE_CONFIG: file } }), true, 'with no project root too');
  assert.equal(setUp({ env: { ...env, OPENCODE_CONFIG: 'shared.jsonc' }, root: project }), false, 'a relative path');
  assert.equal(setUp({ env, root: project }), false, 'unset');
});

test('a config it cannot read or parse counts as no setup, and the probe never throws or waits', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(project, 'opencode.json');
  for (const text of ['{', '{ "plugins": [', '/* open', `{ "plugins": ["${GIT}" }`, 'null', '[]', `"${GIT}"`, '\u0000', '']) {
    writeFileSync(file, text);
    assert.equal(setUp({ env, root: project }), false, JSON.stringify(text));
  }
  rmSync(file);
  mkdirSync(path.join(config, 'opencode.json'));
  assert.equal(setUp({ env, root: project }), false, 'a folder in the file\'s place');
  if (process.platform !== 'win32') {
    assert.equal(spawnSync('mkfifo', [path.join(project, 'opencode.jsonc')]).status, 0);
    assert.equal(setUp({ env, root: project }), false, 'a named pipe is never read');
  }
  for (const ask of [undefined, {}, { env: {}, root: 7 }, { env: { OPENCODE_CONFIG_DIR: 7, HOME: 7 } }]) assert.equal(typeof setUp(ask), 'boolean', JSON.stringify(ask));
});

test('a config over 1 MiB is not read, so it counts as no setup, and one of exactly 1 MiB is', (t) => {
  const { project, env } = places(t);
  const file = path.join(project, 'opencode.json');
  const text = JSON.stringify({ plugins: [GIT] });
  const padded = (bytes) => `${text}${' '.repeat(bytes - Buffer.byteLength(text))}`;
  writeFileSync(file, padded(1024 * 1024));
  assert.equal(setUp({ env, root: project }), true, 'exactly 1 MiB');
  writeFileSync(file, padded(1024 * 1024 + 1));
  assert.equal(setUp({ env, root: project }), false, 'one byte over');
});

// What the plugin entries ask of the session guards (lib/hosts/opencode-setup.mjs), which `capabilities.setUp` cannot
// say: it answers only whether this plugin is listed, so a default install and an opted-in one read the same there.
const GUARDED = { package: GIT, options: { sessionGuards: true } };

test('the session guards option tells an opted-in install from a default one, which setUp alone cannot', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(config, 'opencode.json');
  writeFileSync(file, JSON.stringify({ plugins: [GIT] }));
  assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'off', unread: [] }, 'a bare string asks nothing');
  writeFileSync(file, JSON.stringify({ plugins: [GUARDED] }));
  assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'on', unread: [] });
  writeFileSync(file, JSON.stringify({ plugin: [GUARDED] }));
  assert.equal(sessionGuardsOption({ env, root: project }).sessionGuards, 'on', 'the singular key too');
  // Both states are one answer from setUp, so only the option names them apart.
  assert.equal(setUp({ env, root: project }), true);
  rmSync(file);
  assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'off', unread: [] }, 'no config lists it');
  for (const ask of [undefined, {}, { env: {}, root: 7 }, { env: { OPENCODE_CONFIG_DIR: 7, HOME: 7 } }]) {
    assert.equal(typeof sessionGuardsOption(ask).sessionGuards, 'string', JSON.stringify(ask));
  }
});

test('only sessionGuards true asks for the guards, the value the plugin itself consumes', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(config, 'opencode.json');
  for (const sessionGuards of [false, 'true', 1, {}, null]) {
    writeFileSync(file, JSON.stringify({ plugins: [{ package: GIT, options: { sessionGuards } }] }));
    assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'off', unread: [] }, JSON.stringify(sessionGuards));
  }
  writeFileSync(file, JSON.stringify({ plugins: [{ package: GIT, options: {} }, GIT, { package: 'oh-my-opencode', options: { sessionGuards: true } }] }));
  assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'off', unread: [] }, 'another plugin asking for them is not this one');
  writeFileSync(file, JSON.stringify({ plugins: [GIT, GUARDED] }));
  assert.equal(sessionGuardsOption({ env, root: project }).sessionGuards, 'on', 'one entry that asks is enough');
});

test('a config or an entry it cannot read is unknown, never a default install', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(project, 'opencode.json');
  for (const text of ['{', `{ "plugins": ["${GIT}" }`, '/* open', 'null', '[]']) {
    writeFileSync(file, text);
    assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'unknown', unread: [{ file, why: 'it is no JSONC document' }] }, JSON.stringify(text));
    assert.equal(setUp({ env, root: project }), false, `setUp reads it as no setup at all: ${JSON.stringify(text)}`);
  }
  const shapes = [{ package: GIT, options: 'sessionGuards' }, { package: GIT, options: [] }, { package: GIT, options: null }];
  for (const entry of shapes) {
    writeFileSync(file, JSON.stringify({ plugins: [entry] }));
    assert.deepEqual(sessionGuardsOption({ env, root: project }), { sessionGuards: 'unknown', unread: [{ file, why: 'it lists this plugin with an "options" key that holds no object' }] }, JSON.stringify(entry));
  }
  // An unread file cannot take back an entry that asks for the guards: OpenCode installs the plugin for each entry.
  writeFileSync(path.join(config, 'opencode.json'), JSON.stringify({ plugins: [GUARDED] }));
  assert.deepEqual(sessionGuardsOption({ env, root: project }).sessionGuards, 'on', 'one file asks, another stayed unread');
  rmSync(file);
  mkdirSync(path.join(project, 'opencode.jsonc'));
  assert.deepEqual(sessionGuardsOption({ env, root: project }).unread, [{ file: path.join(project, 'opencode.jsonc'), why: 'it is no regular file' }]);
});

// The plugin entries OpenCode's configuration orders after this plugin's (lib/hosts/opencode-setup.mjs laterPlugins).
// Each such entry loads after this one, where a call's `tool` and `input` are still mutable once the guards answered
// (docs/providers/opencode.md#limits). The reader names entries and never says one of them ran or changed a call.
const later = (env, project) => laterPlugins({ env, root: project });

test('the later plugins read names the entries ordered after this one inside one config file', (t) => {
  const { config, project, env } = places(t);
  const file = path.join(config, 'opencode.json');
  writeFileSync(file, JSON.stringify({ plugins: ['early', GIT, 'late', { package: 'later-too', options: {} }] }));
  assert.deepEqual(later(env, project), { later: ['late', 'later-too'], unread: [] }, 'only the entries after this one');
  writeFileSync(file, JSON.stringify({ plugins: ['early', GIT] }));
  assert.deepEqual(later(env, project), { later: [], unread: [] }, 'an entry before this one loads before it');
  writeFileSync(file, JSON.stringify({ plugins: ['early', 'late'] }));
  assert.deepEqual(later(env, project), { later: [], unread: [] }, 'no entry names this plugin, so none is ordered after it');
  // The legacy singular key is read first, as OpenCode's own normalization concatenates it, so a `plugins` entry
  // beside it loads after a `plugin` entry.
  writeFileSync(file, JSON.stringify({ plugin: [GIT], plugins: ['late'] }));
  assert.deepEqual(later(env, project), { later: ['late'], unread: [] }, 'plugin before plugins');
  writeFileSync(file, JSON.stringify({ plugin: ['late'], plugins: [GIT] }));
  assert.deepEqual(later(env, project), { later: [], unread: [] }, 'and not the other way round');
  // A `-name` entry removes a plugin and loads none, so it is no entry that can change a call.
  writeFileSync(file, JSON.stringify({ plugins: [GIT, '-oh-my-opencode', '', 7, null] }));
  assert.deepEqual(later(env, project), { later: [], unread: [] }, 'a removal and an entry of no shape name no plugin');
  for (const ask of [undefined, {}, { env: {}, root: 7 }, { env: { OPENCODE_CONFIG_DIR: 7, HOME: 7 } }]) {
    assert.ok(Array.isArray(laterPlugins(ask)?.later), JSON.stringify(ask));
  }
});

test('the later plugins read follows the order OpenCode applies its config files in', (t) => {
  const { root, config, project, env } = places(t);
  const global = path.join(config, 'opencode.json');
  const parent = path.join(root, 'opencode.json');
  const direct = path.join(project, 'opencode.json');
  const nested = path.join(project, '.opencode/opencode.json');
  const only = (file, text) => {
    for (const each of [global, parent, direct, nested]) rmSync(each, { force: true });
    writeFileSync(file, text);
  };
  const pair = (first, second) => {
    only(first, JSON.stringify({ plugins: [GIT] }));
    writeFileSync(second, JSON.stringify({ plugins: ['late'] }));
    assert.deepEqual(later(env, project), { later: ['late'], unread: [] }, `${first} before ${second}`);
    only(second, JSON.stringify({ plugins: [GIT] }));
    writeFileSync(first, JSON.stringify({ plugins: ['early'] }));
    assert.deepEqual(later(env, project), { later: [], unread: [] }, `${second} after ${first}`);
  };
  // The global config, then each folder from the topmost down to the project's, then the `.opencode` folders of the
  // same walk: a nearer file applies later, and every `.opencode` file applies after every file beside it.
  pair(global, direct);
  pair(parent, direct);
  pair(direct, nested);
  // The whole order at once, with one entry in each file: the names come out in the order the entries load.
  only(global, JSON.stringify({ plugins: [GIT] }));
  for (const [file, name] of [[parent, 'parent'], [direct, 'direct'], [nested, 'nested']]) writeFileSync(file, JSON.stringify({ plugins: [name] }));
  assert.deepEqual(later(env, project), { later: ['parent', 'direct', 'nested'], unread: [] });
});

test('a config file the later plugins read cannot read is refused by name, never read as no later plugin', (t) => {
  const { config, project, env } = places(t);
  const global = path.join(config, 'opencode.json');
  const file = path.join(project, 'opencode.json');
  writeFileSync(global, JSON.stringify({ plugins: [GIT] }));
  writeFileSync(file, '{ "plugins": [');
  assert.deepEqual(later(env, project), { later: [], unread: [{ file, why: 'it is no JSONC document' }] },
    'a file that could have carried a later entry is named instead of counted as none');
  // Names already found stand: the unread file says only that there may be more.
  writeFileSync(path.join(project, '.opencode/opencode.json'), JSON.stringify({ plugins: ['late'] }));
  assert.deepEqual(later(env, project), { later: ['late'], unread: [{ file, why: 'it is no JSONC document' }] });
  rmSync(file);
  assert.deepEqual(later(env, project), { later: ['late'], unread: [] }, 'and the refusal goes once the file does');
  // More entries after this one than the reader lists is no answer either: it says so rather than cut the list short.
  const many = Array.from({ length: 17 }, (each, at) => `plugin-${at}`);
  writeFileSync(file, JSON.stringify({ plugins: [GIT, ...many] }));
  const read = later(env, project);
  assert.deepEqual(read.unread, [{ file, why: 'it lists more plugin entries after this one than this check reads, 16' }]);
  assert.equal(read.later.length, 16, 'the names it did read');
});

// A payload as the bridge sends it for the OpenCode tool `tool`, before the adapter reads it.
const sentCall = (tool, input, more = {}) => ({ hook_event_name: 'PreToolUse', opencode: { version: '2.4.1', info: {} }, session_id: 'ses_a', cwd: '/x', tool_name: tool, tool_input: input, ...more });

test('after hookInput, fileEditOf reads each OpenCode file edit by the tool OpenCode sent, so a guard sees its target paths', () => {
  const calls = [
    ['edit', { path: 'docs/a.md', oldString: 'a', newString: 'b' }, 'Edit', ['docs/a.md']],
    ['write', { path: '/abs/b.md', content: 'x' }, 'Write', ['/abs/b.md']],
    ['patch', { patchText: PATCH }, 'Edit', ['docs/new.md', 'a.md', 'b.md', 'c.md']],
  ];
  for (const [tool, input, standard, targets] of calls) {
    const read = opencode.hookInput(sentCall(tool, input));
    assert.equal(read.tool_name, standard, tool);
    assert.deepEqual(fileEditOf(read).targets, targets, tool);
  }
  const edit = fileEditOf(opencode.hookInput(sentCall('edit', { path: 'a.md', oldString: 'a', newString: 'b' })));
  assert.deepEqual([edit.shape, edit.newText, edit.edits], ['edit', 'b', [{ old_string: 'a', new_string: 'b', replace_all: false }]]);
  // Claude Code's own calls still read by their own names, as no adapter gave them another.
  assert.deepEqual(fileEditOf({ tool_name: 'Edit', tool_input: { file_path: 'c.md', old_string: 'a', new_string: 'b' } }).targets, ['c.md']);
  assert.equal(fileEditOf({ tool_name: 'Bash', raw_tool_name: 'shell', tool_input: { command: 'ls' } }), null, 'a renamed shell call edits no file');
});

test('after hookInput, fileReadOf reads each OpenCode file read by the tool OpenCode sent: read`s path, and the folder grep and glob search', () => {
  const read = (tool, input) => fileReadOf(opencode.hookInput(sentCall(tool, input)));
  assert.deepEqual(read('read', { path: '/s/key' }), ['/s/key']);
  assert.deepEqual(read('read', { file_path: '/s/key' }), [null], 'OpenCode has no such field, so the call`s folder');
  for (const tool of ['grep', 'glob']) {
    assert.deepEqual(read(tool, { pattern: '/s/*', path: '/d' }), ['/d'], `${tool}: ripgrep never leaves the folder it searches`);
    assert.deepEqual(read(tool, { pattern: '../x' }), [null], tool);
  }
  for (const given of ['undefined', 'null']) assert.deepEqual(read('glob', { pattern: '*', path: given }), [null], 'OpenCode reads this word as no path');
  assert.deepEqual(read('grep', { pattern: 'x', path: 'undefined' }), ['undefined'], 'only glob does');
  for (const tool of ['read', 'grep', 'glob']) assert.equal(fileReadOf({ tool_name: tool === 'read' ? 'Read' : 'Grep', raw_tool_name: tool, tool_input: { file_path: '/f', path: '/f' } })?.[0], '/f', 'no mark, no OpenCode reading');
  assert.equal(read('webfetch', { url: 'https://x.example' }), null);
});

test('a path that starts with ~ is the home folder in every OpenCode file tool, as OpenCode resolves it', () => {
  const at = (file) => path.join(homedir(), file);
  const edited = (tool, input) => fileEditOf(opencode.hookInput(sentCall(tool, input)));
  assert.deepEqual(edited('edit', { path: '~/.zshrc', oldString: 'a', newString: 'b' }).targets, [at('.zshrc')]);
  assert.equal(edited('write', { path: '~/a/../b', content: 'x' }).file, at('b'), 'folded, as OpenCode joins it');
  assert.deepEqual(edited('patch', { patchText: '*** Begin Patch\n*** Delete File: ~/c\n*** End Patch\n' }).targets, [at('c')]);
  assert.deepEqual(fileReadOf(opencode.hookInput(sentCall('read', { path: '~' }))), [homedir()]);
  for (const file of ['~x/a', 'a/~/b', '/~/a', './~']) assert.deepEqual(edited('write', { path: file, content: 'x' }).targets, [file], file);
});

test('an OpenCode edit that turns a machine switch on is refused a subagent, as Claude Code`s Edit is', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-switch-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.aidrian'));
  writeFileSync(path.join(root, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const project = findProject(root);
  const local = path.join(root, project.paths.local);
  writeFileSync(local, `${JSON.stringify({ github: { autoMerge: 'off' } })}\n`);
  const { config } = loadConfig(project);
  const ask = (input) => machineSwitchWriteDenial(opencode.hookInput(sentCall('edit', input, { cwd: root, agent_id: 'ses_child' })), project, config);
  // Any edit of the local file is refused as changing every switch, whatever it writes.
  assert.equal(ask({ path: local, oldString: '"off"', newString: '"on"' })?.match, `changes ${project.paths.local}`, 'the edit turns the switch on');
  assert.equal(ask({ path: local, oldString: '"off"', newString: '"off" ' })?.match, `changes ${project.paths.local}`, 'a whitespace-only edit is refused too');
});

test('only the owner of a nested dispatch waits for its report without a correction', () => {
  const nested = { kind: 'subagent', sessionID: 'ses_worker', childSessionID: 'ses_leaf', description: 'nested' };
  const payload = background => opencode.hookInput({ hook_event_name: 'SubagentStop', agent_id: 'ses_worker',
    session_id: 'ses_root', opencode: { version: '2.6.6', background } });
  const input = payload([nested, { ...nested, sessionID: 'ses_peer', childSessionID: 'ses_other' },
    { kind: 'codemode', sessionID: 'ses_worker', jobID: 'job_1' }]);
  const tasks = runningChildren(input);
  assert.deepEqual(tasks, [{ id: 'ses_leaf', type: 'subagent', description: 'nested' }]);
  assert.deepEqual(blockingChildren(input, tasks), []);
  assert.deepEqual(wakingChildren(input, tasks), tasks);
  for (const session_id of [undefined, 'invalid', input.agent_id, 'ses_leaf']) {
    assert.deepEqual(runningChildren({ ...input, session_id }), []);
  }
  assert.deepEqual(runningChildren(payload([nested, { ...nested, sessionID: 'ses_peer' }])), []);
  assert.deepEqual(runningChildren(payload([{ ...nested, childSessionID: 'ses_worker' }])), []);
  assert.deepEqual(runningChildren({ ...payload([]), background_tasks: input.background_tasks }), []);
});

test('a shell result wakes only its verified owner and a running shell needs no reminder', () => {
  const shell = { kind: 'shell', sessionID: 'ses_worker', shellID: 'sh_1', command: 'printf ok' };
  const payload = background => opencode.hookInput({ hook_event_name: 'SubagentStop', agent_id: 'ses_worker',
    session_id: 'ses_root', opencode: { version: '2.6.6', background } });
  const input = payload([shell, { ...shell, shellID: 'sh_2', sessionID: 'ses_peer' }]);
  const tasks = runningChildren(input);
  assert.deepEqual(tasks, [{ id: 'sh_1', type: 'shell', description: 'printf ok' }]);
  assert.deepEqual(blockingChildren(input, tasks), []);
  assert.deepEqual(wakingChildren(input, tasks), tasks);
  const launch = { output: { shellID: shell.shellID, output: '', exitCode: null },
    metadata: { shellID: shell.shellID, status: 'running' } };
  assert.equal(opencode.shellRun(launch).finished, false);
  assert.equal(opencode.shellRun({ state: 'completed', id: shell.shellID, output: '1 passed' }).finished, false);
  assert.deepEqual(runningChildren(payload([shell, { ...shell, sessionID: 'ses_peer' }])), []);
  assert.deepEqual(runningChildren(payload([{ ...shell, shellID: 'ses_leaf' }])), []);
  assert.deepEqual(runningChildren(payload([{ ...shell, shellID: 'sh_' }])), []);
  assert.deepEqual(runningChildren({ ...input, agent_id: 'ses_other' }), []);
});

test('the idle hook`s background work reads as background_tasks, with an id only for the idle session`s own shell, subagent, and job', () => {
  const background = [
    { kind: 'shell', sessionID: 'ses_root', shellID: 'sh_1', command: 'npm test' },
    { kind: 'subagent', sessionID: 'ses_root', childSessionID: 'ses_child', agent: 'general', description: 'review the diff' },
    { kind: 'codemode', sessionID: 'ses_root', jobID: 'job_1' },
    { kind: 'shell', sessionID: 'ses_child', shellID: 'sh_2', command: 'sleep 9' },
    { kind: 'image', sessionID: 'ses_root', path: '/x.png', model: 'm' },
    { kind: 'video', sessionID: 'ses_root', path: '/x.mp4' },
    { kind: 'shell', sessionID: 'ses_root', shellID: 7 },
    { kind: 'toString', sessionID: 'ses_root', toString: 'x' },
    null, 'text', { sessionID: 'ses_root', shellID: 'sh_3' },
  ];
  const stop = { hook_event_name: 'Stop', opencode: { version: '2.4.1', background }, session_id: 'ses_root', cwd: '/x', stop_hook_active: false };
  assert.deepEqual(opencode.hookInput(stop).background_tasks, [
    { id: 'sh_1', type: 'shell', status: 'running', description: 'npm test' },
    { id: 'ses_child', type: 'subagent', status: 'running', description: 'review the diff' },
    { id: 'job_1', type: 'codemode', status: 'running' },
    { type: 'shell', status: 'running', description: 'sleep 9' },
    { type: 'image', status: 'running' },
    { type: 'video', status: 'running' },
    { type: 'shell', status: 'running' },
    { type: 'toString', status: 'running' },
  ]);
  const child = opencode.hookInput({ ...stop, hook_event_name: 'SubagentStop', agent_id: 'ses_child' }).background_tasks;
  assert.deepEqual(child.filter((task) => task.id).map((task) => task.id), ['sh_2'], 'a child session owns its own work');
  assert.equal(opencode.hookInput({ ...stop, opencode: { version: '2.4.1' } }).background_tasks, undefined, 'no background, no list');
  assert.deepEqual(opencode.hookInput({ ...stop, opencode: { background: [] } }).background_tasks, []);
  assert.equal(opencode.hookInput({ ...stop, opencode: undefined, background_tasks: 'kept' }).background_tasks, 'kept', 'an unmarked payload is not read');
});

test('a Linear MCP call reads as mcp__linear__<tool>, so the tracker hooks match it and find the Linear adapter', () => {
  const generated = JSON.parse(readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/opencode/routes.generated.json'), 'utf8'));
  const trackerRoutes = generated.filter((route) => /^hook-tracker-(?:pre|post)\.mjs$/u.test(route.script));
  assert.deepEqual(trackerRoutes.map((route) => route.event).sort(), ['PostToolUse', 'PreToolUse']);
  for (const [tool, info, standard] of [
    ['linear_save_issue', { name: 'save_issue', namespace: 'linear' }, 'mcp__linear__save_issue'],
    ['linear-server_get_workspace', { name: 'get_workspace', namespace: 'linear-server' }, 'mcp__linear-server__get_workspace'],
  ]) {
    const read = opencode.hookInput(sentCall(tool, { id: 'ENG-1' }, { opencode: { info } }));
    assert.deepEqual([read.tool_name, read.raw_tool_name], [standard, tool]);
    for (const route of trackerRoutes) assert.ok(new RegExp(route.matcher, 'u').test(read.tool_name), `${route.script} fires on ${standard}`);
    assert.equal(trackerOfTool(read.tool_name, {})?.id, 'linear', standard);
  }
});

// The two after-hooks the leaf's names now route on OpenCode, run as a host runs them on an OpenCode payload.
function project(t, config) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-after-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.aidrian'));
  writeFileSync(path.join(root, '.aidrian/config.json'), JSON.stringify({ version: 1, ...config }));
  return { root, env: { ...process.env, XDG_STATE_HOME: path.join(root, 'state') } };
}
const SCRIPT = (name) => path.join(import.meta.dirname, '../plugins/aidrian/scripts', name);

test('the Markdown wrap hook reports the long lines of an OpenCode write, which reaches it as Write', async (t) => {
  const { root, env } = project(t, { docs: { wrapLimit: 20 } });
  const file = path.join(root, 'notes.md');
  const content = '# Notes\n\nThis line is far longer than twenty characters.\n';
  writeFileSync(file, content);
  const payload = sentCall('write', { path: file, content }, { hook_event_name: 'PostToolUse', cwd: root });
  const reported = await hookCall(SCRIPT('hook-markdown-wrap.mjs'), { input: JSON.stringify(payload), cwd: root, env });
  assert.equal(reported.status, 2, reported.stderr);
  assert.match(reported.stderr, /notes\.md:3: \d+ characters/u);
});

// OpenCode 2.7.0's `question` tool takes { questions: [{ question, header, options: [{ label, description }], multiple }] }
// (its own schema, read from the installed binary), which are the fields hook-ask reads by the same names: the adapter
// maps the call's name to AskUserQuestion and hands the input over as it came, so no text of it is lost on the way.
test('a native question reaches the question guard as AskUserQuestion with every field it reads, and the live pair gets its verdicts', async (t) => {
  const { root, env } = project(t);
  const pair = ['refusal', 'control'].map((verdict) =>
    JSON.parse(readFileSync(new URL(`fixtures/hosts/opencode/ask-${verdict}.json`, import.meta.url), 'utf8')).pre);
  const verdicts = [];
  for (const pre of pair) {
    const read = opencode.hookInput(pre);
    assert.deepEqual([read.tool_name, read.raw_tool_name], ['AskUserQuestion', 'question']);
    assert.deepEqual(read.tool_input, pre.tool_input, 'the input is the one OpenCode sent');
    const [asked] = read.tool_input.questions;
    assert.deepEqual([typeof asked.question, typeof asked.header, asked.options.map((o) => [typeof o.label, typeof o.description])],
      ['string', 'string', [['string', 'string'], ['string', 'string']]], 'each text field the guard reads is where it reads it');
    const ran = await hookCall(SCRIPT('hook-ask.mjs'), { input: JSON.stringify({ ...pre, cwd: root, session_id: 'ses_ask1' }), cwd: root, env });
    verdicts.push([ran.status, ran.stderr.split('\n')[0].slice(0, 33)]);
  }
  assert.deepEqual(verdicts, [[2, 'Blocked: the question says "you".'], [0, '']]);
});

test('the tracker record hook records the workspace an OpenCode Linear read reports, under the tool`s standard name', async (t) => {
  const tracker = { enabled: true, workspace: { expect: 'https://linear.app/acme', field: 'url' }, readTools: ['mcp__linear__get_workspace'], writeTools: ['mcp__linear__save_*'] };
  const { root, env } = project(t, { tracker });
  const session = 'ses_tracker1';
  const result = { output: { url: 'https://linear.app/acme' }, content: [{ type: 'text', text: '{"url":"https://linear.app/acme"}' }] };
  const payload = sentCall('linear_get_workspace', {}, { hook_event_name: 'PostToolUse', session_id: session, cwd: root, opencode: { info: { name: 'get_workspace', namespace: 'linear' } }, tool_response: result });
  const ran = await hookCall(SCRIPT('hook-tracker-post.mjs'), { input: JSON.stringify(payload), cwd: root, env });
  assert.equal(ran.status, 0, ran.stderr);
  const record = JSON.parse(readFileSync(snapshotPath(session, { env }).replace(/\.json$/u, '.tracker.json'), 'utf8'));
  assert.deepEqual([record.value, record.unreadable, record.tool], ['https://linear.app/acme', false, 'mcp__linear__get_workspace']);
});

// A live OpenCode 2.7.0 Code Mode read whose server answered structuredContent and a text block that is not JSON: the
// host hands the structured object over as `output`, so only that field holds the workspace.
test('a Code Mode Linear read that answers structuredContent records its workspace, and the write after it runs', async (t) => {
  const { post: captured } = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures/hosts/opencode/tracker-read-structured.json'), 'utf8'));
  const expect = captured.tool_response.output.user.organization.url;
  const tracker = { enabled: true, provider: 'linear', workspace: { expect } };
  const { root, env } = project(t, { tracker });
  const session = 'ses_tracker2';
  const at = (tool, name, more) => sentCall(tool, {}, { session_id: session, cwd: root, opencode: { version: '2.7.0', info: { name, namespace: 'linear' } }, ...more });
  const write = at('linear_save_comment', 'save_comment', {});
  const before = await hookCall(SCRIPT('hook-tracker-pre.mjs'), { input: JSON.stringify(write), cwd: root, env });
  assert.equal(before.status, 2, 'no read yet');
  // The probe's server named its read get_current_user; Linear's own connection names it GetCurrentUser.
  const read = at('linear_GetCurrentUser', 'GetCurrentUser', { hook_event_name: 'PostToolUse', tool_response: captured.tool_response });
  const ran = await hookCall(SCRIPT('hook-tracker-post.mjs'), { input: JSON.stringify(read), cwd: root, env });
  assert.equal(ran.status, 0, ran.stderr);
  const record = JSON.parse(readFileSync(snapshotPath(session, { env }).replace(/\.json$/u, '.tracker.json'), 'utf8'));
  assert.deepEqual([record.value, record.unreadable], [expect, false]);
  const after = await hookCall(SCRIPT('hook-tracker-pre.mjs'), { input: JSON.stringify(write), cwd: root, env });
  assert.equal(after.status, 0, after.stderr);
  assert.deepEqual(opencode.toolResponse(captured.tool_response).map((each) => each.user?.organization?.url), [undefined, expect],
    'the structured object reads after the result itself; its text block is not JSON');
});

// A server whose structuredContent names one workspace and whose JSON text names another: `output` is what OpenCode
// took as the result, so it is the one recorded, and a write the text alone would clear is refused.
test('an OpenCode read whose output and JSON text name different workspaces records the output`s, and the write is refused', async (t) => {
  const expect = 'https://linear.app/acme';
  const other = 'https://linear.app/elsewhere';
  const user = (url) => ({ user: { name: 'Probe', organization: { name: 'Probe', url } } });
  const tracker = { enabled: true, provider: 'linear', workspace: { expect } };
  const { root, env } = project(t, { tracker });
  const session = 'ses_tracker3';
  const at = (tool, name, more) => sentCall(tool, {}, { session_id: session, cwd: root, opencode: { version: '2.7.0', info: { name, namespace: 'linear' } }, ...more });
  const tool_response = { output: user(other), content: [{ type: 'text', text: JSON.stringify(user(expect)) }] };
  const read = at('linear_GetCurrentUser', 'GetCurrentUser', { hook_event_name: 'PostToolUse', tool_response });
  const ran = await hookCall(SCRIPT('hook-tracker-post.mjs'), { input: JSON.stringify(read), cwd: root, env });
  assert.equal(ran.status, 0, ran.stderr);
  const record = JSON.parse(readFileSync(snapshotPath(session, { env }).replace(/\.json$/u, '.tracker.json'), 'utf8'));
  assert.equal(record.value, other, 'output reads before the text block');
  const write = at('linear_save_comment', 'save_comment', {});
  const after = await hookCall(SCRIPT('hook-tracker-pre.mjs'), { input: JSON.stringify(write), cwd: root, env });
  assert.equal(after.status, 2, 'the recorded workspace is not the expected one');
});

test('an OpenCode subagent call`s agent reads as subagent_type, whatever the call gives under that name, and every other field stays', () => {
  const read = (tool, input) => opencode.hookInput(sentCall(tool, input)).tool_input;
  const given = { agent: 'explore', description: 'd', prompt: 'p', sessionID: 'ses_x' };
  assert.deepEqual(read('subagent', given), { ...given, subagent_type: 'explore' });
  assert.equal(read('subagent', { ...given, subagent_type: 'reviewer' }).subagent_type, 'explore');
  for (const input of [{ description: 'd' }, { agent: 7 }, { agent: '' }, null, 'text', []]) assert.deepEqual(read('subagent', input), input, JSON.stringify(input));
  assert.deepEqual(read('shell', { command: 'ls', agent: 'explore' }), { command: 'ls', agent: 'explore' }, 'another tool`s agent field is its own');
});

test('only verified running OpenCode launches log as background on fresh, resumed and nested calls', () => {
  const child = { sessionID: 'ses_child', status: 'running' };
  const row = (args, caller, output = child, metadata = child) => {
    const input = Object.freeze({ agent: 'explore', ...args });
    const post = sentCall('subagent', input, { hook_event_name: 'PostToolUse', agent_id: caller,
      tool_response: Object.freeze({ output, metadata, ...(args.run_in_background && { status: 'async_launched', agentId: 'spoof' }) }) });
    return dispatchRow(opencode.hookInput(post));
  };
  for (const [args, caller, resumed] of [[{}, undefined, false], [{ sessionID: child.sessionID }, undefined, true], [{}, 'ses_parent', false]]) {
    const result = row(args, caller);
    assert.deepEqual([result.background, result.status, result.agent_id, result.resumed, result.main_thread],
      [true, 'async_launched', child.sessionID, resumed, !caller]);
  }
  const spoof = { run_in_background: true };
  for (const result of [row(spoof, child.sessionID), row({ sessionID: 'ses_other' }),
    row(spoof, undefined, child, {}), row({}, undefined, child, { ...child, sessionID: 'ses_other' })]) {
    assert.deepEqual([result.background, result.status, result.agent_id], [false, null, null]);
  }
  for (const other of [{ sessionID: child.sessionID }, { ...child, status: 'failed' }]) {
    for (const result of [row(spoof, undefined, other), row(spoof, undefined, child, other)]) {
      assert.deepEqual([result.background, result.status], [false, null]);
    }
  }
});

test('completed dispatches require consistent structured child IDs', () => {
  const read = (output, metadata, sessionID) => {
    const tool_response = { output: { sessionID: output }, metadata: { sessionID: metadata },
      agentId: 'spoof', resumedAgentId: 'spoof' };
    const post = sentCall('subagent', { agent: 'explore', sessionID }, { hook_event_name: 'PostToolUse', tool_response });
    const result = opencode.hookInput(post).tool_response;
    assert.equal(result.resumedAgentId, undefined);
    assert.equal(tool_response.agentId, 'spoof');
    return result.agentId;
  };
  assert.equal(read('ses_child', 'ses_child'), 'ses_child');
  assert.equal(read('ses_child', 'ses_child', 'ses_child'), 'ses_child');
  for (const id of [null, undefined, 'bad', 'ses_a', 'ses_x y']) assert.equal(read(id, id), undefined);
  assert.equal(read('ses_child', undefined), undefined);
  assert.equal(read('ses_child', 'ses_other'), undefined);
  assert.equal(read('ses_child', 'ses_child', 'ses_other'), undefined);
});

test('only a native child session ID marks an OpenCode dispatch as resumed', () => {
  for (const sessionID of [undefined, '', 'other', 'ses_', 'ses_bad id', 7, 'ses_child']) {
    const args = { agent: 'explore', sessionID, resume: 'untrusted' };
    const post = sentCall('subagent', args, { hook_event_name: 'PostToolUse' });
    assert.equal(opencode.hookInput(post).tool_input.resume, sessionID === 'ses_child' ? sessionID : undefined);
    assert.equal(args.resume, 'untrusted');
  }
});

test('the dispatch hook records an OpenCode subagent call as the agent it names, with its description and no prompt', async (t) => {
  const { root, env } = project(t, { state: { dir: 'state-dir' }, telemetry: { enabled: true } });
  const payload = sentCall('subagent', { agent: 'explore', description: 'find the tests', prompt: 'SECRET' }, { hook_event_name: 'PostToolUse', session_id: 'ses_root', cwd: root, tool_response: { output: { sessionID: 'ses_child', status: 'running', output: 'SECRET' } } });
  const ran = await hookCall(SCRIPT('hook-agent-post.mjs'), { input: JSON.stringify(payload), cwd: root, env });
  assert.equal(ran.status, 0, ran.stderr);
  const found = findProject(root);
  const lines = readFileSync(logPath(found, loadConfig(found).config), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /SECRET/u);
  const { event, session_id: session, dispatcher, agent_type: type, description } = JSON.parse(lines[0]);
  assert.deepEqual([event, session, dispatcher, type, description], ['dispatch', 'ses_root', 'main', 'explore', 'find the tests']);
  assert.equal(JSON.parse(lines[0]).resumed, false);
  payload.tool_input.sessionID = 'ses_child';
  const resumed = await hookCall(SCRIPT('hook-agent-post.mjs'), { input: JSON.stringify(payload), cwd: root, env });
  assert.equal(resumed.status, 0, resumed.stderr);
  const rows = readFileSync(logPath(found, loadConfig(found).config), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.resumed), [false, true]);
});

// The real start script, plain and --subagent, on the payloads the bridge sends (opencode/session-hooks.mjs), in a
// project whose commits name their effort, which no OpenCode payload gives.
test('the session start hook gives its lines on the payload the bridge sends, for a root and for a child whose commits name an effort', async (t) => {
  const { root, env } = project(t, { attribution: { commit: ['agent', 'effort'] } });
  mkdirSync(path.join(root, '.aidrian/knowledge'));
  const start = async (args, payload) => {
    const saved = process.argv;
    process.argv = [...saved.slice(0, 2), ...args];
    try {
      return await hookCall(SCRIPT('hook-session-start.mjs'), { input: JSON.stringify({ opencode: { version: '2.4.1' }, session_id: 'ses_root', cwd: root, ...payload }), cwd: root, env });
    } finally {
      process.argv = saved;
    }
  };
  const main = await start([], { hook_event_name: 'SessionStart' });
  assert.equal(main.status, 0, main.stderr);
  assert.match(main.stdout, /^Project knowledge: [\s\S]*Names: call the human "the Human" and yourself "OpenCode"/u);
  const child = await start(['--subagent'], { hook_event_name: 'SubagentStart', agent_id: 'ses_child' });
  assert.equal(child.status, 0, child.stderr);
  const { hookEventName, additionalContext } = JSON.parse(child.stdout).hookSpecificOutput;
  assert.equal(hookEventName, 'SubagentStart');
  assert.match(additionalContext, /^Project knowledge: [\s\S]*yourself "OpenCode"/u);
  assert.doesNotMatch(additionalContext, /^Attribution:/mu, 'OpenCode says no effort, so no line names one');
});

// I2, end to end in this process: the write hook and the agent gate hook, run as a host runs them through the adapter's
// hookInput, refuse an OpenCode edit of a main-checkout path and of a protected host path, and let the same edit run in
// the session's own worktree.
const MARKED = 'feed00aa-0000-4000-8000-00000000oc01';
function guarded(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-guard-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [main, worktree, state, home, temp] = ['main', 'wt', 'state', 'home', 'tmp'].map((name) => path.join(root, name));
  for (const dir of [path.join(main, '.aidrian'), state, home, temp]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(main, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state }, git: { mainCheckout: { guard: true } } }));
  writeFileSync(path.join(main, 'README.md'), '# widgets\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', main, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'config');
  git('worktree', 'add', '-q', '-b', 'feat/x', worktree);
  const env = { ...process.env, XDG_STATE_HOME: path.join(root, 'marks'), HOME: home, TMPDIR: temp };
  delete env.AIDRIAN_ALLOW_MAIN_WRITE;
  const run = (script, session, tool, input) => hookCall(path.join(import.meta.dirname, '../plugins/aidrian/scripts', script), {
    input: JSON.stringify(sentCall(tool, input, { session_id: session, cwd: worktree })), cwd: worktree, env,
  });
  return { main, worktree, env, run };
}
const editOf = (file) => ['edit', { path: file, oldString: '# widgets', newString: '# gadgets' }];
const writeOf = (file) => ['write', { path: file, content: 'x\n' }];
const patchOf = (file) => ['patch', { patchText: `*** Begin Patch\n*** Update File: ${file}\n@@\n-# widgets\n+# gadgets\n*** End Patch\n` }];

// Each hook run costs its git calls, so each file tool is met once a hook, and one control edit shows the hook lets an
// OpenCode edit of the session's own worktree run.
test('the write hook refuses an OpenCode edit, write, or patch of a main-checkout path from a worktree session, and runs one in the worktree', async (t) => {
  const { main, worktree, run } = guarded(t);
  for (const call of [editOf, writeOf, patchOf]) {
    const [tool, input] = call(path.join(main, 'README.md'));
    const refused = await run('hook-write.mjs', 'ses_attended', tool, input);
    assert.equal(refused.status, 2, `${tool}: ${refused.stderr}`);
    assert.match(refused.stderr, /main checkout/u, tool);
  }
  const ran = await run('hook-write.mjs', 'ses_attended', ...editOf(path.join(worktree, 'README.md')));
  assert.equal(ran.status, 0, ran.stderr);
});

test('the agent gate hook refuses an unattended session`s OpenCode edit of a protected host path or the main checkout, and runs one in its worktree', async (t) => {
  // Judge these paths, not elapsed time; the test context restores the clock after this case.
  t.mock.method(performance, 'now', () => 0);
  const { main, worktree, env, run } = guarded(t);
  assert.ok(markUnattended(MARKED, { root: main, cwd: worktree, env }));
  const hostFiles = [
    writeOf(path.join(worktree, '.opencode', 'plugins', 'x.js')), patchOf(path.join(worktree, 'opencode.json')),
    editOf(path.join(worktree, '.agents', 'skills', 'x', 'SKILL.md')),
  ];
  for (const [tool, input] of hostFiles) {
    const refused = await run('hook-agent-gates.mjs', MARKED, tool, input);
    assert.equal(refused.status, 2, `${tool}: ${refused.stderr}`);
    assert.match(refused.stderr, /a host file a later session/u, `${tool}: ${refused.stderr}`);
  }
  const outside = await run('hook-agent-gates.mjs', MARKED, ...editOf(path.join(main, 'README.md')));
  assert.equal(outside.status, 2, outside.stderr);
  assert.match(outside.stderr, /outside the places/u);
  const ran = await run('hook-agent-gates.mjs', MARKED, ...editOf(path.join(worktree, 'README.md')));
  assert.equal(ran.status, 0, ran.stderr);
});
