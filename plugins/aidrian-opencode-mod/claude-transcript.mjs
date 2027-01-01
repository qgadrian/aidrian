// The prompt cache lifetime of a Claude reply, read from the local Claude transcript with no model call.
// OpenCode's `claude-agent` provider keeps only `tokens.cache: {read, write}` and drops the one-hour and five-minute
// split, but it stores each reply's Claude session and transcript row on the reply's content as `native`. The row is in
// `<config dir>/projects/<folder>/<session>.jsonl`, and the lifetime is read from it by the Claude mod's one reader.
// The cockpit loads this module through load.mjs at the first Claude reply it measures, so its start graph stays small,
// and asks for meter.mjs's `transcriptKey` of the reply, `<session> <row>`.
// docs/providers/opencode.md#context-meter-and-provider-usage.
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { replyCacheTtl } from '../aidrian-claude-mod/lib/cache-clock.mjs';
import { transcriptKey } from './meter.mjs';

// The end of the transcript read first, and the wider end read once when the reply's written bucket is not in it, as
// when large tool results were written after it or the request's write row was cut. Both are bounded: a transcript can run to hundreds of megabytes.
export const TAIL_BYTES = 65_536;
export const WIDE_TAIL_BYTES = 1_048_576;

// What the cockpit names when a read failed, so a failure is never shown as a lifetime.
export const NOT_FOUND = 'transcript not found';
export const NOT_IN_TRANSCRIPT = 'reply not in transcript';
export const UNREADABLE = 'transcript unreadable';
export const NOT_RECORDED = 'lifetime not recorded';
export const STORED_UNREADABLE = 'stored reply unreadable';
export const NO_ROW = 'reply names no transcript row';

const expand = (dir, home) => (dir === '~' ? home : dir.startsWith('~/') ? join(home, dir.slice(2)) : dir);

// The Claude config folders to look in, in order: `CLAUDE_CONFIG_DIR`, `~/.claude`, then the `claudeConfigDirs` option,
// since the provider can rotate accounts through `CLAUDE_CONFIG_DIR` and so write transcripts under another folder.
export function claudeConfigDirs(extra, env = process.env, home = homedir()) {
  const listed = [env?.CLAUDE_CONFIG_DIR, join(home, '.claude'), ...(Array.isArray(extra) ? extra : [])];
  return [...new Set(listed.filter(dir => typeof dir === 'string' && dir).map(dir => expand(dir, home)))];
}

const defaultFs = { open, readdir, stat };

// The errors that say a path is not there, as against one that could not be read.
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

async function readTail(fs, path, bytes) {
  const handle = await fs.open(path, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = new Uint8Array(length);
    await handle.read(buffer, 0, length, size - length);
    return { text: new TextDecoder().decode(buffer), whole: length === size };
  } finally {
    await handle.close();
  }
}

// One reader for the whole cockpit. `dirs` answers the config folders at each lookup. A measured lifetime is kept per
// key, so every view of the same reply shares one read and a view that asks again reads nothing; a failed read is kept
// for nothing and is tried again at the next ask, which a view makes only for a new reply or an explicit refresh, and a
// refresh reads a kept lifetime again. No path is kept: each read searches every copy, in one fixed order. `lifetime(key)`
// never rejects: it answers `{ key, ttl }` or `{ key, failure }`, stamped with the key it answers, so a caller can refuse
// an answer owed to an older reply.
//
// A `stored <message>` key is a Claude reply whose live copy names no transcript row. `storedReply(session, message)`
// reads that reply back from the OpenCode server, whose copy has `native` on its text parts, and the row it names is
// read as any other; the answer keeps the `stored` key it was asked for. The row a stored reply names is kept, since
// it never changes.
export function claudeTranscripts({ dirs, fs = defaultFs, tailBytes = TAIL_BYTES, wideTailBytes = WIDE_TAIL_BYTES, storedReply } = {}) {
  const measured = new Map();
  const rows = new Map();

  // Every copy of the session's transcript, each match under each root in the order `dirs` gives. A root or a candidate
  // that cannot be examined marks `seen.unreadable` and never stops the search of the others.
  async function* candidates(session, seen) {
    const missing = (error) => {
      if (!ABSENT.has(error?.code)) seen.unreadable = true;
    };
    for (const dir of dirs?.() ?? []) {
      const projects = join(dir, 'projects');
      let folders;
      try {
        folders = await fs.readdir(projects, { withFileTypes: true });
      } catch (error) {
        missing(error);
        continue;
      }
      for (const folder of folders) {
        if (!folder.isDirectory()) continue;
        const path = join(projects, folder.name, `${session}.jsonl`);
        try {
          if (!(await fs.stat(path)).isFile()) continue;
        } catch (error) {
          missing(error);
          continue;
        }
        yield path;
      }
    }
  }

  // The reply's lifetime from the end of one transcript. Throws when the file cannot be read.
  async function readCopy(path, reply) {
    let tail = await readTail(fs, path, tailBytes);
    let answer = replyCacheTtl(tail.text, reply);
    // A partial tail answers for certain only with a written bucket: the target row can be inside it while the row of
    // the same request that holds the write was cut, so anything less reads the wider end before it is concluded.
    if (answer.source !== 'written' && !tail.whole && wideTailBytes > tailBytes) {
      tail = await readTail(fs, path, wideTailBytes);
      answer = replyCacheTtl(tail.text, reply);
    }
    return answer;
  }

  // A copy with the server's written bucket for the reply answers. A copy that cannot be read, as a permission-denied
  // file that passed `stat`, that lacks the row, as a backup that fell behind, or that holds only the lifetime asked for
  // or none, hands over to the next. Once every copy was tried, the first requested lifetime answers, else the most
  // specific failure: a copy with the row but no lifetime, then one that lacks the row, then one that could not be
  // read, then not found, when every root answered that it has no copy.
  async function read(key) {
    const [session, reply] = key.split(' ');
    const seen = { unreadable: false, behind: false, unrecorded: false };
    let requested;
    for await (const path of candidates(session, seen)) {
      let answer;
      try {
        answer = await readCopy(path, reply);
      } catch {
        seen.unreadable = true;
        continue;
      }
      if (answer.source === 'written') return { key, ttl: answer.ttl };
      if (answer.source === 'requested') requested ??= answer.ttl;
      else if (answer.found) seen.unrecorded = true;
      else seen.behind = true;
    }
    if (requested !== undefined) return { key, ttl: requested };
    if (seen.unrecorded) return { key, failure: NOT_RECORDED };
    if (seen.behind) return { key, failure: NOT_IN_TRANSCRIPT };
    return { key, failure: seen.unreadable ? UNREADABLE : NOT_FOUND };
  }

  // The row a stored reply names. Clocks that ask for one reply at once share the server read in flight, so one reply
  // is read from the server once; a failed read is dropped, so the next ask tries again.
  function storedRow(session, message) {
    const kept = rows.get(message);
    if (kept) return kept;
    const answer = (async () => {
      let reply;
      try {
        reply = await storedReply?.(session, message);
      } catch {
        return { failure: STORED_UNREADABLE };
      }
      if (!reply || typeof reply !== 'object') return { failure: STORED_UNREADABLE };
      const row = transcriptKey(reply);
      return row === null ? { failure: NO_ROW } : { row };
    })().then(value => {
      if (!value.row && rows.get(message) === answer) rows.delete(message);
      return value;
    });
    rows.set(message, answer);
    if (rows.size > 256) rows.delete(rows.keys().next().value);
    return answer;
  }

  function lifetime(key, generation = 0, session) {
    if (typeof key === 'string' && key.startsWith('stored ')) {
      const message = key.slice('stored '.length);
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(message) || typeof session !== 'string' || !session) {
        return Promise.resolve({ key, failure: STORED_UNREADABLE });
      }
      return storedRow(session, message).then(({ row, failure }) =>
        (row ? rowLifetime(row, generation).then(answer => ({ ...answer, key })) : { key, failure }));
    }
    return rowLifetime(key, generation);
  }

  // `generation` is the cockpit's refresh count: a lifetime kept from an older one is read again, once for every view
  // that asks at the new count.
  function rowLifetime(key, generation = 0) {
    // Only a key `transcriptKey` would give is looked up, so no key can name a file outside `projects/`.
    const [sessionID, messageID] = typeof key === 'string' ? key.split(' ') : [];
    if (transcriptKey({ native: { sessionID, messageID } }) !== key) return Promise.resolve({ key, failure: NOT_FOUND });
    const kept = measured.get(key);
    if (kept && kept.generation >= generation) return kept.answer;
    // Views that ask for the same reply at once share the read in flight; only a lifetime is kept after it.
    const entry = { generation };
    entry.answer = read(key).catch(() => ({ key, failure: UNREADABLE })).then(value => {
      if (value.ttl === undefined && measured.get(key) === entry) measured.delete(key);
      return value;
    });
    measured.delete(key);
    measured.set(key, entry);
    // A long session makes a key a reply: keep the newest few hundred, enough for every mounted view.
    if (measured.size > 256) measured.delete(measured.keys().next().value);
    return entry.answer;
  }

  return { lifetime };
}
