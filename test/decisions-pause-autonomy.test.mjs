// Under full autonomy a domain's pause (config.json decisions.unreviewed.pauseDomainAt) stops no decision: `resolveQuestion`
// (lib/decisions-cli.mjs), which `aidrian decisions resolve` and `aidrian quorum route` both ask, sets that one rule aside.
// The forge is a stand-in, and the repository a temporary one driven with `git -C`.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { resolveQuestion } from '../plugins/aidrian/lib/decisions-cli.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { resolveFullAutonomy } from '../plugins/aidrian/lib/full-autonomy.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';

const REPO = 'acme/notes';
const NO = { storedData: false, external: false, pricingOrContract: false, reachesUsersUnreviewed: false };
const MARKER = '<!-- aidrian:decision id=old-one status=unconfirmed class=copy domain=ux date=2026-01-01 pr=41 -->';

// A project whose `ux` domain holds one old unreviewed decision on origin's main, so it is paused. `decisions` adds to the
// team's block, `enabled` is this machine's full autonomy switch, and `allow` is what the team's config says on the forge.
function paused(t, { decisions = {}, enabled = true, allow = true, down = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-pause-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(path.join(dir, 'docs'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8' });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({
    version: 1, state: { dir: path.join(root, 'state') },
    decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible', ...decisions },
  }));
  writeFileSync(path.join(dir, 'docs/a.md'), `Rule.\n${MARKER}\n`);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:Acme/Notes.git');
  git('add', '.');
  git('commit', '-q', '-m', 'config');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ autonomy: { full: { enabled } } }));
  const committed = { version: 1, autonomy: { full: { allow } } };
  const reads = [];
  const missing = () => {
    throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
  };
  const forge = {
    repository: () => {
      reads.push('repository');
      if (down) throw Object.assign(new Error('gh: could not connect'), { stderr: 'error connecting to api.github.com' });
      return { default_branch: 'main' };
    },
    contents: (name, file) => (file === '.aidrian/config.json'
      ? { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(committed)).toString('base64') } : missing()),
  };
  const project = projectAt(dir);
  const autonomy = () => resolveFullAutonomy({ project, forge, repo: REPO, host: 'github.com', prefix: '' });
  const ask = (more = {}) => resolveQuestion(project, { domain: 'ux', class: 'copy', reversible: NO, ...more }, { autonomy });
  const rows = () => readFileSync(logPath(project, loadConfig(project).config), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { ask, reads, rows };
}

test('with full autonomy on, a paused domain decides, and the answer and its log row say so', (t) => {
  const p = paused(t);
  const got = p.ask();
  assert.deepEqual([got.authority, got.rule, got.unattended, got.pastPause], ['decide', 'mode', null, true]);
  assert.match(got.reason, /; full autonomy sets the pause aside: ux is paused: the oldest unreviewed decision is \d+ days old, the pause is at 7; the markers are in docs\/a\.md$/u);
  const rows = p.rows();
  assert.deepEqual(rows.map(({ event, rule, past_pause: past }) => [event, rule, past]), [['decision_made', 'mode', true]]);
  assert.doesNotMatch(JSON.stringify(rows), /docs\/a\.md/u, 'the row names no doc');
});

test('with either switch off, or the team\'s value unread, the domain stays paused', (t) => {
  for (const off of [{ enabled: false }, { allow: false }, { down: true }]) {
    const p = paused(t, off);
    const got = p.ask();
    assert.deepEqual([got.authority, got.rule, got.pastPause], ['ask', 'domain-paused', undefined], JSON.stringify(off));
    assert.deepEqual(p.rows().map((row) => [row.event, 'past_pause' in row]), [['decision_escalated', false]]);
  }
});

test('only the pause gives way: every other rule still asks, and reads nothing from the forge', (t) => {
  const p = paused(t, { decisions: { escalate: ['ordering'] } });
  for (const [more, rule] of [
    [{ class: 'money' }, 'floor-class'],
    [{ class: 'ordering' }, 'escalate'],
    [{ docs: ['../elsewhere.md'] }, 'doc-outside-project'],
    [{ reversible: { ...NO, pricingOrContract: true } }, 'reversibility'],
    [{ reversible: { ...NO, reachesUsersUnreviewed: true } }, 'reversibility'],
  ]) {
    const got = p.ask(more);
    assert.deepEqual([got.authority, got.rule], ['ask', rule]);
  }
  assert.deepEqual(p.reads, []);
  const asks = paused(t, { decisions: { domains: { ux: 'ask' } } });
  assert.equal(asks.ask().authority, 'ask', 'the domain\'s own mode asks with no pause too');
  assert.deepEqual(asks.reads, [], 'full autonomy would change nothing, so it is not read');
});
