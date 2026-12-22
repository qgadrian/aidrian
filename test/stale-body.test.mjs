// The stale body rule (docs/hooks.md#bash-rules): a `gh` post of a body file last changed before the session began is
// refused, on each host as its adapter tells the session's start, and a body this session or this command wrote passes.
// Payloads run through the Bash hook in this process (hook-call.mjs).

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { headObjects } from '../plugins/aidrian/lib/fs.mjs';
import { HOSTS, sessionStartedAt } from '../plugins/aidrian/lib/hosts/index.mjs';
import { bodyRead } from '../plugins/aidrian/lib/rules/github/pr-body.mjs';
import { check } from '../plugins/aidrian/lib/rules/github/stale-body.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-bash.mjs');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-stale-body-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const DIR = path.join(ROOT, 'app');
const STATE = path.join(ROOT, 'state');
mkdirSync(path.join(DIR, '.aidrian'), { recursive: true });
writeFileSync(path.join(DIR, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredSections: [] } }));
writeFileSync(path.join(DIR, 'body.md'), 'An earlier text.\n');
const CHANGED = Math.max(statSync(path.join(DIR, 'body.md')).mtimeMs, statSync(path.join(DIR, 'body.md')).ctimeMs);
// A session that began after the file changed, and before now: the clock passes the file's time first.
while (Date.now() <= CHANGED + 2) await setTimeout(1);
const HOUR = 60 * 60 * 1000;
const ENV = { PATH: process.env.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

// A UUID of version 7 made at `ms`, as Codex makes its session ids.
const uuid7 = (ms) => {
  const time = Math.floor(ms).toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7abc-8def-0123456789ab`;
};
let transcripts = 0;
function transcript(ms) {
  transcripts += 1;
  const file = path.join(ROOT, `transcript-${transcripts}.jsonl`);
  const rows = [{ type: 'permission-mode', permissionMode: 'default' }, { type: 'user', timestamp: new Date(ms).toISOString() }, { type: 'assistant', timestamp: new Date(ms + HOUR).toISOString() }];
  writeFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  return file;
}
// Each host's PreToolUse payload of a shell call in a session that began at `ms`, or whose start it does not tell with null.
const SHAPES = {
  'claude-code': { env: { CLAUDECODE: '1' }, payload: (ms) => ({ session_id: 's-claude', ...(ms === null ? {} : { transcript_path: transcript(ms) }) }) },
  codex: { env: {}, payload: (ms) => ({ turn_id: 't1', session_id: ms === null ? 'no-uuid' : uuid7(ms) }) },
  opencode: { env: {}, payload: (ms) => ({ opencode: { tool: 'shell', ...(ms === null ? {} : { started_at: Math.floor(ms) }) }, session_id: 'ses_1' }) },
};

test('a post of a body file older than the session is refused on each host, and one of this session passes', async () => {
  assert.deepEqual(Object.keys(SHAPES).sort(), HOSTS.map(({ id }) => id).sort());
  const command = 'gh pr comment 3 --body-file body.md';
  for (const [host, { env, payload }] of Object.entries(SHAPES)) {
    const run = (ms, fields = {}) => hookCall(HOOK, { env: { ...ENV, ...env }, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: DIR, ...payload(ms), ...fields }) });
    const now = Date.now();
    const refused = await run(now - 1);
    assert.equal(refused.status, 2, `${host}: ${refused.stderr}`);
    assert.match(refused.stderr, /^Blocked: the body file was last changed before this session began.*`body\.md` changed at /u, host);
    assert.equal((await run(now - 1, { agent_id: 'a1' })).status, 2, `${host}: a subagent's post`);
    assert.deepEqual([(await run(CHANGED - HOUR)).stderr, (await run(null)).stderr], ['', ''], `${host}: this session's file, and an unknown start`);
  }
  const [id] = readdirSync(path.join(STATE, 'aidrian/projects'));
  const rows = readFileSync(path.join(STATE, 'aidrian/projects', id, 'dispatch-log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual([...new Set(rows.filter((row) => row.event === 'hook_deny').map((row) => row.rule))], ['stale-body']);
});

const codex = (ms) => ({ turn_id: 't1', session_id: uuid7(ms) });
const run = (command, { began = Date.now() - 1, cwd = DIR } = {}) => check(command, { cwd, env: {}, input: codex(began) });

test('every post that takes a body file is read, and one that posts no file of the disk passes', () => {
  for (const command of ['gh pr create --title x --body-file body.md', 'gh pr edit 3 -F body.md', 'gh issue create --title x -F body.md', 'gh issue comment 3 --body-file=body.md',
    `cd ${DIR} && gh issue edit 3 -F body.md`, 'gh -R acme/notes pr comment 3 -F body.md', 'gh issue list; gh pr comment 3 -F body.md']) assert.match(run(command) ?? '', /^Blocked: the body file/u, command);
  for (const command of ["gh pr comment 3 --body 'text'", "gh pr comment 3 -F - <<'EOF'\ntext\nEOF", "cat > body.md <<'EOF' && gh pr comment 3 -F body.md\nnew text\nEOF",
    'cp body.md copy.md && gh pr comment 3 -F copy.md', 'gh pr comment 3 -F gone.md', 'gh pr create --help --body-file body.md', 'cat body.md']) assert.equal(run(command), null, command);
  assert.equal(run('gh pr comment 3 -F app/body.md', { cwd: ROOT }), null, 'outside a project');
  for (const command of [`cd ${DIR} && gh pr comment 3 -F body.md`, `env -C ${DIR} gh pr comment 3 -F body.md`]) {
    assert.match(run(command, { cwd: ROOT }) ?? '', /^Blocked: the body file/u, `from outside a project: ${command}`);
  }
  // The folder gh runs in is known only from the chain, or not at all: the file is still judged.
  const old = path.join(DIR, 'body.md');
  for (const command of [`git push && cd ${DIR} && gh pr comment 3 -F ${old}`, `git push && cd ${DIR} && gh pr comment 3 -F body.md`, `cd "$W" && gh pr comment 3 -F ${old}`, `cd ${DIR}; gh pr comment 3 -F ${old}`]) {
    assert.match(run(command) ?? '', /^Blocked: the body file/u, command);
  }
  // And there too, a body the line writes by a relative name is this command's own.
  for (const write of ['cp body.md copy.md', 'cp gone.md body.md', 'node gen.mjs body.md']) {
    assert.equal(run(`git push && cd ${DIR} && ${write} && gh pr comment 3 -F ${write.split(' ').at(-1)}`), null, write);
  }
  // The deny names what to do, and the copy it names is this command's own.
  assert.match(run('gh pr comment 3 -F body.md'), /`cat > body\.md <<'EOF' && gh …`.*`cp body\.md <new file> && gh pr comment … --body-file <new file>`/u);
});

test('a file moved or copied into place counts from then, whatever its modification time', () => {
  const file = path.join(DIR, 'moved.md');
  copyFileSync(path.join(DIR, 'body.md'), file);
  utimesSync(file, new Date(0), new Date(0));
  assert.ok(bodyRead({ bodyFile: { text: 'moved.md' } }, DIR).changedAt >= CHANGED, 'the status time');
});

test('a session start that cannot be told, or is still to come, is null', () => {
  const now = Date.now();
  const at = (host, input) => sessionStartedAt(input, { env: SHAPES[host].env, now });
  assert.equal(at('codex', codex(now - HOUR)), now - HOUR);
  assert.equal(at('codex', codex(now + HOUR)), null, 'a start to come');
  assert.equal(at('codex', { turn_id: 't', session_id: '0189f7a0-1111-4abc-8def-0123456789ab' }), null, 'a UUID of another version');
  assert.equal(at('opencode', { opencode: { started_at: 'x' } }), null);
  assert.equal(at('claude-code', { transcript_path: transcript(now - HOUR) }), now - HOUR);
  const bare = path.join(ROOT, 'bare.jsonl');
  writeFileSync(bare, '{"type":"permission-mode"}\nnot json\n');
  assert.deepEqual([at('claude-code', { transcript_path: bare }), at('claude-code', { transcript_path: path.join(ROOT, 'none') }), at('claude-code', {})], [null, null, null]);
  const throwing = [{ id: 'x', detect: () => true, capabilities: { sessionStartedAt: () => { throw new Error('no'); } } }];
  assert.equal(sessionStartedAt({}, { env: {}, hosts: throwing }), null);
  // Only whole lines of the head are read.
  assert.deepEqual(headObjects(bare, 10), []);
  assert.deepEqual(headObjects(bare, 30), [{ type: 'permission-mode' }]);
});
