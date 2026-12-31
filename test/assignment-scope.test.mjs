import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import { handoffMarkers } from '../plugins/aidrian/lib/brief-markers.mjs';

function skill(name) {
  return readFileSync(new URL(`../plugins/aidrian/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
}

test('dropping an approach reconciles only authorized drafts and resumes the assignment', () => {
  assert.match(skill('orchestration'), /Read `references\/briefs.md` .*when dropping an approach/);
  const path = '../plugins/aidrian/skills/orchestration/references/briefs.md';
  const section = readFileSync(new URL(path, import.meta.url), 'utf8')
    .split('## Dropping an approach\n')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  assert.match(section, /pause or advisory review leaves drafts open.*decision within the assignment's authorized scope/);
  assert.match(section, /Verify ownership, head SHA and status.*active writers and owners of dependent work.*Recheck/);
  assert.ok(section.includes('owners of dependent work; confirm they have stopped or redirected affected work'));
  assert.match(section, /Close only an unchanged, open, superseded draft owned by this assignment and only with permission/);
  assert.match(section, /Explain why.*evidence.*keep the branch.*verify closure/);
  assert.ok(section.includes('On uncertainty or a mismatch, hand off rather than assume closure'));
  assert.match(section, /If permitted, update the parent tracker.*Otherwise record those in the handoff with the owner of the pending update/);
  assert.match(section, /Keep unmet acceptance criteria open.*Resume remaining authorized work in the same turn/);
});

test('replacement briefs reconcile prior work before transferring handoff ownership', () => {
  const path = '../plugins/aidrian/skills/orchestration/references/briefs.md';
  const briefs = readFileSync(new URL(path, import.meta.url), 'utf8');
  const section = title => briefs.split(`## ${title}\n`)[1].split('\n## ')[0].replace(/\s+/g, ' ');
  const correction = section('Retracting or replacing a brief');
  assert.match(correction, /Reconcile prior actions.*verified state.*retired.*outstanding, with their owners/);
  assert.match(correction, /evidence is missing or stale, leave the obligation unresolved until independently verified against the current dispatch/);
  assert.match(correction, /Verify before retrying; never repeat a correction already made/);
  const resume = section('Resume or fresh dispatch');
  assert.match(resume, /binds handoff markers at launch.*changed markers, wait for prior work to settle.*fresh child/);
  assert.match(resume, /With unchanged markers, resume the same child only when the work needs history/);
});

test('separate answers require handbacks without delaying urgent corrections', () => {
  const path = '../plugins/aidrian/skills/orchestration/references/briefs.md';
  const section = readFileSync(new URL(path, import.meta.url), 'utf8')
    .split('## Resume or fresh dispatch\n')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  assert.match(section, /separate answers, wait for each handback before the next resume/);
  assert.match(section, /independent tasks, separate agents.*under the worktree rules/);
  assert.match(section, /acknowledgment is not completion.*Check every obligation against any combined answer/);
  assert.match(section, /urgent retractions or corrections.*#retracting-or-replacing-a-brief\) immediately/);
});

test('coordinators get the independent session protocol without a startup hook', () => {
  assert.match(skill('orchestration'), /references\/briefs.md` before independent session exchanges/);
  const section = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8')
    .split('## Independent sessions\n')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  assert.match(section, /explicitly authorized.*original session ID.*unique request ID.*blocker and evidence requested.*Delivery leaves the blocker pending/);
  assert.match(section, /resolution or definitive block, reply once to that authorized session.*request ID.*blocker.*evidence.*Never acknowledge a return/);
  assert.match(section, /match the sender.*request ID.*blocker.*pending request.*Ignore stale or duplicate.*assignment, approval, role availability, latest state and ownership once/);
  assert.match(section, /unfinished authorized work under supervision.*live work.*pause, cancellation, pending approval or missing owner/);
});

test('only a standalone quorum ends at the report', () => {
  const report = skill('quorum').split('## Report\n')[1];
  assert.ok(report.includes('Standalone, end here.'));
  assert.ok(report.includes('return the report to the caller as progress, not approval'));
  assert.ok(report.includes('In the same turn, check remaining scope and take the next authorized step'));
});

test('ready, manual handoff and merge settle only the pull request', () => {
  const end = skill('orchestration').split('8. **Merge.**')[1].split('## 4.')[0].replace(/\s+/g, ' ');
  assert.match(end, /Parent checkpoint.*After ready, manual handoff or merge, end only a standalone PR task/);
  assert.match(end, /parent assignment apply the nested report rule above: resume independent authorized work in the same turn/);
  assert.match(end, /If all remaining criteria are blocked, name each concrete blocker/);
  assert.match(skill('pr-review-loop'), /never mark it ready or merge:.*\nAt PR completion apply the `orchestration` § 3 parent checkpoint/);
});

test('orchestration resumes after CI without bypassing waits or approvals', () => {
  const workflow = skill('orchestration');
  const dispatch = workflow.split('## Dispatches that go quiet')[1].split('## 2.')[0];
  assert.ok(dispatch.includes('Wait in the foreground unless the host delivers completion notifications'));
  assert.ok(dispatch.includes('nested report or background completion (including CI), check remaining scope'));
  assert.ok(dispatch.includes('Continue independent authorized work in the same turn. Neither grants approval.'));
  assert.ok(dispatch.includes('Stop only if done, paused, cancelled or blocked.'));
  assert.ok(workflow.includes('**The stop rule.** Stop rounds'));
});

// The `Handoff file:` line has one sense for the sender and had none for the receiver. The orchestrator's own text and
// `references/briefs.md` both told the sender to name the path; nothing either side wrote said what the line is for. So
// four agents in one day reported the named file absent from disk, having opened it as though context were waiting
// there, and fell back to the prompt. The brief now has to carry the sense itself, because the receiving agent reads
// neither this reference nor the orchestrator's role: the brief is the only text both sides share.
test('the handoff marker is written as a destination, so the receiving agent cannot read it as an input', () => {
  const section = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8')
    .split('## The handoff file\n')[1].split('\n## ')[0].replace(/\s+/gu, ' ');
  assert.match(section, /a destination, never an input/u);
  assert.match(section, /nothing is placed there for the agent/u);
  assert.match(section, /put context the agent needs in the brief itself/u);
  // The sense is stated here and not in the orchestrator's own role file, which sits a few bytes under the cap
  // test/plugin.test.mjs holds it to; what that file must keep is the pointer to this reference, which it reads before
  // its first brief, so the two together are what puts the sense in every brief.
  const role = readFileSync(new URL('../plugins/aidrian/agents-src/coordination/orchestrator.md', import.meta.url), 'utf8');
  assert.match(role, /`Handoff file: <path>` line,\n {2}as the `orchestration` skill's `references\/briefs\.md` says\./u);
});

// The guide once told authors to say `write your handoff to` on the marker line, and the parser reads the first word
// after `Handoff file:`, or a backtick-quoted value there, as the path, so a brief that followed it named the path
// `write`. The example's claim is derived from the parser rather than pinned as a phrase: the guide's fenced example
// must parse to its absolute path.
test('the brief guide`s handoff example parses to its absolute path, with the instruction on the line above', () => {
  const section = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8')
    .split('## The handoff file\n')[1].split('\n## ')[0];
  const fenced = /^```\n(?<body>[\s\S]*?)\n```$/mu.exec(section);
  assert.ok(fenced, 'the section holds a fenced example');
  const lines = fenced.groups.body.split('\n');
  const marker = lines.findIndex((line) => /^Handoff file:/u.test(line));
  assert.ok(marker > 0, 'the marker line has the instruction line above it');
  assert.match(lines[marker - 1], /write your handoff/iu);
  assert.deepEqual(handoffMarkers(lines[marker - 1]), [], 'the instruction line holds no marker');
  const paths = handoffMarkers(fenced.groups.body);
  assert.equal(paths.length, 1);
  assert.ok(isAbsolute(paths[0]), `the example parses to an absolute path, not ${paths[0]}`);
  assert.match(paths[0], /\/dispatch\/[^/]+\.json$/u);
});

// An author fills the state folder `aidrian state` prints into the template as it stands. Unquoted, a folder with a space
// ends the marker's value at that space, so the delivery hook rejects it; each template has to survive that substitution.
test('the brief guide`s handoff templates keep a state folder holding a space whole', () => {
  const section = readFileSync(new URL('../plugins/aidrian/skills/orchestration/references/briefs.md', import.meta.url), 'utf8')
    .split('## The handoff file\n')[1].split('\n## ')[0];
  const state = '/abs/Team State';
  const inline = /(?<fence>`+) ?(?<template>Handoff file: .*?) ?\k<fence>(?!`)/u.exec(section);
  assert.ok(inline?.groups.template.includes('<state>'), 'the prose names the template with a <state> folder');
  const fencedLine = /^```\n[\s\S]*?^(?<line>Handoff file:.*)$[\s\S]*?^```$/mu.exec(section);
  assert.ok(fencedLine?.groups.line.includes('/abs/state'), 'the fenced example names the /abs/state folder');
  for (const filled of [inline.groups.template.replace('<state>', state), fencedLine.groups.line.replace('/abs/state', state)]) {
    const paths = handoffMarkers(filled);
    assert.equal(paths.length, 1, filled);
    assert.ok(paths[0].startsWith(`${state}/dispatch/`) && paths[0].endsWith('.json'), `${filled} parses as ${paths[0]}`);
    // A branch with a backtick goes unquoted, as the guide says: the whole path still parses.
    const bare = filled.replace(state, '/abs/state').replace(/`([^`]+)`/u, '$1').replace('<branch>', 'fix-a`b');
    assert.match(handoffMarkers(bare)[0] ?? '', /fix-a`b-<slice>-<agent>\.json$/u, bare);
  }
  assert.match(section, /Leave them out only when the path itself holds a backtick.*unquoted path stops only at whitespace/u);
  // The case the guide says no form can write: a path with both a space and a backtick, quoted or not.
  const both = `${state}/dispatch/fix-a\`b.json`;
  assert.ok(![`Handoff file: \`${both}\``, `Handoff file: ${both}`].some((line) => handoffMarkers(line)[0] === both));
  assert.match(section, /No marker can hold a path with both, so pick a branch name without a backtick/u);
});

// Pins the strict parser: unquoted prose after the marker gives its first word as the path, never skipped to find one.
test('a handoff marker followed by prose names the first word, not the path after it', () => {
  const paths = handoffMarkers('Handoff file: write your handoff to /x.json');
  assert.ok(!paths.includes('/x.json'));
  assert.deepEqual(paths, ['write']);
});
