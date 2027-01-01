import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// A sentence in the plugin's text that asserts a hook or a guard is load-bearing in a way an instruction is not: an agent
// that believes the machine refuses a call stops testing the claim, and reports a hold that does not exist. Two such
// sentences cost a session hours: `pr-product-feedback`'s flow reference said "A hook holds marking ready while `status`
// says owed. Never work around it", and `gh pr ready` on a pull request with nine owed items went through at once, because
// the ready hold runs only where the host routes a blocking tool hook and the project runs product feedback
// (docs/hooks.md § Where the ready hold is verified). These pins hold the text to what the repository installs.

const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins/aidrian');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const flat = (rel) => read(rel).replace(/\s+/gu, ' ');

// Every Markdown file the plugin ships to a session: the skills both hosts read as they are, and the agent sources and
// their per-host addons, whose text the build copies into each host's agents.
function pluginText() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) found.push([path.relative(ROOT, full), readFileSync(full, 'utf8')]);
    }
  };
  for (const folder of ['skills', 'agents-src', 'agent-addons']) walk(path.join(PLUGIN, folder));
  return found;
}

test('the hosts whose draft check reads its own record are exactly the hosts that read no transcript', async () => {
  // A session that read "the Stop hook sends it back once" and took it for every host stopped at six unreviewed drafts
  // on one where the check read nothing at all. Those hosts now read a `draft_opened` row instead (issue #1426), and the
  // doc names them and how the record differs from the fold; this holds its list to the adapters.
  const { HOSTS } = await import('../plugins/aidrian/lib/hosts/index.mjs');
  const recorded = HOSTS.filter((host) => !host.capabilities.transcripts).map((host) => host.name);
  assert.ok(recorded.length > 0, 'a host that reads no transcript is what the claim is about');
  const hooks = flat('docs/hooks.md');
  const claim = hooks.slice(hooks.indexOf('On a host whose adapter declares `transcripts: false`'));
  const scope = claim.slice(0, claim.indexOf('It runs after the announce check'));
  const named = /declares `transcripts: false`, today ([^,]+), nothing folds a turn/u.exec(scope);
  assert.ok(named, 'the doc names the hosts that read no transcript');
  assert.deepEqual(named[1].split(/, | and /u).sort(), [...recorded].sort());
  assert.match(scope, /appends a \[`draft_opened`\]/u);
  // What the record does not cover, which a session on those hosts must not read as covered.
  assert.match(scope, /A merge never closes it, nor does a review whose output went to a file, nor a dispatch/u);
  assert.match(scope, /Only a `gh pr create --draft` is a draft, and never one with `--dry-run`, `--help` or `--web`\. A `gh pr edit` after a `pr-write` run is none here/u);
  // And what carries the obligation beyond the record: the project's rule, and the one command every host runs.
  assert.match(scope, /What obliges the session beyond that is the project's own rule and the line \[`aidrian pr checks`\]/u);
});

test('the verbs the announce check reads as one named action are the verbs docs/hooks.md lists', async () => {
  // The list is what tells a session which phrasings the machine catches and which only the rule covers, so a verb
  // added to the check and not to the doc, or the other way, leaves that boundary wrong (lesson dab49cc2).
  const { ACTIONS } = await import('../plugins/aidrian/lib/stop-announce.mjs');
  const verbs = ACTIONS.split('|');
  const hooks = flat('docs/hooks.md');
  const listed = /where the verbs are ([^.;]+)[.;]/u.exec(hooks.slice(hooks.indexOf('## Announced work')));
  assert.ok(listed, 'the section names the verbs');
  assert.deepEqual(listed[1].replace(/,? and /u, ', ').split(', '), verbs, 'the doc lists exactly the check\'s verbs');
});

test('github.markReady names the OpenCode skill bodies that mark nothing ready, and no body it claims marks ready forbids it', () => {
  // The agreement sends "who marks a draft ready" to this key, so the key must answer for every host. On OpenCode the
  // merge skills run replaced bodies that neither merge nor mark ready, and `autopilot` is one of them, while
  // `pr-review-loop`, which the key names first, has no replaced body there and marks drafts ready as elsewhere.
  const bodies = path.join(PLUGIN, 'opencode/skill-bodies');
  const replaced = readdirSync(bodies).filter((file) => file.endsWith('.md')).map((file) => file.replace(/\.md$/u, ''));
  const refuses = replaced.filter((skill) => /marking it ready is the Human's step/u.test(flat(path.join('plugins/aidrian/opencode/skill-bodies', `${skill}.md`))));
  assert.ok(refuses.includes('autopilot'), 'autopilot leaves marking ready to the Human on OpenCode');
  // Every skill the key names as marking ready that OpenCode does not replace still marks it ready there, so the clause
  // has to name each of them: the loop, and the orchestrator, whose step 7 marks the draft ready itself. The body each
  // delivers is read for the affirmative instruction, not for the command alone, which a prohibition quotes too.
  const marks = { 'pr-review-loop': 'skills/pr-review-loop/SKILL.md', orchestration: 'skills/orchestration/SKILL.md' };
  for (const [skill, file] of Object.entries(marks)) {
    assert.ok(!replaced.includes(skill), `${skill} keeps its shared steps there, so it is one of the routes that mark a draft ready`);
    // One match, so the condition governs the instruction: the key at `"auto"`, then the step that marks it ready.
    assert.match(flat(path.join('plugins/aidrian', file)),
      /`github\.markReady` is `"auto"`, the default,.{0,600}?on exit 0, mark it ready with `gh pr ready <n>`/iu,
      `${skill} marks a draft ready under the key's default, rather than leaving it`);
  }
  const row = read('docs/config.md').split('\n').find((line) => line.startsWith('| `github.markReady` |'));
  assert.ok(row, 'the key still has its row');
  assert.match(row, /On OpenCode these two, [^|]*run replaced bodies that stop at the draft and leave marking it ready to the Human/u);
  for (const skill of refuses) {
    assert.match(row, new RegExp(`On OpenCode these two, [^|]*\`${skill}\``, 'u'), `the key answers for ${skill} on OpenCode, which marks nothing ready`);
  }
  assert.match(row, /there a draft is marked ready by a `pr-review-loop` run of its own or by the `orchestrator`'s own ready step/u,
    'and says every route that does mark it ready there');
});

test('no shipped plugin text states flatly that a hook holds something', () => {
  // The flat form is the trap: it reads as a fact about the machine, so a session relies on it instead of keeping the
  // rule itself. A claim about a hook names where it runs, or the sentence tells the session what to do and owns it.
  const files = pluginText();
  assert.ok(files.length > 100, `the walk found only ${files.length} files`);
  const offenders = [];
  for (const [file, text] of files) {
    for (const line of text.split('\n')) {
      if (/\b(?:a|the|one)\s+hook\s+(?:holds|stops|prevents|blocks|enforces)\b/iu.test(line)) offenders.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('the pr-product-feedback flow owns the ready rule itself and claims no hook for it', () => {
  const flow = flat('plugins/aidrian/skills/pr-product-feedback/references/in-a-flow.md');
  // The instruction, addressed to the session, with no mechanism asserted.
  assert.match(flow, /Never mark a draft ready while `status` says owed: answer the item, or leave the draft\. That is this step's rule, and the session keeps it\./u);
  // Where the hold does run is named by the doc that tracks it, never by the skill, and a ready that goes through is not evidence.
  assert.match(flow, /docs\/hooks\.md § Where the ready hold is verified/u);
  assert.match(flow, /So a `gh pr ready` that goes through proves nothing/u);
  assert.doesNotMatch(flow, /Never work around it/u);
  // The issue-session section ends on the same rule, not on a hold.
  assert.match(flow, /Never mark it ready while `status` says owed, whatever a ready call does here/u);
  // The doc the skill sends the reader to exists, with that heading and the host table.
  const hooks = read('docs/hooks.md');
  assert.match(hooks, /\n### Where the ready hold is verified\n/u);
  assert.match(flat('docs/hooks.md'), /### Where the ready hold is verified \| On \| Verified \| Not verified \|/u);
});

test('the ready hold the docs point at is the rule this plugin registers', () => {
  // The other half of the pin: the instruction may claim no hook, but the doc it points at claims one, so that one exists
  // and is registered. A hold deleted or unregistered without the text changing fails here.
  const hold = read('plugins/aidrian/lib/rules/github/ready-hold.mjs');
  assert.match(hold, /no draft is marked ready while its\n\/\/ product feedback is owed/u);
  const bash = read('plugins/aidrian/scripts/hook-bash.mjs');
  assert.match(bash, /rules\/github\/ready-hold\.mjs/u, 'the Bash hook runs the ready hold');
  const mcp = read('plugins/aidrian/scripts/hook-mcp-github.mjs');
  assert.match(mcp, /rules\/github\/ready-hold\.mjs/u, 'the GitHub MCP hook runs it too');
  // Registered for both routes, in the manifest both Claude Code and Codex read, and in OpenCode's generated routes.
  const hooks = JSON.parse(read('plugins/aidrian/hooks/hooks.json'));
  const pre = hooks.hooks.PreToolUse.flatMap((entry) => entry.hooks.map((each) => [entry.matcher ?? null, each.command]));
  assert.ok(pre.some(([matcher, command]) => matcher === 'Bash' && command.includes('hook-bash.mjs')), 'the Bash hook is registered');
  assert.ok(pre.some(([, command]) => command.includes('hook-mcp-github.mjs')), 'the GitHub MCP hook is registered');
  const routes = JSON.parse(read('plugins/aidrian/opencode/routes.generated.json'));
  assert.ok(routes.some((route) => route.event === 'PreToolUse' && route.script === 'hook-bash.mjs'), 'OpenCode routes the Bash hook');
});

test('the verified-question path runs through human_answer, which a session can read', () => {
  // Defect two: the skill described asking with a verified question tool "where a hook verifies answers", a condition no
  // session could check, while the CLI refused `--by human` outright on this host. `human_answer` is the readable fact.
  const flow = flat('plugins/aidrian/skills/pr-product-feedback/references/in-a-flow.md');
  const skill = flat('plugins/aidrian/skills/pr-product-feedback/SKILL.md');
  const post = flat('plugins/aidrian/skills/pr-product-feedback/references/post-and-ask.md');
  for (const [name, text] of [['in-a-flow.md', flow], ['SKILL.md', skill], ['post-and-ask.md', post]]) {
    assert.match(text, /`human_answer`/u, `${name} names the field`);
    // No unreadable condition stands in for it.
    assert.doesNotMatch(text, /(?:a|an active|no) hook (?:that |can )?verif/iu, `${name} asks for no hook the session cannot see`);
    assert.doesNotMatch(text, /(?:On )?hosts? with verified answers/iu, `${name} names no host class`);
  }
  assert.match(flow, /`own-shell`: this host writes no answer that rule can read, and the CLI refuses `--by human` from every session here/u);
  assert.match(flow, /Asking it again records nothing either\./u);
  // Issue #1455: the session never runs the refused command to harvest its echo; attended, it asks first, then hands one
  // filled command per item, and the Human's acceptance of a reopened fix goes the same way.
  assert.doesNotMatch(flow, /the command the refusal prints/u);
  // Review of #1511: asking is allowed on own-shell, recording is not, and the Human runs the commands in this checkout.
  // Review of #1511: asking takes the host's dialog; whether the hook can verify the answer governs recording alone, so no
  // copy makes a "verified question tool" a condition of asking, which an attended own-shell session would read as none.
  const personas = flat('docs/personas.md');
  const config = flat('docs/config.md');
  const recheck = flat('plugins/aidrian/skills/pr-product-feedback/references/recheck-run.md');
  for (const [name, text] of [['in-a-flow.md', flow], ['SKILL.md', skill], ['post-and-ask.md', post], ['recheck-run.md', recheck], ['docs/config.md', config]]) {
    assert.doesNotMatch(text, /verified question tool/iu, `${name} asks in the host's dialog, verified or not`);
  }
  assert.doesNotMatch(personas, /on a host whose answers no hook reads, it lists each question/u, 'an attended own-shell run still asks');
  // Review of #1511, round 3: post-and-ask.md is the one statement of the ask-then-fill procedure and the quoting rule.
  // A doc links to it and states the two branches; none restates the quoting, which a copy got wrong twice.
  const opencode = flat('docs/providers/opencode.md');
  const link = (up) => `[post-and-ask procedure](${up}plugins/aidrian/skills/pr-product-feedback/references/post-and-ask.md)`;
  for (const [name, text, up] of [['docs/config.md', config, '../'], ['docs/providers/opencode.md', opencode, '../../'], ['docs/personas.md', personas, '../']]) {
    assert.ok(text.includes(link(up)), `${name} links to the one statement`);
    assert.doesNotMatch(text, /value in single quotes|replaced by `=`|shell-quoted as one argument/u, `${name} restates no quoting rule`);
  }
  // Round 4: each placeholder instruction carries its own link, since a reader may go straight to either command, and
  // neither asks for a filled command before anything was chosen, which the no-dialog list of templates cannot give.
  const owner = `how and when it is filled in is the ${link('../')}'s.`;
  assert.ok(config.includes(`its \`<why>\` is a placeholder \`answer\` refuses unfilled: ${owner}`), 'the `accepted` instruction links to the fill rule');
  assert.ok(config.includes(`\`--reason '<why>'\`, which the command refuses unfilled: ${owner}`), 'the `ask` instruction links to the fill rule');
  assert.doesNotMatch(config, /before running or handing over the command/u, 'docs/config.md asks for no fill before a choice');
  assert.ok(post.includes('The question has no command of its own, and one option\'s command is not enough: each is a template with its placeholder left in, since nothing was chosen.') && post.includes('Fill a command only for a chosen answer.'), 'post-and-ask.md hands templates over when nothing was chosen');
  // Review of #1511, round 5: the no-dialog hand-over names a template for every option, in each copy; none keeps the
  // singular "its command", which a session can meet with the first option's command alone.
  assert.ok(post.includes('with the `command` of every one of its `options`, one line per option'), 'post-and-ask.md lists every option\'s command');
  assert.ok(flow.includes('lists each question from the item\'s `ask` in `items <n> --json`, with the command template of every option it offers, none filled in'), 'in-a-flow.md lists every option\'s command');
  // Round 6: `status --json` prints one generic `<decision>` command per item and no question, so no flow path hands
  // the Human that for a decision: each takes the item's `ask` from `items --json`, and `status` stays for re-checks.
  const phases = flat('plugins/aidrian/skills/autopilot/references/phases.md');
  const autopilot = flat('plugins/aidrian/skills/autopilot/SKILL.md');
  assert.ok(flow.includes('An item that goes to the Human goes with its `ask` from `items <n> --json`: its question and the command template of every option, unless the Human already picked one in the dialog, which keeps its one filled command. `owed` has one generic command and no question, so it is never what the Human is handed for a decision.'), 'an unanswered draft hands the Human the `ask`');
  assert.ok(flow.includes('a fix owed a re-check with its command and what its `outcomes` list, and an item owed the Human\'s decision with its `ask` from `items <n> --json`, every option\'s command template, or the one filled command of an option already picked in the dialog'), 'the ready fallback hands the Human the `ask`');
  assert.ok(phases.includes('The report lists each fix owed a re-check with its command and what its `outcomes` list, and each item owed the Human\'s decision as a Decision for the Human, with its question and the command template of every option from its `ask` in `items <n> --json`, none filled in, unless the Human already picked one in the dialog: that one keeps its one filled command.'), 'autopilot\'s ready step hands the Human the `ask`');
  assert.ok(autopilot.includes('each open product-feedback choice, with its filled command once picked, else every option\'s from `items --json`'), 'autopilot\'s report hands every option\'s command, or the one picked');
  for (const [name, text] of [['in-a-flow.md', flow], ['autopilot/references/phases.md', phases], ['autopilot/SKILL.md', autopilot]]) {
    assert.doesNotMatch(text, /with its command and what its `decisions` or `outcomes` list/u, `${name} hands no decision over with status's one command`);
    assert.doesNotMatch(text, /product (?:choice|feedback), with its command/u, `${name} hands no choice over with one command`);
  }
  for (const [name, text] of [['post-and-ask.md', post], ['in-a-flow.md', flow], ['docs/personas.md', personas], ['docs/config.md', config], ['docs/providers/opencode.md', opencode]]) {
    assert.doesNotMatch(text, /each (?:unanswered )?question with its command|choices with their command templates/u, `${name} names a template per option`);
  }
  assert.doesNotMatch(post, /or name its value first/u, 'post-and-ask.md fills no command nobody chose');
  assert.ok(personas.includes('it lists each unanswered question with the command template of each option it offers instead'), 'docs/personas.md lists a template per option');
  assert.doesNotMatch(opencode, /give the Human the question and the commands/u, 'the OpenCode guide skips no dialog');
  assert.ok(config.includes('With the host\'s question dialog, the session asks each decision first, then hands over only the command the Human chose, filled in as that procedure says. With no dialog, it lists each unanswered choice with the command template of every option it offers, none filled in.'), 'docs/config.md keeps the two branches apart');
  assert.ok(opencode.includes('with the question dialog, ask first, then hand over only the chosen command, filled in; with none, list each unanswered choice with the command template of every option in the item\'s `ask`, none filled in'), 'the OpenCode guide keeps the two branches apart');
  assert.match(flow, /With the Human present, ask each decision first all the same, in the host's question dialog: asking is allowed here, and only recording is the Human's own shell's\. Then hand one filled command per item for their own shell, run from this same project checkout, whose remotes and state the command reads, as the skill's `references\/post-and-ask\.md` says/u);
  assert.match(flow, /then hand the `accepted` command filled with their reason, for their own shell in this same project checkout\./u);
  assert.match(flow, /Leave limited posting there too, even in an attended run\./u);
  assert.match(flow, /On `human_answer` `own-shell` with the Human present, ask for that acceptance first, then hand the `accepted` command filled with their reason/u);
  assert.match(skill, /Never guess it, and never test it by running a command to see whether it is refused\./u);
});
