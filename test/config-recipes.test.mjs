import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { eventsFor, GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RECIPES = path.join(ROOT, 'plugins/aidrian/recipes');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian');
const XDG = path.join(tmpdir(), 'aidrian-recipes-state');
const DOC = readFileSync(path.join(ROOT, 'docs/config-recipes.md'), 'utf8');
// The setup skill's reference ships with the plugin; the doc does not, so the switches must be in both.
const SETUP = readFileSync(path.join(ROOT, 'plugins/aidrian/skills/harness-setup/references/recipes.md'), 'utf8');

const names = readdirSync(RECIPES).map((file) => file.replace(/\.json$/u, '')).sort();
// The machine switches each recipe needs, as the doc shows them: the ones that only .aidrian.local.json may hold.
const MACHINE = {
  'full-autonomy': '{ "github": { "autoMerge": { "enabled": true }, "unattendedWaiver": { "enabled": true } }, "unattendedSignoff": "on", "handoff": { "background": "on" } }',
  autopilot: '{ "github": { "autoMerge": { "enabled": true } }, "handoff": { "background": "on" } }',
  'hands-on': null,
  // `solo: true` turns the three unattended switches on for a machine that leaves them unset, but not auto-merge's: a
  // merge no Human asks for rests on this machine's own word, which no committed key supplies (docs/review.md, Merge trust).
  'full-autonomy-solo': '{ "github": { "autoMerge": { "enabled": true } } }',
};
// The projectRun keys that open a confined session's sandbox further: a team sets each after reading its risk.
const SANDBOX_OPT_INS = ['registries', 'unverifiedHosts', 'outsideSandbox', 'mcpServers', 'localBinding'];
// The projectRun keys that turn a preflight blocker into a risk the team takes: a team sets each after reading it.
const RISK_ACCEPTANCES = ['workflowSecretsAccepted', 'forgeProtectionAccepted'];

const recipe = (name) => JSON.parse(readFileSync(path.join(RECIPES, `${name}.json`), 'utf8'));
// Every leaf of `value` as a dotted path.
const leaves = (value, prefix = '') => (value !== null && typeof value === 'object' && !Array.isArray(value)
  ? Object.entries(value).flatMap(([key, each]) => leaves(each, `${prefix}${key}.`))
  : [prefix.slice(0, -1)]);
const has = (value, dotted) => dotted.split('.').every((key) => {
  if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return false;
  value = value[key];
  return true;
});

test('the recipes are the four the doc describes', () => {
  assert.deepEqual(names, ['autopilot', 'full-autonomy', 'full-autonomy-solo', 'hands-on']);
});

test('the solo recipe is the full-autonomy recipe with solo and project runs, and nothing else', () => {
  const { solo, projectRun, ...rest } = recipe('full-autonomy-solo');
  assert.equal(solo, true);
  assert.deepEqual(projectRun, { allow: true });
  assert.deepEqual(rest, recipe('full-autonomy'), 'every key full-autonomy sets, as it sets it');
});

test('no recipe turns on a machine switch, which only the main checkout\'s local file may hold', () => {
  const switches = Object.values(MACHINE).filter(Boolean).flatMap((text) => leaves(JSON.parse(text)));
  assert.ok(switches.length > 0);
  for (const name of names) for (const dotted of switches) assert.equal(has(recipe(name), dotted), false, `${name} sets ${dotted}`);
});

// A recipe cannot know a consumer's conditional checks, and an empty github.conditionalChecks is not the safe unknown:
// it lets any check the required entries do not name skip and still read ready, which in a recipe that merges with
// nobody watching is the wrong advice. So each recipe that names required checks ships a placeholder no real check name
// can contain, until setup replaces it (docs/config-recipes.md, step 3).
test('a recipe that names required checks never leaves github.conditionalChecks empty', () => {
  for (const name of names) {
    const { requiredChecks = [], conditionalChecks = [] } = recipe(name).github ?? {};
    assert.equal(conditionalChecks.length > 0, requiredChecks.length > 0, `${name} names ${requiredChecks.length} required checks and ${conditionalChecks.length} conditional ones`);
    // The shape carries the closed position, so it is asserted and not trusted: a placeholder that a real context
    // could contain would let that one check skip, silently, since the project check's line fires on an empty list and
    // not on a permissive one. Angle brackets are the project's placeholder style and no check name carries them, and
    // a job name cannot grow into them, since it comes from the workflow's own text.
    for (const entry of conditionalChecks) assert.match(entry, /^<[^<>]+>$/u, `${name} ships ${JSON.stringify(entry)}`);
  }
});

test('no recipe opens a project run\'s sandbox further', () => {
  for (const name of names) for (const key of SANDBOX_OPT_INS) assert.equal(has(recipe(name), `projectRun.${key}`), false, `${name} sets projectRun.${key}`);
});

test('no recipe accepts a risk the preflight blocks', () => {
  for (const name of names) for (const key of RISK_ACCEPTANCES) assert.equal(has(recipe(name), `projectRun.${key}`), false, `${name} sets projectRun.${key}`);
});

test('the setup reference offers every recipe', () => {
  for (const name of names) assert.ok(SETUP.includes(`(\`${name}\`)`), `the setup reference does not offer ${name}`);
});

// Claude Code's AskUserQuestion takes 2 to 4 choices a question, so a fifth choice is a call the host rejects.
test('each working-style question of the setup reference offers 2 to 4 choices', () => {
  const section = SETUP.split(/^## The question$/mu)[1]?.split(/^## /mu)[0];
  assert.ok(section, 'the setup reference has no "## The question" section');
  const numbered = section.match(/^\d+\. /gmu) ?? [];
  assert.ok(numbered.length >= 2 && numbered.length <= 4, `the working-style question offers ${numbered.length} numbered choices`);
  const followUp = section.match(/^- \*\*/gmu) ?? [];
  assert.ok(followUp.length === 0 || (followUp.length >= 2 && followUp.length <= 4), `the follow-up question offers ${followUp.length} choices`);
});

// The OpenCode session-guard choice lives on the plugin entry and not in `.aidrian/config.json`, so a consumer picking
// a recipe met it only in an `aidrian check` warning after installing, which is after the choice. Each recipe section
// now says which install state it leaves and links the one section that explains the three, and the setup skill's
// reference carries the choice too, since the plugin ships that file and not this doc. A clause may say what an install
// asks for and never that a guard is live, which no config file shows (docs/providers/opencode.md, the host row).
const GUARD_SECTION = 'session-guards-on-opencode';
const HEADINGS = { 'full-autonomy-solo': 'Full autonomy, solo', 'full-autonomy': 'Full autonomy', autopilot: 'Autopilot', 'hands-on': 'Hands-on' };
// A `## ` section's body, by its exact heading line: "Full autonomy, solo" is no match for "Full autonomy".
// Wrapped at the page's width, so each clause is read with its whitespace collapsed.
const section = (doc, heading) => doc.split(`\n## ${heading}\n`)[1]?.split(/^## /mu)[0].replace(/\s+/gu, ' ') ?? null;
// What the guard section says a default install does not run, one phrase for each blocking route the option admits and
// a default install leaves unregistered (`SESSION_GUARDS` beyond `GUARDS`). The map is listed here and checked against
// the routes, so a route added to the option with no phrase in the section fails instead of going unsaid.
const SCRIPT_PHRASES = {
  'hook-bash.mjs': 'Bash rule',
  'hook-write.mjs': 'write rule',
  'hook-mcp-github.mjs': 'GitHub',
  'hook-tracker-pre.mjs': 'tracker',
  'hook-agent-gates.mjs': 'agent gate',
  'hook-subagent-stop.mjs': 'child-Stop',
};
// The Bash rules the section names by name, the ones that matter most where nobody attends the session: a private word
// kept out of public GitHub text, and the three that hold a merge and a ready mark. Each is read back from the hook's
// own `RULES` table, so a renamed rule fails here rather than leaving the section naming nothing.
const NAMED_RULES = ['public-text', 'merge-review', 'ready-hold', 'ready-checks'];
const HOOK_BASH = readFileSync(path.join(ROOT, 'plugins/aidrian/scripts/hook-bash.mjs'), 'utf8');

test('a default OpenCode install registers no blocking route, as the guard section says', () => {
  const extra = SESSION_GUARDS.filter((row) => !GUARDS.includes(row));
  assert.deepEqual([...new Set(extra.map((row) => row.script))].sort(), Object.keys(SCRIPT_PHRASES).sort());
  // The claim the section rests on: without the option, the event those routes need is not in the install's events.
  assert.deepEqual(Object.keys(eventsFor(GUARDS)).filter((event) => extra.some((row) => row.event === event)), []);
  assert.deepEqual([...new Set(extra.map((row) => row.event))].sort().filter((event) => Object.hasOwn(eventsFor(SESSION_GUARDS), event)),
    [...new Set(extra.map((row) => row.event))].sort(), 'the option admits every event those routes need');
});

test('each recipe says which OpenCode session-guard install state it leaves, and what that state does not run', () => {
  const guards = section(DOC, 'Session guards on OpenCode');
  assert.ok(guards, 'docs/config-recipes.md has no "Session guards on OpenCode" section');
  for (const [script, phrase] of Object.entries(SCRIPT_PHRASES)) {
    assert.ok(guards.includes(phrase), `the guard section names nothing for ${script}`);
  }
  for (const rule of NAMED_RULES) {
    assert.ok(guards.includes(`\`${rule}\``), `the guard section does not name ${rule}`);
    assert.ok(HOOK_BASH.includes(`['${rule}',`), `${rule} is no rule of hook-bash.mjs`);
  }
  assert.ok(guards.includes('config guard'), 'the guard section does not name the config guard');
  assert.deepEqual(Object.keys(HEADINGS).sort(), names, 'every recipe has a heading here');
  for (const name of names) {
    const text = section(DOC, HEADINGS[name]);
    assert.ok(text, `docs/config-recipes.md has no "${HEADINGS[name]}" section`);
    assert.match(text, /\*\*On OpenCode\*\*/u, `the ${name} recipe names no OpenCode clause`);
    assert.ok(text.includes(`(#${GUARD_SECTION})`), `the ${name} recipe does not link the guard section`);
    assert.match(text, /default install/u, `the ${name} recipe does not say which install state it leaves`);
    assert.match(text, /no blocking route|no Bash rule/u, `the ${name} recipe does not say what that state leaves unrun`);
    assert.doesNotMatch(text, /guards are (?:live|running|active|registered)/u, `the ${name} recipe claims a live guard`);
  }
  assert.match(SETUP, /"sessionGuards": true/u, 'the setup reference names no session-guard choice');
  assert.match(SETUP, /registers no blocking route/u, 'the setup reference does not say what a default install leaves unrun');
  assert.match(SETUP, /Never report the guards as live/u, 'the setup reference does not forbid reporting a live guard');
});

// The question the setup flow asks on OpenCode, which is where a consumer now meets the choice before installing
// rather than in an `aidrian check` warning afterwards. The skill names the reference, the reference asks it, and both
// hold the default: a setup that declines, or that has nobody to ask, writes nothing and leaves the default install.
const GUARD_QUESTION = 'The session-guard question: OpenCode only';
const SKILL = readFileSync(path.join(ROOT, 'plugins/aidrian/skills/harness-setup/SKILL.md'), 'utf8');

test('the setup flow offers the session guards on OpenCode, names each check they add, and defaults to off', () => {
  const row = SKILL.split('\n').find((line) => line.startsWith('| Q8 Session guards'));
  assert.ok(row, 'the setup skill has no session-guard question row');
  assert.match(row, /OpenCode only/u, 'the row does not scope the question to the host whose entry carries the option');
  assert.match(row, /`references\/recipes\.md`/u, 'the row does not name the reference that asks it');
  assert.match(row, /default keep/u, 'the row does not default to keeping the install as it is');
  assert.match(row, /Nothing written/u, 'the row does not say the answer writes no file');

  const offer = section(SETUP, GUARD_QUESTION);
  assert.ok(offer, `the setup reference has no "${GUARD_QUESTION}" section`);
  // What the option buys, in the offer's own words: one phrase for every blocking route it admits, so a route added to
  // the option with nothing said of it here fails instead of being offered as "extra safety".
  for (const [script, phrase] of Object.entries(SCRIPT_PHRASES)) {
    assert.ok(offer.includes(phrase), `the offer names nothing for ${script}`);
  }
  for (const rule of NAMED_RULES) {
    assert.ok(offer.includes(`\`${rule}\``), `the offer does not name ${rule}`);
    assert.ok(HOOK_BASH.includes(`['${rule}',`), `${rule} is no rule of hook-bash.mjs`);
  }
  assert.ok(offer.includes('config guard'), 'the offer does not name the config guard');
  // And what it costs, so the choice can be made from the prompt alone.
  assert.match(offer, /Code Mode/u, 'the offer does not say what the checks refuse');
  assert.match(offer, /no merge and no unattended work/u, 'the offer does not say the checks authorize neither');
  // Two choices, the default first, as Claude Code's question tool takes them.
  const choices = offer.match(/\d\. \*\*/gu) ?? [];
  assert.equal(choices.length, 2, `the offer gives ${choices.length} choices`);
  assert.match(offer, /1\. \*\*Keep the default\*\* \(recommended\)/u, 'the default is not the first, recommended choice');
  assert.match(offer, /`"sessionGuards": true`/u, 'the offer does not name the option the plugin consumes');
  // A setup nobody attends answers nothing, so the question may never be one that blocks it.
  assert.match(offer, /nobody there to answer[^.]*keep the default/u, 'the offer blocks a setup with nobody there');
  assert.match(offer, /never blocks a setup/u, 'the offer does not say it never blocks a setup');
  assert.match(offer, /not asked/u, 'the offer does not have the report say the question went unasked');
  assert.doesNotMatch(offer, /guards are (?:live|running|active|registered)/u, 'the offer claims a live guard');
});

for (const name of names) {
  test(`aidrian check passes with the ${name} recipe and its machine switches`, (t) => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-recipe-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', dir]);
    for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(EXAMPLE, entry), path.join(dir, entry), { recursive: true });
    cpSync(path.join(RECIPES, `${name}.json`), path.join(dir, '.aidrian/config.json'));
    if (MACHINE[name]) writeFileSync(path.join(dir, '.aidrian.local.json'), MACHINE[name]);
    const { status, stdout, stderr } = spawnSync(CLI, ['check'], { cwd: dir, encoding: 'utf8', env: { ...process.env, XDG_STATE_HOME: XDG } });
    assert.equal(status, 0, stdout + stderr);
    assert.doesNotMatch(stdout + stderr, /warn|error/iu);
  });

  test(`the doc shows the ${name} recipe and its machine switches exactly`, () => {
    const text = readFileSync(path.join(RECIPES, `${name}.json`), 'utf8').trim();
    assert.ok(DOC.includes(text), `docs/config-recipes.md lacks plugins/aidrian/recipes/${name}.json as written`);
    if (MACHINE[name]) assert.ok(DOC.includes(MACHINE[name]), `docs/config-recipes.md lacks the ${name} machine switches`);
    if (MACHINE[name]) assert.ok(SETUP.includes(`\`${name}\`: \`${MACHINE[name]}\``), `the setup reference lacks the ${name} machine switches`);
    else assert.ok(SETUP.includes(`\`${name}\`: none.`), `the setup reference does not say ${name} needs no switch`);
  });
}
