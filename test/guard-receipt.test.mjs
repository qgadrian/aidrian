// The guard receipt (lib/guard-receipt.mjs): the record a tool guard writes when it judged a call, and the five states
// a reader of it can be in. Written as the session origins and the unattended marks are, read as the marker store reads
// its own files, so a link, another user's file, a file others may read, an oversized one, and junk all read as
// `unreadable` rather than as a receipt.
//
// The case that earns the mechanism is `a record of a setup that is no longer running`: keyed by the session alone, the
// record survives a host restart into a setup where the plugin never loaded, and inside the window it would read `live`
// with no guard registered anywhere. Every other case here is store discipline or the claim the setup carried.
//
// Each case asserts the state and its cause, not the record's text: those are what a caller acts on, and every state
// but `live` refuses alike, so a case that confused two of them would still look right if it read the file.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { GUARD_CLAIM_VAR, GUARD_SETUP_VAR, INSTALL_BASE, LIVE_MS, MAX_BYTES, MERGE_GUARD_SCRIPTS, noteGuardFiring, readGuardReceipt,
  receiptFolder } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { pluginVersion } from '../plugins/aidrian/lib/config.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX file modes and links`;
const DAY = 24 * 60 * 60 * 1000;
const SETUP = 'a'.repeat(32);
const HOST = '2.6.6';
// The claim a setup of this installed copy would publish: both merge-guard scripts, digested as they are on disk.
const digestOf = (name) => createHash('sha256').update(readFileSync(path.join(INSTALL_BASE, 'scripts', name))).digest('hex');
const SCRIPTS = Object.fromEntries(MERGE_GUARD_SCRIPTS.map((name) => [name, digestOf(name)]));

// A state root of its own, and an environment carrying one setup's identifier and claim, as the bridge publishes them
// to a guard's process.
function setup(t, { id = SETUP, scripts = SCRIPTS, host = HOST } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-receipt-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, XDG_STATE_HOME: path.join(base, 'root'), [GUARD_SETUP_VAR]: id, [GUARD_CLAIM_VAR]: JSON.stringify({ host, scripts }) };
  const folder = receiptFolder(env);
  return { base, env, folder, record: (session) => path.join(folder, `${session}.json`) };
}

// A record as the writer writes one, so a case can plant a field without a second setup.
const planted = (fields) => `${JSON.stringify({ at: Date.now(), setup: SETUP, version: pluginVersion(), base: INSTALL_BASE, host: HOST, scripts: SCRIPTS, ...fields })}\n`;
const read = (session, env, options) => readGuardReceipt(session, { env, ...options });
const stateOf = (session, env, options) => read(session, env, options).state;

test('a judged call`s receipt reads live, goes stale at its window, and is absent before any call', { skip: WITHOUT_POSIX }, (t) => {
  const { env, folder, record } = setup(t);
  const now = Date.now();
  assert.deepEqual(read('fresh-1', env), { state: 'absent', cause: null, at: null }, 'no judged call has fired in this session');
  assert.ok(noteGuardFiring('fresh-1', { env, now }));
  assert.equal(lstatSync(folder).mode & 0o777, 0o700, 'the folder is the user`s alone');
  assert.equal(lstatSync(record('fresh-1')).mode & 0o777, 0o600, 'the record is the user`s alone');
  assert.deepEqual(read('fresh-1', env, { now }), { state: 'live', cause: null, at: now });
  assert.deepEqual(JSON.parse(readFileSync(record('fresh-1'), 'utf8')), { at: now, setup: SETUP, version: pluginVersion(), base: INSTALL_BASE, host: HOST, scripts: SCRIPTS },
    'the guard copies the setup`s claim as it came and adds nothing of its own');
  assert.equal(stateOf('fresh-1', env, { now: now + LIVE_MS }), 'live', 'the window`s last millisecond still counts');
  assert.equal(stateOf('fresh-1', env, { now: now + LIVE_MS + 1 }), 'stale', 'a session whose guards stopped firing goes stale by itself');
  assert.equal(stateOf('fresh-1', env, { now: now - LIVE_MS - 1 }), 'stale', 'a receipt dated past the window ahead is no proof either');
  // The window has one edge, not two. A record timed ahead of the reader's clock is refused outright: a guard writing
  // its own time is never ahead of a reader that runs after it, so nothing a healthy setup does is lost, while a clock
  // skewed forward would otherwise widen the ten minutes to twenty.
  assert.equal(stateOf('fresh-1', env, { now: now - 1 }), 'stale', 'a record one millisecond ahead of the reader`s clock backs nothing');
  assert.equal(stateOf('fresh-1', env, { now }), 'live', 'and the guard`s own instant still counts');
  assert.equal(stateOf('not an id', env, { now }), 'absent', 'a session id the record name cannot be built from');
  assert.equal(noteGuardFiring('not an id', { env, now }), null, 'and nothing is written for one');
  assert.deepEqual(readdirSync(folder), ['fresh-1.json']);
});

test('a receipt the setup that wrote it no longer backs reads foreign, and says which setup case it is', { skip: WITHOUT_POSIX }, (t) => {
  const { env, record } = setup(t);
  const now = Date.now();
  assert.ok(noteGuardFiring('restart-1', { env, now }));
  assert.equal(stateOf('restart-1', env, { now }), 'live');
  // The host restarts: the resumed session keeps its id and its record, and the new setup mints an identifier of its
  // own. Without the binding this read is `live` one millisecond later with no guard registered anywhere.
  const restarted = { ...env, [GUARD_SETUP_VAR]: 'b'.repeat(32) };
  assert.deepEqual(read('restart-1', restarted, { now: now + 1 }), { state: 'foreign', cause: 'other-setup', at: null }, 'a record of the setup before the restart');
  // A setup where the plugin never loaded, or whose blocking hook or shell callback was refused, publishes nothing at
  // all, and so does a shell created before the plugin's setup.
  const unloaded = { ...env };
  delete unloaded[GUARD_SETUP_VAR];
  assert.deepEqual(read('restart-1', unloaded, { now }), { state: 'foreign', cause: 'no-setup', at: null }, 'an environment that names no setup matches no record');
  assert.equal(read('restart-1', { ...env, [GUARD_SETUP_VAR]: '' }, { now }).cause, 'no-setup', 'nor does an empty one');
  assert.equal(noteGuardFiring('unloaded-1', { env: unloaded, now }), null, 'and such a guard writes no receipt');
  const claimless = { ...env };
  delete claimless[GUARD_CLAIM_VAR];
  assert.equal(noteGuardFiring('claimless-1', { env: claimless, now }), null, 'nor does a guard whose setup published no claim');
  assert.equal(noteGuardFiring('claimless-2', { env: { ...env, [GUARD_CLAIM_VAR]: 'not json' }, now }), null, 'nor one it cannot read');
  assert.equal(stateOf('restart-1', env, { now }), 'live', 'the record itself is untouched by any of those reads');
  assert.ok(existsSync(record('restart-1')));
});

// Which fact a reader is told when two of them hold at once. Both answers refuse, so nothing here is unsound; what
// inverts is the diagnosis, and a diagnosis that points at the file sends whoever reads it to the wrong place.
test('a process that carries no setup is told so, whatever the record it meets', { skip: WITHOUT_POSIX }, (t) => {
  const { env, folder, record } = setup(t);
  const now = Date.now();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const none = { ...env };
  delete none[GUARD_SETUP_VAR];
  // A shell opened before the plugin's setup, meeting a record this reader would refuse on its own: the actionable
  // fact is the shell's, not the file's.
  writeFileSync(record('junk-2'), 'not json\n', { mode: 0o600 });
  assert.deepEqual(read('junk-2', none, { now }), { state: 'foreign', cause: 'no-setup', at: null }, 'junk met by a process with no setup of its own');
  writeFileSync(record('open-2'), planted({ at: now }), { mode: 0o644 });
  chmodSync(record('open-2'), 0o644);
  assert.deepEqual(read('open-2', none, { now }), { state: 'foreign', cause: 'no-setup', at: null }, 'a record others may read, met by the same process');
  // And with no record at all, which is the common path of an install that routes no guard: the same fact, before any
  // file is read.
  assert.deepEqual(read('never-2', none, { now }), { state: 'foreign', cause: 'no-setup', at: null }, 'no record at all');
  // A process that does carry one still has every file state read for it, unchanged.
  assert.equal(stateOf('junk-2', env, { now }), 'unreadable');
  assert.equal(stateOf('open-2', env, { now }), 'unreadable');
  assert.equal(stateOf('never-2', env, { now }), 'absent');
});

test('a receipt stops attesting when a named guard script`s bytes change, or another copy wrote it', { skip: WITHOUT_POSIX }, (t) => {
  const { env, folder, record } = setup(t);
  const now = Date.now();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(record('edited-1'), planted({ at: now, scripts: { ...SCRIPTS, 'hook-bash.mjs': 'f'.repeat(64) } }), { mode: 0o600 });
  assert.deepEqual(read('edited-1', env, { now }), { state: 'foreign', cause: 'digest', at: null }, 'the bytes on disk are not the ones the setup read');
  writeFileSync(record('elsewhere-1'), planted({ at: now, scripts: { 'hook-bash.mjs': SCRIPTS['hook-bash.mjs'], '../../outside.mjs': 'f'.repeat(64) } }), { mode: 0o600 });
  assert.equal(read('elsewhere-1', env, { now }).cause, 'digest', 'a name that would lead the digest read out of the installed copy');
  // A plugin upgrade mid-session, and a receipt a checkout's copy wrote, are the same case and read as one.
  for (const [session, fields] of [['version-1', { version: '0.0.0-other' }], ['base-1', { base: path.join(INSTALL_BASE, 'elsewhere') }]]) {
    writeFileSync(record(session), planted({ at: now, ...fields }), { mode: 0o600 });
    assert.deepEqual(read(session, env, { now }), { state: 'foreign', cause: 'install', at: null }, session);
  }
});

test('a claim that does not name both merge-guard scripts attests nothing', { skip: WITHOUT_POSIX }, (t) => {
  const { env, folder, record } = setup(t);
  const now = Date.now();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  assert.deepEqual(MERGE_GUARD_SCRIPTS, ['hook-bash.mjs', 'hook-mcp-github.mjs'], 'a shell merge and a connector merge each pass one of them');
  for (const name of MERGE_GUARD_SCRIPTS) {
    const half = { ...SCRIPTS };
    delete half[name];
    writeFileSync(record(`half-${name}`), planted({ at: now, scripts: half }), { mode: 0o600 });
    assert.deepEqual(read(`half-${name}`, env, { now }), { state: 'absent', cause: null, at: null }, `a setup without ${name} judges only half the ways to merge`);
  }
  writeFileSync(record('none-1'), planted({ at: now, scripts: 'all of them' }), { mode: 0o600 });
  assert.equal(stateOf('none-1', env, { now }), 'absent', 'a claim that names no script at all');
  // A guard whose own setup published half a claim writes it, and the reader refuses it: the guard asserts nothing
  // about what registered, and never corrects its own setup's claim.
  const { env: half } = setup(t, { scripts: { 'hook-bash.mjs': SCRIPTS['hook-bash.mjs'] } });
  assert.ok(noteGuardFiring('half-1', { env: half, now }));
  assert.equal(stateOf('half-1', half, { now }), 'absent');
});

test('a link, a named pipe, a record others may read, an oversized one, and junk all read as unreadable, at once', { skip: WITHOUT_POSIX }, (t) => {
  const { base, env, folder, record } = setup(t);
  const now = Date.now();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const outside = path.join(base, 'outside.json');
  writeFileSync(outside, planted({ at: now }), { mode: 0o600 });
  symlinkSync(outside, record('link-1'));
  // process-proof: only a real FIFO at the record shows that the read neither follows it nor waits on it.
  spawnSync('mkfifo', [record('pipe-1')]);
  writeFileSync(record('open-1'), planted({ at: now }), { mode: 0o644 });
  chmodSync(record('open-1'), 0o644);
  writeFileSync(record('big-1'), planted({ at: now }), { mode: 0o600 });
  appendFileSync(record('big-1'), ' '.repeat(MAX_BYTES));
  writeFileSync(record('junk-1'), 'not json\n', { mode: 0o600 });
  writeFileSync(record('timeless-1'), planted({ at: 'soon' }), { mode: 0o600 });
  const started = Date.now();
  for (const session of ['link-1', 'pipe-1', 'open-1', 'big-1', 'junk-1', 'timeless-1']) {
    assert.deepEqual(read(session, env, { now }), { state: 'unreadable', cause: null, at: null }, session);
  }
  assert.ok(Date.now() - started < 1000, 'no read waits on the pipe');
  assert.equal(readFileSync(outside, 'utf8'), planted({ at: now }), 'the link`s target is untouched');
  // The uid seam stands in for another user's file, which no test can make: the reader compares the owner it was given.
  writeFileSync(record('mine-1'), planted({ at: now }), { mode: 0o600 });
  assert.equal(stateOf('mine-1', env, { now }), 'live');
  assert.equal(stateOf('mine-1', env, { now, uid: lstatSync(record('mine-1')).uid + 1 }), 'unreadable', 'another user`s file is no receipt');
});

test('a receipts folder that is a link, and a link planted at a temporary name, receive no write', { skip: WITHOUT_POSIX }, (t) => {
  const { base, env, folder, record } = setup(t);
  const victim = path.join(base, 'victim.txt');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(victim, 'mine\n');
  symlinkSync(victim, `${record('plant-1')}.${process.pid}.tmp`);
  assert.ok(noteGuardFiring('plant-1', { env }), 'the random temporary name misses the plant');
  assert.equal(readFileSync(victim, 'utf8'), 'mine\n', 'the planted link`s target is untouched');
  const elsewhere = path.join(base, 'elsewhere');
  mkdirSync(elsewhere);
  const linked = { ...env, XDG_STATE_HOME: path.join(base, 'linked-root') };
  mkdirSync(path.join(base, 'linked-root', 'aidrian'), { recursive: true });
  symlinkSync(elsewhere, receiptFolder(linked));
  assert.equal(noteGuardFiring('plant-2', { env: linked }), null, 'a folder that is a link takes no record');
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing written through the linked folder');
});

test('the first judged call of a session sweeps the records past their age, and a later one does not', { skip: WITHOUT_POSIX }, (t) => {
  const { env, folder, record } = setup(t);
  assert.ok(noteGuardFiring('old-1', { env }));
  const old = new Date(Date.now() - 40 * DAY);
  utimesSync(record('old-1'), old, old);
  assert.ok(noteGuardFiring('new-1', { env }), 'another session`s first call prunes the stale ones');
  assert.deepEqual(readdirSync(folder), ['new-1.json']);
  assert.equal(stateOf('old-1', env), 'absent');
  // The sweep costs a folder read, so only a call that creates the record pays it: a session's later calls do not.
  utimesSync(record('new-1'), old, old);
  writeFileSync(record('stays-1'), planted({}), { mode: 0o600 });
  utimesSync(record('stays-1'), old, old);
  assert.ok(noteGuardFiring('new-1', { env }), 'the same session again');
  assert.ok(existsSync(record('stays-1')), 'a refresh of a record already there sweeps nothing');
});

test('two judged calls of one session writing together leave one whole record and no temporary file', { skip: WITHOUT_POSIX }, async (t) => {
  const { base, env, folder, record } = setup(t);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const started = path.join(base, 'started');
  const lib = pathToFileURL(path.resolve(import.meta.dirname, '../plugins/aidrian/lib/guard-receipt.mjs')).href;
  const child = `import { writeFileSync } from 'node:fs';\nimport { noteGuardFiring } from ${JSON.stringify(lib)};\n`
    + `writeFileSync(${JSON.stringify(started)}, '');\nfor (let i = 0; i < 200; i += 1) noteGuardFiring('race-1', { now: 1_000 + i });\n`;
  // process-proof: a torn or half-renamed record only appears when two processes write the same name at once.
  const other = spawn(process.execPath, ['--input-type=module', '-e', child], { stdio: 'ignore', env });
  const until = Date.now() + 10_000;
  while (!existsSync(started) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  for (let i = 0; i < 200; i += 1) noteGuardFiring('race-1', { env, now: 2_000 + i });
  await once(other, 'exit');
  const value = JSON.parse(readFileSync(record('race-1'), 'utf8'));
  assert.ok([1_000, 2_000].some((floor) => value.at >= floor && value.at < floor + 200), `one writer's whole record: ${value.at}`);
  assert.equal(lstatSync(record('race-1')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(folder), ['race-1.json'], 'no temporary file is left behind');
});
