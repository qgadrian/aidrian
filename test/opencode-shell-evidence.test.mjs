import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { callOf } from '../plugins/aidrian/opencode/call.mjs';
import { shellEvidence } from '../scripts/opencode-shell-evidence.mjs';

const agent = 'ses_child';
const root = 'ses_root';
const shellID = 'sh_job';
const cwd = '/project/child';
const command = 'npm test';
const pid = 123;
const turn = 'msg_start';
const messageID = 'msg_assistant';
const callID = 'call-1';

function fixture(exit = 0) {
  const info = { id: shellID, cwd, pid, command, status: 'running',
    metadata: { sessionID: agent, callID, background: true } };
  const event = { sessionID: agent, tool: 'shell', id: callID, messageID, status: 'completed',
    input: { command, background: true }, result: {
      metadata: { status: 'running', shellID, pid },
      output: { shellID, pid, exitCode: null, output: 'private' },
    } };
  return {
    start: { type: 'shell.created', data: { info } },
    after: { root, agent, turn, cwd, event },
    end: { type: 'shell.exited', data: { id: shellID, status: 'exited', exit } },
  };
}

function feed(helper, rows, order = ['start', 'after', 'end']) {
  return order.map(key => key === 'after' ? helper.after(rows.after) : helper.observe(rows[key])).filter(Boolean);
}

test('all six delivery orders yield the same original child scope once, with no result text', () => {
  for (const exit of [0, 7]) {
    const rows = fixture(exit);
    for (const first of Object.keys(rows)) {
      const rest = Object.keys(rows).filter(key => key !== first);
      for (const order of [[first, ...rest], [first, ...rest.reverse()]]) {
        const helper = shellEvidence();
        assert.deepEqual(feed(helper, rows, order), [{
          agent, root, cwd, turn, messageID, command, pid, callID, shellID, exitCode: exit,
        }]);
        assert.deepEqual(feed(helper, rows), []);
      }
    }
  }
});

test('only a matched live launch is pending; a kill precludes even a conflicting zero exit', () => {
  for (const extra of [{ exit: 0 }, {}]) {
    const helper = shellEvidence();
    const rows = fixture();
    helper.observe(rows.start);
    assert.equal(helper.pending(shellID), undefined);
    helper.after(rows.after);
    assert.deepEqual(helper.pending(shellID), { root, agent, shellID, pid, cwd, command, turn, callID, messageID });
    assert.equal(helper.observe({ type: 'shell.exited', data: { id: shellID, status: 'killed', ...extra } }), undefined);
    assert.equal(helper.pending(shellID), undefined);
    assert.equal(helper.observe(rows.end), undefined);
  }
});

test('scope is captured at launch without retaining the event or reading output', () => {
  const rows = fixture();
  const helper = shellEvidence();
  Object.defineProperty(rows.after.event.result.output, 'output', { get() { assert.fail(); } });
  helper.after(rows.after);
  rows.after.turn = 'msg_resume';
  rows.after.cwd = '/other';
  rows.after.event.input.command = 'other';
  const [result] = feed(helper, rows, ['end', 'start']);
  assert.equal(result.turn, turn);
  assert.equal(result.cwd, cwd);
  assert.equal(result.command, command);
});

test('callOf verifies the exact assistant request and resolves the original workdir', async () => {
  const history = [{ type: 'user', id: turn }, { type: 'assistant', id: messageID,
    content: [{ type: 'tool', id: callID, name: 'shell' }] }];
  const runner = { events: { SubagentStop: 'experimental.idle' }, roots: new Map(), folders: new Map(),
    context: { session: {
      get: ({ sessionID }) => ({ id: sessionID, parentID: sessionID === agent ? root : undefined,
        location: { directory: path.dirname(import.meta.dirname) } }),
      context: () => history,
    } } };
  const rows = fixture();
  const { event } = rows.after;
  event.input.workdir = 'test';
  rows.start.data.info.cwd = import.meta.dirname;
  rows.after = await callOf(runner, { name: 'Bash', event });
  const [result] = feed(shellEvidence(), rows);
  assert.equal(result?.turn, turn);
  assert.equal(result.cwd, import.meta.dirname);
  history.push({ type: 'user', id: 'msg_resume' });
  rows.after = await callOf(runner, { name: 'Bash', event });
  assert.deepEqual(feed(shellEvidence(), rows), []);
});

test('missing or contradictory launch and exit metadata cannot prove completion', () => {
  for (const [field, values] of Object.entries({
    'start.data.info.metadata.sessionID': [root, undefined],
    'start.data.info.metadata.callID': ['other', null],
    'start.data.info.metadata.background': [false],
    'start.data.info.status': ['exited'],
    'start.data.info.command': ['other'],
    'start.data.info.cwd': ['/other'],
    'start.data.info.pid': [456],
    'after.root': [agent, 'bad'],
    'after.agent': [null, root],
    'after.turn': [null, 'msg_../bad', messageID],
    'after.event.messageID': [undefined],
    'after.event.sessionID': [root],
    'after.event.tool': ['bash'],
    'after.event.status': ['failed'],
    'after.event.input.background': [false],
    'after.event.result.metadata.status': ['completed'],
    'after.event.result.output.pid': [456],
    'after.event.result.output.shellID': ['sh_other'],
    'after.event.result.output.exitCode': [0, undefined],
    'end.data.id': ['sh_other'],
    'end.data.sessionID': [root],
    'end.data.status': ['timeout', 'killed', undefined],
    'end.data.exit': [undefined, null, '0', -1, 0.1, Infinity, Number.MAX_SAFE_INTEGER + 1],
  })) {
    for (const value of values) {
      const rows = fixture();
      const parts = field.split('.');
      const key = parts.pop();
      parts.reduce((obj, part) => obj[part], rows)[key] = value;
      assert.deepEqual(feed(shellEvidence(), rows), [], field);
    }
  }
});

test('even matching malformed identifiers and relative directories fail closed', () => {
  for (const field of ['shell', 'owner', 'call', 'cwd']) {
    const { start, after, end } = fixture();
    const info = start.data.info;
    const { result } = after.event;
    if (field === 'shell') info.id = result.metadata.shellID = result.output.shellID = end.data.id = 'sh_../x';
    if (field === 'owner') info.metadata.sessionID = after.agent = after.event.sessionID = 'ses_';
    if (field === 'call') info.metadata.callID = after.event.id = 'bad id';
    if (field === 'cwd') info.cwd = after.cwd = '../child';
    assert.deepEqual(feed(shellEvidence(), { start, after, end }), []);
  }
});

test('duplicate components, conflicting shell IDs for one request and deletion prevent delivery', () => {
  for (const key of ['start', 'after', 'end']) {
    assert.deepEqual(feed(shellEvidence(), fixture(), [key, key, 'start', 'after', 'end']), []);
  }
  const helper = shellEvidence();
  const rows = fixture();
  helper.after(rows.after);
  const other = fixture();
  other.after.event.result.metadata.shellID = other.after.event.result.output.shellID = 'sh_other';
  helper.after(other.after);
  assert.deepEqual(feed(helper, rows, ['start', 'end']), []);
  for (const sessionID of [agent, root]) {
    for (const order of [[], ['start'], ['after'], ['end'], ['after', 'start']]) {
      const collector = shellEvidence();
      feed(collector, rows, order);
      collector.observe({ type: 'session.deleted', data: { sessionID } });
      assert.deepEqual(feed(collector, rows, Object.keys(rows).filter(key => !order.includes(key))), []);
    }
  }
});

test('a conflicting tool observation invalidates the first launch even when the second cannot enter', () => {
  for (const reason of ['malformed', 'consumed', 'full']) {
    const helper = shellEvidence();
    const rows = fixture();
    helper.after(rows.after);
    const other = fixture().after;
    other.event.result.metadata.shellID = other.event.result.output.shellID = 'sh_other';
    if (reason === 'malformed') other.event.result.metadata.pid = -1;
    if (reason === 'consumed') helper.observe({ type: 'shell.exited', data: { id: 'sh_other', status: 'timeout' } });
    if (reason === 'full') {
      for (let i = 0; i < 255; i++) helper.observe({ type: 'shell.exited', data: { id: `sh_${i}`, status: 'timeout' } });
    }
    helper.after(other);
    assert.deepEqual(feed(helper, rows, ['start', 'end']), [], reason);
  }
});

test('capacity pressure never reopens a consumed ID or admits an untracked shell', () => {
  const helper = shellEvidence();
  assert.equal(feed(helper, fixture()).length, 1);
  for (let i = 0; i < 300; i++) {
    helper.observe({ type: 'shell.exited', data: { id: `sh_${i}`, status: 'exited', exit: 0 } });
  }
  assert.deepEqual(feed(helper, fixture()), []);
  const rows = fixture();
  rows.start.data.info.id = rows.end.data.id = rows.after.event.result.metadata.shellID =
    rows.after.event.result.output.shellID = 'sh_new';
  rows.after.event.messageID = 'msg_new';
  assert.deepEqual(feed(helper, rows), []);
});

test('session deletion saturation discards pending launches and blocks later arrivals', () => {
  const helper = shellEvidence();
  const rows = fixture();
  feed(helper, rows, ['start', 'after']);
  for (let i = 0; i < 256; i++) {
    helper.observe({ type: 'session.deleted', data: { sessionID: `ses_${i}` } });
  }
  assert.deepEqual(feed(helper, rows, ['end']), []);
  assert.deepEqual(feed(helper, rows), []);
});
