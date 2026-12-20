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

test('a bridge without merge guard delivery gets neither approval nor a merge command', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const args of [['7', '--json'], ['7', '--check', '--json']]) {
    for (const capabilities of [{}, { mergeGuard: false }]) {
      const { forge } = cliForge(r.text);
      const lines = [];
      const code = runAutoMergeCommand(args, r.project, { forge, runHost: { name: 'Example', delivery: 'bridge', capabilities },
        out: { log: (line) => lines.push(line), error: assert.fail } });
      assert.equal(code, 1);
      const result = JSON.parse(lines[0]);
      assert.equal(result.reason, 'host');
      assert.equal(result.effective, false);
      assert.equal(result.command, undefined);
    }
  }
});
