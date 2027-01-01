// The cockpit's prompt cache lifetime for a Claude reply, read from the local Claude transcript
// (plugins/aidrian-opencode-mod/claude-transcript.mjs): where the transcript is found, how much of it is read, and
// the failures it names.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { claudeConfigDirs, claudeTranscripts, NOT_FOUND, NOT_IN_TRANSCRIPT, NOT_RECORDED, NO_ROW, STORED_UNREADABLE, UNREADABLE } from '../plugins/aidrian-opencode-mod/claude-transcript.mjs';
import { transcriptKey } from '../plugins/aidrian-opencode-mod/meter.mjs';

const row = (uuid, ttl) => JSON.stringify({
  type: 'assistant', uuid, requestId: `req-${uuid}`, isSidechain: false, promptCacheRequested: ttl,
  message: { id: `msg-${uuid}`, usage: { cache_creation: { ephemeral_1h_input_tokens: ttl === '1h' ? 10 : 0, ephemeral_5m_input_tokens: ttl === '5m' ? 10 : 0 } } },
});

function configDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'claude-config-'));
  for (const [name, lines] of Object.entries(files)) {
    const folder = path.join(dir, 'projects', `-work-${name.split('.')[0]}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, name), `${lines.join('\n')}\n`);
  }
  return dir;
}

// Counts what each lookup and read touched, so the test can prove a memo and a bounded read.
function countingFs() {
  const counts = { readdir: 0, reads: [] };
  return {
    counts,
    fs: {
      readdir: (...args) => { counts.readdir++; return readdir(...args); },
      stat,
      open: async (...args) => {
        const handle = await open(...args);
        const read = handle.read.bind(handle);
        handle.read = (buffer, offset, length, position) => { counts.reads.push(length); return read(buffer, offset, length, position); };
        return handle;
      },
    },
  };
}

test('a reply names its transcript row, and only a plain session ID is looked up', () => {
  assert.equal(transcriptKey({ content: [{ native: { sessionID: 's1', messageID: 'r1' } }, { native: { sessionID: 's1', messageID: 'r2' } }] }), 's1 r2');
  assert.equal(transcriptKey({ content: [{ type: 'text' }], native: { sessionID: 's1', messageID: 'r0' } }), 's1 r0');
  for (const native of [{}, { sessionID: 's1' }, { sessionID: '../x', messageID: 'r' }, { sessionID: 's/1', messageID: 'r' }, { sessionID: 's1', messageID: 'a b' }]) {
    assert.equal(transcriptKey({ content: [{ native }] }), null, JSON.stringify(native));
  }
  assert.equal(transcriptKey(undefined), null);
});

test('the config folders are CLAUDE_CONFIG_DIR, ~/.claude, then the option, each once', () => {
  assert.deepEqual(claudeConfigDirs(['~/.claude-b', '/c', 7, '/c'], { CLAUDE_CONFIG_DIR: '/a' }, '/users/home'), ['/a', '/users/home/.claude', '/users/home/.claude-b', '/c']);
  assert.deepEqual(claudeConfigDirs(undefined, {}, '/users/home'), ['/users/home/.claude']);
});

test('the lifetime is read from the session`s own transcript, in any config folder, searched again for each new reply', async () => {
  const first = configDir({ 'root-session.jsonl': [row('r1', '1h')] });
  const rotated = configDir({ 'child-session.jsonl': [row('c1', '5m')] });
  const { counts, fs } = countingFs();
  const reader = claudeTranscripts({ dirs: () => [first, rotated], fs });

  assert.deepEqual(await reader.lifetime('root-session r1'), { key: 'root-session r1', ttl: 3_600_000 });
  assert.deepEqual(await reader.lifetime('child-session c1'), { key: 'child-session c1', ttl: 300_000 }, 'a child session uses its own transcript, under the rotated folder');

  const scanned = counts.readdir;
  assert.deepEqual(await reader.lifetime('root-session r1'), { key: 'root-session r1', ttl: 3_600_000 });
  assert.equal(counts.readdir, scanned, 'a reply already measured is not read again');
  const reads = counts.reads.length;
  writeFileSync(path.join(first, 'projects', '-work-root-session', 'root-session.jsonl'), `${[row('r1', '1h'), row('r2', '5m')].join('\n')}\n`);
  assert.deepEqual(await reader.lifetime('root-session r2'), { key: 'root-session r2', ttl: 300_000 });
  assert.ok(counts.readdir > scanned, 'the next reply searches every copy again, with no path kept from the last');
  assert.equal(counts.reads.length, reads + 1, 'and reads it once');
});

test('a failed read names what failed, and is tried again at the next ask', async () => {
  const dir = configDir({ 'sess.jsonl': [row('r1', '1h'), JSON.stringify({ type: 'assistant', uuid: 'bare', message: { id: 'm' } })] });
  const reader = claudeTranscripts({ dirs: () => [dir] });
  assert.deepEqual(await reader.lifetime('gone r1'), { key: 'gone r1', failure: NOT_FOUND }, 'a missing file names the failed read');
  assert.deepEqual(await reader.lifetime('sess missing'), { key: 'sess missing', failure: NOT_IN_TRANSCRIPT });
  assert.deepEqual(await reader.lifetime('sess bare'), { key: 'sess bare', failure: NOT_RECORDED });
  assert.deepEqual(await claudeTranscripts({ dirs: () => ['/nonexistent/claude'] }).lifetime('sess r1'), { key: 'sess r1', failure: NOT_FOUND });
  assert.deepEqual(await reader.lifetime('../sess r1'), { key: '../sess r1', failure: NOT_FOUND }, 'a key no reply could give reads nothing');

  writeFileSync(path.join(dir, 'projects', '-work-sess', 'sess.jsonl'), `${[row('r1', '1h'), row('late', '5m')].join('\n')}\n`);
  assert.deepEqual(await reader.lifetime('sess late'), { key: 'sess late', ttl: 300_000 }, 'a reply not yet written is found once it is');
});

test('a Claude reply with no live row is resolved through its stored copy, and each failure is named', async () => {
  const dir = configDir({ 'claude-session.jsonl': [row('row-7', '1h')] });
  const asked = [];
  // The stored copy, as the server returns it: its text part carries `native`.
  const stored = { id: 'msg_text', model: { providerID: 'claude-agent' }, content: [{ type: 'text', text: 'done', native: { sessionID: 'claude-session', messageID: 'row-7' } }] };
  const storedReply = async (session, message) => {
    asked.push([session, message]);
    if (message === 'msg_text') return stored;
    if (message === 'msg_bare') return { ...stored, content: [{ type: 'text', text: 'done' }] };
    throw new Error('404');
  };
  const reader = claudeTranscripts({ dirs: () => [dir], storedReply });
  assert.deepEqual(await reader.lifetime('stored msg_text', 0, 'ses_opencode'), { key: 'stored msg_text', ttl: 3_600_000 }, 'the answer keeps the key it was asked for');
  assert.deepEqual(asked, [['ses_opencode', 'msg_text']]);
  await reader.lifetime('stored msg_text', 1, 'ses_opencode');
  assert.equal(asked.length, 1, 'the row a stored reply names is kept, so a refresh rereads only the transcript');

  assert.deepEqual(await reader.lifetime('stored msg_bare', 0, 'ses_opencode'), { key: 'stored msg_bare', failure: NO_ROW });
  assert.deepEqual(await reader.lifetime('stored msg_gone', 0, 'ses_opencode'), { key: 'stored msg_gone', failure: STORED_UNREADABLE });
  assert.deepEqual(await reader.lifetime('stored ../x', 0, 'ses_opencode'), { key: 'stored ../x', failure: STORED_UNREADABLE });
  assert.deepEqual(await claudeTranscripts({ dirs: () => [dir] }).lifetime('stored msg_text', 0, 'ses_opencode'), { key: 'stored msg_text', failure: STORED_UNREADABLE }, 'with no stored read there is no answer to pass off');
});

test('clocks that ask for one stored reply at once share one server read, and a failed one is tried again later', async () => {
  const dir = configDir({ 'claude-session.jsonl': [row('row-7', '1h')] });
  const stored = { id: 'msg_text', content: [{ type: 'text', native: { sessionID: 'claude-session', messageID: 'row-7' } }] };
  let calls = 0;
  let fail = true;
  const owed = [];
  const storedReply = () => {
    calls++;
    return new Promise((resolve, reject) => owed.push(() => (fail ? reject(new Error('503')) : resolve(stored))));
  };
  const reader = claudeTranscripts({ dirs: () => [dir], storedReply });
  const settle = () => { while (owed.length) owed.shift()(); };

  // The sidebar and the detailed cockpit mount together, and the server fails: both clocks say the same thing.
  const failed = [reader.lifetime('stored msg_text', 0, 'ses_opencode'), reader.lifetime('stored msg_text', 0, 'ses_opencode')];
  settle();
  assert.deepEqual(await Promise.all(failed), [{ key: 'stored msg_text', failure: STORED_UNREADABLE }, { key: 'stored msg_text', failure: STORED_UNREADABLE }]);
  assert.equal(calls, 1, 'the two clocks shared one server read');

  // The failure was dropped, so the next ask reads again, once for both clocks.
  fail = false;
  const measured = [reader.lifetime('stored msg_text', 0, 'ses_opencode'), reader.lifetime('stored msg_text', 0, 'ses_opencode')];
  settle();
  assert.deepEqual(await Promise.all(measured), [{ key: 'stored msg_text', ttl: 3_600_000 }, { key: 'stored msg_text', ttl: 3_600_000 }]);
  assert.equal(calls, 2);
});

test('a copy that passes stat but cannot be opened hands over to the next copy, at the first read and after it', async () => {
  const first = configDir({ 'sess.jsonl': [row('r1', '1h')] });
  const second = configDir({ 'sess.jsonl': [row('r1', '5m')] });
  const locked = new Set();
  const fsWithLocks = {
    readdir, stat,
    open: (file, ...rest) => (locked.has(file) ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) : open(file, ...rest)),
  };
  const firstCopy = path.join(first, 'projects', '-work-sess', 'sess.jsonl');
  const secondCopy = path.join(second, 'projects', '-work-sess', 'sess.jsonl');

  locked.add(firstCopy);
  const reader = claudeTranscripts({ dirs: () => [first, second], fs: fsWithLocks });
  assert.deepEqual(await reader.lifetime('sess r1', 0), { key: 'sess r1', ttl: 300_000 }, 'the second root answers when the first copy cannot be opened');

  // The copy that answered goes unreadable before a refresh: the search goes on to the copy that still opens.
  locked.delete(firstCopy);
  locked.add(secondCopy);
  assert.deepEqual(await reader.lifetime('sess r1', 1), { key: 'sess r1', ttl: 3_600_000 });

  locked.add(firstCopy);
  assert.deepEqual(await reader.lifetime('sess r1', 2), { key: 'sess r1', failure: UNREADABLE }, 'unreadable only when no copy could be read');
});

test('a readable copy that lacks the reply hands over to the next, and not in transcript comes only after every copy', async () => {
  const active = configDir({ 'sess.jsonl': [row('r1', '1h')] });
  const backup = configDir({ 'sess.jsonl': [row('r1', '1h')] });
  const activeCopy = path.join(active, 'projects', '-work-sess', 'sess.jsonl');
  const locked = new Set([activeCopy]);
  const fsWithLocks = {
    readdir, stat,
    open: (file, ...rest) => (locked.has(file) ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) : open(file, ...rest)),
  };
  const reader = claudeTranscripts({ dirs: () => [active, backup], fs: fsWithLocks });
  assert.deepEqual(await reader.lifetime('sess r1', 0), { key: 'sess r1', ttl: 3_600_000 }, 'the backup answers while the active copy is locked');

  // The active copy is readable again and gets a new reply; the backup stays readable but falls behind.
  locked.delete(activeCopy);
  writeFileSync(activeCopy, `${[row('r1', '1h'), row('r2', '5m')].join('\n')}\n`);
  assert.deepEqual(await reader.lifetime('sess r2', 0), { key: 'sess r2', ttl: 300_000 }, 'a new reply is found in the active copy, not refused by the backup');
  assert.deepEqual(await reader.lifetime('sess r2', 1), { key: 'sess r2', ttl: 300_000 }, 'and at a refresh');

  // In either order of the roots, a copy that lacks the row is passed over.
  assert.deepEqual(await claudeTranscripts({ dirs: () => [backup, active] }).lifetime('sess r2', 0), { key: 'sess r2', ttl: 300_000 });

  // Only once every copy was tried is the reply not in the transcript, and that outranks a copy that could not be read.
  assert.deepEqual(await reader.lifetime('sess r9', 0), { key: 'sess r9', failure: NOT_IN_TRANSCRIPT });
  locked.add(activeCopy);
  assert.deepEqual(await reader.lifetime('sess r2', 2), { key: 'sess r2', failure: NOT_IN_TRANSCRIPT }, 'a readable copy without the row is more specific than a locked one');
});

test('a written bucket in any copy wins over a copy that holds only the requested lifetime, or none', async () => {
  const reply = (extra) => JSON.stringify({ type: 'assistant', uuid: 'r1', requestId: 'req-r1', message: { id: 'msg-r1', usage: {} }, ...extra });
  const requestedOnly = reply({ promptCacheRequested: '1h' });
  const written = reply({ promptCacheRequested: '1h', message: { id: 'msg-r1', usage: { cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 40 } } } });
  const bare = reply({});
  const copies = (...lines) => lines.map(line => configDir({ 'sess.jsonl': [line] }));

  assert.deepEqual(await claudeTranscripts({ dirs: () => copies(requestedOnly, written) }).lifetime('sess r1'), { key: 'sess r1', ttl: 300_000 }, 'the second copy`s write, not the first copy`s request');
  assert.deepEqual(await claudeTranscripts({ dirs: () => copies(bare, written) }).lifetime('sess r1'), { key: 'sess r1', ttl: 300_000 }, 'a copy with no lifetime hands over too');
  assert.deepEqual(await claudeTranscripts({ dirs: () => copies(requestedOnly, requestedOnly.replace('"1h"', '"5m"')) }).lifetime('sess r1'), { key: 'sess r1', ttl: 3_600_000 }, 'with no write anywhere, the first requested lifetime');
  assert.deepEqual(await claudeTranscripts({ dirs: () => copies(bare, requestedOnly) }).lifetime('sess r1'), { key: 'sess r1', ttl: 3_600_000 });
  assert.deepEqual(await claudeTranscripts({ dirs: () => copies(bare, row('other', '1h')) }).lifetime('sess r1'), { key: 'sess r1', failure: NOT_RECORDED }, 'a row with no lifetime outranks a copy that lacks the row');
});

test('a refresh reads a kept lifetime again, once for every view that asks at the new refresh', async () => {
  const dir = configDir({ 'fresh.jsonl': [row('r1', '1h')] });
  const file = path.join(dir, 'projects', '-work-fresh', 'fresh.jsonl');
  const { counts, fs } = countingFs();
  const reader = claudeTranscripts({ dirs: () => [dir], fs });
  assert.deepEqual(await reader.lifetime('fresh r1', 0), { key: 'fresh r1', ttl: 3_600_000 });
  assert.deepEqual(await reader.lifetime('fresh r1', 0), { key: 'fresh r1', ttl: 3_600_000 });
  assert.equal(counts.reads.length, 1, 'the same refresh reads once');

  // The transcript is rewritten, and Refresh cockpit bumps the count: two mounted views ask at the new count.
  writeFileSync(file, `${row('r1', '5m')}\n`);
  const [sidebar, agentRow] = await Promise.all([reader.lifetime('fresh r1', 1), reader.lifetime('fresh r1', 1)]);
  assert.deepEqual(sidebar, { key: 'fresh r1', ttl: 300_000 }, 'the refresh reread the transcript');
  assert.deepEqual(agentRow, sidebar);
  assert.equal(counts.reads.length, 2, 'both views shared one reread');
  assert.deepEqual(await reader.lifetime('fresh r1', 0), { key: 'fresh r1', ttl: 300_000 }, 'an older count never brings the old answer back');
});

test('a root that cannot be read is named unreadable, never not found, and the other roots are still searched', async () => {
  const denied = (error = Object.assign(new Error('denied'), { code: 'EACCES' })) => Promise.reject(error);
  const good = configDir({ 'sess.jsonl': [row('r1', '1h')] });
  const lockedRoot = '/locked/claude';
  // readdir of one root is refused; the other root holds the transcript.
  const fsWithLockedRoot = { open, stat, readdir: (dir, options) => (dir.startsWith(lockedRoot) ? denied() : readdir(dir, options)) };
  assert.deepEqual(await claudeTranscripts({ dirs: () => [lockedRoot, good], fs: fsWithLockedRoot }).lifetime('sess r1'), { key: 'sess r1', ttl: 3_600_000 });
  assert.deepEqual(await claudeTranscripts({ dirs: () => [lockedRoot, '/nonexistent/claude'], fs: fsWithLockedRoot }).lifetime('sess r1'), { key: 'sess r1', failure: UNREADABLE });

  // A candidate file that cannot be examined is a failed read too.
  const fsWithLockedFile = { open, readdir, stat: (file) => (file.endsWith('sess.jsonl') ? denied() : stat(file)) };
  assert.deepEqual(await claudeTranscripts({ dirs: () => [good], fs: fsWithLockedFile }).lifetime('sess r1'), { key: 'sess r1', failure: UNREADABLE });

  // A root that is not there, or not a folder, stays not found.
  const notFolder = path.join(good, 'projects', '-work-sess', 'sess.jsonl');
  assert.deepEqual(await claudeTranscripts({ dirs: () => ['/nonexistent/claude', notFolder] }).lifetime('sess r1'), { key: 'sess r1', failure: NOT_FOUND });
});

test('only the end of the transcript is read, and a wider end once when the reply is not in it', async () => {
  const filler = JSON.stringify({ type: 'user', uuid: 'u', message: { content: 'x'.repeat(4000) } });
  const dir = configDir({ 'big.jsonl': [row('early', '1h'), ...Array(40).fill(filler), row('late', '5m')] });
  const { counts, fs } = countingFs();
  const reader = claudeTranscripts({ dirs: () => [dir], fs, tailBytes: 8192, wideTailBytes: 262_144 });
  assert.deepEqual(await reader.lifetime('big late'), { key: 'big late', ttl: 300_000 });
  assert.deepEqual(counts.reads, [8192], 'the newest reply is in the tail');
  assert.deepEqual(await reader.lifetime('big early'), { key: 'big early', ttl: 3_600_000 });
  assert.deepEqual(counts.reads, [8192, 8192, (await stat(path.join(dir, 'projects', '-work-big', 'big.jsonl'))).size], 'an older reply takes one wider read');
});

test('a tail that holds the reply but not its request`s write reads wider before it settles for the requested value', async () => {
  const filler = JSON.stringify({ type: 'user', uuid: 'u', message: { content: 'x'.repeat(4000) } });
  const usage = (buckets) => ({ id: 'msg-shared', usage: buckets ? { cache_creation: buckets } : {} });
  // One request, two rows: the first holds the five-minute write, the second, the reply's own row, only asks for 1h.
  const write = JSON.stringify({ type: 'assistant', uuid: 'w', requestId: 'req-shared', promptCacheRequested: '1h', message: usage({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 50 }) });
  const target = JSON.stringify({ type: 'assistant', uuid: 't', requestId: 'req-shared', promptCacheRequested: '1h', message: usage() });
  const dir = configDir({ 'split.jsonl': [write, ...Array(10).fill(filler), target] });
  const { counts, fs } = countingFs();
  const reader = claudeTranscripts({ dirs: () => [dir], fs, tailBytes: 8192, wideTailBytes: 262_144 });
  assert.deepEqual(await reader.lifetime('split t'), { key: 'split t', ttl: 300_000 }, 'the written bucket, not the requested hour');
  assert.equal(counts.reads.length, 2, 'one tail read, then one wider read');

  // Where the wider read also finds no write, the requested value stands.
  const asked = configDir({ 'asked.jsonl': [...Array(10).fill(filler), target] });
  assert.deepEqual(await claudeTranscripts({ dirs: () => [asked], tailBytes: 8192 }).lifetime('asked t'), { key: 'asked t', ttl: 3_600_000 });
});
