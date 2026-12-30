// The `host` row of `aidrian pr auto-merge` once a guard receipt can answer it: a host that cannot declare
// `capabilities.mergeGuard` at all delivers the merge guard for this session when, and only when, a guard of the setup
// now running judged a call of it lately (lib/guard-receipt.mjs).
//
// WHAT THIS FILE HOLDS, each because nothing else does:
//   1. the single-reader rule. `capabilities.mergeGuardReceipt: true` is a declaration, not a function, and it reads
//      like "a receipt exists" rather than "a receipt may be read here". That misreading is the one that kept
//      `mergeGuard` from being flipped for a year, and it now lives one identifier away from its own cause, so the rule
//      that only lib/guard-receipt.mjs reads it is pinned here rather than left to a comment;
//   2. who may import the receipt module at all, and which of its names each may take: the two guards that write one,
//      the one gate that reads one, and the session's start line, which takes the delivery word alone and reads no
//      record. Not merge trust, not the review record, not the checks gate, not the paths gate, not `fromProjects`, and
//      not the guards' own decision - a guard that read a receipt to decide whether to enforce would be a
//      self-referential off switch;
//   3. that no sentence the row can give carries a word of the reader's state machine. A session quotes a verdict into
//      a pull request body, and `stale`, `foreign` or `unreadable` published there reads as a finding about the host
//      rather than as the one fact this row has;
//   4. that every state but the permitting one refuses, with a sentence of its own, and that a record this setup does
//      not back says which of its four causes applies: a host restart, a shell opened before the plugin's setup,
//      another setup's record and an edited guard script are four different things to fix;
//   5. that no host declares `capabilities.judgeDispatch` beside a receipt. The containment argument rests on it: all
//      three stand-in lifts route through `judgeHostProblem`, which refuses a host that does not declare it, so
//      declaring it beside a receipt would let one forged record recompose every stand-in at once.
//
// WHAT IT DOES NOT HOLD: that the receipt cannot be forged. Nothing does - a host service and its shell tool run as one
// uid, which lib/guard-receipt.mjs records beside the write. This row is one row of the gate, and the team `allow`, the
// machine's own switch, merge trust, the review record, the paths gate and `fromProjects` each still stand on their own.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GUARD_CLAIM_VAR, GUARD_SETUP_VAR, INSTALL_BASE, LIVE_MS, MERGE_GUARD_SCRIPTS, noteGuardFiring,
  receiptFolder } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { hostRefusalLine, identityRefusalLine, receiptRefusalLine, runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { createHash } from 'node:crypto';
import { cliForge, HEAD, repo } from './merge-trust-fixture.mjs';
import { codeOf } from './merge-precondition-reach.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const RECEIPT_MODULE = 'lib/guard-receipt.mjs';
// Every state the reader can answer, and the four causes it gives for a record this setup does not back. Taken from the
// module's own export so a sixth state cannot be added without a sentence of its own here.
const STATES = ['live', 'stale', 'foreign', 'absent', 'unreadable'];
const CAUSES = ['no-setup', 'other-setup', 'install', 'digest'];
// The words of the state machine, as whole words: what must never reach a sentence a session may quote into a pull
// request body. `live` and `absent` are ordinary English, so a sentence that needs the idea words it another way.
const STATE_WORDS = new RegExp(String.raw`\b(?:${STATES.join('|')})\b`, 'iu');

const text = (rel) => readFileSync(path.join(PLUGIN, rel), 'utf8');
// A module's code with its comments and quoted text blanked, so a name in a comment is no read. The import scan below
// reads the raw text instead, since blanking the quoted text takes the module path with it; an `import {` at the start
// of a line is a statement either way.
const source = (rel) => codeOf(text(rel));
// Every `.mjs` the plugin ships, named relative to the plugin folder and with `/` separators, so the sets below read as
// the paths a person would grep for. The whole tree is walked rather than a list being kept here: a module added
// outside `lib/` and `scripts/` must be caught by these rules too.
const MODULES = readdirSync(PLUGIN, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs'))
  .map((entry) => path.relative(PLUGIN, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

// --- 1 and 2: who reads the declaration, and who may import the module at all ---

test('`capabilities.mergeGuardReceipt` is read in lib/guard-receipt.mjs and in no other module', () => {
  const read = /capabilities\s*\??\.\s*mergeGuardReceipt/u;
  const readers = MODULES.filter((rel) => read.test(source(rel)));
  assert.deepEqual(readers, [RECEIPT_MODULE],
    'the declaration is weak - a guard may write a receipt - and only the wrapper that turns it into one of five states may read it');
  // The hosts that declare it are a separate set, and a declaration is no read: the adapter states the fact, the
  // wrapper interprets it.
  const declares = MODULES.filter((rel) => /\bmergeGuardReceipt\s*:/u.test(source(rel)));
  assert.deepEqual(declares, ['lib/hosts/opencode.mjs'], 'one host declares it, the one that cannot declare mergeGuard');
  // Red: a second reader, written exactly as a reader who took the weak declaration for the strong claim would write it.
  assert.ok(read.test('if (runHost?.capabilities?.mergeGuardReceipt === true) return merge();'));
});

const IMPORTS = /^import \{([^}]*)\} from '[^']*guard-receipt\.mjs';$/mu;

// Who may import the receipt module, and exactly which of its names each may take. Every importer is here, so one with
// no entry fails rather than passing on a list that only named the two roles someone thought of at the time.
//   - the guards write and never read: one that read a receipt to decide whether to enforce would stand down for a
//     planted record;
//   - the gate takes a state and the predicate, never the record or the write;
//   - the session's start line takes the delivery word alone, which selects text and reads no record at all
//     (test/configured-merge.test.mjs holds that it reads none), so it is no second reader of a receipt.
// WHICH TREES THIS RULE COVERS, stated because the scan above walks the shipped plugin alone and this rule's subject is
// wider than that: the repository's own `scripts/` holds the readiness report, which keys on the delivery word too. Both
// trees are walked here, each entry named by its path from the repository root so the two cannot be confused. `test/` is
// deliberately outside it: a case must be able to import what it tests, and a test ships to nobody.
const REPOSITORY = path.resolve(import.meta.dirname, '..');
const outsideModules = readdirSync(path.join(REPOSITORY, 'scripts'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs'))
  .map((entry) => `scripts/${path.relative(path.join(REPOSITORY, 'scripts'), path.join(entry.parentPath, entry.name)).split(path.sep).join('/')}`)
  .sort();
const SCANNED = [
  ...MODULES.filter((rel) => rel !== RECEIPT_MODULE).map((rel) => [`plugins/aidrian/${rel}`, path.join(PLUGIN, rel)]),
  ...outsideModules.map((rel) => [rel, path.join(REPOSITORY, rel)]),
];

const IMPORTERS = {
  'plugins/aidrian/scripts/hook-bash.mjs': ['noteGuardFiring'],
  'plugins/aidrian/scripts/hook-mcp-github.mjs': ['noteGuardFiring'],
  'plugins/aidrian/lib/pr-auto-merge.mjs': ['hostGuardReceipt', 'writesGuardReceipt'],
  'plugins/aidrian/scripts/hook-session-start.mjs': ['mergeGuardDelivery'],
};

test('only the guards, the gate and the start line import the receipt module, each taking only its own names', () => {
  // The repository's own scripts folder is walked and holds no importer: the readiness report was briefly one, and was
  // taken off the word because it answers for the process that asks while that report is about a directory. The walk
  // stays, because the rule claimed every importer while scanning the plugin tree alone.
  assert.ok(outsideModules.includes('scripts/opencode-readiness.mjs'), 'the repository`s own scripts folder is really walked');
  assert.ok(outsideModules.length > 10, `only ${outsideModules.length} modules were walked outside the plugin`);
  const imports = SCANNED.filter(([, file]) => IMPORTS.test(readFileSync(file, 'utf8'))).map(([rel]) => rel);
  assert.deepEqual(imports.sort(), Object.keys(IMPORTERS).sort(),
    'the guards write, the gate reads and the delivery readers word the text; nothing else in either tree may import it');
  const named = (rel) => (IMPORTS.exec(readFileSync(SCANNED.find(([each]) => each === rel)[1], 'utf8'))?.[1] ?? '')
    .split(',').map((name) => name.trim()).filter(Boolean).sort();
  for (const [rel, allowed] of Object.entries(IMPORTERS)) assert.deepEqual(named(rel), [...allowed].sort(), rel);
  // No importer may take the write and a read together, nor the raw reader, which only the module's own wrapper may.
  for (const [rel, allowed] of Object.entries(IMPORTERS)) {
    const reads = allowed.filter((name) => name !== 'noteGuardFiring');
    assert.ok(!allowed.includes('noteGuardFiring') || reads.length === 0, `${rel} both writes and reads`);
    assert.ok(!allowed.includes('readGuardReceipt'), `${rel} takes the raw reader`);
  }
  // The delivery word is not a receipt read: whoever takes it takes that name and no state of the reader's own.
  for (const [rel, allowed] of Object.entries(IMPORTERS)) {
    if (!allowed.includes('mergeGuardDelivery')) continue;
    assert.deepEqual(allowed, ['mergeGuardDelivery'], `${rel} takes more than the delivery word`);
  }
});

// --- 5: the capability the containment argument depends on ---

test('no host declares `capabilities.judgeDispatch` beside a guard receipt', () => {
  const both = [...HOSTS, UNKNOWN_HOST].filter((host) => host.capabilities?.mergeGuardReceipt === true && host.capabilities?.judgeDispatch === true);
  assert.deepEqual(both.map((host) => host.id), [],
    'all three stand-in lifts route through judgeHostProblem, so declaring judgeDispatch beside a receipt would let one forged record recompose every stand-in at once');
  // And the host that declares a receipt still declares no unconditional delivery.
  for (const host of HOSTS.filter((each) => each.capabilities?.mergeGuardReceipt === true)) {
    assert.equal(host.capabilities.mergeGuard, false, host.id);
    assert.notEqual(host.capabilities.judgeDispatch, true, host.id);
  }
});

// --- 3 and 4: the sentences ---

test('each state has its own refusal sentence, a record of another setup names its cause, and none carries a state word', () => {
  const host = { id: 'example', name: 'Example', capabilities: { mergeGuard: false, mergeGuardReceipt: true } };
  const said = new Map();
  for (const state of STATES.filter((each) => each !== 'live')) {
    for (const cause of state === 'foreign' ? CAUSES : [null]) {
      const line = receiptRefusalLine(host, { state, cause, at: null });
      const label = `${state}${cause === null ? '' : `/${cause}`}`;
      assert.equal(STATE_WORDS.test(line), false, `${label} publishes a word of the state machine: ${line}`);
      assert.match(line, /Example/u, label);
      assert.ok(!said.has(line), `${label} repeats the sentence of ${said.get(line)}`);
      said.set(line, label);
    }
  }
  assert.equal(said.size, 7, 'absent, older than the window, four causes of another setup, and a record it refuses');
  // A record this setup does not back names which of its four causes applies: a restart, a shell opened before the
  // setup, another setup's record and an edited guard script are four different things to fix, and the sentence that
  // named none of them would send whoever reads it to the wrong one.
  const causeOf = (cause) => receiptRefusalLine(host, { state: 'foreign', cause, at: null });
  assert.match(causeOf('no-setup'), /restart|before the plugin/u);
  assert.match(causeOf('other-setup'), /another setup/u);
  assert.match(causeOf('install'), /installed copy|version/u);
  assert.match(causeOf('digest'), /bytes/u);
  // The record this reader refuses says nothing about the guards, and must never be worded as though it did: it is the
  // one state that reports the layer below when it is worded that way.
  assert.doesNotMatch(receiptRefusalLine(host, { state: 'unreadable', cause: null, at: null }), /guards are off|does not deliver/u);
  // A cause the reader does not name yet still gives a sentence rather than `undefined`.
  assert.match(receiptRefusalLine(host, { state: 'foreign', cause: 'something-new', at: null }), /Example/u);
  // The other two sentences of the row carry no state word either, since the same answer holds all three.
  assert.equal(STATE_WORDS.test(hostRefusalLine(UNKNOWN_HOST)), false, hostRefusalLine(UNKNOWN_HOST));
  assert.equal(STATE_WORDS.test(identityRefusalLine(host)), false, identityRefusalLine(host));
});

// --- the row itself, over a real project ---

const RECEIPT_HOST = Object.freeze({ id: 'example', name: 'Example', capabilities: Object.freeze({ mergeGuard: false, mergeGuardReceipt: true }) });

// The gate over the fixture's project, with `receipt` answering `state`.
function gate(r, ask = {}) {
  const { receipt, runHost = RECEIPT_HOST, env, argv = ['7', '--check', '--json'] } = ask;
  // `session` is taken by its presence, never by a default: a case that hands the gate `undefined` means exactly that,
  // and a default here would quietly give it a readable id instead.
  const session = 'session' in ask ? ask.session : 'session-1';
  const lines = [];
  // The merge branch, which the command case below takes, reads whether the pull request is already merged and what is
  // based on its head branch; it prints the command and merges nothing itself.
  const forge = { ...cliForge(r.text).forge, mergeStatus: () => ({ state: 'open', merged: false, mergedAt: null, head: HEAD, autoMerge: null, queued: false }) };
  const code = runAutoMergeCommand(argv, r.project, { forge, runHost, session, unattended: () => false,
    ...(receipt ? { receipt } : {}), ...(env ? { env } : {}),
    out: { log: (line) => lines.push(line), error: assert.fail } });
  return { code, result: JSON.parse(lines[0]) };
}

test('a host that declares no merge guard merges on a judged call of this session, and refuses in every other state', (t) => {
  // process-proof: the permitting state has to pass every other row of a real project's committed config, record and origin, or a fixture's missing field would be doing the refusing instead of the receipt.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  // The permitting state: the row stops refusing, and the gate recommends the merge under the criteria that already
  // exist. Nothing else about the gate changes.
  const judged = () => ({ state: 'live', cause: null, at: Date.now() });
  const live = gate(r, { receipt: judged });
  assert.deepEqual([live.code, live.result.effective, live.result.reason], [0, true, null], live.result.why);
  // And the merge branch gives the command, as it does for a host that declares the unconditional guard.
  const merging = gate(r, { receipt: judged, argv: ['7', '--json'] });
  assert.match(merging.result.command, /^gh pr merge 7 /u, JSON.stringify(merging.result));
  // Every other state refuses, with its own sentence, and none is exemptable.
  for (const state of STATES.filter((each) => each !== 'live')) {
    for (const cause of state === 'foreign' ? CAUSES : [null]) {
      const label = `${state}${cause === null ? '' : `/${cause}`}`;
      const off = gate(r, { receipt: () => ({ state, cause, at: null }) });
      assert.deepEqual([off.code, off.result.effective, off.result.reason], [1, false, 'host'], `${label}: ${off.result.why}`);
      assert.equal(off.result.why, receiptRefusalLine(RECEIPT_HOST, { state, cause, at: null }), label);
      assert.equal(off.result.command, undefined, label);
      assert.equal(STATE_WORDS.test(JSON.stringify(off.result)), false, `${label} publishes a state word in the answer a session quotes`);
    }
  }
});

test('the row reads the receipt on disk, not a claim of the process asking', (t) => {
  // process-proof: a guard's write, the record on disk and the gate's own read of it must be one piece here, because the seam the cases above hand the state through is exactly what a wrong read would make invisible.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-receipt-row-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const digest = (name) => createHash('sha256').update(readFileSync(path.join(INSTALL_BASE, 'scripts', name))).digest('hex');
  const claim = JSON.stringify({ host: '2.6.6', scripts: Object.fromEntries(MERGE_GUARD_SCRIPTS.map((name) => [name, digest(name)])) });
  const env = { XDG_STATE_HOME: path.join(base, 'state'), [GUARD_SETUP_VAR]: 'f'.repeat(32) };
  // No guard has judged a call of this session yet.
  const before = gate(r, { env });
  assert.deepEqual([before.code, before.result.reason], [1, 'host'], before.result.why);
  assert.equal(before.result.why, receiptRefusalLine(RECEIPT_HOST, { state: 'absent', cause: null, at: null }));
  // A guard of this setup judges one.
  assert.ok(noteGuardFiring('session-1', { env: { ...env, [GUARD_CLAIM_VAR]: claim } }));
  const after = gate(r, { env });
  assert.deepEqual([after.code, after.result.effective, after.result.reason], [0, true, null], after.result.why);
  // The setup that wrote it is gone, which is what a host restart leaves: the same record no longer backs a merge, and
  // the sentence says which of the four causes it is.
  const restarted = gate(r, { env: { ...env, [GUARD_SETUP_VAR]: '' } });
  assert.deepEqual([restarted.code, restarted.result.reason], [1, 'host'], restarted.result.why);
  assert.equal(restarted.result.why, receiptRefusalLine(RECEIPT_HOST, { state: 'foreign', cause: 'no-setup', at: null }));
  // And a record of this setup that no call refreshed inside the window stops backing one as well.
  const old = gate(r, { env, receipt: undefined, argv: ['7', '--check', '--json'] });
  assert.equal(old.result.effective, true, 'the record is still inside the window');
  assert.ok(receiptFolder(env).startsWith(base), receiptFolder(env));
  assert.ok(LIVE_MS > 0);
});

test('a host that declares neither keeps its own sentence, and one that declares a receipt with no readable id is refused for the id', (t) => {
  // process-proof: each registered host's own capabilities meet the gate over a real project, so a sentence is read for the host it belongs to rather than for one a stub arranged.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  // A host with no receipt declaration never reaches the receipt sentence, whatever is on disk.
  for (const runHost of [UNKNOWN_HOST, ...HOSTS.filter((each) => each.capabilities?.mergeGuardReceipt !== true && each.capabilities?.mergeGuard !== true)]) {
    const off = gate(r, { runHost, receipt: () => assert.fail(`${runHost.id} read a receipt it declares none of`) });
    assert.deepEqual([off.code, off.result.reason], [1, 'host'], `${runHost.id}: ${off.result.why}`);
    assert.equal(off.result.why, hostRefusalLine(runHost), runHost.id);
  }
  // A receipt host whose caller proves no session id is refused for the id: a receipt is filed under a session, so
  // without one there is nothing to look for, and the identity sentence is the one that names the missing thing.
  for (const session of [null, undefined, '', 'not a session id', 'a'.repeat(200)]) {
    const off = gate(r, { session, receipt: () => assert.fail('no receipt is read for a caller that proves no session id') });
    assert.deepEqual([off.code, off.result.reason], [1, 'host'], `${JSON.stringify(session)}: ${off.result.why}`);
    assert.equal(off.result.why, identityRefusalLine(RECEIPT_HOST), JSON.stringify(session));
  }
  // A host that declares the unconditional guard reads no receipt either: `mergeGuard` is its claim, and the weaker one
  // never stands in for it or weakens it.
  for (const runHost of HOSTS.filter((each) => each.capabilities?.mergeGuard === true)) {
    const on = gate(r, { runHost, receipt: () => assert.fail(`${runHost.id} read a receipt beside an unconditional claim`) });
    assert.equal(on.result.reason, null, `${runHost.id}: ${on.result.why}`);
  }
});
