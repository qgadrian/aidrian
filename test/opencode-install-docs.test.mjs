// The published OpenCode install instructions, read as a person following them in order would.
// Two defects this guards, both found by a live trial in a disposable home outside any checkout
// (OpenCode 2.6.7, macOS 26.7.5 and Linux aarch64): `plugin add` appends, so a pin added on top of the
// `#main` entry leaves two entries of one plugin ID and closes the update path with
// `Duplicate plugin ID: aidrian`; and `plugin remove` stays invisible to `plugin list` until the
// service restarts. Both are instruction defects, so the contract is on the instructions.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { quorumRoles } from '../plugins/aidrian/lib/quorum.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const DOC = path.join(import.meta.dirname, '..', 'docs', 'providers', 'opencode.md');
const text = readFileSync(DOC, 'utf8');

// The body of one heading, up to the next heading of the same or a higher level.
function section(title) {
  const level = title.replace(/[^#]/gu, '').length;
  const start = text.indexOf(`\n${title}\n`);
  assert.notEqual(start, -1, `missing section: ${title}`);
  const body = text.slice(start + title.length + 2);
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
const README = path.join(import.meta.dirname, '..', 'README.md');
const readme = readFileSync(README, 'utf8');
const readmeOpenCode = (() => {
  const start = readme.indexOf('\n### OpenCode\n');
  assert.notEqual(start, -1, 'the README has no OpenCode install section');
  const body = readme.slice(start + '\n### OpenCode\n'.length);
  const next = body.search(/^#{1,3} /mu);
  return next === -1 ? body : body.slice(0, next);
})();

test('the README OpenCode section installs the agents, not the plugin alone', () => {
  const lines = commands(readmeOpenCode);
  const preview = lines.findIndex((line) => /opencode-agent-setup\.mjs install /u.test(line));
  const apply = lines.findIndex((line) => /opencode-agent-setup\.mjs --apply install /u.test(line));
  assert.ok(preview !== -1, 'the README never installs the agents, so a reader gets the plugin and no agents');
  assert.ok(apply !== -1, 'the README previews the agent install and never applies it');
  assert.ok(preview < apply, 'the README applies the agent install before previewing it');
});

test('the README agent install says where the checkout it runs from comes from', () => {
  // `opencode plugin add` makes no checkout, and the installed plugin puts `aidrian` on the PATH only inside an
  // OpenCode shell, so a bare relative path here leaves a reader in their own terminal with nothing to run.
  const lines = commands(readmeOpenCode);
  const setup = lines.findIndex((line) => /opencode-agent-setup\.mjs/u.test(line));
  const clone = lines.findIndex((line) => /^git clone /u.test(line));
  assert.ok(clone !== -1 && clone < setup,
    'the agent install runs a path out of a checkout the README never tells the reader to make');
  assert.ok(lines.slice(setup).some((line) => /^opencode service restart$/u.test(line)),
    'nothing restarts the service, so the roles reach no session the reader then opens');
  assert.match(readmeOpenCode, /started after/u,
    'the README does not say that a session already open keeps the roles it started with');
});

test('the README says which roles the selection it gives installs, and that it is one selection', () => {
  // The selection itself, so a role added to or dropped from the product quorum fails this rather than the README
  // naming six roles the command no longer installs.
  const { roles, judge } = quorumRoles('product', DEFAULTS.quorum);
  const team = new Set([coordinator, ...[...Object.values(roles), judge].map(({ agent }) => `aidrian-${agent}`)]);
  assert.ok(team.size > 1, 'the product quorum resolved to no roles, so this check proves nothing');
  for (const id of team) {
    assert.ok(readmeOpenCode.includes(id), `--review-team installs ${id}, and the README does not name it`);
  }
  assert.match(readmeOpenCode, /install aidrian-coordinator aidrian-explorer/u,
    'the README gives no custom selection, so a reader needing another role has no form to copy');
});

test('the README OpenCode section names the option a coordinated launch needs', () => {
  assert.match(readmeOpenCode, /orchestration/u,
    'the README installs the coordinator and never names the option that launches it');
  assert.match(readmeOpenCode, /#coordinated-sessions-and-personal-settings/u,
    'the README does not link the coordinated-session reference for the rest of that setup');
});

test('the README OpenCode section claims no pending skill or agent', () => {
  assert.doesNotMatch(readmeOpenCode, /are pending/u,
    'the README calls the skills or agents pending, so a reader looks for nothing to install');
  assert.match(readmeOpenCode, /subagent/u,
    'the README does not say that the installed roles other than the coordinator are subagents, '
    + 'so a reader looks for them in the agent switcher');
});
