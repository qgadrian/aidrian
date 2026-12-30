import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepare, verify, verifyDirect, verifyRefusal } from '../scripts/opencode-move-proof.mjs';
import { sessionMove } from '../plugins/aidrian/lib/hosts/opencode-move.mjs';
import { standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { findProject, stateDir } from '../plugins/aidrian/lib/project.mjs';

const sessionID = 'ses_disposable';
const native = { tool: 'opencode_session_move', sessionID, codemode: true,
  info: { name: 'move', options: { namespace: 'opencode.session' } } };
const sessionAt = directory => ({ id: sessionID, location: { directory } });

test('only a verified self move can supply a literal directory change; no tool becomes permitted', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-input-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const directory = 'a; $(touch unexpected)';
  mkdirSync(path.join(dir, directory));
  const event = { ...native, input: { directory, sessionID } };
  const session = sessionAt(dir);
  const { change } = sessionMove(event, session);
  assert.deepEqual(change.to, { text: path.join(dir, directory), dynamic: false });
  assert.equal(change.shown, 'session move');
  for (const tool of ['execute', 'unknown', native.tool]) assert.equal(standardToolName(tool), null);
  for (const patch of [{ tool: 'execute' }, { tool: 'unknown' }, { codemode: false }, { info: {} },
    { info: { name: 'move', options: { namespace: 'opencode' } } }, { sessionID: '' },
    { input: { directory, sessionID: 'ses_other' } }, { input: { directory, sessionID: null } },
    ...[undefined, null, '', 'missing', 'missing/..', '~', 'remote:/path', 12].map(value => ({ input: { directory: value } }))]) {
    assert.match(sessionMove({ ...event, ...patch }, session).refusal, /^Blocked:/u);
  }
  for (const invalid of [null, { id: 'ses_other' }, { id: sessionID }, sessionAt('.')]) {
    assert.match(sessionMove(event, invalid).refusal, /^Blocked:/u);
  }
});

test('a link followed by .. cannot substitute a different existing destination', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-link-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'other/child'), { recursive: true });
  symlinkSync('other/child', path.join(dir, 'link'));
  const directory = 'link/..';
  assert.equal(path.resolve(dir, directory), dir);
  assert.equal(realpathSync.native(`${dir}/${directory}`), path.join(dir, 'other'));
  assert.match(sessionMove({ ...native, input: { directory } }, sessionAt(dir)).refusal, /^Blocked:/u);
});

test('a symlinked session origin fails even for a canonical absolute target', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-origin-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'link');
  symlinkSync(dir, link);
  const event = { ...native, input: { directory: dir } };
  assert.ok(sessionMove(event, sessionAt(dir)).change);
  assert.match(sessionMove(event, sessionAt(link)).refusal, /^Blocked:/u);
});

test('direct replay distinguishes a verified destination from a missing one', async t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-direct-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const row = { ...native, name: 'move', namespace: 'opencode.session', directory };
  await verifyDirect({ ...row, input: { directory: '.' } });
  await assert.rejects(verifyDirect({ ...row, input: { directory: 'missing' } }), assert.AssertionError);
});

test('a private probe under a guarded checkout sees only its own destination as guarded', t => {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-test-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', parent], { cwd: parent, env: { PATH: process.env.PATH, HOME: parent, GIT_CONFIG_NOSYSTEM: '1' } });
  mkdirSync(path.join(parent, '.aidrian'));
  writeFileSync(path.join(parent, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { mainCheckout: { guard: true } } }));
  const dir = mkdtempSync(path.join(parent, 'private-'));
  const inherited = { GIT_DIR: path.join(parent, '.git'), GIT_WORK_TREE: parent, GIT_CONFIG_COUNT: 'invalid' };
  for (const [key, value] of Object.entries(inherited)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const project = prepare(dir);
  const { start, target, env } = project;
  assert.equal(stateDir(findProject(start), { env }), path.join(dir, 'state/aidrian/probe'));
  assert.equal(env.GIT_CEILING_DIRECTORIES, parent);
  for (const key of Object.keys(inherited)) assert.equal(env[key], undefined);

  // OpenCode 2.6.4 standalone, 2026-12-19. Session id and both absolute paths replaced.
  const at = directory => ({ version: '2.6.4', sessionID, root: sessionID, agent: null,
    location: directory, directory, base: directory, cwd: directory });
  const rows = [
    { ...at(start), tool: 'execute', name: 'execute', codemode: false,
      input: { code: 'return await tools.opencode.session.move({directory:"../target"})' } },
    { ...at(start), tool: 'opencode_session_move', name: 'move', namespace: 'opencode.session',
      codemode: true, input: { directory: '../target' } },
    { ...at(target), tool: 'shell', name: 'shell', codemode: false, input: { command: 'pwd -P' } },
    { ...at(target), tool: 'execute', name: 'execute', codemode: false,
      input: { code: 'return await tools.opencode.session.move({directory:"../start"})' } },
    { ...at(target), tool: 'opencode_session_move', name: 'move', namespace: 'opencode.session',
      codemode: true, input: { directory: '../start' } },
    { ...at(start), tool: 'shell', name: 'shell', codemode: false, input: { command: 'pwd -P' } },
  ];
  for (const row of [rows[1], rows[4]]) {
    row.translation = sessionMove({ ...native, input: row.input }, sessionAt(row.directory));
  }
  const results = [{ tool_call_id: 'call_0', content: JSON.stringify({ sessionID, directory: target }) },
    { tool_call_id: 'call_1', content: `${target}\n` },
    { tool_call_id: 'call_2', content: JSON.stringify({ sessionID, directory: start }) },
    { tool_call_id: 'call_3', content: `${start}\n` }];
  verify(rows, results, project);
  // OpenCode 2.7.0 standalone with the merge guards, 2026-12-30: the outer execute ran, the bridge refused the inner
  // move, and Code Mode handed the program's thrown refusal back as the call's result. Paths replaced.
  const blocked = [rows[0], { ...rows[1], translation: undefined }, rows[5]];
  const replies = [{ tool_call_id: 'call_0',
    content: 'Error: Blocked: aidrian cannot check all permissions for an OpenCode session move.\n    at <program>:1:14' },
  { tool_call_id: 'call_1', content: `${start}\n` }];
  verifyRefusal(blocked, replies, start);
  const current = row => ({ ...row, version: '2.7.0' });
  verify(rows.map(current), results, project);
  verifyRefusal(blocked.map(current), replies, start);
  assert.throws(() => verify(rows.with(1, current(rows[1])), results, project));
  assert.throws(() => verifyRefusal(blocked.with(1, current(blocked[1])), replies, start), 'one row of another version');
  assert.throws(() => verifyRefusal([rows[0], rows[5]], replies, start), 'the inner move never reached the hook');
  assert.throws(() => verifyRefusal([rows[0], { ...rows[1], codemode: false }, rows[5]], replies, start), 'the move out of code mode');
  assert.throws(() => verifyRefusal([rows[0], rows[2], rows[5]], replies, start), 'a shell where the move was');
  assert.throws(() => verifyRefusal([rows[0], rows[1], rows[2]], replies, start), 'the next shell in the target');
  const unknown = { tool_call_id: 'call_0', content: JSON.stringify({ error: {
    message: 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.' } }) };
  assert.throws(() => verifyRefusal(blocked, [unknown, replies[1]], start), 'the wrapper refused, the round-1 shape');
  assert.throws(() => verifyRefusal(blocked, [results[0], replies[1]], start), 'the move ran');
  assert.throws(() => verifyRefusal(blocked, [replies[0], results[1]], start), 'the shell moved');
  for (const [index, change] of [[1, { namespace: 'opencode' }], [2, { root: 'ses_other' }], [2, { cwd: start }]]) {
    const changed = structuredClone(rows);
    Object.assign(changed[index], change);
    assert.throws(() => verify(changed, results, project), assert.AssertionError);
  }
  results[1].content = start;
  assert.throws(() => verify(rows, results, project), assert.AssertionError);
});
