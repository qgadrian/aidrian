// Every capability declaration of OpenCode's adapter (lib/hosts/opencode.mjs) that a section of
// docs/providers/opencode.md answers for, held to that section. `aidrian check` quotes `capabilities.unguarded.what`
// and prints its `doc`, the anchor a person then opens; three more declarations are cited in the guide by their own
// identifier. Until this file nothing tied either side: the warning's anchor could name a heading the guide no longer
// has, and a cited value could stop being the declared one. That is how one true sentence needed two correction rounds
// (064988ad9, then the #1203 round after it) - the sentence was right and nothing held it right.
//
// Each pair below is read from structure the guide itself defines: a heading's anchor, a table row's first cell, a
// row's link to the section that documents a gate, a cited `name: value`, a backticked configuration value. None of it
// is prose, so a rewrite that keeps the claim passes and one that flips the claim fails. No process runs here.
//
// What it cannot see, each measured rather than reasoned:
//   - the wording of any claim. A Guards row that linked the option's section while saying the gates run by default
//     passes; the sentence-shape check for that particular falsehood is `GUARD_CLAIMS` in repository-contracts.test.mjs.
//   - a claim stated only in prose, with no identifier, value, or link to compare: the Limits table's Handoff and
//     Background work rows say in words what `handoffContinue` and `backgroundSessions` declare, and only the
//     identifier citations below are held. A row rewritten to claim the opposite, with no citation touched, passes.
//   - which declarations have no section at all. The pairs are listed here, not derived: a new declaration with a new
//     guide claim is tied only when someone adds it below. The empty pair test at the end is the one exception.
//   - a citation split over two lines by a rewrap. `staleCitations` reads a line, and the route claim a sentence,
//     because a table row is one line and the route sentence is not in a table.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { backgroundList, continueRoutes, mergePermission } from '../plugins/aidrian/lib/hosts/index.mjs';
import { GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { anchorSection } from './doc-sections.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUIDE = 'docs/providers/opencode.md';
const ADAPTER = 'plugins/aidrian/lib/hosts/opencode.mjs';
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const PAGE = read(GUIDE);
const caps = opencode.capabilities;

// The lines of the section an anchor names come from `anchorSection` in ./doc-sections.mjs, which reads a heading of
// any level outside fenced code: `sectionLines` in the plugin's own reader takes `## ` alone, and the sections these
// declarations point at are of three levels. test/opencode-merge-bodies.test.mjs reads the same page with it.

// The rows of the first table in `lines`, its header and divider left out, each as its cells.
function tableRows(lines) {
  const start = lines.findIndex((line) => line.trimStart().startsWith('|'));
  if (start === -1) return [];
  const end = lines.findIndex((line, at) => at > start && !line.trimStart().startsWith('|'));
  return lines.slice(start + 2, end === -1 ? undefined : end)
    .map((line) => line.trim().slice(1, -1).split('|').map((cell) => cell.trim()));
}
const rowNamed = (lines, name) => tableRows(lines).find((cells) => cells[0].replaceAll('`', '') === name) ?? null;

// The sentences of a section, each a line's worth or more of text: a period inside inline code, as in
// `session.handoff.continue`, is followed by no space, so it splits nothing.
const sentences = (lines) => lines.join(' ').replace(/\s+/gu, ' ').split(/(?<=\.)\s+/u);

// Every anchor of the guide the adapter names, in a field or a comment alike.
const namedAnchors = (source) => [...source.matchAll(/docs\/providers\/opencode\.md#([a-z0-9-]+)/gu)].map((found) => found[1]);

test('every anchor of the guide the adapter names is a heading the guide has', () => {
  const anchors = [...new Set(namedAnchors(read(ADAPTER)))];
  // `capabilities.unguarded.doc`, which the check prints, and the comment on `backgroundSessions`.
  assert.deepEqual(anchors, ['limits']);
  assert.deepEqual(anchors.filter((anchor) => anchorSection(PAGE, anchor) === null), []);
  const [file, anchor] = caps.unguarded.doc.split('#');
  assert.equal(file, GUIDE);
  assert.ok(anchorSection(PAGE, anchor) !== null, caps.unguarded.doc);
  // Red: a renamed heading leaves every warning that prints the anchor pointing at nothing.
  assert.equal(anchorSection(PAGE.replace('\n## Limits\n', '\n## What is limited here\n'), anchor), null);
});

// What the Guards row of the section `aidrian check` sends a person to says of the tool gates, read from the row's own
// link to the section that documents the gate and from that section's naming of the option: `off until <option>` is
// the claim `capabilities.unguarded` makes, and `on by default` the claim its absence would make.
function gateClaim(page, { anchor, option }) {
  const section = anchorSection(page, anchor);
  if (section === null) return `no section #${anchor}`;
  const row = rowNamed(section, 'Guards');
  if (row === null) return `no Guards row in #${anchor}`;
  const found = /\b(?:tool )?(?:gates|guards)\b[^.|]*\[[^\]]*\]\(#([a-z0-9-]+)\)/u.exec(row[1]);
  if (found === null) return 'on by default';
  const gate = anchorSection(page, found[1]);
  if (gate === null) return `the Guards row links #${found[1]}, which is no heading`;
  return gate.join('\n').includes(option) ? `off until ${option}` : `#${found[1]} names no ${option}`;
}

test('the Guards row of the section the unguarded warning names ties the tool gates to the option the declaration names', () => {
  const [, anchor] = caps.unguarded.doc.split('#');
  const option = /plugin option (\w+): true/u.exec(caps.unguarded.what)?.[1];
  assert.equal(option, 'sessionGuards', caps.unguarded.what);
  assert.equal(gateClaim(PAGE, { anchor, option }), `off until ${option}`);
  // Red, one a way the two sides come apart: the row drops the condition, the option's section is renamed under the
  // row's link, and the section the row links stops showing the option.
  const guards = PAGE.split('\n').find((line) => line.startsWith('| Guards |'));
  assert.equal(gateClaim(PAGE.replace(guards, '| Guards | Root Stop and the tool gates, by default. | They never authorize merging. |'), { anchor, option }), 'on by default');
  assert.equal(gateClaim(PAGE.replace('### Optional session guards', '### Turning the extra checks on'), { anchor, option }),
    'the Guards row links #optional-session-guards, which is no heading');
  assert.equal(gateClaim(PAGE.replace('"sessionGuards": true', '"extraChecks": true'), { anchor, option }), '#optional-session-guards names no sessionGuards');
  // The setup guidance behind that link is what the warning's clause promises a person can turn on.
  assert.match(caps.unguarded.what, /^tool guards are off by default\./u);
});

// Why the option's default is `false`, in the section that documents the option. The section stated the default and
// never its reason, so the question reopened on every review while the declaration behind it never moved. Each cited
// source is read back here, so a renamed export or a moved refusal fails instead of leaving a reason that cites a line
// that no longer says it. What this cannot see is whether the sentences around the citations still draw the same
// conclusion from them.
const optionSection = (page) => (anchorSection(page, 'optional-session-guards') ?? []).join(' ').replace(/\s+/gu, ' ');
const REASON = ['defaults to `false`', 'Code Mode', 'codeModeWrapper', 'lib/hosts/opencode-names.mjs', 'opencode/bridge.mjs', 'attended work in a task worktree'];
// The part of the reason the section said nowhere before it: the rest of `REASON` is wording the setup guidance around
// it already carried, so only these three tell a section that gives the reason from one that states the default alone.
const CITED = ['codeModeWrapper', 'lib/hosts/opencode-names.mjs', 'opencode/bridge.mjs'];

test('the section that documents the option gives the reason its default is false, with its citations', () => {
  const flat = optionSection(PAGE);
  for (const cited of REASON) assert.ok(flat.includes(cited), `the section gives no ${cited}`);
  // What the reason rests on, read from the files it names: the unknown-tool refusal, the wrapper the bridge reads
  // before it, and no blanket refusal of a code-mode call, which the section says Code Mode is no longer subject to.
  const bridgeSource = read('plugins/aidrian/opencode/bridge.mjs');
  assert.match(bridgeSource, /if \(blocking\) return \{ refusal: \{ status: 'unknown'/u, 'the unknown-tool refusal moved');
  assert.match(bridgeSource, /if \(codeModeWrapper\(event\?\.tool, event\?\.info, event\?\.codemode\)\)/u, 'the bridge reads no Code Mode wrapper');
  assert.match(read('plugins/aidrian/lib/hosts/opencode-names.mjs'), /export function codeModeWrapper\(/u, 'the leaf exports no codeModeWrapper');
  assert.doesNotMatch(read('plugins/aidrian/opencode/output.mjs'), /event\?\.codemode === true/u, 'a code-mode call is refused unjudged again');
  // Red: the section states the default alone, as it did before this, and cites nothing for it.
  const stated = PAGE.replace(/The option defaults to `false` for two reasons\.[\s\S]*?where a project is first configured\./u, 'The option defaults to `false`.');
  const bare = optionSection(stated);
  assert.ok(bare.includes('defaults to `false`'), 'the red case still states the default');
  for (const cited of CITED) assert.ok(!bare.includes(cited), `the red case still gives ${cited}`);
});

// Every line that cites `<name>: <value>` in the guide whose value is not the declared one. A citation is how the
// guide gives its reason, as the `transcript_path` row gives `transcripts: false`, so a stale one is a wrong reason.
function staleCitations(page, name, value) {
  const pattern = new RegExp('`' + name + ': ([^`]+)`', 'u');
  return page.split(/\r?\n/u).filter((line) => {
    const found = pattern.exec(line);
    return found !== null && found[1] !== String(value);
  });
}

// How many lines cite `<name>: <value>` at all. The guide may cite one declaration from more than one section: #1230
// gave the continuation row `transcripts: false` beside the payload row that had it alone. A red control that counts
// them holds every citation live, where a fixed one holds the first and breaks on the second.
const citations = (page, name) => staleCitations(page, name, '\u0000 no value a citation carries').length;

// No declared value is pinned below: a pin would fail first and say only that the value changed, where the pair says
// which guide line the change left behind.
test('the guide cites `transcripts` with the value the adapter declares', () => {
  assert.ok(PAGE.includes('`transcripts: '), 'the Payload fields row for `transcript_path` gives the declaration as its reason');
  assert.deepEqual(staleCitations(PAGE, 'transcripts', caps.transcripts), [],
    `the guide cites a transcripts value the adapter no longer declares (${caps.transcripts})`);
  // Red: every row that cites it is compared, so each one cited against the other value is flagged, and the comparison
  // stays live however many sections cite the declaration.
  assert.equal(staleCitations(PAGE, 'transcripts', !caps.transcripts).length, citations(PAGE, 'transcripts'));
});

test('the guide cites the `byDesign` answer the background-session wrapper gives for this host', () => {
  const answer = backgroundList(opencode, { env: {}, run: () => assert.fail('no process runs') });
  assert.equal(answer.unsupported, caps.backgroundSessions.unsupported);
  assert.ok(PAGE.includes('`byDesign: '), 'the Limits section gives the wrapper\'s answer');
  assert.deepEqual(staleCitations(PAGE, 'byDesign', answer.byDesign), [],
    `the guide cites a byDesign the wrapper no longer answers (${answer.byDesign})`);
  assert.equal(staleCitations(PAGE, 'byDesign', !answer.byDesign).length, citations(PAGE, 'byDesign'));
});

// Whether the Limits section blames a capability for what the host cannot do, against whether the host delivers it: a
// host that delivered the guard could not give its absence as the reason, so the citation stands or falls with the value.
function gapProblem(page, name, delivered) {
  const named = (anchorSection(page, 'limits') ?? []).some((line) => line.includes(`capabilities.${name}`));
  if (named === !delivered) return null;
  return named
    ? `the guide names capabilities.${name} as a gap, and the adapter delivers it`
    : `the adapter declares no ${name}, and the guide's Limits section no longer says so`;
}

test('the guide names `capabilities.mergeGuard` as the gap exactly while the adapter declares no merge guard', () => {
  assert.equal(gapProblem(PAGE, 'mergeGuard', caps.mergeGuard === true), null);
  // Red, both ways.
  assert.match(gapProblem(PAGE, 'mergeGuard', true), /delivers it/u);
  assert.match(gapProblem(PAGE.replaceAll('capabilities.mergeGuard', 'the merge guard'), 'mergeGuard', false), /no longer says so/u);
});

// The route values the guide gives `session.handoff.continue` on this host, in the sentences of the Limits section
// that name the setting, or null when none does. A route the host cannot do falls back to `"none"` (docs/handoff.md),
// so these values are the claim `handoffContinue.routes` makes.
const ROUTES = ['none', 'clear', 'compact', 'background'];
function guideContinue(page) {
  const named = sentences(anchorSection(page, 'limits') ?? []).filter((line) => line.includes('`session.handoff.continue`'));
  if (named.length === 0) return null;
  return [...new Set(named.flatMap((line) => ROUTES.filter((route) => line.includes(`\`${route}\``))))].sort();
}

test('the guide gives `session.handoff.continue` the fallback the declared routes leave it', () => {
  const routes = continueRoutes(opencode);
  assert.deepEqual(guideContinue(PAGE), routes.length === 0 ? ['none'] : [...routes].sort(),
    'the Limits section names the routes the adapter declares, or the `none` an empty list falls back to');
  // The routes the adapter lists: compact and background.
  assert.deepEqual([...routes].sort(), ['background', 'compact']);
  // Red: a route list the adapter emptied, which the guide still says runs `compact` and `background`, and a section that stops saying.
  assert.notDeepEqual(guideContinue(PAGE), ['none']);
  assert.equal(guideContinue(PAGE.replaceAll('`session.handoff.continue`', 'continuation')), null);
});

// The merge-permission answer has no such exposure: the adapter declares no `mergePermission`, so the wrapper answers
// `unknown`, `aidrian project preflight` prints nothing, and the guide claims nothing about it. This holds the pair
// empty, both ways, so whoever gives either side a claim ties it to the other here.
test('the merge-permission answer is claimed in neither the adapter nor the guide', () => {
  assert.equal(caps.mergePermission, undefined);
  assert.equal(mergePermission(opencode, { session: null, cwd: ROOT, env: {} }).answer, 'unknown');
  assert.deepEqual(PAGE.split(/\r?\n/u).filter((line) => line.includes('mergePermission')), []);
});

// What the warning may claim about the handoff file a brief names, held to the route table that decides it.
// `hook-subagent-stop.mjs` is the only writer of a marked handoff file the agent did not write itself
// (lib/delivery-check.mjs deliverHandoffs, called from scripts/hook-subagent-stop.mjs alone). It was once opt-in, and
// two OpenCode-only days in one project showed what that cost -- 320 dispatches, zero `stop` rows, a handoff only where
// the agent put it -- so it is in `GUARDS` now and the warning says the delivery runs either way. The assertion reads
// the route table rather than restating the prose, both ways: whoever moves that route back into the option has to come
// back here, because the warning would then be promising as unconditional something a consumer has to ask for.
test('the unguarded warning names the handoff delivery as running either way, as the route table says', () => {
  const extra = SESSION_GUARDS.filter((row) => !GUARDS.includes(row)).map((row) => row.script);
  assert.ok(!extra.includes('hook-subagent-stop.mjs'), extra.join(', '));
  assert.ok(GUARDS.some((row) => row.script === 'hook-subagent-stop.mjs'));
  assert.match(caps.unguarded.what, /`Handoff file:`/u);
  assert.match(caps.unguarded.what, /Root and child Stop run either way/u);
  // Red: the clause dropped, which is the state that left the delivery unnamed in what a person reads.
  assert.doesNotMatch(caps.unguarded.what.replace(/ Root and child Stop run either way[^.]*\./u, ''), /`Handoff file:`/u);
});
