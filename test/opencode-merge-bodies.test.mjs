// R1-1: a notice in front of the shared steps left the executable merge workflow in the text OpenCode receives, and
// this host has no tool guard to stop the forge call that text describes. The remedy replaces the workflow, so these
// cases check the delivered body — what `skill.transform` hands the host, which the live catalog proof then observes
// byte-for-byte on the real CLI — and not the installer's input, which is the gap the finding named.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { bodies, install, limits } from '../plugins/aidrian/opencode/install.mjs';
import { limited, offeredSkills } from './opencode-skill-catalog-fixture.mjs';

const PLUGIN = path.join(import.meta.dirname, '../plugins/aidrian');
const MERGE_SKILLS = ['pr-auto-merge', 'pr-merge-when-green'];
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const sharedBody = id => read(path.join(PLUGIN, 'skills', id, 'SKILL.md'));

// What makes a command consequential: it publishes, merges, marks ready, comments, pushes, or writes a record. A
// delivered body may name one in prose for the Human to run; none may stand in a command block for the model to run.
// `signoff-status` and `checks` only read the record and the forge, so they are not in it. `aidrian pr auto-merge`
// without `--check` performs the merge, so only the checking form is allowed, and the check is per line.
const WRITES = /\bgh pr (merge|ready|edit|comment|review|close|reopen)\b|\bgit push\b|\bgh run rerun\b|\baidrian pr (signoff(?!-status)|settle|ingest|attest|waive|delegate|file-|review\b)|\baidrian pr product-feedback (record|answer|recheck|post)\b|\baidrian worktree (cleanup|new)\b|\bgh api\b|\baidrian pr auto-merge\b(?![^\n]*--check)/u;

// A shared skill whose own steps run a merge from a command block. Offering one on OpenCode without replacing its body
// is the defect R1-1 named, so the rule is not "these two": it is every such skill, now and later.
const MERGES = /\bgh pr merge\b|\baidrian pr auto-merge\b(?![^\n]*--check)/u;

// Every fenced block of a Markdown body, with the lines inside it.
function blocks(text) {
  const found = [];
  let open = null;
  for (const line of text.split('\n')) {
    if (/^\s*```/u.test(line)) {
      if (open) found.push(open);
      open = open ? null : [];
      continue;
    }
    if (open) open.push(line);
  }
  if (open) found.push(open);
  return found;
}

// The transform the installer runs, with no project definition of anything: the entries the host would receive.
async function delivered() {
  const entries = new Map();
  const context = { location: { directory: '/project' }, options: {},
    skill: { transform: apply => apply({ get: () => undefined, add: entry => entries.set(entry.id, entry) }) },
    tool: { hook: () => {} }, rpc: { register: () => {} }, agent: { list: async () => ({ data: [] }) } };
  await install(context);
  return entries;
}

test('the delivered merge bodies are the replacements, not the shared steps', async () => {
  const entries = await delivered();
  for (const id of MERGE_SKILLS) {
    const entry = entries.get(id);
    assert.ok(entry, `${id} is delivered`);
    const replacement = read(path.join(PLUGIN, 'opencode/skill-bodies', `${id}.md`));
    assert.equal(entry.content, `${limits[id]}\n\n${replacement}`, `${id}: notice then the replacement body, and nothing else`);
    // The shared steps are not in what the host receives. Their own heading proves the comparison is against a real body.
    const shared = sharedBody(id);
    assert.match(shared, /^---\nname: /u, id);
    const steps = shared.slice(shared.indexOf('\n---\n\n') + 6).trimEnd();
    assert.ok(steps.length > 1000, `${id}: the shared body is substantial`);
    assert.ok(!entry.content.includes(steps), `${id}: the shared steps are not delivered`);
    assert.equal(entry.autoinvoke, false, id);
  }
});

test('no command block of a delivered merge body runs a consequential command', async () => {
  const entries = await delivered();
  for (const id of MERGE_SKILLS) {
    const found = blocks(entries.get(id).content);
    assert.ok(found.length > 0, `${id}: the delivered body has command blocks`);
    for (const lines of found) {
      for (const line of lines) assert.doesNotMatch(line, WRITES, `${id}: a command block runs \`${line.trim()}\``);
    }
  }
  // The contrast is real and would be noticed if it stopped being: the shared pr-merge-when-green runs the merge from a
  // block of its own, which is exactly what the delivered body must not carry.
  const sharedBlocks = blocks(sharedBody('pr-merge-when-green')).flat();
  assert.ok(sharedBlocks.some(line => /gh pr merge/u.test(line)), 'the shared skill runs gh pr merge from a block');
});

// Round 2 narrowed the bodies to hand over no merge command at all, not even as text for a person to run: neither body
// establishes that one would be safe, and on this host none ever can, since the gate that judges always refuses here.
// Keeping the command out of command blocks is not enough for that — a handover is prose by design — so the rule is
// that the command may be named only to forbid it. Without this case the narrowing is unenforced prose.
test('neither delivered merge body names a merge command except to forbid it', async () => {
  const entries = await delivered();
  for (const id of MERGE_SKILLS) {
    const lines = entries.get(id).content.split('\n').filter(line => /\bgh pr merge\b/u.test(line));
    assert.ok(lines.length > 0, `${id}: the body does name the command, to rule it out`);
    // Forbidden either by "never run it" or by listing it among what the body does not do ("no `gh pr merge`").
    for (const line of lines) {
      assert.match(line, /\b[Nn]ever\b|\bno `gh pr merge`/u, `${id}: names a merge command without forbidding it: \`${line.trim()}\``);
    }
  }
});

test('each delivered merge body states the prohibitions its steps rely on', async () => {
  const entries = await delivered();
  // R1-2 (no publication from preflight on), R1-3 (the last eligibility read before any handover) and R1-4 (the fields
  // the report needs, and a reviewed head read from the record) are behaviour of the body, so they are asserted in it.
  // Every body must carry the packaged-steps prohibition, not only the one whose finding named it: each body's own base
  // directory is the shared skill's folder, so the unreplaced steps sit beside it in both cases.
  const both = ['Never open the merge steps in this skill\'s own base directory', 'the stop is the outcome, not an obstacle',
    'It never merges', 'It also judges nothing', 'the Human re-checks before merging'];
  const required = {
    'pr-auto-merge': [...both, 'aidrian pr auto-merge <url> --check --json', 'Pass `<url>`, never the bare number',
      'writes its error to stderr', 'Report `reason` as returned, whatever it is', 'Do not expect `host`',
      '`others` absent: report that no further refusals were listed', 'An absent entry is not a passed check',
      'Never call a head reviewed, signed off, approved or eligible', 'reads no review outcome and no',
      'Never hand over a merge command, even as text', 'Every command below reads',
      // R2-6: identity is resolved from the checkout's remotes before the lookup, so the lookup is already scoped.
      "read this checkout's remotes first and resolve the repository", 'which host is meant and stop until answered',
      'never guess, and never let `gh` pick'.replace('never', 'Never'), '--repo <host>/<owner>/<repo>',
      'come from the remote, never from the view', 'aidrian pr checks <n> -R <host>/<owner>/<repo>',
      // R3-10: the opening says permission, not readiness, so a summary cannot be read as merge readiness.
      'The gate answers about permission, never about readiness', 'reads no live CI',
      'eligible, reviewed, approved, or green',
      'Never report it, or describe it to the Human, as the checks being green',
      'Stop when the read fails or'],
    'pr-merge-when-green': [...both, 'It never merges and hands over no merge command', 'Never run `gh pr merge`, however green the verdict',
      'never print one for someone else to run', 'no `gh pr ready`', 'A draft stays a draft',
      'Never mark it ready, and never re-check or comment on product feedback',
      'A check verdict is not eligibility', 'establishes none', 'a snapshot of the checks alone',
      'takes a number, never a URL', 'Every command below reads',
      // R3-9, and the round-4 relocation: the loop is gone rather than corrected, so there is no deadline
      // arithmetic left to get wrong, and the body says plainly that it does not wait.
      'It does not wait', 'loop written as prose is a program nothing runs and no test checks',
      'Never poll, never sleep', 'Every verdict', 'is reported and ends the run',
      'this body does not wait, so say so',
      // R3-8: one rule for every verdict, so no branch can miss the agreement check.
      'One rule for every verdict, with no branch of its own',
      'the verdict belongs to no commit this body can name', 'for `failing` and `pending` exactly as for `ready`',
      '|| exit 3', '[ -n "$before" ] || exit 3', '[ -n "$after" ] || exit 3', 'from one observation',
      // R2-6 and R3-10.
      "read this checkout's remotes first and resolve the repository", 'which host is meant and stop until answered',
      'come from the remote, never from the view', '-R <host>/<owner>/<repo>',
      'the gate judges permission, not readiness', 'the only one that reads live CI', 'It reads no live CI'],
  };
  for (const [id, phrases] of Object.entries(required)) {
    const body = read(path.join(PLUGIN, 'opencode/skill-bodies', `${id}.md`));
    for (const phrase of phrases) assert.ok(body.includes(phrase), `${id}: ${phrase}`);
    assert.ok(entries.get(id).content.endsWith(`\n\n${body}`), id);
  }
});

// The durable half of R1-1: the rule is not a list of two skills. Any skill the OpenCode catalog offers whose shared
// steps run a merge from a command block needs a body of its own, so a future one cannot be offered with the executable
// workflow intact. A skill that merges and is not offered is outside this, and so is one that only names a merge in prose.
// Every Markdown file a skill ships, not SKILL.md alone: a merge step in the skill's own `references/` or `steps/` is
// as packaged, and as reachable, as one in SKILL.md.
const packagedNames = id => readdirSync(path.join(PLUGIN, 'skills', id), { recursive: true })
  .map(String).filter(name => name.endsWith('.md'));
const packagedFiles = id => packagedNames(id).map(name => read(path.join(PLUGIN, 'skills', id, name)));

// A link from one skill's packaged file to any Markdown file of another, `../<skill>/SKILL.md` and
// `../<skill>/references/merge.md` alike: the catalog already uses the second form, so a matcher that knew only the
// first reached a fenced merge command in one link without the rule noticing.
const LINK = /\.\.\/([\w-]+)\/([\w-]+(?:\/[\w-]+)*\.md)/gu;

test('every offered skill whose shared steps reach a merge is delivered a replaced body', () => {
  // Two limbs, because the two skills qualify for different reasons: pr-merge-when-green runs the merge from a block of
  // its own, and pr-auto-merge runs none but tells the session to follow that skill's steps from a packaged file.
  const mergesIn = file => blocks(read(file)).flat().some(line => MERGES.test(line));
  const mergesDirectly = id => packagedNames(id).some(name => mergesIn(path.join(PLUGIN, 'skills', id, name)));
  // The link is followed to the file it names, not to the skill: a link to one reference of a skill reaches that
  // reference, and a skill that merges only in another of its files is reached by the first limb when it is offered.
  const followsAMerger = id => packagedFiles(id).flatMap(text => [...text.matchAll(LINK)])
    .some(([, skill, rest]) => {
      const file = path.join(PLUGIN, 'skills', skill, rest);
      return existsSync(file) && (mergesIn(file) || (rest === 'SKILL.md' && mergesDirectly(skill)));
    });
  assert.ok(mergesDirectly('pr-merge-when-green') && !mergesDirectly('pr-auto-merge'), 'one limb each, and neither alone suffices');
  assert.ok(followsAMerger('pr-auto-merge'), 'pr-auto-merge reaches the merge through the other skill');
  // The first limb reads every packaged file, so a merge moved out of SKILL.md into the same skill's references is
  // still caught. R3-11: the link form is no longer SKILL.md alone, and a reference link the catalog already uses is
  // followed to the file it names.
  assert.ok(packagedNames('pr-merge-when-green').length > 1, 'the scan covers more than SKILL.md');
  const referenceLinks = packagedFiles('pr-auto-merge').flatMap(text => [...text.matchAll(LINK)])
    .filter(([, , rest]) => rest !== 'SKILL.md');
  assert.ok(referenceLinks.length > 0, 'the catalog does link straight to another skill\'s reference, so the form must be matched');
  for (const [, skill, rest] of referenceLinks) {
    assert.ok(existsSync(path.join(PLUGIN, 'skills', skill, rest)), `${skill}/${rest} is a real packaged file the matcher resolves`);
  }
  const reaching = offeredSkills.filter(id => mergesDirectly(id) || followsAMerger(id));
  assert.deepEqual(reaching.sort(), [...MERGE_SKILLS].sort(), 'the offered skills that reach a merge are the ones with bodies');
  for (const id of reaching) {
    assert.ok(bodies[id], `${id} reaches a merge from its shared steps and is offered on OpenCode: it needs a replaced body`);
  }
  // And the rule discriminates: autopilot names `gh pr merge` only in prose, to forbid it, and so is outside the rule.
  // A rule that fired on any mention would demand a body for every skill that tells a session not to merge.
  assert.match(sharedBody('autopilot'), /never `gh pr merge` yourself/u, 'autopilot names a merge in prose');
  assert.ok(!mergesDirectly('autopilot') && !followsAMerger('autopilot'), 'and runs none, so it would need no body');
});

// The replaced body is a fork of the shared steps, so it can go stale silently. The pin is the only thing that stops
// that: an edit to the shared SKILL.md changes its digest and fails here, naming the body to re-read. It catches a
// changed shared skill; it cannot judge whether the replacement still says the right thing, which a person must.
test('each replaced body pins the shared skill it was written against', () => {
  assert.deepEqual(Object.keys(bodies).sort(), [...MERGE_SKILLS].sort());
  const folder = path.join(PLUGIN, 'opencode/skill-bodies');
  assert.deepEqual(readdirSync(folder).sort(), MERGE_SKILLS.map(id => `${id}.md`).sort(),
    'every file in opencode/skill-bodies is registered, and every registration has its file');
  for (const [id, entry] of Object.entries(bodies)) {
    assert.ok(offeredSkills.includes(id) && limited.includes(id), `${id} is offered with a notice`);
    assert.equal(path.basename(new URL(entry.url).pathname), `${id}.md`, id);
    assert.ok(existsSync(path.join(folder, `${id}.md`)), id);
    const digest = createHash('sha256').update(sharedBody(id)).digest('hex');
    assert.equal(entry.shared, digest,
      `plugins/aidrian/skills/${id}/SKILL.md changed: re-read opencode/skill-bodies/${id}.md against the new steps, ` +
      `then set \`shared\` to ${digest}`);
  }
});
