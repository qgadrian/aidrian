import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { install } from './opencode-proof-install.mjs';
import { completedDispatch } from './opencode-plan-review-proof.mjs';

const checkouts = ['main', 'linked', 'unrelated'];
const agent = 'project-reader';
const system = 'Inspect project guidance as a specialist.';
const description = 'Inspect guidance';
const prompt = 'Run the probe as the delegated reader.';

export function probe(name, doc, marker) {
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

function knowledge(root, name, folder = '.aidrian') {
  const write = (file, value) => writeFileSync(path.join(root, file), JSON.stringify(value));
  if (folder !== '.aidrian') write('.aidrian.json', { dir: folder });
  mkdirSync(path.join(root, folder, 'knowledge'), { recursive: true });
  write(`${folder}/config.json`, { version: 1 });
  const doc = `${name}-only.md`;
  mkdirSync(path.join(root, 'docs'));
  const marker = `Fixture ${name} ${randomUUID()}`;
  writeFileSync(path.join(root, 'docs', doc), `${marker}\n`);
  write(`${folder}/knowledge/probe.json`, { dir: 'docs', description: 'Probe', always: [doc],
    docs: { [doc]: { summary: 'Probe guidance', tags: [] } } });
  return probe(name, path.join(root, 'docs', doc), marker);
}

function prepare({ dir, file, run, env }, name) {
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [install(file('../source'), env)];
  config.agents = { [agent]: { mode: 'subagent', description, system } };
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const git = (...args) => run('git', ...args);
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  const linked = file('../linked');
  const unrelated = file('../unrelated');
  git('worktree', 'add', '-q', '-b', 'probe', linked);
  git('init', '-q', '-b', 'main', unrelated);
  const probes = { main: knowledge(dir, 'main'), linked: knowledge(linked, 'linked', 'tools/aidrian'),
    unrelated: knowledge(unrelated, 'unrelated') };
  const nested = path.join(linked, 'src');
  mkdirSync(nested);
  const cwd = { main: dir, linked: nested, unrelated }[name];
  if (cwd !== dir) writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify(config));
  return { cwd, ...probes[name] };
}

if (isProofEntry(import.meta)) {
  for (const name of checkouts) {
    try {
      await runSkillProof(project => prepare(project, name), { separateCheckout: true });
      console.log(`${name}: root and project specialist received the reminder and read the current file.`);
    } catch {
      console.error(`${name}: checkout discovery proof failed.`);
      process.exitCode = 1;
    }
  }
}
