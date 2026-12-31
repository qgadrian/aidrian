// The published OpenCode install instructions, read as a person following them in order would.
// Two defects this guards, both found by a live trial in a disposable home outside any checkout
// (OpenCode 2.6.7, macOS 26.7.5 and Linux aarch64): `plugin add` appends, so a pin added on top of the
// `#main` entry leaves two entries of one plugin ID and closes the update path with
// `Duplicate plugin ID: aidrian`; and `plugin remove` stays invisible to `plugin list` until the
// service restarts. Both are instruction defects, so the contract is on the instructions.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { quorumRoles } from '../plugins/aidrian/lib/quorum.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const DOC = path.join(import.meta.dirname, '..', 'docs', 'providers', 'opencode.md');
const text = readFileSync(DOC, 'utf8');

// The body of one heading, up to the next heading of the same or a higher level.
function section(title, from = text) {
  const level = title.replace(/[^#]/gu, '').length;
  const start = from.indexOf(`\n${title}\n`);
  assert.notEqual(start, -1, `missing section: ${title}`);
  const body = from.slice(start + title.length + 2);
  const next = body.search(new RegExp(String.raw`^#{1,${level}} `, 'mu'));
  return (next === -1 ? body : body.slice(0, next)).replace(/^\n+/u, '');
}

// A fenced shell block's command lines, in order.
function commands(body) {
  return [...body.matchAll(/```(?:sh|bash|console)\n([\s\S]*?)```/gu)]
    .flatMap(([, block]) => block.split('\n'))
    .map((line) => line.replace(/\s+#.*$/u, '').trim())
    .filter(Boolean);
}

test('the section parser reads one heading, not the ones after it', () => {
  assert.match(section('## Install'), /^The plugin installs as a package/u);
  assert.ok(!section('## Install').includes('\n## '));
  assert.ok(section('## Install').includes('### Verify the installed scripts'));
  assert.ok(!section('### Verify the installed scripts').includes('### '));
});

test('pinning a release tells the reader to remove the entry it replaces', () => {
  const install = section('## Install');
  const pin = install.slice(install.indexOf('Pinned to a release'));
  const lines = commands(pin.slice(0, pin.indexOf('\n### ') === -1 ? undefined : pin.indexOf('\n### ')));
  const add = lines.findIndex((line) => /^opencode plugin add .*#v/u.test(line));
  const remove = lines.findIndex((line) => /^opencode plugin remove /u.test(line));
  assert.ok(add !== -1, 'the pin instruction gives no tag install command');
  assert.ok(remove !== -1, 'the pin instruction never removes the entry the tag replaces, so both entries stay');
  assert.ok(remove < add, 'the removal must come before the tag install');
  assert.match(pin, /Duplicate plugin ID/u, 'the failure a reader who skips the removal meets is not named');
});

test('removal has its own instruction, with the restart that makes it visible', () => {
  const remove = section('### Remove the plugin');
  const lines = commands(remove);
  assert.ok(lines.some((line) => /^opencode plugin remove /u.test(line)), 'no removal command');
  assert.ok(lines.some((line) => /^opencode service restart$/u.test(line)), 'no service restart after removal');
  assert.match(remove, /plugin list/u, 'what a reader sees before the restart is not named');
});

test('the team entry warns that it joins a global entry as a second entry of one ID', () => {
  const install = section('## Install');
  const team = install.slice(install.indexOf('For a team'));
  const body = team.slice(0, team.indexOf('\n### ') === -1 ? undefined : team.indexOf('\n### '));
  assert.ok(body.startsWith('For a team'), 'the team entry instruction is missing');
  assert.match(body, /Duplicate plugin ID/u,
    'a project entry on top of a global one makes two entries of one plugin ID, and the failure is not named');
  assert.ok(commands(body).some((line) => /^opencode plugin remove /u.test(line)),
    'the team entry never removes the global entry it joins, so both entries stay');
});

test('a changed ref is read stale until a plugin-loading command runs', () => {
  const remove = section('### Remove the plugin');
  assert.match(remove, /\(current\)/u,
    'a changed ref leaves the previous commit reported as `(current)`, and that stale read is not named');
  assert.ok(commands(remove).some((line) => /^opencode models$/u.test(line)),
    'no plugin-loading command is given for reading a changed ref');
});

test('setting a service variable stops the service first', () => {
  for (const title of ['## Running aidrian', '## Troubleshooting']) {
    const lines = commands(section(title)).filter((line) => /^opencode service /u.test(line));
    const set = lines.findIndex((line) => /^opencode service set /u.test(line));
    assert.ok(set !== -1, `${title} gives no service configuration command`);
    assert.ok(lines.slice(0, set).some((line) => /^opencode service stop$/u.test(line)),
      `${title} sets service configuration with the service running, which fails`);
    assert.ok(lines.slice(set + 1).some((line) => /^opencode service (start|restart)$/u.test(line)),
      `${title} never starts the service again after setting its configuration`);
  }
});

test('the folder a session calls the command from is named as a cache folder that can vanish under it', () => {
  // Nothing in the plugin can answer a call once that folder is gone, so the whole fix is what a session was told
  // before it: where the folder is, that a removal strands the session that is running, and which copy still answers.
  // test/bin-wrapper.test.mjs holds the behaviour this prose promises.
  // The one bullet, not the whole section: another bullet of it must not satisfy a claim about the eviction.
  const running = section('## Running aidrian').split(/^- /mu).map((text) => text.replaceAll(/\s+/gu, ' '))
    .find((text) => text.startsWith('**That folder is a cache directory'));
  assert.ok(running, 'Running aidrian holds no bullet for the folder vanishing under a running session');
  assert.match(running, /opencode\/npm\/git-aidrian-<hash>\/<timestamp>\/node_modules\/aidrian\/bin/u,
    'the section does not place the folder on a PATH it gives inside the OpenCode package cache');
  assert.match(running, /resolves that exact timestamped path once/u,
    'the section does not say that a session resolves the path once and keeps it');
  assert.match(running, /command not found/u,
    'the section does not name the failure a session meets when the folder is removed under it');
  // A new session in the same service reuses the copy that service loaded (Remove the plugin), so prose that offers
  // one as the recovery would send a reader to a session holding the same dead path.
  assert.match(running, /reuses the copy the service already loaded/u,
    'the section offers no account of what a session started after the removal gets');
  assert.match(running, /has not been read here/u,
    'the section states the refetch as read, where no trial here has read it');
  assert.match(running, /at that exact\s*path/u,
    'the section does not say that only the files back at the same path reach the session that is running');
  assert.match(running, /the switch is silent/u,
    'the section lets the start line stand as a warning for a copy the PATH switches to mid-session');
  assert.match(running, /no ledger row, no\s*root Stop check/u,
    'the section offers the vendored command without saying that the hooks of that session stay missing');
  assert.match(running, /\.\/plugins\/aidrian\/bin\/aidrian/u,
    'the section names no copy a checkout that vendors the plugin can run instead');
  assert.match(running, /session guards\]\(#optional-session-guards\) on and a blocking route that registered, not even that runs/u,
    'the section offers the vendored copy without saying that a guarded session cannot launch it, or claims it of a route that never registered');
  // A reader meets the symptom, not the mechanism, so the symptom has to reach the same account: in its own bullet,
  // since the section holds other bullets that link #running-aidrian for other reasons.
  const entry = section('## Troubleshooting').split(/^- /mu).map((text) => text.replaceAll(/\s+/gu, ' '))
    .find((text) => text.includes('command not found'));
  assert.ok(entry, 'the symptom a removed install shows is in no troubleshooting entry');
  assert.match(entry, /\(#running-aidrian\)/u,
    'the troubleshooting entry for that symptom does not reach the section that accounts for it');
  // Both passages tell a reader how to get out, so each carries the same three distinctions, and reverting either one
  // fails here: a restart is not itself the load, the executable has to be inside the package meant, and a `run` line
  // is no proof that a check came back, since the trace writes one for a missing script, a timeout and a failed exit
  // alike and names no session.
  for (const [where, text] of [['Running aidrian', running], ['Troubleshooting', entry]]) {
    assert.match(text, /drops the copy/u, `${where} reads the restart as the load itself`);
    assert.match(text, /loads the plugin again/u, `${where} does not say what loads the plugin after a restart`);
    assert.match(text, /fresh session/u, `${where} does not send the reader to a session that loaded the plugin again`);
    assert.match(text, /inside the intended package/u, `${where} takes any lookup of the command for the copy returning`);
    // `there` is the fresh session, so a passage pointing at an earlier session's result fails this: an old result
    // stands while the hooks of the session now running are still missing.
    assert.match(text, /the check the task needs (?:ran )?there/u,
      `${where} asks for no check run in that session, where an earlier result would do`);
    assert.match(text, /own result/u, `${where} does not say to read that check by its own result`);
    assert.match(text, /names no session/u, `${where} lets a trace line stand as proof that a check came back`);
  }
});

// One bullet of a list, from its bold lead up to the next bullet's lead.
function bullet(body, lead) {
  const start = body.indexOf(`- **${lead}`);
  assert.notEqual(start, -1, `missing bullet: ${lead}`);
  const rest = body.slice(start + lead.length);
  const next = rest.indexOf('\n- **');
  return next === -1 ? rest : rest.slice(0, next);
}

test('an upgrade tells the reader what a session already open keeps', () => {
  const remove = section('### Remove the plugin');
  assert.match(remove, /already open/u,
    'a session loaded before the swap keeps that copy, and the reader is not told which sessions an upgrade reaches');
  assert.match(remove, /start after it/u,
    'the reader is not told that the new copy reaches only the sessions started after the change');
  assert.match(remove, /managed/u,
    'the reading was taken from a managed-service session, and the section does not say which kind of session it holds for');
});

test('the mismatch and loaded-service results name the host each ran on', () => {
  const trial = section('### Install trial outside a checkout');
  const mismatch = bullet(trial, 'Mismatched versions.');
  for (const host of ['Linux', 'macOS']) {
    assert.ok(mismatch.includes(host), `the mismatch cases do not say they ran on ${host}`);
  }
  const loaded = bullet(trial, 'A loaded service after an upgrade.');
  assert.match(loaded, /macOS \d+\.\d+\.\d+/u, 'the loaded-service result names no host version');
  assert.match(loaded, /Node \d+\.\d+\.\d+/u, 'the loaded-service result names no Node version');
});

test('an install can be verified without a checkout of this repository', () => {
  const trial = section('### Install trial outside a checkout');
  const lines = commands(trial);
  assert.ok(lines.some((line) => /^opencode plugin list$/u.test(line)), 'no checkout-free install check');
  assert.ok(lines.some((line) => /^command -v aidrian$/u.test(line)), 'no check of the installed executable');
  // Every command a reader outside a checkout runs must be the installed `aidrian` or OpenCode itself,
  // never a `node scripts/...` path that only a checkout has.
  for (const line of lines) {
    assert.doesNotMatch(line, /^node scripts\//u, `${line} needs a checkout of this repository`);
  }
});

// The README is the only install page a fresh machine reads, so its OpenCode section has to carry
// every step, not a pointer alone: a reader who stops there got the plugin and no agents.
const ROOT = path.join(import.meta.dirname, '..');
const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const openCode = () => section('### OpenCode', readme);
// A fenced block of any language, for a snippet a reader pastes rather than runs.
const fenced = (body) => [...body.matchAll(/```[a-z]*\n([\s\S]*?)```/gu)].map(([, block]) => block);

// Required setup, by the section's own boundary: everything before its first optional subsection. A step below that
// heading reads as present in the section while a reader who skips the optional part never reaches it, so the install
// is read from above the line and not from the section as a whole.
function requiredSetup() {
  const body = openCode();
  const optional = body.search(/^#### .*\(optional\)$/mu);
  assert.notEqual(optional, -1,
    'the OpenCode section marks no optional subsection, so required setup has no boundary to read it from');
  return body.slice(0, optional);
}

// The block of required setup that installs the roles: the one that previews and applies the selection this section
// tells a reader to install. A further block showing a custom selection is left alone, and cannot stand in for this
// one, since a reader who follows the section runs this selection and no other.
// The whole argument list, anchored: the installer takes `--review-team` as the only selection, so
// `--review-team-only` or `--review-team aidrian-explorer` is a command that installs nothing. These two patterns
// are the only ones any check of the install uses, so no looser match of a neighbouring example can satisfy one.
const PREVIEW = /^node \S*opencode-agent-setup\.mjs install --review-team$/u;
const APPLY = /^node \S*opencode-agent-setup\.mjs --apply install --review-team$/u;

function installBlock() {
  const blocks = fenced(requiredSetup())
    .map((text) => text.split('\n').map((line) => line.trim()).filter(Boolean))
    .filter((lines) => lines.some((line) => PREVIEW.test(line)) && lines.some((line) => APPLY.test(line)));
  assert.equal(blocks.length, 1, 'required setup must hold exactly one block that previews and applies the install '
    + `of --review-team, the selection the section gives; it holds ${blocks.length}`);
  return blocks[0];
}

test('the README OpenCode section installs the agents, not the plugin alone', () => {
  const lines = installBlock();
  assert.ok(lines.findIndex((line) => PREVIEW.test(line)) < lines.findIndex((line) => APPLY.test(line)),
    'the README applies the agent install before previewing it');
});

test('the README agent install says where the checkout it runs from comes from', () => {
  // `opencode plugin add` makes no checkout, and the installed plugin puts `aidrian` on the PATH only inside an
  // OpenCode shell, so a bare relative path here leaves a reader in their own terminal with nothing to run.
  const lines = commands(requiredSetup());
  const setup = lines.findIndex((line) => /opencode-agent-setup\.mjs/u.test(line));
  const clone = lines.findIndex((line) => /^git clone /u.test(line));
  assert.ok(clone !== -1 && clone < setup,
    'the agent install runs a path out of a checkout the README never tells the reader to make');
  // The restart the roles need, read from the install block itself: a reader who installs roles and stops there must
  // still have been told to restart, so neither the later restart for the orchestration option nor one under its
  // heading can stand in for this one, wherever the option's own literal happens to sit.
  const inBlock = installBlock();
  const apply = inBlock.findIndex((line) => APPLY.test(line));
  assert.ok(inBlock.slice(apply).some((line) => /^opencode service restart$/u.test(line)),
    'the block that installs the roles never restarts the service, so a reader who stops there never does');
  assert.match(openCode(), /started after/u,
    'the README does not say that a session already open keeps the roles it started with');
});

test('the README says which roles the selection it gives installs, and that it is one selection', () => {
  // The selection itself, so a role added to or dropped from the product quorum fails this rather than the README
  // naming six roles the command no longer installs.
  const { roles, judge } = quorumRoles('product', DEFAULTS.quorum);
  const team = new Set([coordinator, ...[...Object.values(roles), judge].map(({ agent }) => `aidrian-${agent}`)]);
  assert.ok(team.size > 1, 'the product quorum resolved to no roles, so this check proves nothing');
  for (const id of team) {
    assert.ok(openCode().includes(id), `--review-team installs ${id}, and the README does not name it`);
  }
  assert.match(openCode(), /install aidrian-coordinator aidrian-explorer/u,
    'the README gives no custom selection, so a reader needing another role has no form to copy');
});

test('the README OpenCode section names the option a coordinated launch needs', () => {
  // The option as a reader pastes it, not the word: prose about orchestration with no literal leaves nothing to copy.
  const body = openCode();
  assert.ok(fenced(body).some((block) => block.includes('"orchestration": true')),
    'no snippet in the section carries the option literal a coordinated launch needs');
  assert.match(body, /sessionGuards/u,
    'the section edits the plugin entry without saying to keep the session guards option it may already hold');
  // The plugin reads the option as it loads, so the restart a reader needs is the one after the edit, not the
  // earlier one that picked the roles up.
  const after = body.slice(body.lastIndexOf('"orchestration": true'));
  assert.ok(commands(after).some((line) => /^opencode service restart$/u.test(line)),
    'nothing restarts the service after the option is saved, so the reader runs a plugin that never read it');
});

test('the README OpenCode section says the roles other than the coordinator are not primary agents', () => {
  const body = openCode();
  assert.ok(!/pending/u.test(body),
    'the README calls something pending, so a reader looks for nothing to install');
  assert.match(body, /subagent/u,
    'the README does not say that the installed roles other than the coordinator are subagents, '
    + 'so a reader looks for them in the agent switcher');
  assert.match(body, /primary/u, 'the README does not say which installed role is a primary agent');
});

test("every provider-doc anchor the README's OpenCode section links resolves to a heading there", () => {
  const anchors = [...openCode().matchAll(/\(docs\/providers\/opencode\.md#([a-z0-9-]+)\)/gu)].map(([, id]) => id);
  assert.ok(anchors.length, 'the section links the provider doc nowhere, so a reader has no detail to go to');
  const headings = new Set([...text.matchAll(/^#{2,4} (.+)$/gmu)]
    .map(([, title]) => title.toLowerCase().replaceAll(/[^a-z0-9 -]/gu, '').replaceAll(' ', '-')));
  for (const id of new Set(anchors)) {
    assert.ok(headings.has(id), `the README links docs/providers/opencode.md#${id}, which is no heading there`);
  }
});

test('every script the README tells a reader to run is in this repository', () => {
  // The whole argument, not a path found inside it: a command naming `bad/plugins/.../setup.mjs` must fail this,
  // and a basename match or a leading directory skipped by the pattern would pass it.
  const args = [...readme.matchAll(/^node (?:"[^"]*"|\S+)/gmu)]
    .map(([line]) => line.slice('node '.length).replaceAll('"', ''));
  // A path inside the installed package, written against a shell variable holding its root, resolves to the same
  // file in this repository: `${aidrian_dir}codex/install-agents.mjs` is `plugins/aidrian/codex/install-agents.mjs`.
  const local = args.map((arg) => arg.replace(/^\$\{aidrian_dir\}/u, 'plugins/aidrian/'))
    .filter((arg) => !arg.startsWith('$') && !arg.startsWith('/'));
  assert.equal(local.length, args.length, `a script path this check cannot resolve: ${args.join(', ')}`);
  assert.ok(local.length >= 3, 'the README runs fewer scripts than its install sections have, so this reads too few');
  for (const arg of new Set(local)) {
    // A file, not merely a path: node reports MODULE_NOT_FOUND for a directory, which `existsSync` accepts.
    const target = statSync(path.join(ROOT, arg), { throwIfNoEntry: false });
    assert.ok(target?.isFile(), `the README tells a reader to run ${arg}, which is no file in this repository`);
  }
});
