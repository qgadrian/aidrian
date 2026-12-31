import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkBrief, chainOf } from '../plugins/aidrian/lib/handoff-brief.mjs';
import { BRIEF_WINDOW, cancelOnPrompt, continueBrief, effectiveRoute } from '../plugins/aidrian/lib/handoff-continue.mjs';
import {
  arm,
  BRIEF_CAP,
  cancelArmed,
  checkedSha,
  claimStart,
  MAY_HAVE_COMPACTED,
  noteFrom,
  openStore,
  OWNED_ELSEWHERE,
  promote,
  readArmed,
  readContainedBrief,
  readFrom,
  stampChecked,
  storePath,
  sweep,
  takeReady,
} from '../plugins/aidrian/lib/handoff-markers.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { runCommand } from '../plugins/aidrian/lib/hosts/process.mjs';
import { GRANT_ENV } from '../plugins/aidrian/lib/write-grant.mjs';
import { continuation, handoffReason, planApprovedContext, sessionUsage, stopReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { TEST_HOME } from './fixtures/test-home.mjs';

const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const ADVICE = 'Advice from Claude, not a spec: check each claim against the docs and code before building on it.';
// A brief that passes `aidrian handoff check`: the advice line, a Supersedes field, and the five sections it requires.
const SECTIONS = '## Current state\n- Worktree: none yet | Branch: to create\n\n## Still running\nNone.\n\n## Next steps\n1. Ship it.\n\n## Open risks and questions\nNone.\n';
const brief = (chain = 0) => `# Handoff: continue the widget\nWritten: 2026-11-15 | Chain: ${chain} | Supersedes: none\n${ADVICE}\n\n## Objective\n- Ship the widget.\n\n${SECTIONS}`;
const CLAUDE = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'session-1' };
const CODEX = { CODEX_THREAD_ID: 'thread-1' };
const SHA = 'a'.repeat(64);
const HOUR = 60 * 60 * 1000;

// A project whose config puts its state folder outside it, a handoffs folder there, and a fresh brief in it.
function setup(t, handoff = { continue: 'clear' }, { state: stateDir } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-continue-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'project');
  const state = stateDir ?? path.join(root, 'state');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state }, session: { handoff } }));
  const handoffs = path.join(state === stateDir ? path.resolve(dir, state) : state, 'handoffs');
  mkdirSync(handoffs, { recursive: true });
  const file = path.join(handoffs, '2026-11-15-widget.md');
  writeFileSync(file, brief());
  const store = openStore(path.dirname(handoffs), { checkouts: [dir], maxChain: 3 });
  return { root, dir, state: path.dirname(handoffs), handoffs, file, store };
}

const gate = (setting, args = {}) => continueBrief(args.brief ?? setting.file, { chainOf, cwd: setting.dir, env: { ...process.env, ...CLAUDE }, home: TEST_HOME, ...args });
const passCheck = (setting, file = setting.file) => assert.equal(checkBrief(file, undefined, 0, { store: setting.store }).exitCode, 0);
const marker = (setting, extra = {}) => ({ route: 'clear', session: 'session-1', brief: setting.file, slug: 'widget', chain: 0, sha256: SHA, ...extra });
const age = (file, ms) => utimesSync(file, new Date(Date.now() - ms), new Date(Date.now() - ms));

test('the store: armed, then ready at a clear, then taken once, and only by the same host process', (t) => {
  const setting = setup(t);
  const { store } = setting;
  assert.equal(readArmed(store, 'session-1'), null, 'a missing folder reads as nothing');
  assert.ok(arm(store, marker(setting)));
  assert.equal(readArmed(store, 'session-1').slug, 'widget');
  assert.deepEqual(readdirSync(store.dir).filter((name) => name.endsWith('.tmp')), [], 'no temporary file is left');
  assert.equal(promote(store, 'session-1', { hostPid: null }), null, 'no host process: nothing promoted');
  assert.equal(readArmed(store, 'session-1'), null, 'and the session is over');
  arm(store, marker(setting));
  const ready = promote(store, 'session-1', { hostPid: 4242 });
  assert.equal(ready.host_pid, 4242);
  assert.equal(readArmed(store, 'session-1'), null);
  assert.equal(takeReady(store, { hostPid: 4343 }), null, 'another host process never takes it');
  assert.equal(takeReady(store, { hostPid: 4242 }).session, 'session-1');
  assert.equal(takeReady(store, { hostPid: 4242 }), null, 'taken once');
  assert.deepEqual(readdirSync(store.dir).sort(), ['.launch-claims.lock.3', '.launch-claims.lock.3.released', 'taken-session-1.json'],
    'no armed or ready file remains, only the released lock and the single delivery receipt');
  assert.deepEqual(JSON.parse(readFileSync(path.join(store.dir, 'taken-session-1.json'), 'utf8')), ready);

  arm(store, marker(setting, { route: 'compact' }));
  assert.equal(promote(store, 'session-1', { hostPid: 4242 }), null, 'another route is not promoted at a clear');
  assert.equal(readArmed(store, 'session-1'), null, 'and is deleted with its session');
  arm(store, marker(setting));
  assert.equal(cancelArmed(store, 'session-1', { route: 'compact' }), null);
  assert.equal(cancelArmed(store, 'session-1', { route: 'clear' }).route, 'clear');
  assert.equal(readArmed(store, 'session-1'), null);
});

for (const source of ['prompt', 'later gate']) {
  test(`a ${source} revokes the exact clear even when the launch lock times out`, t => {
    const setting = setup(t);
    const { store } = setting;
    const session = 'session-1';
    const now = Date.now();
    const hostPid = 4242;
    arm(store, marker(setting), { now });
    const old = readArmed(store, session);
    const lock = path.join(store.dir, '.launch-claims.lock.1');
    writeFileSync(lock, JSON.stringify({ host: hostname(), pid: process.pid }), { flag: 'wx' });
    if (source === 'prompt') {
      const host = HOSTS.find(each => each.capabilities.handoffContinue?.routes.includes('clear'));
      assert.match(cancelOnPrompt(store, host, { session, prompt: 'more work' }), /cancelled/u);
    } else {
      assert.notEqual(gate(setting).exitCode, 0, 'unchecked brief');
    }
    assert.ok(existsSync(path.join(store.dir, `armed-${session}.json`)), 'cleanup could not run');
    rmSync(lock);
    assert.equal(promote(store, session, { hostPid }), null);
    // A promotion that read the publication just before cancellation could still finish copying it.
    writeFileSync(path.join(store.dir, `ready-${session}.json`), JSON.stringify({ ...old, ended_at: now, host_pid: hostPid }), { mode: 0o600 });
    assert.equal(takeReady(store, { hostPid }), null);
    arm(store, marker(setting), { now });
    assert.notEqual(promote(store, session, { hostPid }).publication, old.publication);
    assert.equal(takeReady(store, { hostPid }).session, session);
  });
}

test('a ready marker is taken only within ten seconds after its session ended, never from the future', (t) => {
  const setting = setup(t);
  const { store } = setting;
  arm(setting.store, marker(setting));
  // Read after the write: a time taken before it may be earlier than the file's own modification time.
  const now = Date.now();
  assert.ok(promote(store, 'session-1', { hostPid: 4242, now }));
  assert.equal(takeReady(store, { hostPid: 4242, now: now + 11_000 }), null, 'too old');
  assert.equal(takeReady(store, { hostPid: 4242, now: now - 5_000 }), null, 'ended in the future');
  assert.equal(takeReady(store, { hostPid: 4242, now: now + 9_000 }).slug, 'widget');
});

test('a late launch waits ten seconds for an untaken clear and a day for a delivered one', t => {
  const setting = setup(t);
  const { store } = setting;
  for (const [session, window] of [['pending', 10_000], ['delivered', 24 * HOUR]]) {
    arm(store, marker(setting, { session }));
    const hostPid = session === 'delivered' ? 4242 : 4343;
    const ready = promote(store, session, { hostPid });
    if (session === 'delivered') assert.equal(takeReady(store, { hostPid }).session, session);
    // Allow mtime to round down without expiring early or looking future-dated at the stale take.
    const kind = session === 'delivered' ? 'taken' : 'ready';
    const stamp = new Date(ready.ended_at + 1);
    utimesSync(path.join(store.dir, `${kind}-${session}.json`), stamp, stamp);
    const now = ready.ended_at + window;
    assert.deepEqual(claimStart(store, session, { now }), { busy: 'clear' });
    assert.equal(claimStart(store, session, { now: now + 1 }).claimed, true);
    assert.equal(takeReady(store, { hostPid, now: ready.ended_at + 1 }), null, 'a stale take cannot deliver beside a launch');
  }
});

test('of two ready markers of one host process, the newest is taken', (t) => {
  const setting = setup(t);
  const { store } = setting;
  arm(store, marker(setting, { session: 'older' }));
  arm(store, marker(setting, { session: 'newer' }));
  const now = Date.now();
  assert.ok(promote(store, 'older', { hostPid: 4242, now }));
  assert.ok(promote(store, 'newer', { hostPid: 4242, now: now + 1000 }));
  assert.equal(takeReady(store, { hostPid: 4242, now: now + 2000 }).session, 'newer');
  assert.equal(takeReady(store, { hostPid: 4242, now: now + 2000 }).session, 'older');
});

// A main-session transcript whose last call costs 2.1 times a fresh session's: the session-length reminder fires at a
// costRatio of 2, and the plan offer at its halfway mark.
const usageLine = (id, context) => JSON.stringify({ message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_read_input_tokens: context - 501, cache_creation_input_tokens: 500, cache_creation: { ephemeral_1h_input_tokens: 500 }, output_tokens: 50 } } });
const LONG_TRANSCRIPT = `${usageLine('req-1', 58_676)}\n${usageLine('req-2', 215_620)}\n`;

test('at the chain cap neither session-length hook asks for a handoff, since the gate continues no brief there', async (t) => {
  const setting = setup(t, { mode: 'auto', costRatio: 2, continue: 'clear', maxChain: 2 });
  const project = projectAt(setting.dir);
  const { config } = loadConfig(project);
  const { handoff } = config.session;
  const claude = HOSTS.find((host) => host.capabilities.handoffContinue?.routes.includes('clear'));
  // A clear continuation started session-1 at Chain 2, the cap: the gate continues its next brief by no route.
  noteFrom(setting.store, 'session-1', { slug: 'widget', chain: 2, brief: setting.file, route: 'clear', parent: 'session-0' });
  writeFileSync(setting.file, brief(2));
  passCheck(setting);
  assert.match(gate(setting).out.join('\n'), /^continue: none\nfallback: this brief has Chain 2, and session\.handoff\.maxChain allows 2/u);

  const capped = await continuation(handoff, claude, project, config, 'session-1');
  assert.deepEqual([capped.route, capped.capped], ['clear', true]);
  const silent = stopReminder(LONG_TRANSCRIPT, handoff, null, capped);
  assert.equal(silent.reason, null, 'the Stop hook sends no turn back to ask for the handoff');
  assert.ok(silent.marker.lastRatio > 2, 'and records the firing, so the reminder backs off');
  assert.equal(planApprovedContext(handoff, sessionUsage(LONG_TRANSCRIPT), capped), null, 'nor does the plan offer');

  // Below the cap, and with no session id, the reminder is as before.
  for (const session of ['session-2', undefined]) {
    const open = await continuation(handoff, claude, project, config, session);
    assert.equal(open.capped, false, String(session));
    assert.match(stopReminder(LONG_TRANSCRIPT, handoff, null, open).reason, /run the session-handoff skill now/u);
    assert.match(planApprovedContext(handoff, sessionUsage(LONG_TRANSCRIPT), open), /session-handoff skill/u);
  }
  // With "unlimited" no chain is at the cap.
  const unlimited = { ...config, session: { ...config.session, handoff: { ...handoff, maxChain: 'unlimited' } } };
  assert.equal((await continuation(unlimited.session.handoff, claude, project, unlimited, 'session-1')).capped, false);
});

test('every read refuses a symlink, a wrong shape, and a time outside its window either way', (t) => {
  const setting = setup(t);
  const { store } = setting;
  const write = (name, value) => {
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(path.join(store.dir, name), JSON.stringify(value));
  };
  const armed = { ...marker(setting), armed_at: Date.now() };
  for (const [label, value] of [
    ['a route outside the list', { ...armed, route: 'teleport' }],
    ['the route none', { ...armed, route: 'none' }],
    ['a slug outside the pattern', { ...armed, slug: '-widget' }],
    ['a chain past maxChain', { ...armed, chain: 4 }],
    ['a chain that is no whole number', { ...armed, chain: 1.5 }],
    ['a short sha256', { ...armed, sha256: 'abc' }],
    ['another session', { ...armed, session: 'session-2' }],
    ['a relative brief', { ...armed, brief: '2026-11-15-widget.md' }],
    ['a brief of another slug', { ...armed, brief: path.join(setting.handoffs, '2026-11-15-other.md') }],
    ['an armed time in the future', { ...armed, armed_at: Date.now() + HOUR }],
    ['an armed time past a day', { ...armed, armed_at: Date.now() - 25 * HOUR }],
  ]) {
    write('armed-session-1.json', value);
    assert.equal(readArmed(store, 'session-1'), null, label);
  }
  write('armed-session-1.json', armed);
  assert.ok(readArmed(store, 'session-1'));
  const file = path.join(store.dir, 'armed-session-1.json');
  utimesSync(file, new Date(Date.now() + HOUR), new Date(Date.now() + HOUR));
  assert.equal(readArmed(store, 'session-1'), null, 'a file modified in the future');
  age(file, 25 * HOUR);
  assert.equal(readArmed(store, 'session-1'), null, 'a file modified past a day ago');

  write('real.json', armed);
  rmSync(file);
  symlinkSync(path.join(store.dir, 'real.json'), file);
  assert.equal(readArmed(store, 'session-1'), null, 'a symlink');
  assert.equal(readArmed(store, '../real'), null, 'a session id that cannot name a file');

  write('ready-session-1.json', { ...armed, ended_at: Date.now(), host_pid: 1 });
  assert.equal(takeReady(store, { hostPid: 1 }), null, 'a host process id of 1');
  assert.ok(existsSync(path.join(store.dir, 'ready-session-1.json')), 'a refused marker is not claimed');
  assert.equal(noteFrom(store, 'session-1', { slug: 'widget', chain: 1.5, brief: setting.file, route: 'clear' }), null, 'no write of a wrong shape');
  assert.ok(noteFrom(store, 'session-1', { slug: 'widget', chain: 3, brief: setting.file, route: 'clear' }));
  assert.equal(readFrom(store, 'session-1').chain, 3);
  // A floor above the maxChain of the config that reads it is stricter, never void: a lower maxChain cannot drop it.
  assert.ok(noteFrom(store, 'session-1', { slug: 'widget', chain: 4, brief: setting.file, route: 'background' }));
  assert.equal(readFrom(store, 'session-1').chain, 4);
});

test('the sweep removes markers past a day and floors past thirty days, and leaves other files', (t) => {
  const setting = setup(t);
  const { store } = setting;
  arm(store, marker(setting));
  noteFrom(store, 'session-1', { slug: 'widget', chain: 1, brief: setting.file, route: 'clear' });
  noteFrom(store, 'session-2', { slug: 'widget', chain: 1, brief: setting.file, route: 'clear' });
  writeFileSync(path.join(store.dir, '.armed-x.json.1.0123456789ab.tmp'), '');
  writeFileSync(path.join(store.dir, 'notes.txt'), '');
  for (const name of ['armed-session-1.json', 'from-session-1.json', '.armed-x.json.1.0123456789ab.tmp', 'notes.txt']) age(path.join(store.dir, name), 25 * HOUR);
  age(path.join(store.dir, 'from-session-2.json'), 31 * 24 * HOUR);
  sweep(store);
  assert.deepEqual(readdirSync(store.dir).sort(), ['.launch-claims.lock.1', '.launch-claims.lock.1.released', 'from-session-1.json', 'notes.txt']);
  sweep(openStore(path.join(setting.root, 'nowhere'), { maxChain: 3 }));
});

test('one sweep lock protects fresh replacements of expired armed, ready and taken markers', t => {
  const { store } = setup(t);
  mkdirSync(store.dir, { recursive: true });
  const fresh = new Set();
  for (const kind of ['armed', 'ready', 'taken']) {
    for (const session of ['replace', 'expired']) {
      const file = path.join(store.dir, `${kind}-${session}.json`);
      writeFileSync(file, 'old');
      age(file, 25 * HOUR);
      if (session === 'replace') fresh.add(file);
    }
  }
  // Publish immediately after the sweep observes each old mtime, before it acts on that observation.
  const stat = fs.lstatSync;
  const replaced = new Set();
  t.mock.method(fs, 'lstatSync', (file, ...args) => {
    const result = stat(file, ...args);
    if (fresh.has(file) && !replaced.has(file)) {
      replaced.add(file);
      writeFileSync(`${file}.new`, 'fresh');
      fs.renameSync(`${file}.new`, file);
    }
    return result;
  });
  syncBuiltinESMExports();
  try {
    sweep(store);
  } finally {
    fs.lstatSync.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(replaced, fresh);
  for (const file of fresh) assert.equal(readFileSync(file, 'utf8'), 'fresh');
  assert.deepEqual(readdirSync(store.dir).sort(), [
    '.launch-claims.lock.1', '.launch-claims.lock.1.released', 'armed-replace.json', 'ready-replace.json', 'taken-replace.json',
  ]);
});

test('a store inside a checkout is never written or read', (t) => {
  const setting = setup(t, { continue: 'clear' }, { state: '.state' });
  assert.match(setting.store.refused, /is inside the checkout/u);
  assert.equal(arm(setting.store, marker(setting)), null);
  assert.equal(stampChecked(setting.store, setting.file, SHA), null);
  assert.equal(existsSync(storePath(setting.state)), false);
  const result = gate(setting);
  assert.deepEqual([result.exitCode, result.out[0]], [0, 'continue: none']);
  assert.match(result.out[1], /^fallback: the continuation store \S+ is inside the checkout /u);
});

test('effectiveRoute: --route picks none, clear, or compact whatever the config says, and background only when it says background', () => {
  const every = { name: 'every', capabilities: { handoffContinue: { routes: ['clear', 'compact', 'background'] } } };
  for (const configured of ['none', 'clear', 'compact', 'background']) {
    for (const override of ['none', 'clear', 'compact']) assert.deepEqual(effectiveRoute(configured, every, override), { route: override, fallback: null });
  }
  // The background route asks its gate: this machine's switch and the base branch's config.
  const open = () => ({ ok: true, maxChain: 2 });
  assert.deepEqual(effectiveRoute('background', every, 'background', open), { route: 'background', fallback: null, maxChain: 2 });
  assert.deepEqual(effectiveRoute('background', every, undefined, () => ({ ok: false, why: 'shut' })), { route: 'clear', fallback: 'shut; this handoff goes on by the clear route' });
  const backgroundOnly = { name: 'bg', capabilities: { handoffContinue: { routes: ['background'] } } };
  assert.deepEqual(effectiveRoute('background', backgroundOnly, undefined, () => ({ ok: false, why: 'shut' })), { route: 'none', fallback: 'shut; a person resumes the brief' });
  assert.equal(effectiveRoute('background', every).route, 'clear', 'no gate given is a gate that says no');
  for (const configured of ['none', 'clear', 'compact']) {
    const { route, fallback } = effectiveRoute(configured, every, 'background');
    assert.equal(route, 'none');
    assert.match(fallback, /session\.handoff\.continue is "background"/u);
  }
  assert.deepEqual(effectiveRoute('compact', every), { route: 'compact', fallback: null });
  const claude = HOSTS.find((host) => host.capabilities.handoffContinue?.routes.includes('clear'));
  assert.equal(effectiveRoute('compact', claude).route, 'none', 'a route the host does not list falls back');
  assert.equal(effectiveRoute('clear', UNKNOWN_HOST).route, 'none');
  assert.match(effectiveRoute('clear', UNKNOWN_HOST).fallback, /does not run on this host/u);
});

test('the gate arms a checked, fresh brief and says what the Human does', (t) => {
  const setting = setup(t);
  passCheck(setting);
  const result = gate(setting);
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.equal(result.out[0], 'continue: clear');
  assert.match(result.out[1], /^say: To continue from the brief widget, type \S+, then any message\. The new session resumes from \S+2026-11-15-widget\.md; .*session-continue skill and the slug widget\.$/u);
  const armed = readArmed(setting.store, 'session-1');
  const sha = createHash('sha256').update(readFileSync(setting.file)).digest('hex');
  const { publication, ...fields } = armed;
  assert.match(publication, /^[0-9a-f]{32}$/u);
  assert.deepEqual({ ...fields, armed_at: 0 }, { route: 'clear', session: 'session-1', brief: setting.file, slug: 'widget', chain: 0, sha256: sha, armed_at: 0 });
});

test('at an automatic prompt the handoff skill keeps working after every continue: none but a possible compaction', (t) => {
  // The skill's step 7 `continue: none` bullet, read the way an agent applies it: a fallback that begins
  // MAY_HAVE_COMPACTED ends the turn; any other at an automatic prompt keeps working, unless the bullet's automatic
  // clause keys on wording the fallback lacks, which would send it to the resume instructions instead.
  const skill = readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills/session-handoff/SKILL.md'), 'utf8').replace(/\s+/gu, ' ');
  const bullet = skill.slice(skill.indexOf('- `continue: none`:'), skill.indexOf('- `continue: clear`'));
  const automatic = bullet.match(/;([^;]*at an `"auto"` reminder or plan offer[^;]*keep working);/u)?.[1];
  assert.ok(automatic, bullet);
  const answer = (fallback) => {
    if (fallback.startsWith(MAY_HAVE_COMPACTED)) return 'end the turn';
    const keyed = automatic.match(/when it says (.+?), at/u)?.[1];
    return keyed && !fallback.includes(keyed) ? 'resume instructions' : 'keep working';
  };
  const setting = setup(t, { continue: 'none' });
  passCheck(setting);
  const fallbackOf = (result) => result.out[1].replace(/^fallback: /u, '');
  const missingId = fallbackOf(gate(setting, { override: 'clear', env: { ...process.env, CLAUDECODE: '1' } }));
  writeFileSync(setting.file, brief(3));
  passCheck(setting);
  const chainCap = fallbackOf(gate(setting, { override: 'clear' }));
  assert.match(missingId, /no session id/u);
  assert.match(chainCap, /allows 3 continuations in a row/u);
  assert.equal(answer(missingId), 'keep working', 'a missing session id');
  assert.equal(answer(chainCap), 'keep working', 'the chain cap');
  assert.equal(answer(`${MAY_HAVE_COMPACTED} (timeout); check before resuming the brief`), 'end the turn');
});

test('the gate prints continue: none for none, and a fallback line for what cannot run here, arming nothing', (t) => {
  const setting = setup(t, { continue: 'none' });
  passCheck(setting);
  assert.deepEqual(gate(setting), { exitCode: 0, out: ['continue: none'], err: [] });
  const none = (result, pattern) => {
    assert.deepEqual([result.exitCode, result.out[0], result.out.length], [0, 'continue: none', 2]);
    assert.match(result.out[1], pattern);
    assert.equal(readArmed(setting.store, 'session-1'), null);
  };
  none(gate(setting, { override: 'compact' }), /^fallback: the compact route does not run on this host/u);
  none(gate(setting, { override: 'background' }), /^fallback: --route background runs only when/u);
  none(gate(setting, { override: 'clear', env: { ...process.env, ...CODEX } }), /^fallback: the clear route does not run on this host \(Codex\)/u);
  none(gate(setting, { override: 'clear', env: process.env }), /^fallback: the clear route does not run on this host \(unknown\)/u);
  none(gate(setting, { override: 'clear', env: { ...process.env, CLAUDECODE: '1' } }), /^fallback: this host tells the command no session id/u);
  none(gate(setting, { override: 'clear', env: { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'a/b' } }), /no session id/u);
  writeFileSync(setting.file, brief(3));
  passCheck(setting);
  none(gate(setting, { override: 'clear' }), /^fallback: this brief has Chain 3, and session\.handoff\.maxChain allows 3/u);
  const odd = path.join(setting.handoffs, '2026-11-15-_widget.md');
  writeFileSync(odd, brief());
  none(gate(setting, { override: 'clear', brief: odd }), /^fallback: the slug "_widget" is not/u);

  writeFileSync(setting.file, brief(2));
  passCheck(setting);
  assert.equal(gate(setting, { override: 'clear' }).out[0], 'continue: clear', '--route clear arms while the config says none');
  assert.ok(readArmed(setting.store, 'session-1'));
  gate(setting, { override: 'none' });
  assert.equal(readArmed(setting.store, 'session-1'), null, 'a later run that continues nothing cancels the earlier marker');
});

test('the check retry quotes the entire path including spaces and apostrophes', (t) => {
  const setting = setup(t, undefined, { state: "../writer's state" });
  const result = gate(setting);
  assert.equal(result.exitCode, 1);
  assert.ok(result.err.join('\n').includes(`run \`aidrian handoff check '${setting.file.replaceAll("'", "'\\''")}'\` first`));
});

test('the gate refuses, exit 1, a brief with no passing check of its bytes, or one too old or dated in the future', (t) => {
  const setting = setup(t);
  const refused = (result, pattern) => {
    assert.deepEqual([result.exitCode, result.out], [1, []]);
    assert.match(result.err.join('\n'), pattern);
    assert.equal(readArmed(setting.store, 'session-1'), null);
  };
  refused(gate(setting), /no passing check of its current text: run `aidrian handoff check \S+` first/u);
  passCheck(setting);
  writeFileSync(setting.file, `${brief()}- One more line.\n`);
  refused(gate(setting), /no passing check/u);
  passCheck(setting);
  age(setting.file, BRIEF_WINDOW + 60_000);
  refused(gate(setting), /was last written 16 minutes ago, .*refresh the brief/u);
  utimesSync(setting.file, new Date(Date.now() + HOUR), new Date(Date.now() + HOUR));
  refused(gate(setting), /is dated in the future/u);
  writeFileSync(setting.file, brief('two'));
  assert.equal(checkBrief(setting.file, undefined, 0, { store: setting.store }).exitCode, 1, 'the check fails it');
  refused(gate(setting), /no passing check/u);
});

test('the gate takes only a regular brief right inside the handoffs folder, named and sized as a brief: exit 2 otherwise', (t) => {
  const setting = setup(t);
  passCheck(setting);
  const outside = path.join(setting.dir, '2026-11-15-widget.md');
  writeFileSync(outside, brief());
  const link = path.join(setting.handoffs, '2026-11-15-linked.md');
  symlinkSync(setting.file, link);
  const misnamed = path.join(setting.handoffs, 'widget.md');
  writeFileSync(misnamed, brief());
  const deeper = path.join(setting.handoffs, '.prior');
  mkdirSync(deeper, { recursive: true });
  writeFileSync(path.join(deeper, '2026-11-15-widget.md'), brief());
  const big = path.join(setting.handoffs, '2026-11-15-big.md');
  writeFileSync(big, `${brief()}${'x'.repeat(BRIEF_CAP)}\n`);
  for (const [file, pattern] of [
    [outside, /is not in /u],
    [link, /is a symlink$/u],
    [misnamed, /is not named <UTC date>-<slug>\.md$/u],
    [path.join(deeper, '2026-11-15-widget.md'), /is not in /u],
    [big, /bytes or more$/u],
    [path.join(setting.handoffs, '2026-11-15-missing.md'), /does not exist/u],
    [setting.handoffs, /is not a regular file$/u],
  ]) {
    const result = gate(setting, { brief: file });
    assert.equal(result.exitCode, 2, file);
    assert.match(result.err[0], pattern, file);
  }
  assert.equal(gate(setting, { override: 'teleport' }).exitCode, 2, 'an unknown --route');
  assert.equal(readArmed(setting.store, 'session-1'), null);
});

test('a brief whose parent path is spelled in another letter case is stamped and armed on a disk that folds case', (t) => {
  const setting = setup(t);
  const spelled = path.join(setting.root, 'STATE', 'handoffs', path.basename(setting.file));
  if (!existsSync(spelled)) return t.skip(`${SKIP_REQUIRES}a disk that folds letter case`);
  assert.ok(stampChecked(setting.store, spelled, SHA), 'the stamp is recorded');
  passCheck(setting, spelled);
  const result = gate(setting, { brief: spelled });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.equal(result.out[0], 'continue: clear');
  assert.equal(readArmed(setting.store, 'session-1').slug, 'widget');
});

test('a brief in a sibling folder of the handoffs folder is refused, also through a folder link', (t) => {
  const setting = setup(t);
  const sibling = path.join(setting.state, 'handoffs-copy');
  mkdirSync(sibling);
  const copy = path.join(sibling, path.basename(setting.file));
  writeFileSync(copy, brief());
  const linked = path.join(setting.state, 'linked');
  symlinkSync(sibling, linked);
  for (const file of [copy, path.join(linked, path.basename(setting.file))]) {
    assert.match(readContainedBrief(setting.store, file).problem, /is not in /u, file);
    assert.equal(stampChecked(setting.store, file, SHA), null, file);
    const result = gate(setting, { brief: file });
    assert.equal(result.exitCode, 2, file);
    assert.match(result.err[0], /is not in /u, file);
  }
  assert.equal(readArmed(setting.store, 'session-1'), null);
});

test('aidrian handoff check stamps the brief and aidrian handoff continue arms it, from the command line', (t) => {
  const setting = setup(t);
  const env = { ...process.env, ...CLAUDE };
  const run = (...args) => spawnSync(CLI, ['handoff', ...args], { cwd: setting.dir, encoding: 'utf8', env });
  assert.equal(run('continue').status, 2, 'usage');
  assert.equal(run('continue', setting.file, '--prior', setting.file).status, 2, '--prior is not an option of continue');
  assert.equal(run('check', setting.file, '--route', 'clear').status, 2, '--route is not an option of check');
  assert.match(run('continue', setting.file, '--route', 'teleport').stderr, /--route must be "none", "clear", "compact", "background"/u);
  // In process, with a home of its own: a command started as its own process reads the user's own unattended marks.
  const unchecked = gate(setting);
  assert.equal(unchecked.exitCode, 1, 'no check yet');
  assert.match(unchecked.err[0], /has no passing check/u);
  assert.equal(run('check', setting.file).status, 0);
  assert.ok(checkedSha(setting.store, '2026-11-15-widget.md'));
  const armed = run('continue', setting.file);
  assert.deepEqual([armed.status, armed.stdout.split('\n')[0]], [0, 'continue: clear']);
  assert.match(armed.stdout, /^say: /mu);
});

test('aidrian handoff route prints the route this host runs, none on a fallback, and writes nothing', (t) => {
  const run = (setting, env, ...args) => spawnSync(CLI, ['handoff', 'route', ...args], { cwd: setting.dir, encoding: 'utf8', env: { ...process.env, ...env } });
  const lines = (result) => [result.status, ...result.stdout.trimEnd().split('\n')];
  const clear = setup(t);
  passCheck(clear);
  const before = readdirSync(clear.store.dir).sort();
  assert.deepEqual(lines(run(clear, CLAUDE)), [0, 'route: clear']);
  assert.deepEqual(lines(run(clear, CLAUDE, '--route', 'none')), [0, 'route: none']);
  // A route the host does not run: what the gate would fall back from, so the skill settles nothing for it.
  const [status, first, fallback] = lines(run(clear, CODEX));
  assert.deepEqual([status, first], [0, 'route: none'], 'Codex lists no route');
  assert.match(fallback, /^fallback: the clear route does not run on this host \(Codex\)/u);
  assert.match(lines(run(clear, CLAUDE, '--route', 'compact'))[2], /^fallback: the compact route does not run on this host/u);
  assert.match(lines(run(clear, CLAUDE, '--route', 'background'))[2], /^fallback: --route background runs only when/u);
  const compact = setup(t, { continue: 'compact' });
  assert.deepEqual(lines(run(compact, CLAUDE)).slice(0, 2), [0, 'route: none'], 'a configured route this release does not run');
  assert.deepEqual(lines(run(setup(t, { continue: 'none' }), CLAUDE)), [0, 'route: none']);
  assert.equal(run(clear, CLAUDE, '--route', 'teleport').status, 2);
  assert.equal(run(clear, CLAUDE, clear.file).status, 2, 'it takes no brief');
  assert.deepEqual(readdirSync(clear.store.dir).sort(), before, 'it writes nothing');
  assert.equal(readArmed(clear.store, 'session-1'), null);
  assert.equal(existsSync(storePath(compact.state)), false, 'nor makes the store');
});

test('the latest gate run decides: a refusal or a fallback cancels the marker the session armed before', (t) => {
  const setting = setup(t);
  passCheck(setting);
  assert.equal(gate(setting).exitCode, 0);
  assert.ok(readArmed(setting.store, 'session-1'));
  const other = path.join(setting.handoffs, '2026-11-15-other.md');
  writeFileSync(other, brief());
  assert.equal(gate(setting, { brief: other }).exitCode, 1, 'brief B has no check');
  assert.equal(readArmed(setting.store, 'session-1'), null, 'the refusal cancelled brief A');
  assert.equal(gate(setting).exitCode, 0);
  assert.equal(gate(setting, { override: 'compact' }).out[1].startsWith('fallback: '), true);
  assert.equal(readArmed(setting.store, 'session-1'), null, 'the fallback cancelled it');
});

test('the gate refuses a brief whose Chain is below the floor this session was given, though its check passed', (t) => {
  const setting = setup(t);
  passCheck(setting);
  noteFrom(setting.store, 'session-1', { slug: 'widget', chain: 2, brief: setting.file, route: 'clear' });
  const result = gate(setting);
  assert.deepEqual([result.exitCode, result.out], [1, []]);
  assert.match(result.err[0], /the brief's Chain is below this session's floor 2, which a continuation from the brief widget gave it; set Chain: 2/u);
  assert.equal(readArmed(setting.store, 'session-1'), null);
  // A continued session that hands off under another slug is held to its floor all the same.
  noteFrom(setting.store, 'session-1', { slug: 'other', chain: 2, brief: path.join(setting.handoffs, '2026-11-15-other.md'), route: 'clear' });
  const renamed = gate(setting);
  assert.deepEqual([renamed.exitCode, renamed.out], [1, []], 'a floor given for another slug holds too');
  assert.match(renamed.err[0], /below this session's floor 2, which a continuation from the brief other gave it/u);
  assert.equal(readArmed(setting.store, 'session-1'), null);
  writeFileSync(setting.file, brief(2));
  passCheck(setting);
  assert.equal(gate(setting).exitCode, 0, 'at the floor it arms');
});

test('a FIFO or a folder named like a brief exits 2 at once, and reads nothing', (t) => {
  const setting = setup(t);
  const fifo = path.join(setting.handoffs, '2026-11-15-pipe.md');
  execFileSync('mkfifo', [fifo]);
  const folder = path.join(setting.handoffs, '2026-11-15-folder.md');
  mkdirSync(folder);
  for (const file of [fifo, folder]) {
    const result = spawnSync(CLI, ['handoff', 'continue', file], { cwd: setting.dir, encoding: 'utf8', env: { ...process.env, ...CLAUDE }, timeout: 15_000 });
    assert.deepEqual([result.signal, result.status], [null, 2], file);
    assert.match(result.stderr, /is not a regular file\n$/u, file);
  }
});

test('a store behind a symlink is refused: a linked .continue, or a handoffs folder that resolves inside a checkout', (t) => {
  const setting = setup(t);
  const elsewhere = path.join(setting.root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, storePath(setting.state));
  const linked = openStore(setting.state, { checkouts: [setting.dir], maxChain: 3 });
  assert.match(linked.refused, /is a symlink/u);
  assert.equal(arm(linked, marker(setting)), null);
  assert.deepEqual(readdirSync(elsewhere), []);

  const state = path.join(setting.root, 'state2');
  mkdirSync(state);
  mkdirSync(path.join(setting.dir, 'notes'));
  symlinkSync(path.join(setting.dir, 'notes'), path.join(state, 'handoffs'));
  assert.match(openStore(state, { checkouts: [setting.dir], maxChain: 3 }).refused, /is inside the checkout/u);
});

test('a store whose folder every user may write, or another user owns, is refused; a marker or brief of another user is never read', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && `${SKIP_REQUIRES}folder modes that bind this user` }, (t) => {
  const setting = setup(t);
  const uid = process.getuid();
  mkdirSync(storePath(setting.state), { recursive: true });
  for (const dir of [setting.state, setting.handoffs, storePath(setting.state)]) {
    chmodSync(dir, 0o777);
    const loose = openStore(setting.state, { checkouts: [setting.dir], maxChain: 3 });
    assert.match(loose.refused, /is writable by every user/u, dir);
    assert.ok(loose.refused.includes(dir), dir);
    assert.equal(arm(loose, marker(setting)), null, dir);
    chmodSync(dir, 0o775);
    assert.equal(openStore(setting.state, { checkouts: [setting.dir], maxChain: 3 }).refused, null, `${dir}: a folder its group may write passes`);
    chmodSync(dir, 0o700);
  }
  chmodSync(storePath(setting.state), 0o777);
  passCheck(setting);
  const result = gate(setting);
  assert.deepEqual([result.exitCode, result.out[0]], [0, 'continue: none']);
  assert.match(result.out[1], /^fallback: the folder \S+ of the continuation store is writable by every user/u);
  chmodSync(storePath(setting.state), 0o700);

  assert.match(openStore(setting.state, { checkouts: [setting.dir], maxChain: 3, uid: uid + 1 }).refused, /is owned by another user/u);
  const { store } = setting;
  assert.ok(arm(store, marker(setting)));
  assert.ok(readArmed(store, 'session-1'));
  const stranger = { ...store, uid: uid + 1 };
  assert.equal(readArmed(stranger, 'session-1'), null, 'a marker of another user is never read');
  assert.match(readContainedBrief(stranger, setting.file).problem, /is owned by another user/u);
  assert.equal(readContainedBrief(store, setting.file).problem, undefined);
});

// On Windows Node reports every writable folder with the other-write bit, and the process has no user id.
test('a store opened with no user id is never refused for the mode of its folders', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}POSIX file modes, since chmod sets no other-write bit here` }, (t) => {
  const setting = setup(t);
  mkdirSync(storePath(setting.state), { recursive: true });
  for (const dir of [setting.state, setting.handoffs, storePath(setting.state)]) chmodSync(dir, 0o777);
  const store = openStore(setting.state, { checkouts: [setting.dir], maxChain: 3, uid: null });
  assert.equal(store.refused, null);
  assert.ok(arm(store, marker(setting)), 'the store keeps its markers');
});

test('a store spelled in another letter case is still inside its checkout', { skip: !['darwin', 'win32'].includes(process.platform) && `${SKIP_REQUIRES}a disk that folds letter case` }, (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-case-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'CaseRepo');
  mkdirSync(path.join(checkout, '.state/handoffs'), { recursive: true });
  const store = openStore(path.join(root, 'caserepo/.state'), { checkouts: [checkout], maxChain: 3 });
  assert.match(store.refused, /is inside the checkout/u);
});

test('the sweep deletes only the file names the store writes', (t) => {
  const setting = setup(t);
  const { store } = setting;
  arm(store, marker(setting));
  const foreign = ['user-work.tmp', 'armed-notes.txt', '.notes.tmp', 'ready-a.json.bak'];
  for (const name of foreign) writeFileSync(path.join(store.dir, name), 'x');
  writeFileSync(path.join(store.dir, '.armed-s.json.12.0123456789ab.tmp'), '');
  for (const name of readdirSync(store.dir)) age(path.join(store.dir, name), 2 * 24 * HOUR);
  sweep(store);
  assert.deepEqual(readdirSync(store.dir).sort(), [...foreign, '.launch-claims.lock.1', '.launch-claims.lock.1.released'].sort());
});

test('a store the disk will not write exits 2 with the error code, not a stack trace', { skip: process.getuid?.() === 0 && `${SKIP_REQUIRES}a non-root user, since root writes anywhere` }, (t) => {
  const setting = setup(t);
  passCheck(setting);
  chmodSync(setting.store.dir, 0o500);
  let result;
  try {
    // In process, with a home of its own: the store's error reaches the gate after its read of the unattended marks.
    result = gate(setting);
  } finally {
    chmodSync(setting.store.dir, 0o700);
  }
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.err, [`could not arm the continuation of ${setting.file} (EACCES)`]);
});

// The compact route on OpenCode, the host that lists it: the gate runs in the attended session `ses_gate1`, and `run`
// stands in for the service module's command line, answering as it would.
const OPENCODE_GATE = { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_gate1' };
const compactRun = (answer) => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    const asked = JSON.parse(args.at(-1));
    const reply = typeof answer === 'function' ? answer(asked) : answer;
    return { status: 0, stdout: reply === undefined ? '' : `${JSON.stringify(reply)}\n`, stderr: '' };
  };
  return { calls, run };
};
const compacted = (asked) => ({ ok: true, id: asked.message, session: asked.session });

test('the compact route compacts the gate\'s own session in the gate, prints continue: compact, and arms nothing', (t) => {
  const setting = setup(t, { continue: 'compact' });
  passCheck(setting);
  const before = readdirSync(setting.store.dir).sort();
  const { calls, run } = compactRun(compacted);
  const env = { ...process.env, ...OPENCODE_GATE };
  const result = gate(setting, { env, run });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.deepEqual(result.err, []);
  assert.equal(result.out.length, 2);
  assert.equal(result.out[0], 'continue: compact');
  const { steps } = HOSTS.find(host => host.id === 'opencode').capabilities.handoffContinue;
  // The line reports what the host took, names the session going on in place, and never a new session's resume.
  assert.ok(result.out[1].startsWith(`say: To continue from the brief widget, ${steps.compact}; the host took the compaction.`), result.out[1]);
  assert.ok(result.out[1].includes(setting.file) && result.out[1].includes('session-continue skill and the slug widget'));
  assert.doesNotMatch(result.out[1], /new session/u);
  // One call, the compact one, for this session alone: nothing is created, prompted, or started.
  assert.equal(calls.length, 1);
  const [service, op, request] = calls[0].args;
  assert.ok(service.endsWith(path.join('lib', 'hosts', 'opencode-service.mjs')), service);
  assert.equal(op, 'compact');
  assert.equal(calls[0].args.length, 3);
  const asked = JSON.parse(request);
  assert.deepEqual(Object.keys(asked).sort(), ['message', 'session']);
  assert.equal(asked.session, 'ses_gate1');
  assert.match(asked.message, /^msg_aidrian[0-9a-f]{24}$/u);
  // No marker, start record, chain floor, or launch claim: the store holds what the check left, but for the launch
  // lock's own generations, which taking and settling the claim leaves, and nothing reads a compact marker.
  assert.equal(readArmed(setting.store, 'ses_gate1'), null);
  assert.equal(readFrom(setting.store, 'ses_gate1'), null);
  assert.deepEqual(readdirSync(setting.store.dir).filter((name) => !name.startsWith('.launch-claims.lock.')).sort(), before);
  // A second run on the same bytes asks for the same compaction, under the same message id.
  gate(setting, { env, run });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].args[2]).message, asked.message);
});

test('a compaction the host did not take is continue: none with the reason, and arms nothing either', (t) => {
  const setting = setup(t, { continue: 'compact' });
  passCheck(setting);
  const env = { ...process.env, ...OPENCODE_GATE };
  const cases = [
    // A request that may have reached the service may have been compacted: the line says so, and never that it did not.
    [{ ok: false, reason: 'unreachable', sent: true }, 'the host may have compacted this session (unreachable); check before resuming the brief'],
    [{ ok: false, reason: 'refused', sent: true }, 'the host may have compacted this session (refused); check before resuming the brief'],
    // No answer, a timed-out child among them, may have sent the request.
    [undefined, 'the host may have compacted this session (no-answer); check before resuming the brief'],
    // An answer out of shape is no compaction it can confirm, and a reason that is not a plain word is not printed.
    [{ ok: 'yes' }, 'the host may have compacted this session (no-answer); check before resuming the brief'],
    [{ ok: false, reason: 'line\nbreak' }, 'the host may have compacted this session; check before resuming the brief'],
    // A request that never left, or one the service refused for its session, compacted nothing.
    [{ ok: false, reason: 'absent', sent: false }, 'the host did not compact this session (absent); a person resumes the brief'],
    [{ ok: false, reason: 'not-found', sent: false }, 'the host did not compact this session (not-found); a person resumes the brief'],
    [{ ok: false, reason: 'invalid', sent: false }, 'the host did not compact this session (invalid); a person resumes the brief'],
  ];
  for (const [answer, why] of cases) {
    const result = gate(setting, { env, run: compactRun(answer).run });
    assert.deepEqual(result.out, ['continue: none', `fallback: ${why}`], JSON.stringify(answer));
    assert.equal(readArmed(setting.store, 'ses_gate1'), null);
  }
  // A run that throws compacts nothing too.
  const thrown = gate(setting, { env, run: () => { throw new Error('spawn failed'); } });
  assert.deepEqual(thrown.out, ['continue: none', 'fallback: the host did not compact this session; a person resumes the brief']);
});

// What the auto reminder, the plan offer, and the project driver do with a `continue: none`: each defers to the
// session-handoff skill's continue step, the one source of which lines end the turn, and that step ends it on both of
// the gate's own stop lines, read from the gate: one that may have compacted, and one another session may own.
test('the compact reminder and the project driver defer every continue: none to the skill\'s continue step, which ends the turn on the gate\'s stop lines', async (t) => {
  const setting = setup(t, { continue: 'compact' });
  passCheck(setting);
  const env = { ...process.env, ...OPENCODE_GATE };
  const fallbackOf = (answer) => gate(setting, { env, run: compactRun(answer).run }).out[1].slice('fallback: '.length);
  const maybe = fallbackOf({ ok: false, reason: 'unreachable', sent: true });
  // A launch claim that still holds, as an earlier start whose outcome is unknown leaves: the gate's ownership stop.
  writeFileSync(path.join(setting.store.dir, 'claim-ses_gate1.json'), `${JSON.stringify({ at: Date.now(), kept: true, claimId: 'a'.repeat(32) })}\n`);
  const owned = fallbackOf(compacted);
  assert.ok(owned.endsWith(OWNED_ELSEWHERE), owned);
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian', file), 'utf8').replace(/\s+/gu, ' ');
  const skill = flat('skills/session-handoff/SKILL.md');
  const stop = skill.slice(skill.indexOf('- `continue: none`:'), skill.indexOf('tell that line and end the turn;'));
  assert.ok(stop.length > 0 && maybe.startsWith(MAY_HAVE_COMPACTED) && stop.includes(MAY_HAVE_COMPACTED), `the step ends the turn on: ${maybe}`);
  const ownedWords = /or (another session may own this work), $/u.exec(stop)?.[1];
  assert.ok(ownedWords && OWNED_ELSEWHERE.toLowerCase().startsWith(ownedWords), `the step ends the turn on: ${owned}`);
  const opencode = HOSTS.find(host => host.id === 'opencode');
  const routed = await continuation({ mode: 'auto', continue: 'compact' }, opencode, null, null, null);
  for (const text of [stopLike(routed), planApprovedContext({ mode: 'auto', costRatio: 2, maxTokens: 0 }, sessionUsage(LONG_TRANSCRIPT), routed)]) {
    assert.ok(text, 'the reminder fired');
    // The clause on `continue: none` sends the agent to the step it ran, and keeps it working only on any other.
    const none = text.slice(text.indexOf('When it prints `continue: none`'));
    assert.match(none, /^When it prints `continue: none`, follow that step: it ends this turn when the session may still compact or another session may own the work\. On any other `continue: none`, nothing compacts this session and nobody resumes the brief: say so in one line, and (keep working here|start the build here), in this turn\.$/u);
    assert.ok(text.indexOf('run the session-handoff skill') < text.indexOf('When it prints `continue: none`'), 'that step is the skill\'s');
  }
  // The driver follows the same step and keeps driving only where it does not end the turn.
  const loop = flat('skills/project-autopilot/references/loop.md');
  const handOn = loop.slice(loop.indexOf('3. Run `aidrian project handoff <run> <brief>`'), loop.indexOf('Never end the turn with the run still going'));
  assert.match(handOn, /Then follow the `session-handoff` skill's continue step\. 4\. When that step ends the turn on a `continue: none` line, as when another session may own the work, end it\. On any other `continue: none`, on `continue: clear`, or after a second refusal, keep driving in this session/u);
});
const stopLike = (routed) => handoffReason('auto', { tokens: 200_000, next: ['the context reaches 400k tokens'], ...routed });

test('a host that lists compact with no compaction or no step compacts nothing, and the gate does not throw', (t) => {
  const setting = setup(t, { continue: 'compact' });
  passCheck(setting);
  const opencode = HOSTS.find(host => host.id === 'opencode');
  const real = opencode.capabilities.handoffContinue;
  t.after(() => { opencode.capabilities.handoffContinue = real; });
  const env = { ...process.env, ...OPENCODE_GATE };
  for (const declared of [{ routes: ['compact'] }, { routes: ['compact'], steps: {}, compact: real.compact },
    { routes: ['compact'], steps: real.steps }]) {
    opencode.capabilities.handoffContinue = declared;
    const { calls, run } = compactRun(compacted);
    assert.deepEqual(gate(setting, { env, run }).out, ['continue: none',
      'fallback: this host lists the compact route but declares no compaction, so nothing was compacted; a person resumes the brief']);
    assert.equal(calls.length, 0);
  }
});

test('the compact route\'s credential reaches no argument, output or error: the gate through the real command line', { timeout: 30000 }, async (t) => {
  const setting = setup(t, { continue: 'compact' });
  passCheck(setting);
  const password = 'compact-route-password-not-a-real-one';
  const header = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const log = path.join(setting.root, 'requests.jsonl');
  // A service of its own process, since the gate's call is synchronous and would block a server in this one.
  const program = `const http = require('node:http'); const fs = require('node:fs');
const server = http.createServer((request, response) => { let body = ''; request.on('data', (c) => { body += c; });
  request.on('end', () => { fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ method: request.method, url: request.url,
    authorization: request.headers.authorization, body }) + '\\n');
    const id = JSON.parse(body || '{}').id; const session = request.url.split('/')[3];
    const ok = request.headers.authorization === ${JSON.stringify(header)} && session === 'ses_gate1';
    response.writeHead(ok ? 200 : 500, { 'content-type': 'application/json' });
    response.end(JSON.stringify(ok ? { data: { id, sessionID: session, time: { created: 1 }, type: 'compaction', payload: {}, delivery: 'queue' } }
      : { echo: request.headers.authorization })); }); });
server.listen(0, '127.0.0.1', () => process.stdout.write(server.address().port + '\\n'));`;
  // process-proof: the service must answer while the gate's spawnSync blocks this process, so it runs in its own.
  const service = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => service.kill());
  const port = await new Promise((resolve, reject) => {
    service.stdout.once('data', (chunk) => resolve(Number(String(chunk).trim())));
    service.once('exit', () => reject(new Error('the stub service exited')));
  });
  const state = path.join(setting.root, 'xdg');
  mkdirSync(path.join(state, 'opencode'), { recursive: true });
  writeFileSync(path.join(state, 'opencode', 'service.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, password }));
  const seen = [];
  const shown = [];
  const tokens = [];
  const run = (command, args, options) => {
    tokens.push(options.env?.[GRANT_ENV]);
    seen.push(JSON.stringify([command, ...args]), JSON.stringify(options.env ?? {}));
    shown.push(JSON.stringify([command, ...args]));
    // process-proof: the service module's own command line is what keeps the credential out of the gate's process.
    const result = runCommand(command, args, options);
    seen.push(String(result.stdout), String(result.stderr));
    shown.push(String(result.stdout), String(result.stderr), String(result.error ?? ''));
    return result;
  };
  const env = { ...process.env, ...OPENCODE_GATE, XDG_STATE_HOME: state };
  const result = gate(setting, { env, run });
  assert.equal(result.out[0], 'continue: compact', result.out.concat(result.err).join('\n'));
  // A request the service refuses, whose body echoes the header back, is no output of the gate's either.
  const refused = gate(setting, { env: { ...env, OPENCODE_SESSION_ID: 'ses_other' }, run });
  assert.deepEqual(refused.out, ['continue: none', 'fallback: the host may have compacted this session (refused); check before resuming the brief']);
  const output = [...seen, ...result.out, ...result.err, ...refused.out, ...refused.err].join('\n');
  for (const secret of [password, header, header.slice('Basic '.length)]) assert.ok(!output.includes(secret), 'the credential left the service process');
  // The gate's grant token travels in the child's environment alone: no argument, output or error of the child or the
  // gate shows it, and each was used up.
  assert.equal(tokens.length, 2);
  const printed = [...shown, ...result.out, ...result.err, ...refused.out, ...refused.err].join('\n');
  for (const token of tokens) {
    assert.match(token ?? '', /^[0-9a-f]{64}$/u, 'the gate issued a grant for the call');
    assert.ok(!printed.includes(token), 'the grant token was shown');
  }
  assert.deepEqual(readdirSync(path.join(state, 'aidrian', 'grants')), [], 'every grant was taken');
  // The control: the credential did reach the service, in the header of the one compact request each run made.
  const requests = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(requests.map(({ method, url, authorization }) => [method, url, authorization]),
    [['POST', '/api/session/ses_gate1/compact', header], ['POST', '/api/session/ses_other/compact', header]]);
  assert.equal(JSON.parse(requests[0].body).delivery, 'queue');
});
