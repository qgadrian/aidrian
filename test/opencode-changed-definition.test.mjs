import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GENERATED_MARKER } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { agent, bodies, collect, definition, prompts, rewrite, verifyChangedDefinition }
  from '../scripts/opencode-changed-definition-proof.mjs';

const releases = ['2.6.4', '2.6.7', '2.12.34'];
const invalidVersions = ['2.06.4', '2.6', '2.6.7-beta', '1.9.9', '3.0.0'];
const root = 'ses_root1';
const child = 'ses_child1';
const other = 'ses_child2';
const returned = (session) => `<background-result kind="subagent" sessionID="${session}" state="completed"` +
  ' description="Check child identity">\ndone\n</background-result>';

// The run of 2026-12-27 on OpenCode 2.6.7, with each catalog row's permissions reduced to the one rule under test.
const hostRecords = () => [
  { version: '2.6.7', stage: 'prompt', sessionID: root, parentID: null, text: 'Run root identity probe' },
  { version: '2.6.7', stage: 'catalog', when: 'start', system: bodies.before,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }, { action: 'read', resource: '*', effect: 'ask' }] },
  { version: '2.6.7', stage: 'dispatch', sessionID: root, parentID: null, agent: 'build', target: agent, resumed: null },
  { version: '2.6.7', stage: 'prompt', sessionID: child, parentID: root,
    text: `You are a subagent spawned by another session.\n${prompts.dispatch}` },
  { version: '2.6.7', stage: 'dispatch', sessionID: root, parentID: null, agent: 'build', target: agent, resumed: child },
  { version: '2.6.7', stage: 'catalog', when: 'untouched', system: bodies.before,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }, { action: 'read', resource: '*', effect: 'ask' }] },
  { version: '2.6.7', stage: 'catalog', when: 'armed', reloads: 5, system: bodies.after,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }, { action: 'edit', resource: '*', effect: 'ask' }] },
  { version: '2.6.7', stage: 'prompt', sessionID: child, parentID: root, text: prompts.resume },
];

const modelTurns = () => [
  { caller: 'root' },
  { caller: 'child', definition: 'before', edit: false },
  { caller: 'root' },
  { caller: 'child', definition: 'after', edit: true },
  { caller: 'root' },
];

const records = () => collect({ records: hostRecords(), turns: modelTurns(), notice: returned(child) });

test('the two definitions are the file aidrian agents sync writes, differing only in prompt and in edit', () => {
  for (const stage of ['before', 'after']) {
    assert.ok(definition(stage).startsWith(`---\n${GENERATED_MARKER}\n`), stage);
    assert.ok(definition(stage).includes('mode: subagent'), stage);
    assert.ok(definition(stage).includes(bodies[stage]), stage);
    assert.ok(definition(stage).includes('{"action":"*","resource":"*","effect":"deny"}'), stage);
  }
  assert.ok(!definition('before').includes('"action":"edit"'));
  assert.ok(definition('after').includes('{"action":"edit","resource":"*","effect":"ask"}'));
  assert.notEqual(definition('before'), definition('after'));
});

test('the rewrite leaves the second definition where the host reads a project role', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-changed-definition-'));
  try {
    const file = path.join(dir, `.opencode/agents/${agent}.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, definition('before'));
    rewrite(dir);
    assert.equal(readFileSync(file, 'utf8'), definition('after'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the host records project to the run that was observed', () => {
  assert.deepEqual(records(), {
    version: '2.6.7',
    catalog: { start: 'before', untouched: 'before', armed: 'after', reloads: 5, editArmed: true },
    turns: [{ caller: 'root' }, { caller: 'child', definition: 'before', edit: false, sessionID: child },
      { caller: 'root' }, { caller: 'child', definition: 'after', edit: true }, { caller: 'root' }],
    deliveries: ['dispatch', 'resume'],
    resumed: { sessionID: child, parent: 'root' },
    notice: returned(child),
  });
});

test('the observed run passes on every supported release and no other', () => {
  for (const version of releases) verifyChangedDefinition({ ...records(), version });
  for (const version of invalidVersions) {
    assert.throws(() => verifyChangedDefinition({ ...records(), version }), assert.AssertionError);
  }
});

for (const [failure, change, message] of [
  // The run never reached the resumed turn, or the root never came back to read its result.
  ['a run that stopped early', rows => { rows.turns = rows.turns.slice(0, 3); }, /Expected a dispatch, its child turn/u],
  // The first dispatch already ran the second definition, so nothing changed between the two turns.
  ['the change already in the dispatch', rows => { rows.turns[1].definition = 'after'; }, /the dispatched turn carried after/u],
  ['no definition in the dispatch', rows => { rows.turns[1].definition = null; }, /the dispatched turn carried no definition/u],
  ['edit already in the dispatch', rows => { rows.turns[1].edit = true; }, /the dispatched turn was offered edit/u],
  // The host never held the first definition, so the rewrite landed somewhere it does not read.
  ['a catalog that never held the first definition', rows => { rows.catalog.start = 'after'; }, /the catalog opened on after/u],
  ['a catalog with no role at all', rows => { rows.catalog.start = null; }, /the catalog opened on no definition/u],
  // The host never came to hold the change, so no resume crossed one.
  ['a change the host never took up', rows => { rows.catalog.armed = 'before'; }, /never came to hold the second definition \(before\)/u],
  ['a change the host lost the role to', rows => { rows.catalog.armed = null; }, /never came to hold the second definition \(no definition\)/u],
  ['a held catalog without the new tool', rows => { rows.catalog.editArmed = false; }, /did not grant edit/u],
  // The resume opened a fresh child instead of reopening the one the dispatch created.
  ['a fresh second child', rows => { rows.resumed.sessionID = other; }, new RegExp(`the resume reached ${other}`, 'u')],
  ['a resume that reached no session', rows => { rows.resumed.sessionID = null; }, /the resume reached no session/u],
  ['a resumed child outside the root', rows => { rows.resumed.parent = null; }, /still under the root session/u],
  // What the host delivered into that child, in order: a resume that never arrived, or arrived before its dispatch.
  ['a child that never received the resume', rows => { rows.deliveries = ['dispatch']; }, /then the resume, not dispatch\n/u],
  ['a resume ahead of its dispatch', rows => { rows.deliveries = ['resume', 'dispatch']; }, /not resume, dispatch/u],
  ['a child that received neither', rows => { rows.deliveries = []; }, /not nothing/u],
  // The opposite finding: the resumed turn kept the definition its dispatch opened on.
  ['a resume that kept the first definition', rows => { rows.turns[3].definition = 'before'; }, /the resumed turn carried the before definition/u],
  ['a resume that carried no definition', rows => { rows.turns[3].definition = null; }, /the resumed turn carried the missing definition/u],
  ['a resume that carried both', rows => { rows.turns[3].definition = 'both'; }, /the resumed turn carried the both definition/u],
  ['a resume without the new tool', rows => { rows.turns[3].edit = false; }, /was not offered edit/u],
  // What the root could read about which definition answered. Each of these would make the hazard visible, so each
  // must fail: the finding is that the result names the session and nothing else.
  ['a result naming another session', rows => { rows.notice = returned(other); }, /naming the child session it reached/u],
  ['a result naming the definition', rows => { rows.notice += bodies.after; }, /named a definition/u],
  ['a result naming the role', rows => { rows.notice += ` ${agent}`; }, /named the role/u],
]) {
  test(`rejects ${failure}`, () => {
    const rows = records();
    change(rows);
    assert.throws(() => verifyChangedDefinition(rows), message);
    // The same records without that one change still pass, so each case fails for its own reason alone.
    verifyChangedDefinition(records());
  });
}
