import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { install } from './opencode-proof-install.mjs';

const checkouts = ['main', 'linked', 'unrelated'];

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
  writeFileSync(path.join(root, 'docs', doc), '# Fixture\n');
  write(`${folder}/knowledge/probe.json`, { dir: 'docs', description: 'Probe', always: [doc],
    docs: { [doc]: { summary: 'Probe guidance', tags: [] } } });
}

function prepare({ dir, file, run, env }, name) {
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [install(file('../source'), env)];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const git = (...args) => run('git', ...args);
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  const linked = file('../linked');
  const unrelated = file('../unrelated');
  git('worktree', 'add', '-q', '-b', 'probe', linked);
  git('init', '-q', '-b', 'main', unrelated);
  knowledge(dir, 'main');
  knowledge(linked, 'linked', 'tools/aidrian');
  knowledge(unrelated, 'unrelated');
  const nested = path.join(linked, 'src');
  mkdirSync(nested);
  const cwd = { main: dir, linked: nested, unrelated }[name];
  if (cwd !== dir) writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify(config));
  const requests = [];
  return {
    cwd, expectedSteps: 1,
    call(body) { requests.push(body.messages); },
    verify() { verifyFirst(name, requests); },
  };
}

if (isProofEntry(import.meta)) {
  for (const name of checkouts) {
    try {
      await runSkillProof(project => prepare(project, name), { separateCheckout: true });
      console.log(`${name}: first request received only the expected knowledge marker.`);
    } catch {
      console.error(`${name}: checkout discovery proof failed.`);
      process.exitCode = 1;
    }
  }
}
