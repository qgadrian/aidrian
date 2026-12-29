// Configured merge on a host whose guards are optional: the one helper that words it, the registration the installer
// keys the delivered skill text on, and the readiness line that reads the same word.
//
// The defect these close. The merge gate stopped reading `capabilities.mergeGuard` as the whole answer and now reads a
// guard receipt, but two surfaces still spoke for the old answer: the session's start line keyed on
// `mergeGuard === false`, which is permanently false on a receipt host by design, so every session was told never to
// merge in exactly the configuration where the gate permits it; and the merge-skill body swap keyed on nothing at all,
// a static table swapped unconditionally while the installer's own comment stated the condition and the line that
// computes the option sat four lines below it.
//
// WHAT THESE CASES DO NOT ESTABLISH: that a merge is permitted. `mergeGuardDelivery` selects text. Whether a session
// may merge is `hostGuardReceipt`'s state read at the gate, which these cases never reach, and the host row is one row
// of that gate. The start line's own three branches are in test/hook-session-start.test.mjs, where the prohibition it
// replaces is already pinned.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GUARD_SETUP_VAR, MERGE_GUARD_SCRIPTS, mergeGuardDelivery, readGuardReceipt, receiptFolder } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { GUARD_VARS, isolate } from '../plugins/aidrian/lib/review/env.mjs';
import { bodies, CONFIGURED_MERGE_SKILLS, configuredNotice, deliveryFor, descriptions, install, limits, shownDescription } from '../plugins/aidrian/opencode/install.mjs';
import { setup } from '../plugins/aidrian/opencode/bridge.mjs';
import { SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { unsupportedCapabilities } from '../scripts/opencode-readiness.mjs';
import claudeCode from '../plugins/aidrian/lib/hosts/claude-code.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { GUARDED_PATHS, POLICY_PATHS } from '../plugins/aidrian/lib/project.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const SETUP = 'f'.repeat(32);
const published = { [GUARD_SETUP_VAR]: SETUP };
// A host that declares only the weaker claim, as the one receipt host in HOSTS does, and one that declares neither.
const RECEIPT = Object.freeze({ id: 'example', name: 'Example', capabilities: Object.freeze({ mergeGuard: false, mergeGuardReceipt: true }) });
const SILENT = Object.freeze({ id: 'quiet', name: 'Quiet', capabilities: Object.freeze({}) });

test('merge delivery is one word per host, the unconditional capability first and everything else closed', () => {
  // The three answers, each from the declaration that makes it.
  assert.equal(mergeGuardDelivery(claudeCode, { env: {} }), 'unconditional');
  assert.equal(mergeGuardDelivery(RECEIPT, { env: published }), 'configured');
  assert.equal(mergeGuardDelivery(RECEIPT, { env: {} }), 'none');
  // The unconditional claim is read first, so a host declaring both is never described by the weaker one. Nothing
  // declares both today, which is why this is asked of a constructed host.
  assert.equal(mergeGuardDelivery({ capabilities: { mergeGuard: true, mergeGuardReceipt: true } }, { env: published }), 'unconditional');
  // Fail-closed over everything a missing or malformed declaration can be.
  for (const host of [SILENT, UNKNOWN_HOST, null, undefined, {}, { capabilities: null },
    { capabilities: { mergeGuard: 'true', mergeGuardReceipt: 'true' } }]) {
    assert.equal(mergeGuardDelivery(host, { env: published }), 'none', JSON.stringify(host ?? null));
  }
  // And over an identifier that is not one: only a non-empty string names a setup.
  for (const value of ['', undefined, null, 0, false, {}]) {
    assert.equal(mergeGuardDelivery(RECEIPT, { env: { [GUARD_SETUP_VAR]: value } }), 'none', JSON.stringify(value ?? null));
  }
  // The real adapters: exactly one host answers `configured` where a setup published one, and it is the one that
  // cannot declare `mergeGuard` at all.
  const configured = HOSTS.filter((host) => mergeGuardDelivery(host, { env: published }) === 'configured');
  assert.deepEqual(configured.map((host) => host.id), ['opencode']);
  for (const host of configured) assert.equal(host.capabilities.mergeGuard, false, host.id);
  // With nothing published, no host of any kind answers `configured`.
  for (const host of [...HOSTS, UNKNOWN_HOST]) assert.notEqual(mergeGuardDelivery(host, { env: {} }), 'configured', host.id ?? 'unknown');
});

// Why this is not the second reader of the forgeable record that was refused earlier: it reads the identifier's
// PRESENCE, which the module already declares is not a secret and grants nothing, and never the record's verdict. So a
// record on disk with no identifier in this process still answers `none`, and an identifier with no record at all still
// answers `configured`. The answer does not move with the record, in either direction, which is what says it reads none.
test('the delivery word reads no record: neither a receipt on disk nor the absence of one moves it', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'configured-merge-receipt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { XDG_STATE_HOME: home };
  const folder = receiptFolder(env);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const session = 'ses_delivery_probe';
  const scripts = Object.fromEntries(MERGE_GUARD_SCRIPTS.map((name) => [name, 'x'.repeat(64)]));
  const record = { at: Date.now(), setup: SETUP, version: 'x', base: 'x', host: 'x', scripts };
  writeFileSync(path.join(folder, `${session}.json`), `${JSON.stringify(record)}\n`, { mode: 0o600 });

  // A record is there, and without the identifier the word is still the closed one.
  assert.equal(mergeGuardDelivery(RECEIPT, { env }), 'none');
  // With the identifier the word is `configured`, while the reader that does judge the record refuses it: the word and
  // the permission are different answers from different readers, and only the second one permits anything.
  assert.equal(mergeGuardDelivery(RECEIPT, { env: { ...env, ...published } }), 'configured');
  assert.notEqual(readGuardReceipt(session, { env: { ...env, ...published } }).state, 'live', 'the record permits nothing');
  // With no record at all the word does not change.
  assert.equal(mergeGuardDelivery(RECEIPT, { env: { XDG_STATE_HOME: path.join(home, 'empty'), ...published } }), 'configured');
});

test('an isolated environment carries no published setup, so a reviewer or a test reads the closed answer', () => {
  assert.ok(GUARD_VARS.includes(GUARD_SETUP_VAR), 'the setup identifier is one of the variables isolation drops');
  const env = isolate({ ...published, AIDRIAN_GUARD_CLAIM: '{}', PATH: '/usr/bin' });
  assert.deepEqual(Object.keys(env), ['PATH']);
  assert.equal(mergeGuardDelivery(opencode, { env }), 'none');
});

// The vocabulary lives in one module. A surface that re-derived it from a capability is how the two answers drifted
// apart in the first place, so no reader of the delivery word reads a merge capability for itself.
test('no surface keyed on merge delivery reads a merge capability of its own', () => {
  for (const rel of ['plugins/aidrian/scripts/hook-session-start.mjs', 'scripts/opencode-readiness.mjs']) {
    assert.doesNotMatch(read(rel), /capabilities\s*\??\s*\.\s*mergeGuard(?:Receipt)?\b/u, rel);
    assert.match(read(rel), /mergeGuardDelivery\(/u, rel);
  }
  // The installer reads neither: it keys on the registration the bridge hands back, which is the only thing that says
  // this setup's guards took a callback.
  const installer = read('plugins/aidrian/opencode/install.mjs');
  assert.match(installer, /registration === 'registered'/u);
  assert.doesNotMatch(installer, /capabilities\s*\??\s*\.\s*mergeGuard(?:Receipt)?\s*===/u);
  assert.match(read('plugins/aidrian/lib/guard-receipt.mjs'), /export function mergeGuardDelivery\(host, \{ env = process\.env \} = \{\}\)/u);
});

// The bridge's own answer, which is the one fact about the guards that no file on the machine holds: whether this
// setup's blocking tool hook and shell callback both took a callback. The installer may key on this and on nothing
// else, because an install that asks for guards whose hook OpenCode refused published nothing and judges nothing.
function bridgeContext({ tool = true, shell = true } = {}) {
  const refuse = () => { throw Error('refused'); };
  const stream = { async *[Symbol.asyncIterator]() {} };
  const entries = new Map();
  return {
    entries,
    options: { sessionGuards: true },
    location: { directory: ROOT },
    app: { version: '2.6.7' },
    tool: { hook: tool ? async () => {} : refuse },
    session: { hook: async () => {} },
    shell: { hook: shell ? async () => {} : refuse },
    event: { subscribe: async () => stream },
    rpc: { register: async () => {} },
    agent: { list: async () => ({ data: [] }) },
    skill: { transform: (apply) => apply({ get: () => undefined, add: (entry) => entries.set(entry.id, entry) }) },
  };
}

test('the bridge reports its guard registration, and fails closed on either half or on a setup that throws', async () => {
  const guards = SESSION_GUARDS;
  assert.equal(await setup(bridgeContext(), { guards }), 'registered');
  assert.equal(await setup(bridgeContext({ tool: false }), { guards }), 'unregistered', 'the blocking tool hook judges nothing');
  assert.equal(await setup(bridgeContext({ shell: false }), { guards }), 'unregistered', 'no shell of this session can read a receipt as its own');
  // A context that throws before either half is known: the catch answers with the refusing word, never with nothing.
  for (const context of [null, {}]) assert.equal(await setup(context), 'unregistered', JSON.stringify(context));
  // An install that asks for no guards at all routes no blocking hook, so it is unregistered however well it registers.
  assert.equal(await setup(bridgeContext(), { guards: undefined }), 'unregistered');
});

test('what each skill is delivered keys on the registration, never on the option', () => {
  for (const id of CONFIGURED_MERGE_SKILLS) {
    assert.deepEqual(deliveryFor(id, 'registered'), { notice: configuredNotice, replaced: false }, id);
    for (const registration of ['unregistered', undefined, null, 'true', true]) {
      assert.deepEqual(deliveryFor(id, registration), { notice: limits[id], replaced: true }, `${id}: ${String(registration)}`);
    }
  }
  // The lesson-triage body is replaced in both configurations: guards judge calls, they do not sanitize text, so no
  // configuration bears on a body that exists because another project's words would reach a command line.
  assert.ok(bodies['lesson-triage'] && !CONFIGURED_MERGE_SKILLS.includes('lesson-triage'));
  for (const registration of ['registered', 'unregistered']) {
    assert.deepEqual(deliveryFor('lesson-triage', registration), { notice: limits['lesson-triage'], replaced: true }, registration);
  }
  // A skill with no notice of its own is unchanged by either answer.
  for (const registration of ['registered', 'unregistered']) {
    assert.deepEqual(deliveryFor('knowledge', registration), { notice: null, replaced: true }, registration);
  }
  // Every skill a registered setup changes has a replaced body and description to stop replacing.
  for (const id of CONFIGURED_MERGE_SKILLS) assert.ok(bodies[id] && descriptions[id], id);
  assert.deepEqual([...CONFIGURED_MERGE_SKILLS].sort(), ['autopilot', 'pr-auto-merge', 'pr-merge-when-green']);
});

// The shared skill as the installer reads it, by the installer's own frontmatter pattern rather than by an offset of
// this file's own: a body compared against a differently sliced source would pass for the wrong reason.
const FRONTMATTER = /^---\nname: ([\w-]+)\ndescription: ([^\n]+)\n(?:disable-model-invocation: true\n)?---\n+([\s\S]+)$/u;
const sharedOf = (id) => {
  const [, name, description, content] = FRONTMATTER.exec(read(`plugins/aidrian/skills/${id}/SKILL.md`));
  assert.equal(name, id);
  return { description, content };
};

test('a registered setup is delivered the shared merge steps and the shared description, headed by the configured notice', async () => {
  const context = bridgeContext();
  await install(context);
  for (const id of CONFIGURED_MERGE_SKILLS) {
    const entry = context.entries.get(id);
    assert.ok(entry, `${id} is delivered`);
    const shared = sharedOf(id);
    assert.ok(shared.content.length > 1000, `${id}: the shared body is substantial`);
    assert.equal(entry.content, `${configuredNotice}\n\n${shared.content}`, `${id}: the configured notice then the shared steps`);
    assert.equal(entry.description, shared.description, `${id}: the shared description, not this host's replacement`);
    assert.notEqual(entry.description, shownDescription(id), id);
    // The replaced body is not what the host receives, and the shared workflow is.
    assert.ok(!entry.content.includes(read(`plugins/aidrian/opencode/skill-bodies/${id}.md`).trimEnd()), `${id}: the replaced body is still delivered`);
  }
  // The shared pr-merge-when-green runs the merge from a command block of its own, so what a configured install
  // receives really is an executable workflow and not a reworded refusal.
  assert.match(context.entries.get('pr-merge-when-green').content, /^\s*gh pr merge /mu);
  // Shared steps delivered whole follow the shared skill's own `disable-model-invocation`, as every other host does.
  assert.equal(context.entries.get('pr-auto-merge').autoinvoke, undefined, 'the shared skill is model-invocable, so the delivered one is');
  for (const id of ['pr-merge-when-green', 'autopilot']) {
    assert.match(read(`plugins/aidrian/skills/${id}/SKILL.md`), /^disable-model-invocation: true$/mu, id);
    assert.equal(context.entries.get(id).autoinvoke, false, id);
  }
  // The lesson-triage replacement is delivered under the same registration, with its own notice and `autoinvoke`.
  const triage = context.entries.get('lesson-triage');
  assert.equal(triage.content, `${limits['lesson-triage']}\n\n${read('plugins/aidrian/opencode/skill-bodies/lesson-triage.md')}`);
  assert.equal(triage.description, shownDescription('lesson-triage'));
  assert.equal(triage.autoinvoke, false);
});

test('an install whose guard hook was refused keeps the replaced bodies, as an install that asked for none does', async () => {
  for (const seams of [{ tool: false }, { shell: false }]) {
    const context = bridgeContext(seams);
    await install(context);
    for (const id of CONFIGURED_MERGE_SKILLS) {
      const entry = context.entries.get(id);
      assert.equal(entry.content, `${limits[id]}\n\n${read(`plugins/aidrian/opencode/skill-bodies/${id}.md`)}`, `${id}: ${JSON.stringify(seams)}`);
      assert.equal(entry.description, shownDescription(id), id);
      assert.equal(entry.autoinvoke, false, id);
    }
  }
});

// The sentence a project must read before switching configured merge on. It ships verbatim with the delivered text and
// in the two doc sections that already carry containment language, and it may never be softened: "verified" or
// "attested" would claim for the host row exactly what the sentence exists to deny.
const HONEST = 'Turning configured merge on means the harness stops requiring a person to perform the merge. It does not mean the\n' +
  'machine can prove the session behaved';
const MARKER = 'discipline marker that a session could write for itself';
const SOFTENED = /the host row is (?:a )?(?:verified|attested|proven|trusted)/iu;
// A blockquote carries the sentence in both docs, so the `> ` marker goes before the lines are joined; without that a
// quoted sentence would read as absent and the case would ask for a second, unquoted copy of it.
const flat = (text) => text.split('\n').map((line) => line.replace(/^\s*>\s?/u, '')).join(' ').replace(/\s+/gu, ' ');

test('the honest sentence ships with the configured notice and in the merge-trust and host-row sections, unsoftened', () => {
  assert.ok(configuredNotice.includes(HONEST), 'the delivered notice carries it');
  assert.ok(configuredNotice.includes(MARKER));
  assert.doesNotMatch(flat(configuredNotice), SOFTENED);
  for (const file of ['docs/review.md', 'docs/providers/opencode.md']) {
    const text = flat(read(file));
    assert.ok(text.includes(flat(HONEST)), `${file} does not carry the sentence`);
    assert.ok(text.includes(MARKER), file);
    assert.doesNotMatch(text, SOFTENED, `${file} softens the host row into a proof`);
  }
  // Non-vacuous: each softening the rule exists to catch is caught.
  for (const was of ['the host row is verified', 'the host row is attested', 'the host row is a proven marker']) {
    assert.match(was, SOFTENED, was);
  }
});

// Measured on this branch: under guards-on, no write rule refuses a session's write to the git-ignored machine switch.
// The main-checkout rule allows it precisely because it is git-ignored, and `hook-write.mjs` has no other rule naming
// it, so a configured install leaves the switch writable by the session it authorizes. That is accepted, not proven,
// and the host-row section has to say so rather than leave it unsaid.
test('the host-row section names the machine switch as writable by the session it authorizes', () => {
  const text = flat(read('docs/providers/opencode.md'));
  assert.ok(text.includes('writable by the session it authorizes'), 'the residual is not named');
  assert.ok(text.includes('.aidrian.local.json'), 'the file it is about is not named');
  // It is a policy file for the merge gate's paths row, which is a different protection and closes nothing here.
  assert.match('.aidrian.local.json', GUARDED_PATHS);
  assert.match('.aidrian.local.json', POLICY_PATHS);
});
