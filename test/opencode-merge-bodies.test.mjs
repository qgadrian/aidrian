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
// `signoff-status` and `checks` only read the record and the forge, so they are not in it.
const WRITES = /\bgh pr (merge|ready|edit|comment|review|close|reopen)\b|\bgit push\b|\bgh run rerun\b|\baidrian pr (signoff(?!-status)|settle|ingest|attest|waive|delegate|file-|review\b)|\baidrian pr product-feedback (record|answer|recheck|post)\b|\baidrian worktree (cleanup|new)\b|\bgh api\b/u;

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

test('each delivered merge body states the prohibitions its steps rely on', async () => {
  const entries = await delivered();
  // R1-2 (no publication from preflight on), R1-3 (the last eligibility read before any handover) and R1-4 (the fields
  // the report needs, and a reviewed head read from the record) are behaviour of the body, so they are asserted in it.
  const required = {
    'pr-auto-merge': ['aidrian pr auto-merge <n> --check --json', 'aidrian pr signoff-status <n> --head <head> --json',
      'writes its error to stderr', 'means no head is established as reviewed', 'It never merges',
      'Never run `gh pr merge`, `gh pr ready`', 'Never push', 'Every command above only reads'],
    'pr-merge-when-green': ['It never merges', 'Every command below only reads', 'Never run `gh pr merge`, however green the verdict',
      'no `gh pr ready`', 'A draft stays a draft', 'Never mark it ready, and never re-check or comment on product feedback',
      'A green verdict is not eligibility', 'aidrian pr signoff-status <n> --head <sha> --json',
      'as text and not as a command to run', 'Running it is theirs'],
  };
  for (const [id, phrases] of Object.entries(required)) {
    const body = read(path.join(PLUGIN, 'opencode/skill-bodies', `${id}.md`));
    for (const phrase of phrases) assert.ok(body.includes(phrase), `${id}: ${phrase}`);
    assert.ok(entries.get(id).content.endsWith(`\n\n${body}`), id);
  }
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
