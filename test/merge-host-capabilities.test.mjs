import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { cliForge, HEAD, repo } from './merge-trust-fixture.mjs';

test('registered hosts and standalone CLI get the expected merge verdict', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const [name, allowed] of [['opencode', false], ['claude-code', true], ['codex', true], [null, true]]) {
    const runHost = name === null ? UNKNOWN_HOST : HOSTS.find(host => host.id === name);
    const label = name ?? 'standalone';
    assert.ok(runHost, label);
    const { forge } = cliForge(r.text);
    const lines = [];
    const code = runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge, runHost,
      out: { log: line => lines.push(line), error: assert.fail } });
    const result = JSON.parse(lines[0]);
    assert.equal(result.reason, allowed ? null : 'host', `${label}: ${result.why}`);
    assert.equal(result.effective, allowed, label);
    assert.equal(code, allowed ? 0 : 1, label);
  }
});

test('every host is told to keep a head branch an open pull request is based on, and no host gets a command that deletes it', (t) => {
  // process-proof: each registered host's own capabilities meet the gate over a real project's record and config.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const mergeStatus = () => ({ state: 'open', merged: false, mergedAt: null, head: HEAD, autoMerge: null, queued: false });
  for (const runHost of [...HOSTS, UNKNOWN_HOST]) {
    const lines = [];
    const forge = { ...cliForge(r.text).forge, mergeStatus, changesOnto: () => [8] };
    runAutoMergeCommand(['7', '--json'], r.project, { forge, runHost, out: { log: (line) => lines.push(line), error: assert.fail } });
    const result = JSON.parse(lines[0]);
    const label = runHost.id ?? 'standalone';
    assert.equal(result.deleteBranch, false, label);
    assert.match(result.keepBranch, /^open pull request #8 is based on it/u, label);
    if (runHost.id === 'opencode') assert.equal(result.command, undefined, label);
    else assert.match(result.command, /^gh pr merge 7 (?!.*--delete-branch)/u, label);
  }
});

test('OpenCode refuses a merge command even with a received review', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const runHost = HOSTS.find(host => host.id === 'opencode');
  assert.ok(runHost);
  const { forge } = cliForge(r.text);
  const lines = [];
  const code = runAutoMergeCommand(['7', '--json'], r.project, { forge, runHost,
    out: { log: line => lines.push(line), error: assert.fail } });
  const result = JSON.parse(lines[0]);
  assert.equal(code, 1);
  assert.equal(result.reason, 'host');
  assert.equal(result.command, undefined);
});

test('hosts without merge guard delivery get neither approval nor a merge command', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const host of [...HOSTS, { name: 'Example', delivery: 'bridge' }]) {
    const missing = { ...host.capabilities };
    delete missing.mergeGuard;
    for (const capabilities of [missing, { ...missing, mergeGuard: false }]) {
      const runHost = { ...host, capabilities };
      for (const args of [['7', '--json'], ['7', '--check', '--json']]) {
        const label = `${host.id ?? host.name}: mergeGuard=${capabilities.mergeGuard ?? 'missing'}, ${args.join(' ')}`;
        const { forge } = cliForge(r.text);
        const lines = [];
        const code = runAutoMergeCommand(args, r.project, { forge, runHost,
          out: { log: (line) => lines.push(line), error: assert.fail } });
        assert.equal(code, 1, label);
        const result = JSON.parse(lines[0]);
        assert.equal(result.reason, 'host', label);
        assert.equal(result.effective, false, label);
        assert.equal(result.command, undefined, label);
      }
    }
  }
});
