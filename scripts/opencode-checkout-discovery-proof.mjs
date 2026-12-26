import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { install } from './opencode-proof-install.mjs';
import { completedDispatch } from './opencode-plan-review-proof.mjs';

// The three checkouts whose guidance must never reach one another.
const checkouts = ['main', 'linked', 'unrelated'];

// Where a session can start, which checkout's guidance it must receive, and which repository's
// main-checkout branch its start lines must name. A subdirectory and a linked worktree's root read the
// checkout above them; only an unrelated repository reads its own, so a location that reported the layer
// below would read `main` guidance or the `main` branch where `unrelated` is expected, and the reverse.
export const LOCATIONS = {
  main: { knowledge: 'main', branch: 'main' },
  sub: { knowledge: 'main', branch: 'main' },
  worktree: { knowledge: 'linked', branch: 'main' },
  linked: { knowledge: 'linked', branch: 'main' },
  unrelated: { knowledge: 'unrelated', branch: 'unrelated' },
};

// A distinct branch per checkout, so one cannot stand in for another. The main repository's main checkout
// and its linked worktree hold different branches: the start lines report the main checkout's, named as
// such, and a session in the worktree must never be handed the worktree's own branch in its place.
const BRANCHES = { main: 'probe/main-checkout', unrelated: 'probe/unrelated-checkout', worktree: 'probe/linked-worktree' };

// The project folder each location's ledger must be: `<basename>-<hash>` under the state root's `projects/`.
// The main repository's checkout is the proof fixture's own folder, `checkout`.
const LEDGERS = { main: 'checkout', unrelated: 'unrelated' };

const agent = 'project-reader';
const system = 'Inspect project guidance as a specialist.';
const description = 'Inspect guidance';
const prompt = 'Run the probe as the delegated reader.';

export function probe(name, doc, marker, { location = null, stateRoot = null } = {}) {
  const reads = new Map();
  let dispatch, complete, answer, waiting = 0, calls = 0;
  return {
    // The host may deliver a dispatch receipt before the child finishes.
    leafSteps: () => calls - waiting,
    expectedSteps: 5,
    reply: () => answer,
    call({ messages }, step) {
      calls++;
      answer = 'Waiting.';
      const child = messages.some(m => m.role === 'system' && m.content.includes(system));
      const role = child ? agent : 'root';
      if (child) {
        assert.ok(dispatch && messages.some(m => m.role === 'user' && m.content.endsWith(prompt)), 'unexpected child');
      }
      const read = reads.get(role);
      if (!read) {
        verifyFirst(name, [messages]);
        // Only the root session's start lines carry the branch; a subagent's do not.
        if (location && !child) verifyBranch(location, [messages]);
        reads.set(role, { id: `call_${step + 1}` });
        return ['read', { path: doc }];
      }
      const index = messages.findIndex(m => m.role === 'assistant' && m.tool_calls?.some(t => t.id === read.id));
      const tool = messages[index]?.tool_calls.find(t => t.id === read.id);
      assert.equal(tool?.function.name, 'read', `${role}: missing read`);
      assert.deepEqual(JSON.parse(tool.function.arguments), { path: doc });
      const result = messages.slice(index + 1).find(m => m.role === 'tool' && m.tool_call_id === read.id);
      assert.deepEqual(result?.content.split('\n').filter(line => /^\d+: /u.test(line)),
        [`1: ${marker}`], `${role}: missing current content`);
      read.done = true;
      if (child) {
        answer = marker;
      } else if (!dispatch) {
        dispatch = `call_${step + 1}`;
        return ['subagent', { agent, description, prompt }];
      } else if (completedDispatch(messages, dispatch, marker, description)) {
        assert.ok(reads.get(agent)?.done, 'missing child read');
        complete = true;
        answer = 'Done.';
      } else {
        assert.equal(++waiting, 1, 'repeated pending dispatch');
      }
    },
    verify() {
      assert.ok(reads.get(agent)?.done, 'missing child read');
      assert.ok(complete, 'missing child completion');
      if (stateRoot) verifyLedger(stateRoot, location);
    },
  };
}

export function verifyFirst(name, requests) {
  const messages = requests[0];
  assert.ok(messages?.some(m => m.role === 'user' && JSON.stringify(m.content).includes('Run the probe')),
    `${name}: missing first probe request`);
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  assert.ok(system.includes(`Read now: docs/${name}-only.md.`), `${name}: missing knowledge`);
  for (const other of checkouts) {
    if (other !== name) assert.ok(!JSON.stringify(messages).includes(`${other}-only.md`), `${name}: received ${other} knowledge`);
  }
}

function list(folder, options) {
  try {
    return readdirSync(folder, options);
  } catch {
    return [];
  }
}

// The branch the first request names: the main checkout's branch of this location's repository, labelled as
// the main checkout's, and no other checkout's branch anywhere in that request.
export function verifyBranch(location, requests) {
  const branch = BRANCHES[LOCATIONS[location].branch];
  const messages = requests[0] ?? [];
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  assert.ok(system.includes(`The main checkout is on ${branch},`), `${location}: missing branch ${branch}`);
  for (const other of Object.values(BRANCHES)) {
    if (other !== branch) assert.ok(!JSON.stringify(messages).includes(other), `${location}: reported ${other}`);
  }
}

// The ledger this location's session was recorded in: exactly one project folder under the state root, with
// this location's own checkout name, and every session origin pointing at that one folder alone.
export function verifyLedger(root, location) {
  const name = LEDGERS[LOCATIONS[location].branch];
  const folder = path.join(root, 'projects');
  // A state root that was never written is "found none", not a crash, and never a measured zero.
  const projects = list(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  assert.deepEqual(projects.filter(each => each.startsWith(`${name}-`)), projects,
    `${location}: expected one ${name}- project, found ${projects.join(', ') || 'none'}`);
  assert.equal(projects.length, 1, `${location}: expected one ${name}- project, found ${projects.length}`);
  const origins = path.join(root, 'session-origins');
  const records = list(origins).filter(each => each.endsWith('.json'));
  assert.ok(records.length, `${location}: no session origin recorded`);
  for (const record of records) {
    const { states } = JSON.parse(readFileSync(path.join(origins, record), 'utf8'));
    assert.deepEqual(states, [path.join(folder, projects[0])], `${location}: ${record} names one state folder`);
  }
}

function knowledge(root, name, folder = '.aidrian') {
  const write = (file, value) => writeFileSync(path.join(root, file), JSON.stringify(value));
  if (folder !== '.aidrian') write('.aidrian.json', { dir: folder });
  mkdirSync(path.join(root, folder, 'knowledge'), { recursive: true });
  // The branch guard is what puts a checkout's branch in the start lines.
  write(`${folder}/config.json`, { version: 1, git: { mainCheckout: { guard: true } } });
  const doc = `${name}-only.md`;
  mkdirSync(path.join(root, 'docs'));
  const marker = `Fixture ${name} ${randomUUID()}`;
  writeFileSync(path.join(root, 'docs', doc), `${marker}\n`);
  write(`${folder}/knowledge/probe.json`, { dir: 'docs', description: 'Probe', always: [doc],
    docs: { [doc]: { summary: 'Probe guidance', tags: [] } } });
  return { doc: path.join(root, 'docs', doc), marker };
}

function prepare({ dir, file, run, env }, location) {
  // The ledger lives outside every checkout: a state folder inside one holds no session folder, so the
  // session-folder writer refuses it and no origin is recorded (lib/session-origins.mjs held).
  env.XDG_STATE_HOME = file('../state');
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [install(file('../source'), env)];
  config.agents = { [agent]: { mode: 'subagent', description, system } };
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const git = (...args) => run('git', ...args);
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  // Each checkout holds its own branch, so one cannot pass for another.
  git('switch', '-q', '-c', BRANCHES.main);
  const linked = file('../linked');
  const unrelated = file('../unrelated');
  git('worktree', 'add', '-q', '-b', BRANCHES.worktree, linked);
  git('init', '-q', '-b', BRANCHES.unrelated, unrelated);
  const fixtures = { main: knowledge(dir, 'main'), linked: knowledge(linked, 'linked', 'tools/aidrian'),
    unrelated: knowledge(unrelated, 'unrelated') };
  const nested = path.join(linked, 'src');
  mkdirSync(nested);
  const cwd = { main: dir, sub: path.join(dir, 'sub'), worktree: linked, linked: nested, unrelated }[location];
  if (cwd === path.join(dir, 'sub')) mkdirSync(cwd);
  if (cwd !== dir) writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify(config));
  const { doc, marker } = fixtures[LOCATIONS[location].knowledge];
  return { cwd, ...probe(LOCATIONS[location].knowledge, doc, marker,
    { location, stateRoot: path.join(env.XDG_STATE_HOME, 'aidrian') }) };
}

if (isProofEntry(import.meta)) {
  for (const location of Object.keys(LOCATIONS)) {
    try {
      await runSkillProof(project => prepare(project, location), { separateCheckout: true });
      console.log(`${location}: root and project specialist read the current checkout's guidance, branch and ledger.`);
    } catch (error) {
      console.error(`${location}: checkout discovery proof failed: ${error?.message ?? error}`);
      process.exitCode = 1;
    }
  }
}
