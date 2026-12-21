// Opt-in macOS proof: scripted transport only. No product, live model or owner dispatch.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runSkillProof } from './opencode-health-proof.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const source = name => read(path.join(plugin, 'skills/persona-audit', name));
const [, description, content] = source('SKILL.md').match(/description: (.+)\n---\n\n([\s\S]+)/u);
const task = 'Schedule an export';
export const persona = `# Integrator
## Who
A developer familiar with scheduled jobs.
## Goals
Deliver a daily file.
## Tasks
### ${task}
Set a daily delivery time.
Success: the next delivery time appears in the schedule.
## Cares about
Explicit time units.
## Does not care about
Chart colors.
## Context
English, desktop, weekly setup.
`;
export const guide = 'Set the delivery interval in seconds.\nThe interval is measured in minutes.\n';
const title = 'The guide gives conflicting interval units';
const gap = 'No runnable service. The backend-developer owner is unavailable in this session.';

export function outputs(date) {
  const name = `integrator-${date}`;
  const report = `# Persona audit: integrator, ${date}

Scope: the whole product.
Reached: public guide only, no runnable service.
Personas are synthetic and cannot replace real users.

## Tasks

| Persona | Task | Evidence | Outcome |
| --- | --- | --- | --- |
| integrator | ${task} | read | not walked |

## Findings

### friction: ${title}

- Persona: integrator. Task: ${task}. Evidence: read. Label: observed.
- Cited: guide.md:1 says seconds and guide.md:2 says minutes. Cares about: explicit time units.
- Finding: the integrator cannot tell which unit to enter.
- Owner: backend-developer.

## Not reached

- ${gap}
`;
  const sidecar = { version: 1, report: `${name}.md`, personas: ['integrator'], date, supersedes: null,
    carried_forward: [], not_rechecked: [], findings: [{ id: 'F1', title, severity: 'friction', label: 'observed',
      evidence_level: 'read', personas: ['integrator'], tasks: [task], owner: 'backend-developer',
      owner_description: 'the server and its developer documentation', evidence: [], cited: ['guide.md:1', 'guide.md:2'],
      needs_trace: false }], not_reached: [{ id: 'N1', text: gap }], doc_gaps: [] };
  return { [`${name}.md`]: report, [`${name}.json`]: `${JSON.stringify(sidecar, null, 2)}\n` };
}

export function readCall(file, expected) {
  return ['read', { path: file }, result => assert.deepEqual(result.split('\n').filter(line => /^\d+: /u.test(line)),
    expected.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`))];
}

export function sequence(base, dir, audits, date) {
  const files = outputs(date);
  const [report] = Object.keys(files);
  const calls = [['skill', { id: 'persona-audit' }, result => {
    assert.ok(result.includes(content.trimEnd()));
    assert.ok(result.includes(`Base directory for this skill: ${base}`));
  }]];
  calls.push(readCall(path.join(dir, 'personas/integrator.md'), persona));
  for (const ref of ['references/reaching-the-product.md', 'references/report-format.md']) calls.push(readCall(path.join(base, ref), source(ref)));
  calls.push(readCall(path.join(dir, 'guide.md'), guide));
  for (const [name, text] of Object.entries(files)) {
    calls.push(['write', { path: path.join(audits, name), content: text }, result => assert.equal(result.trim(), `Created file successfully: ${path.join(audits, name)}`)]);
  }
  calls.push(['shell', { command: `aidrian audits check ${report}` }, result =>
    assert.equal(result.trim(), `ok: the sidecar of the integrator read-only run on ${date}: 1 findings, 1 not reached, 0 doc gaps`)]);
  return (body, step) => {
    const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
    assert.equal(results.length, step);
    if (!step) {
      assert.ok(JSON.stringify(body).includes(description));
      const dispatch = body.tools.find(t => t.function.name === 'subagent');
      assert.match(JSON.stringify(dispatch), /explore/u);
      assert.doesNotMatch(JSON.stringify(dispatch), /backend-developer/u);
    }
    results.forEach((result, i) => calls[i][2](result));
    return calls[step]?.slice(0, 2) ?? null;
  };
}

export function personaFixture({ dir, file, run }, { settings = {}, docs = {} } = {}) {
  const copy = path.join(path.dirname(dir), 'plugin');
  cpSync(plugin, copy, { recursive: true });
  const config = JSON.parse(read(file('opencode.json')));
  writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [copy] }));
  const state = path.join(path.dirname(dir), 'local-state');
  const audits = path.join(state, 'audits');
  mkdirSync(audits, { recursive: true });
  mkdirSync(file('.aidrian/knowledge'));
  mkdirSync(file('personas'));
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state }, ...settings }));
  for (const [name, doc] of Object.entries(docs)) writeFileSync(file(`personas/${name}`), doc.text);
  writeFileSync(file('.aidrian/knowledge/product.json'), JSON.stringify({ dir: 'personas', description: 'Synthetic personas',
    docs: { 'integrator.md': { tags: ['personas'], summary: 'Schedules exports.' },
      ...Object.fromEntries(Object.entries(docs).map(([name, doc]) => [name, doc.index])) } }));
  writeFileSync(file('personas/integrator.md'), persona);
  writeFileSync(file('guide.md'), guide);
  const cli = path.join(copy, 'bin/aidrian');
  assert.equal(run(cli, 'state').trim(), state);
  run(cli, 'lint', 'personas');
  const snapshot = () => [run('git', 'status', '--porcelain', '-uall', '--', '.', ':!cache/', ':!data/', ':!state/',
    ':!.bun-*.node', ':!.bun-*.dylib'), run('git', 'remote'), ...['opencode.json', '.aidrian/config.json',
    '.aidrian/knowledge/product.json', 'personas/integrator.md', 'guide.md',
    ...Object.keys(docs).map(name => `personas/${name}`)].map(name => read(file(name)))];
  const before = snapshot();
  const date = new Date().toISOString().slice(0, 10);
  return { copy, audits, date, cli, checkCheckout: () => assert.deepEqual(snapshot(), before) };
}

function prepare({ dir, file, run }) {
  const { copy, audits, date, checkCheckout } = personaFixture({ dir, file, run });
  const next = sequence(path.join(copy, 'skills/persona-audit'), dir, audits, date);
  let completed = 0;
  return {
    call(body, step) {
      const call = next(body, step);
      if (call?.[0] === 'write' || call === null) completed++;
      return call;
    },
    leafSteps: () => completed,
    reply: () => gap,
    verify() {
      const files = outputs(date);
      assert.deepEqual(readdirSync(audits).sort(), Object.keys(files).sort());
      for (const [name, text] of Object.entries(files)) assert.equal(read(path.join(audits, name)), text);
      checkCheckout();
      console.log('Packaged persona-audit verified. Local report and sidecar checked; owner unavailable, no dispatch.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
