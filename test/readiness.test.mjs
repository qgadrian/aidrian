import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { catalogDirs, readiness, readinessLine, readinessProblems } from '../plugins/aidrian/lib/readiness.mjs';
import { readinessNotice } from '../plugins/aidrian/scripts/hook-session-start.mjs';

// A fixture plugin copy: `agents` holds the Claude definitions, `codex/agents` the Codex ones, `opencode/agents` the
// OpenCode ones, and `skills` one folder a skill. `drop` names the host keys whose folder is left out, so a read of it
// fails as it would in a partial install.
function pluginCopy(t, { agents = ['explorer'], skills = ['knowledge'], drop = [] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-readiness-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folders = { claude: ['agents', '.md', ''], codex: ['codex/agents', '.toml', 'aidrian-'], opencode: ['opencode/agents', '.md', 'aidrian-'] };
  for (const [host, [folder, ext, prefix]] of Object.entries(folders)) {
    if (drop.includes(host)) continue;
    mkdirSync(path.join(dir, folder), { recursive: true });
    for (const name of agents) writeFileSync(path.join(dir, folder, `${prefix}${name}${ext}`), '');
  }
  if (!drop.includes('skills')) {
    for (const name of skills) mkdirSync(path.join(dir, 'skills', name), { recursive: true });
  }
  return catalogDirs(dir);
}

test('readiness names the specialists, skills, and model pins a copy has, per host catalog', (t) => {
  const dirs = pluginCopy(t, { agents: ['explorer', 'architect'], skills: ['knowledge', 'lesson'] });
  const report = readiness({ opencode: { agents: { explorer: { model: 'a/b' } } } }, dirs);
  assert.deepEqual(report.specialists.claude, { names: ['architect', 'explorer'], unread: false });
  assert.deepEqual(report.specialists.codex, { names: ['architect', 'explorer'], unread: false });
  assert.deepEqual(report.skills, { names: ['knowledge', 'lesson'], unread: false });
  assert.deepEqual(report.pins, [{ host: 'opencode', agent: 'explorer', state: 'ready' }]);
  assert.deepEqual(readinessProblems(report), []);
  assert.equal(readinessLine(report), 'readiness: specialists claude 2, codex 2, opencode 2; skills 2; model pins 1 of 1');
});

// The mirror of the missing-role lesson: a pin the host would drop is named, not left out of the list in silence.
test('a pin for an agent its own host does not ship is named, not dropped', (t) => {
  const dirs = pluginCopy(t, { agents: ['explorer'] });
  rmSync(path.join(path.dirname(dirs.agents.opencode.dir), 'agents/aidrian-explorer.md'));
  const report = readiness({ opencode: { agents: { explorer: { model: 'a/b' } } }, claude: { agents: { explorer: { effort: 'high' } } } }, dirs);
  assert.deepEqual(report.pins, [
    { host: 'claude', agent: 'explorer', state: 'ready' },
    { host: 'opencode', agent: 'explorer', state: 'missing' },
  ]);
  assert.deepEqual(readinessProblems(report), [
    'models.opencode.agents.explorer pins a model, but this plugin copy ships no opencode definition for "explorer", so that host drops the pin from every dispatch',
  ]);
  assert.match(readinessNotice({ opencode: { agents: { explorer: { model: 'a/b' } } } }, dirs), /Readiness: report this before work starts.*ships no opencode definition for "explorer"/u);
});

// The mirror of the failed-read lesson: an unread folder never reports the layer below, an empty catalog, as the answer.
test('an unread catalog is reported as unread, never as a copy that ships none', (t) => {
  const dirs = pluginCopy(t, { drop: ['codex', 'skills'] });
  const report = readiness({ codex: { agents: { explorer: { model: 'gpt' } } } }, dirs);
  assert.deepEqual(report.specialists.codex, { names: [], unread: true });
  assert.deepEqual(report.skills, { names: [], unread: true });
  // Only a read catalog can say an agent is absent: the pin stays unconfirmed rather than missing.
  assert.deepEqual(report.pins, [{ host: 'codex', agent: 'explorer', state: 'unknown' }]);
  assert.deepEqual(readinessProblems(report), [
    'the codex specialists of this plugin copy cannot be read, so it cannot say which specialists a session may call, and leaves 1 model pin unconfirmed',
    'the skills of this plugin copy cannot be read, so it cannot say which skills a session may load',
  ]);
  assert.match(readinessLine(report), /specialists claude 1, codex unread, opencode 1; skills unread; model pins 0 of 1/u);
});

test('this plugin copy is ready, so no session start line and no check problem', () => {
  const report = readiness({});
  assert.deepEqual(readinessProblems(report), []);
  assert.equal(readinessNotice({}), null);
  for (const [host, { names, unread }] of Object.entries(report.specialists)) {
    assert.equal(unread, false, host);
    assert.ok(names.includes('explorer'), host);
  }
  assert.ok(report.skills.names.includes('knowledge'));
});
