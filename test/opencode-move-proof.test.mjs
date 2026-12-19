import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verify } from '../scripts/opencode-move-proof.mjs';
import { sessionMove } from '../plugins/aidrian/lib/hosts/opencode-move.mjs';
import { standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { afterChanges } from '../plugins/aidrian/lib/rules/main-checkout/directory-change.mjs';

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

test('a move has no guard route, but the next shell supplies the guarded destination', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'move-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const start = path.join(dir, 'start');
  const target = path.join(dir, 'target');
  mkdirSync(start);
  execFileSync('git', ['init', '-q', target]);
  mkdirSync(path.join(target, '.aidrian'));
  writeFileSync(path.join(target, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { mainCheckout: { guard: true } } }));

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
  const inside = path.join(target, 'inside');
  mkdirSync(inside);
  const { change } = sessionMove({ ...native, input: { directory: 'inside' } }, sessionAt(target));
  assert.deepEqual(afterChanges([change]), { at: [inside, target], cd: null,
    last: { shown: 'session move', dests: [inside] } });
  const results = [{ tool_call_id: 'call_0', content: JSON.stringify({ sessionID, directory: target }) },
    { tool_call_id: 'call_1', content: `${target}\n` },
    { tool_call_id: 'call_2', content: JSON.stringify({ sessionID, directory: start }) },
    { tool_call_id: 'call_3', content: `${start}\n` }];
  verify(rows, results, start, target);
  for (const [index, change] of [[1, { namespace: 'opencode' }], [2, { root: 'ses_other' }], [2, { cwd: start }]]) {
    const changed = structuredClone(rows);
    Object.assign(changed[index], change);
    assert.throws(() => verify(changed, results, start, target), assert.AssertionError);
  }
  results[1].content = start;
  assert.throws(() => verify(rows, results, start, target), assert.AssertionError);
});
