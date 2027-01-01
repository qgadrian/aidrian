import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { eventsFor, GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { cliCall } from './cli-call.mjs';
import { sessionGuardsOption } from '../plugins/aidrian/lib/hosts/opencode-setup.mjs';
import { hookCall } from './hook-call.mjs';
import { SEND_BACK_CAUSES } from '../plugins/aidrian/lib/dispatch-log.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { gateDenial } from '../plugins/aidrian/lib/agent-gates.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { decide } from '../plugins/aidrian/lib/rules/main-checkout/checkout.mjs';
import { check as publicText } from '../plugins/aidrian/lib/rules/github/public-text.mjs';
import { judgeTrackerWrite } from '../plugins/aidrian/lib/tracker-guard.mjs';
import { nameMatches } from '../plugins/aidrian/lib/agent-gates.mjs';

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
// The same section as written, newlines and fences intact, for a case that reads its blocks.
const rawSection = (doc, heading) => doc.split(`\n## ${heading}\n`)[1]?.split(/^## /mu)[0] ?? '';
// What the guard section says a default install does not run, one phrase for each blocking route the option admits and
// a default install leaves unregistered (`SESSION_GUARDS` beyond `GUARDS`). The map is listed here and checked against
// the routes, so a route added to the option with no phrase in the section fails instead of going unsaid.
// Keyed by route and not by script: a second route of an existing script, such as one on another event, is a check of
// its own and needs a phrase of its own, which a map keyed by script would let in unsaid.
const ROUTE_PHRASES = {
  'PreToolUse hook-bash.mjs': 'Bash rule',
  'PreToolUse hook-write.mjs': 'write rule',
  'PreToolUse hook-mcp-github.mjs': 'GitHub',
  'PreToolUse hook-tracker-pre.mjs': 'tracker',
  'PreToolUse hook-agent-gates.mjs': 'agent gate',
  'PreToolUse hook-ask.mjs': 'question guard',
};
const routeKey = (row) => `${row.event} ${row.script}`;
// The same map for each route a default install already runs, so what it does run is named per route too. A reader who
// took the map above for everything the hooks do would conclude that a handoff file is written only where the agent put
// it, which is what this host once cost a dispatcher: 320 dispatches over two days with no `stop` row beside them.
const DEFAULT_ROUTE_PHRASES = { 'Stop hook-stop.mjs': 'root Stop', 'SubagentStop hook-subagent-stop.mjs': 'child-Stop' };
// The checks the child-Stop route runs, from the causes its hook can send a subagent back for: one phrase for that
// route cannot see them, since naming the route satisfies it whichever of these the text leaves out.
const CHILD_STOP_CHECKS = [...new Set(Object.values(SEND_BACK_CAUSES).map(({ check }) => check).filter(Boolean))];
// The Bash rules the section names by name, the ones that matter most where nobody attends the session: a private word
// kept out of public GitHub text, and the three that hold a merge and a ready mark. Each is read back from the hook's
// own `RULES` table, so a renamed rule fails here rather than leaving the section naming nothing.
const NAMED_RULES = ['public-text', 'merge-review', 'ready-hold', 'ready-checks'];
const HOOK_BASH = readFileSync(path.join(ROOT, 'plugins/aidrian/scripts/hook-bash.mjs'), 'utf8');

test('a default OpenCode install registers no tool route, as the guard section says', () => {
  const extra = SESSION_GUARDS.filter((row) => !GUARDS.includes(row));
  assert.deepEqual([...new Set(extra.map(routeKey))].sort(), Object.keys(ROUTE_PHRASES).sort());
  assert.deepEqual([...new Set(GUARDS.map(routeKey))].sort(), Object.keys(DEFAULT_ROUTE_PHRASES).sort());
  // The claim the section rests on: without the option, the event those routes need is not in the install's events.
  assert.deepEqual(Object.keys(eventsFor(GUARDS)).filter((event) => extra.some((row) => row.event === event)), []);
  assert.deepEqual([...new Set(extra.map((row) => row.event))].sort().filter((event) => Object.hasOwn(eventsFor(SESSION_GUARDS), event)),
    [...new Set(extra.map((row) => row.event))].sort(), 'the option admits every event those routes need');
});

test('each recipe says which OpenCode session-guard install state it leaves, and what that state does not run', () => {
  const guards = section(DOC, 'Session guards on OpenCode');
  assert.ok(guards, 'docs/config-recipes.md has no "Session guards on OpenCode" section');
  for (const [route, phrase] of Object.entries(ROUTE_PHRASES)) {
    assert.ok(guards.includes(phrase), `the guard section names nothing for ${route}`);
  }
  for (const [route, phrase] of Object.entries(DEFAULT_ROUTE_PHRASES)) {
    assert.ok(guards.includes(phrase), `the guard section names nothing for ${route}`);
  }
  assert.match(guards, /What it does run, on every recipe: .*`Handoff file:`/u, 'the guard section does not say what the default install runs');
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
    assert.match(text, /no tool route|no Bash rule/u, `the ${name} recipe does not say what that state leaves unrun`);
    assert.doesNotMatch(text, /guards are (?:live|running|active|registered)/u, `the ${name} recipe claims a live guard`);
  }
  assert.match(SETUP, /"sessionGuards": true/u, 'the setup reference names no session-guard choice');
  assert.match(SETUP, /registers no tool route/u, 'the setup reference does not say what a default install leaves unrun');
  assert.match(SETUP, /Root and child Stop run either way/u, 'the setup reference does not say what a default install still runs');
  assert.match(SETUP, /Never report the guards as live/u, 'the setup reference does not forbid reporting a live guard');
});

// The question the setup flow asks on OpenCode, which is where a consumer now meets the choice before installing
// rather than in an `aidrian check` warning afterwards. The skill names the reference, the reference asks it, and both
// hold the default: a setup that declines, or that has nobody to ask, writes nothing and leaves the default install.
const GUARD_QUESTION = 'The session-guard question: OpenCode only';
const SKILL = readFileSync(path.join(ROOT, 'plugins/aidrian/skills/harness-setup/SKILL.md'), 'utf8');

test('the setup flow offers the session guards on OpenCode, names what they add and what runs either way, and defaults to off', () => {
  assert.match(SKILL, /Then ask Q8 of `references\/recipes\.md`/u, 'the setup skill never asks the question');
  assert.ok(SKILL.includes('`references/recipes.md`'), 'the skill does not name the reference that asks it');

  const offer = section(SETUP, GUARD_QUESTION);
  assert.ok(offer, `the setup reference has no "${GUARD_QUESTION}" section`);
  // Two choices, the default first, as Claude Code's question tool takes them.
  const choices = offer.match(/\d\. \*\*/gu) ?? [];
  assert.equal(choices.length, 2, `the offer gives ${choices.length} choices`);
  assert.match(offer, /1\. \*\*Keep the default\*\* \(recommended\)/u, 'the default is not the first, recommended choice');
  assert.match(offer, /`"sessionGuards": true`/u, 'the offer does not name the option the plugin consumes');
  // What the option buys, read from the "turn them on" choice alone: choice one carries the same phrases as the
  // negative list of what a default install does not run, so a loop over the whole section passes on a choice two that
  // promises nothing but "extra safety". One phrase per blocking route the option admits.
  const at = offer.indexOf('2. **Turn the session guards on**');
  assert.notEqual(at, -1, 'the offer has no "turn them on" choice');
  const turnOn = offer.slice(at);
  for (const [route, phrase] of Object.entries(ROUTE_PHRASES)) {
    assert.ok(turnOn.includes(phrase), `the "turn them on" choice names nothing for ${route}`);
  }
  // What neither answer decides, stated before the choices: the child-Stop route is in the default registry, so its
  // checks run on every install here and the option adds none of them. The section still names each, because a
  // consumer reading what a subagent's report is checked for needs them; what changed is which side of the question
  // they sit on, and an offer that sold them again would read false for every default install.
  const either = offer.indexOf('What the answer does not decide:');
  assert.notEqual(either, -1, 'the offer does not say what the answer does not decide');
  assert.ok(either < at, 'that paragraph comes after the choices, where a reader meets it too late');
  const eitherWay = offer.slice(either, at);
  // One phrase a route is satisfied by naming the route's hook generically, which is how a check went unnamed once:
  // the child-Stop hook runs four, and "child-Stop checks" covered them all. The checks are read from the causes that
  // hook can send a subagent back for, so one added there fails this until the section names it.
  for (const check of CHILD_STOP_CHECKS) {
    assert.ok(eitherWay.includes(check), `the either-way paragraph names no ${check}, which the child-Stop route runs`);
    assert.ok(!turnOn.includes(check), `the "turn them on" choice sells ${check}, which a default install already runs`);
  }
  // Who writes the brief's handoff file is the hook's behaviour, and it is recorded on the page that owns it, so the
  // offer states only what the check does for a session reading it: the child is sent back for the file. Asserting
  // either side here would tie this question to whatever that behaviour is on the day, and the offer would read false
  // the moment it changed; enforcing the silence keeps it true under any of them.
  assert.match(eitherWay, /two triggers and a correction for each/u, 'the offer gives the delivery check one correction for both triggers');
  assert.match(eitherWay, /the subagent is sent back for that file/u, 'the offer does not say what the check does for an unwritten handoff');
  assert.match(eitherWay, /What the hook itself then\s+does with it, and so who a dispatcher waits on, is not stated here/u,
    'the offer does not defer what the hook does with the file');
  // The section pointed at must be the one that speaks to this host. docs/hooks.md's "Delivery check" describes the
  // route of a host that supplies a transcript: it has the hook writing the agent's final report into an owed file and
  // sending the child back only when it has no report to write, so a reader sent there is promised a write whatever
  // this host does. The guide's own section carries this host's answer for both install states instead. What it says
  // there is not asserted: that is the behaviour, and it may change.
  assert.ok(eitherWay.includes('`docs/providers/opencode.md`') && eitherWay.includes('"Optional session guards"'),
    'the offer points at no page for that behaviour');
  const guards = anchorOf(GUIDE, 'Optional session guards');
  assert.ok(guards, 'docs/providers/opencode.md has no "Optional session guards" section to point at');
  // The section must answer the question for each install state, not merely contain the word: it also holds a skill
  // name, a cockpit command and a cost comparison that all carry `handoff`, so a looser pattern passed with both
  // answers deleted. A passage counts only where it says something about that file being written or not, which is the
  // question, and stays true of a rewrite in either direction.
  const answers = handoffAnswers(guards);
  const forDefault = answers.filter((passage) => /default install/iu.test(passage));
  assert.ok(forDefault.length > 0, `that section answers nothing about the handoff for a default install:\n${answers.join('\n')}`);
  assert.ok(answers.some((passage) => !forDefault.includes(passage)),
    `that section answers for a default install alone, and the question is asked of an opted-in one too:\n${answers.join('\n')}`);
  for (const side of [/the hook writes no file/u, /stays the agent's to write/u, /the hook writes the/u, /writes the `Handoff file:`/u]) {
    assert.doesNotMatch(eitherWay, side, `the offer states a side of who writes the handoff file: ${side}`);
    assert.doesNotMatch(turnOn, side, `the "turn them on" choice states a side of who writes the handoff file: ${side}`);
  }
  assert.doesNotMatch(eitherWay, /which writes the `Handoff file:`/u, 'the offer still claims the hook writes the brief`s handoff file');
  for (const rule of NAMED_RULES) {
    assert.ok(turnOn.includes(`\`${rule}\``), `the "turn them on" choice does not name ${rule}`);
    assert.ok(HOOK_BASH.includes(`['${rule}',`), `${rule} is no rule of hook-bash.mjs`);
  }
  assert.ok(turnOn.includes('config guard'), 'the "turn them on" choice does not name the config guard');
  // A check a project key has to arm is promised with that key beside it, never as something the option delivers by
  // itself: for three of the four recipes this same flow offers, the three below do nothing until the key is set.
  const gatedAt = turnOn.indexOf('Three more wait on a key');
  assert.notEqual(gatedAt, -1, 'the choice no longer separates what waits on a key from what does not');
  const whatever = turnOn.slice(0, gatedAt);
  for (const [key, phrase] of Object.entries(CONFIG_GATED)) {
    assert.match(turnOn, new RegExp(`${phrase}[^.]*${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'), `the offer promises ${phrase} with no key beside it`);
    assert.ok(!whatever.includes(phrase), `${phrase} waits on ${key}, so it is promised among what lands whatever the project configures`);
  }
  // The mirror of that over-promise: a check that binds whatever the key says belongs in the unconditional half, or
  // the offer holds back from a project what it in fact gets.
  assert.match(whatever, TRACKER_FIRST_RULE, 'the tracker check`s key-independent first rule is not promised unconditionally');
  // And what it costs, so the choice can be made from the prompt alone.
  assert.match(turnOn, /Code Mode/u, 'the cost does not name the wrapper whose calls are refused');
  assert.match(turnOn, /standard name the bridge cannot read is refused[^.]*session move/u, 'the cost does not name the unknown-tool refusal and the session move');
  assert.match(turnOn, /extra model turn/u, 'the cost does not name the extra model turn a child correction costs');
  assert.match(turnOn, /no merge and no unattended work/u, 'the cost does not say the checks authorize neither');
  // A setup nobody attends answers nothing, so the question may never be one that blocks it.
  assert.match(offer, /nobody there to answer[^.]*leave the entry unchanged/u, 'the offer blocks a setup with nobody there');
  assert.match(offer, /never blocks a setup/u, 'the offer does not say it never blocks a setup');
  assert.match(offer, /not asked/u, 'the offer does not have the report say the question went unasked');
  assert.doesNotMatch(offer, /guards are (?:live|running|active|registered)/u, 'the offer claims a live guard');
});

// The checks the option admits that a project key still has to arm, each with the key and the words the offer promises
// it in. Every one of the four is read back from the code below, so a check that stops being config-gated, or starts
// being, fails here instead of leaving the offer promising what a default project never gets, or holding back what it
// delivers whatever the project sets. The tracker's entry covers its write-tools judgement alone: its first rule binds
// whatever `tracker.enabled` says, which is why the offer promises that half unconditionally.
const CONFIG_GATED = {
  '`agents`': 'agent gate',
  '`git.mainCheckout.guard: true`': 'write rules',
  '`github.publicText.patterns`': '`public-text`',
  '`tracker.writeTools`': 'rest of the tracker check',
  '`tracker.enabled` exactly `true`': 'waits on two things, not one',
};
// The half of the tracker check that binds whatever the key says, and so belongs in the unconditional list: the words
// the offer promises it in, and the words it may not be promised in behind a key.
const TRACKER_FIRST_RULE = /whatever `tracker\.enabled` says\s+lets no session merge or mark a pull request ready through a tracker's own tool/u;

// A project at `dir` whose config.json is `config`, for a guard called in this process.
function projectWith(t, config) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-gated-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...config }));
  return dir;
}

// What each named key is worth, from the guard's own answer rather than from its source. Every row calls the guard
// twice, once with the key and once without, so a key that stops gating, or starts, fails here. The main-checkout row
// asserts the direction the offer's claim rests on, that nothing happens without the key; the refusal it gives with the
// key is owned by the hook cases that build a real checkout.
test('each prerequisite the offer names is the one the guard itself waits on, from its own answer', (t) => {
  const names = { human: 'the Human', agent: 'the agent' };
  const call = { session_id: 'gate-1', agent_id: 'a1b2c3', agent_type: 'aidrian:explorer', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: '/' };
  const gate = (agents) => gateDenial(call, { agents, names }, { root: '/', state: '/' })?.reason ?? null;
  assert.equal(gate({}), null, 'with no `agents` key the per-agent gate judges nothing');
  assert.match(gate({ '*': { deny: ['Bash'] } }) ?? '', /Bash/u, 'with the key the gate refuses the tool it names');

  // A real main checkout, because the write rule answers from git: without one it returns null whatever the key says,
  // so a fixture with no repository could not tell the key's two states apart at all.
  const checkout = projectWith(t, { git: { mainCheckout: { guard: true } } });
  // The write rule compares the checkout git reports with the project's main one, so only a real repository can put
  // the key's two answers side by side; without one it returns null whatever the key says.
  // process-proof: git itself is what tells the write rule this folder is the project's main checkout.
  execFileSync('git', ['init', '-q', checkout]);
  writeFileSync(path.join(checkout, 'README.md'), '# widgets\n');
  const guardKey = (guard) => writeFileSync(path.join(checkout, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { mainCheckout: { guard } } }));
  const write = () => decide(['README.md'], checkout, false, 'write');
  assert.match(write() ?? '', /a tracked file in the main checkout/u, 'with the guard key on the write rule refuses a write in the main checkout');
  guardKey(false);
  assert.equal(write(), null, 'with the key off the same write in the same checkout is judged by nothing');

  const plain = projectWith(t, {});
  const watched = projectWith(t, { github: { publicText: { patterns: ['widgets'] } } });
  const body = (dir) => { writeFileSync(path.join(dir, 'body.md'), 'widgets ship on Monday\n'); return `gh pr create --title t --body-file ${path.join(dir, 'body.md')}`; };
  assert.equal(publicText(body(plain), { cwd: plain, env: {} }), null, 'with no patterns `public-text` judges no text');
  assert.match(publicText(body(watched), { cwd: watched, env: {} }) ?? '', /`github\.publicText\.patterns` pattern `widgets`/u,
    'with patterns it refuses the word they name');

  const tracker = { provider: 'linear', workspace: { expect: 'https://linear.app/example' }, team: { key: 'ABC', values: ['Example team'] } };
  const judged = (enabled, tool) => {
    const dir = projectWith(t, { tracker: { ...tracker, enabled } });
    const { config } = loadConfig({ root: dir, paths: { config: '.aidrian/config.json' } });
    return judgeTrackerWrite(config, tool, { team: 'Example team' }, null)?.reason ?? null;
  };
  const listed = 'mcp__linear__save_issue';
  // An unlisted call of the same server, with the same missing record: without it, dropping the list membership check
  // would leave both of the rows above green, since every call tried would be one the provider's list already covers.
  const unlisted = 'mcp__linear__get_issue';
  assert.equal(judged(false, listed), null, 'with `tracker.enabled` false the judgement does not run, key and list and all');
  assert.match(judged(true, listed) ?? '', /workspace/u, 'with it true a listed call is judged against the session`s workspace record');
  assert.equal(judged(true, unlisted), null, 'a call outside tracker.writeTools is judged by nothing, enabled or not');
  assert.ok(loadConfig({ root: projectWith(t, { tracker: { ...tracker, enabled: true } }), paths: { config: '.aidrian/config.json' } })
    .config.tracker.writeTools.some((pattern) => nameMatches(pattern, listed)), 'the listed call is no longer in the provider`s write list');
});

test('the offer promises no check a default project never gets, and the keys it names are the ones that arm them', () => {
  // What each key is worth is asserted from the guards' own answers, in the case above. Read here is only the thing no
  // guard answer can give: the words the offer quotes of the tracker hook's first rule, which it promises
  // unconditionally and so may not have taken from a rule the key governs.
  const trackerHook = readFileSync(path.join(ROOT, 'plugins/aidrian/scripts/hook-tracker-pre.mjs'), 'utf8').replace(/\s+/gu, ' ');
  assert.match(trackerHook, /First, whatever the working copy's `tracker\.enabled` says, the project run rule/u,
    'the tracker hook`s first rule now waits on tracker.enabled, so the offer may no longer promise it unconditionally');
  assert.match(trackerHook, /no session merges or marks a pull request ready through a tracker's tool/u,
    'that first rule no longer holds a merge or a ready mark, which is what the offer promises of it');
  assert.match(trackerHook, /if \(!project \|\| config\.tracker\.enabled !== true\) return;/u,
    'the tracker hook no longer returns before the judgement on an enabled flag that is not true');
  // Three of the four recipes this flow offers set none of the three keys a recipe could set, so a promise with no key
  // beside it would be false for most of what the flow writes.
  const unset = names.filter((name) => !has(recipe(name), 'git.mainCheckout.guard'));
  assert.deepEqual(unset.sort(), ['autopilot', 'full-autonomy', 'full-autonomy-solo'],
    'the recipes that leave the main-checkout guard unset changed, so what the offer may promise changed with them');
  for (const name of names) {
    for (const key of ['agents', 'github.publicText.patterns', 'tracker']) {
      assert.equal(has(recipe(name), key), false, `the ${name} recipe sets ${key}`);
    }
  }
});

// The four install states the step 4 check names, read from that check itself rather than from the offer's prose: one
// project with its folder written, as step 4 has it, and one isolated OpenCode config varied in memory per row, so the
// case fails if that diagnostic stops emitting the clause the question branches on. `shape` is what the offer's table
// calls the output, and `clause` the words it tells the session to read.
// How the warning ends in each state that prints it (lib/tracker-check.mjs warningEnding): the default install keeps
// the ending it always had, and an opt-in, or an install whose answer could not be read, is told the merge gate decides.
const NEVER_MERGE = 'Work there only in a task worktree, and never merge from it';
const GATE_MERGE = 'Work there only in a task worktree, and merge from it only when `aidrian pr auto-merge --check --json` permits that pull request, which it refuses on this host unless a guard of a registered setup judged a call of that session lately';
const INSTALL_STATES = {
  off: { config: () => JSON.stringify({ plugins: [PLUGIN_SPEC] }), warning: true, clause: 'This install asks for none of them.', ending: NEVER_MERGE },
  'opted in': { config: () => JSON.stringify({ plugins: [{ package: PLUGIN_SPEC, options: { sessionGuards: true } }] }), warning: true, clause: 'This install asks for them, which no config file can show took effect.', ending: GATE_MERGE },
  // The host config names the plugin and the project's own config, which OpenCode reads too, cannot be parsed: the
  // install is named, and what its entries ask for is not known from every file.
  'unread, install named': {
    config: () => JSON.stringify({ plugins: [PLUGIN_SPEC] }), project: '{ not json', warning: true,
    clause: 'could not be read, so whether this install asks for them is unknown', ending: GATE_MERGE,
  },
  'unread, install unnamed': { config: () => '{ not json', warning: false, clause: 'could not be read whole' },
  'no install named': { config: () => JSON.stringify({ plugins: ['oh-my-opencode'] }), warning: false, clause: null },
};
const PLUGIN_SPEC = 'github:acme/aidrian#main::path:plugins/aidrian';
const OPENCODE_WARNING = 'OpenCode is set up here, and ';

// A project whose folder is written, with an isolated OpenCode config folder: `check(text)` writes that config and
// returns what `aidrian check` printed there, through cliCall, in this process.
function postSetup(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-states-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(EXAMPLE, entry), path.join(dir, entry), { recursive: true });
  const host = path.join(dir, 'host');
  mkdirSync(host, { recursive: true });
  const env = { ...process.env, OPENCODE_CONFIG_DIR: host, XDG_STATE_HOME: path.join(dir, 'state') };
  delete env.OPENCODE_CONFIG;
  const own = path.join(dir, 'opencode.json');
  mkdirSync(path.join(dir, 'packages/app'), { recursive: true });
  // `from` is the folder the command runs in, which is the project root unless a case asks otherwise.
  return { dir, check: async (text, project = null, from = dir) => {
    writeFileSync(path.join(host, 'opencode.json'), text);
    if (project === null) rmSync(own, { force: true });
    else writeFileSync(own, project);
    const { stdout, stderr } = await cliCall(['check'], { cwd: from, env });
    return `${stdout}${stderr}`;
  } };
}

test('the step 4 check names each install state the question branches on, and the offer reads the words it prints', async (t) => {
  const { dir, check } = postSetup(t);
  const offer = section(SETUP, GUARD_QUESTION);
  for (const [state, { config, project = null, warning, clause, ending }] of Object.entries(INSTALL_STATES)) {
    const printed = await check(config(dir), project);
    const line = printed.split('\n').find((each) => each.includes(OPENCODE_WARNING)) ?? null;
    assert.equal(line !== null, warning, `${state}: the OpenCode warning ${warning ? 'is absent' : 'is printed'}:\n${printed}`);
    if (clause) assert.ok(printed.includes(clause), `${state}: the check prints no ${JSON.stringify(clause)}:\n${printed}`);
    // Each state the offer's table names is read from the check's own words, so a reworded clause fails here and not
    // in a session that silently takes the wrong branch.
    if (clause) assert.ok(offer.includes(clause.replace(/\.$/u, '')), `${state}: the offer's table does not quote ${JSON.stringify(clause)}`);
    // Where the clause is in the warning, not merely that it is there: the warning closes with the same guidance after
    // every clause, so a table calling the clause the warning's ending matches neither ordinary state, the default
    // install among them, and a session reading it literally would skip the very question the state calls for.
    if (line !== null && clause) {
      const after = line.slice(line.indexOf(clause) + clause.length);
      assert.ok(after.includes(` ${ending} (`), `${state}: the clause is no longer followed by the warning's closing guidance for this state:\n${line}`);
      for (const other of [NEVER_MERGE, GATE_MERGE].filter((each) => each !== ending)) assert.ok(!after.includes(other), `${state}: the warning ends as another state does:\n${line}`);
    }
    assert.ok(offer.includes(state), `the offer's table names no "${state}" state`);
    // And the table may not describe a mid-warning clause as the warning's end.
    if (clause) {
      const row = offer.slice(offer.indexOf(clause) - 120, offer.indexOf(clause));
      assert.doesNotMatch(row, /ending$|ending "$|ends with/u, `${state}: the table calls the clause the warning's ending`);
    }
  }
  // The two states that print no OpenCode warning are distinct, and the offer sends them down different branches: one
  // has a config it could not read, the other has no entry of this plugin at all.
  // Where the check probes from, measured: a config in a subdirectory, which a session opened there would load, is
  // not in its answer at all. That is why the offer says which config holds the entry is a different question from the
  // one the check answers, and points at the page recording the host's own walk rather than restating it.
  writeFileSync(path.join(dir, 'packages/app/opencode.json'), JSON.stringify({ plugins: [{ package: PLUGIN_SPEC, options: { sessionGuards: true } }] }));
  for (const from of [dir, path.join(dir, 'packages/app')]) {
    const printed = await check(INSTALL_STATES.off.config(), null, from);
    assert.ok(printed.includes('This install asks for none of them.'),
      `run from ${from === dir ? 'the project root' : 'the subdirectory'}, the check reads an install state the nested config would change:\n${printed}`);
  }
  rmSync(path.join(dir, 'packages'), { recursive: true, force: true });

  const unnamed = await check(INSTALL_STATES['unread, install unnamed'].config());
  assert.ok(unnamed.includes('host.config:'), 'an unreadable config no longer warns by name');
  // Which is why no report line may call that state off: the check establishes neither answer for it.
  assert.doesNotMatch(unnamed, /asks for (?:none of )?them/u, 'the check now says what an unreadable install asks for');
  assert.ok(!(await check(INSTALL_STATES['no install named'].config())).includes('host.config:'), 'a config naming another plugin warns as unreadable');
});

// The offer ships no second reader of OpenCode's configs. Three rounds of findings came from a shell snippet that
// reimplemented the check's candidate walk, its plugin matcher, its bounded read and its URL construction, and each
// prescription was to reuse the check instead. Keeping each mechanism small means not having that snippet at all, so
// this holds the section to running no command over those configs: a fourth version fails here.
const CONFIG_READERS = ['opencode.json', 'opencode.jsonc', 'OPENCODE_CONFIG', 'jsoncValue', 'grep', 'plugin_root'];
// The sections of the provider guide the offer defers to, by the words it points with and the heading each needs.
const GUIDE = readFileSync(path.join(ROOT, 'docs/providers/opencode.md'), 'utf8');
// The passages of a section that answer what becomes of a brief's handoff file: a sentence naming the handoff and
// saying it is written, filled or not. A mention that says nothing of the file, such as a skill's name or a cockpit
// command, is no answer, which is what let a bare `handoff` pattern pass with every answer deleted.
const handoffAnswers = (section) => (section.replace(/\s+/gu, ' ').match(/[^.]*handoff[^.]*\./giu) ?? [])
  .filter((passage) => /\b(?:write|writes|written|writing|fill|fills|filled)\b/iu.test(passage));

// A `### ` or `## ` section of a page, by its heading, as written.
const anchorOf = (doc, heading) => {
  const at = doc.search(new RegExp(`^#{2,4} ${heading}$`, 'mu'));
  return at === -1 ? null : doc.slice(at).split(/^#{2,4} /mu)[1] ?? null;
};
const GUIDE_POINTERS = { "Rules for the other hosts' sessions": "Rules for the other hosts' sessions", Install: 'Install' };

// Which configs the diagnostic opens, observed rather than argued: an unreadable config at each candidate, and the
// reader names every file it opened in `unread`. `nestedOwn` is a folder below the project root with its own config,
// which a session opened there loads and the check does not read; `explicit` is OPENCODE_CONFIG pointing into that same
// folder, which it does read, so the two cannot be stated as one.
function observedCandidates(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-candidates-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  const nested = path.join(root, 'packages/app');
  const global = path.join(base, 'global');
  const explicitFile = path.join(nested, 'explicit.json');
  const files = {
    global: path.join(global, 'opencode.json'),
    explicit: explicitFile,
    projectRoot: path.join(root, 'opencode.json'),
    projectDotFolder: path.join(root, '.opencode/opencode.json'),
    above: path.join(base, 'opencode.json'),
    nestedOwn: path.join(nested, 'opencode.json'),
  };
  for (const file of Object.values(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{ not json');
  }
  const unread = sessionGuardsOption({ env: { OPENCODE_CONFIG_DIR: global, OPENCODE_CONFIG: explicitFile, HOME: base }, root }).unread;
  const opened = (file) => unread.some((each) => each.file === file);
  return {
    read: Object.fromEntries(Object.entries(files).map(([name, file]) => [name, opened(file)])),
    nestedOwn: opened(files.nestedOwn),
    explicit: opened(files.explicit),
  };
}

test('the offer reads no config of its own, and says where the entry is instead', (t) => {
  const raw = rawSection(SETUP, GUARD_QUESTION);
  const fences = [...raw.matchAll(/```(\w*)\n([\s\S]*?)```/gu)].map(([, lang, body]) => ({ lang, body }));
  assert.ok(fences.length > 0, 'the offer ships no blocks at all');
  for (const { lang, body } of fences) {
    for (const reader of CONFIG_READERS) {
      assert.ok(!body.includes(reader), `a ${lang || 'plain'} block reads OpenCode's configs itself, through ${reader}`);
    }
  }
  // What replaces it: pointers to the page that owns both facts, since restating the discovery order and what a
  // duplicate does produced findings in two consecutive rounds, and a pointer cannot drift from the recorded trial.
  const offer = section(SETUP, GUARD_QUESTION);
  assert.match(offer, /Run no command to find which of them holds it/u, 'the offer still promises to locate the entry');
  assert.ok(offer.includes('`docs/providers/opencode.md`'), 'the offer points at no page for the discovery walk');
  // Deferring the walk does not excuse an incomplete instruction: `opencode plugin add` writes the global config, so an
  // offer that named only the ancestor walk sent an operator past the file they had to edit. Every place named here is
  // one the reader really opens, observed by planting an unreadable config at each and reading what it reports unread.
  const { read, nestedOwn, explicit } = observedCandidates(t);
  assert.ok(read.global, 'the check no longer reads the global config');
  assert.ok(read.explicit, 'the check no longer reads the file OPENCODE_CONFIG names');
  assert.ok(read.projectRoot && read.projectDotFolder && read.above, 'the check no longer reads the project root, its .opencode folder, or the folders above');
  assert.equal(nestedOwn, false, 'the check now reads a nested folder`s own config, which the offer says it does not');
  assert.equal(explicit, true, 'OPENCODE_CONFIG pointing below the project is no longer read, which the offer says it is');
  for (const place of ['`OPENCODE_CONFIG_DIR`', '`XDG_CONFIG_HOME/opencode`', '`~/.config/opencode`', '`OPENCODE_CONFIG`', '`opencode.jsonc`', '`.opencode` folder']) {
    assert.ok(offer.includes(place), `the offer does not name ${place} as a place the entry can be`);
  }
  assert.match(offer, /`opencode plugin add` writes to the global config, so that one first/u, 'the offer does not put the config plugin add writes first');
  assert.match(offer, /included even\s+where it points into a folder below the project/u, 'the offer does not say the explicit config is read wherever it points');
  assert.match(offer, /a folder below the project root with a\s+config of its own, which a session opened in that folder does load/u,
    'the offer does not narrow the nested claim to a folder`s own config');
  for (const [pointer, heading] of Object.entries(GUIDE_POINTERS)) {
    assert.ok(offer.includes(`"${pointer}"`), `the offer points at no "${pointer}" section`);
    assert.ok(GUIDE.includes(`\n## ${heading}\n`), `docs/providers/opencode.md has no "${heading}" section to point at`);
  }
  // The duplicate is not a failed session: the guide's trial recorded one copy loading in silence while the plugin
  // commands failed, which is the outcome this question most has to avoid, since the guards then read as on.
  assert.match(offer, /a duplicate is not refused/u, 'the offer still says a duplicate fails the session');
  assert.match(offer, /loads one of the two without a word/u, 'the offer does not describe the silent selection');
  assert.match(offer, /`plugin check` and `plugin update` fail on/u, 'the offer does not separate the diagnostic failure from it');
  assert.match(offer, /someone believes they are on/u, 'the offer does not name the false belief a duplicate leaves');
  assert.ok(GUIDE.includes('loaded one of them without a word'), 'the guide no longer records the silent selection this points at');
  assert.ok(GUIDE.includes('Duplicate plugin ID: aidrian'), 'the guide no longer records the duplicate the commands report');
});

// Each delivery-check trigger, run through the hook, so what the offer promises of them is read from the corrections
// the subagent really receives. Three rounds of this finding were answered with a better sentence and assertions on
// source fragments, which would stay green while the correction itself changed. A transcript-free input is this host's
// shape: the markers arrive in `handoff_request`, and `reportRequest` ignores any input carrying a transcript key.
async function deliveryCorrections(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-delivery-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'repo');
  mkdirSync(path.join(base, 'tmp'), { recursive: true });
  mkdirSync(dir, { recursive: true });
  for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(EXAMPLE, entry), path.join(dir, entry), { recursive: true });
  const env = { ...process.env, XDG_STATE_HOME: path.join(base, 'state'), TMPDIR: path.join(base, 'tmp') };
  const hook = (input) => hookCall(path.join(ROOT, 'plugins/aidrian/scripts/hook-subagent-stop.mjs'), { input: JSON.stringify(input), env });
  const shared = { cwd: dir, agent_type: 'aidrian:explorer', stop_hook_active: false };
  const claimed = await hook({ ...shared, agent_id: 'd1', last_assistant_message: 'Wrote out/handoff.json.' });
  const { stdout } = await cliCall(['state'], { cwd: dir, env });
  const owed = path.join(stdout.trim(), 'dispatch', 'task-explorer.json');
  mkdirSync(path.dirname(owed), { recursive: true });
  const unwritten = await hook({ ...shared, agent_id: 'd2', last_assistant_message: '', handoff_request: { started_at: 1, markers: [owed] } });
  return { claimed, unwritten, owed };
}

test('the offer describes each delivery-check correction as the subagent receives it', async (t) => {
  const { claimed, unwritten, owed } = await deliveryCorrections(t);
  // The corrections are described where the checks now sit: before the choices, as what neither answer decides.
  const offer = section(SETUP, GUARD_QUESTION);
  const eitherWay = offer.slice(offer.indexOf('What the answer does not decide:'), offer.indexOf('2. **Turn the session guards on**'));
  assert.ok(eitherWay, 'the offer has no either-way paragraph to describe the corrections in');

  // A file the report claims: the subagent is told to write it, correct the path, or say it removed it.
  assert.equal(claimed.status, 2, claimed.stderr);
  assert.match(claimed.stderr, /If you meant to write it, write it now; if the path is wrong, correct your report; if you removed it on purpose, say so/u,
    `the correction for a claimed file changed:\n${claimed.stderr}`);
  assert.match(eitherWay, /it is told to write it now, correct the path, or say it removed it on purpose/u,
    'the offer does not give the claimed file the correction the hook sends');

  // An unwritten brief handoff: the child is sent back for it, the correction names the file, and it tells the child
  // what to do. Naming the path and omitting the other trigger's words is not enough: a correction that gave only the
  // path, with no action at all, would have passed that pair, which is the trade this branch has now got wrong twice.
  // What the correction says about writing stays unasserted; what it asks of the child does not.
  assert.equal(unwritten.status, 2, unwritten.stderr);
  assert.ok(unwritten.stderr.includes(owed), `the correction no longer names the handoff it owes:\n${unwritten.stderr}`);
  assert.match(unwritten.stderr, /Return the machine handoff in the final message and identify any file still missing/u,
    `the correction no longer tells the child what to do about the handoff it owes:\n${unwritten.stderr}`);

  // And the two corrections are not interchangeable: neither trigger emits the other's instruction.
  assert.doesNotMatch(claimed.stderr, /Return the machine handoff in the final message/u, 'a claimed file now draws the handoff correction');
  assert.doesNotMatch(unwritten.stderr, /if you removed it on purpose, say so/u, 'an unwritten handoff now draws the claimed-file correction');
});

// The gate may not rest on the clause a project with no project folder never sees. The check there stops at "no project
// folder", before any warning, and step 1 runs before any write, so a gate waiting for "asks for none of them" skips
// every project being onboarded from nothing, which is most of what the flow exists for.
test('the session-guard question still fires for a project with no project folder, where onboarding starts', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-greenfield-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // No repository is made: the project is found by walking folders, so a plain directory gives this answer.
  // process-proof: the gate rests on what the installed check prints at step 1 for a project it cannot find.
  const { stdout, stderr } = spawnSync(CLI, ['check'], { cwd: dir, encoding: 'utf8', env: { ...process.env, XDG_STATE_HOME: XDG } });
  const printed = stdout + stderr;
  assert.match(printed, /no project folder at or above/u, 'the check no longer stops at the missing project folder');
  assert.doesNotMatch(printed, /asks for (?:none of )?them/u, 'the check now says what the install asks for with no project folder');

  // The question hangs off the step 4 check, which runs with the project folder written and so names the install on
  // every host. In step 2 it could only read step 1's check, which prints nothing here, or the session's own host,
  // which would skip every greenfield run that is not on OpenCode.
  const step = (from, to) => SKILL.slice(SKILL.indexOf(from), SKILL.indexOf(to));
  const ask = step('## 2. Ask', '## 3.');
  const check = step('## 4.', '## 5.');
  assert.doesNotMatch(ask, /[Ss]ession guard/u, 'the question is asked in step 2, which runs before the project folder exists');
  assert.match(check, /Then ask Q8 of `references\/recipes\.md`, from that check's OpenCode warning/u,
    'step 4 does not ask the question from the check that names the install');
  assert.match(check, /After the last dispatch, run `aidrian check`[^.]*read-only\./u, 'step 4 no longer runs the check the question reads');
  assert.match(check, /\*\*Done when\*\*[^\n]*Q8 is answered or skipped/u, 'step 4 does not finish on the question');

  const offer = section(SETUP, GUARD_QUESTION);
  assert.match(offer, /asked in step 4[^.]*after the last dispatch, and never in step 2/u, 'the offer does not say which check the gate reads');
  assert.match(offer, /whatever host this session is on/u, 'the offer does not say the gate holds on every host');
  assert.match(offer, /skip every greenfield run, and[^.]*every\s+greenfield run that is not on OpenCode/u,
    'the offer does not say which runs a step 1 gate and a host gate would each miss');
  assert.match(offer, /ask it: unread is not off/u, 'the offer does not read an unreadable state as the unknown it is');
  assert.match(offer, /a decision nobody made is not a setting that is off/u, 'the offer does not separate the decision from the state');
  // A decline is neutral: it says the entry was left alone, never that the install is off, which for an unread row the
  // check cannot establish. The states case above proves it cannot: that row prints neither clause.
  assert.match(offer, /`left the entry unchanged` where the Human declined/u, 'the decline answer does not say what the run did');
  assert.doesNotMatch(offer, /kept the default, off/u, 'the decline answer still writes a setting into the unread row');
  assert.match(offer, /is unread, and no line may call it off/u, 'declining on an unread install is still described as leaving it off');
  assert.match(offer, /carry its own recovery line into the report/u, 'the report drops the recovery the unread warning gives');
  assert.match(offer, /except the recovery line the table gives a row whose\s+config could not be read/u,
    'the skipped-state line still forbids the recovery another line requires');
  // A guarded main checkout stops at step 1, which is the reason it asks nothing. Its check does name the install,
  // since the guard key lives in a config file the project already has: this repository has the guard on and prints
  // the asks-for-none clause, so a reason resting on an absent warning would be false here.
  assert.match(offer, /stops at step 1[^.]*never reaches the step 4 check this question hangs off/u, 'the offer gives no reason a run stopping at step 1 asks nothing');
  assert.match(offer, /that check does name the\s+install there/u, 'the offer still says a guarded main checkout sees no install named');

  // Where the entry lives, and that nothing here goes looking for it, is held by its own case above.
  assert.doesNotMatch(offer, /OpenCode's own config, `\$XDG_CONFIG_HOME/u, 'the offer names one global path as the entry`s home');

  // The step 3 brief is composed before the question is answered, so it may name no answer to it.
  const brief = section(SETUP, 'Applying it, in the step 3 brief');
  assert.ok(brief, 'the setup reference has no step 3 brief section');
  assert.doesNotMatch(brief, /\bQ8\b/u, 'the step 3 brief names a question answered after the dispatch it starts');
  assert.doesNotMatch(brief, /report names the answer/u, 'the step 3 brief has the librarian surface an answer it cannot know');
  assert.match(brief, /asked at the end of step 4, after\s+this dispatch has returned/u, 'the step 3 brief does not say when that answer arrives');
  assert.match(offer, /goes straight to step 6, which\s+asks nothing/u, 'the offer does not say where a set-up project meets the choice instead');
  assert.doesNotMatch(offer, /the session itself is on OpenCode/u, 'the offer still rests on the host, which a greenfield run off OpenCode cannot satisfy');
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
