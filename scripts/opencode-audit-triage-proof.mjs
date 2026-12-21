// Scripted confirm-mode transport, not evidence of human consent.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runSkillProof } from './opencode-health-proof.mjs';
import { guide, outputs, personaFixture, readCall } from './opencode-persona-proof.mjs';

const skill = 'persona-audit-triage';
const tracker = '# Tracker\nSynthetic local backlog. No tracker access or uploads for this exercise.\n';
const ids = ['F1', 'N1'];
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

function listed(text, report, left) {
  const rows = JSON.parse(text);
  assert.equal(rows.length, 1);
  const [{ report: name, status, items, untriaged }] = rows;
  assert.deepEqual([name, status, items, untriaged], [report, 'ok', 2, left]);
}

export function pending(text, report, expected) {
  const { issue_creation: mode, groups } = JSON.parse(text);
  assert.equal(mode, 'confirm');
  assert.deepEqual(groups.map(group => group.items.map(item => item.audit_key)), expected.map(id => [`${report}#${id}`]));
  for (const { items: [item] } of groups) assert.ok(item.allowed_decisions.includes('defer'));
}

export function decisions(value, report, expected) {
  const entries = {};
  for (const id of expected) {
    const { at } = value.reports[report][id];
    assert.equal(new Date(at).toISOString(), at);
    entries[id] = { decision: 'defer', by: null, issue: null, url: null, doc: null, reason: null, at, date: at.slice(0, 10) };
  }
  assert.deepEqual(value, { version: 1, reports: { [report]: entries } });
}

function prepare(project) {
  const { file, run } = project;
  const { copy, audits, date, cli, checkCheckout } = personaFixture(project, {
    settings: { audits: { triage: { issueCreation: 'confirm' } } },
    docs: { 'tracker.md': { text: tracker, index: { tags: ['issue_tracker'], summary: 'Synthetic local backlog.' } } },
  });
  const install = path.join(copy, 'opencode/install.mjs');
  const anchor = 'const skills = {';
  const source = read(install);
  assert.ok(source.includes(anchor) && !source.includes(skill));
  writeFileSync(install, source.replace(anchor, `${anchor}\n  '${skill}': new URL('../skills/${skill}/SKILL.md', import.meta.url),`));
  const base = path.join(copy, 'skills', skill);
  const [, description, content] = read(path.join(base, 'SKILL.md')).match(/description: (.+)\n---\n\n([\s\S]+)/u);
  const files = outputs(date);
  const [report] = Object.keys(files);
  const audit = name => path.join(audits, name);
  for (const [name, text] of Object.entries(files)) writeFileSync(audit(name), text);
  function checkFiles(expected) {
    const extra = expected.length ? ['triage.json'] : [];
    // Each CLI write leaves its lock generation and release marker beside triage.json.
    const names = readdirSync(audits).filter(name => !expected.length || !/^triage\.json\.lock\.\d+(?:\.released)?$/u.test(name));
    assert.deepEqual(names.sort(), [...Object.keys(files), ...extra].sort());
    for (const [name, text] of Object.entries(files)) assert.equal(read(audit(name)), text);
    if (expected.length) decisions(JSON.parse(read(audit('triage.json'))), report, expected);
  }

  const list = 'aidrian audits list --json';
  const batch = `aidrian audits pending ${report} --json`;
  const calls = [['shell', { command: list }, result => {
    listed(result, report, 2);
    checkFiles([]);
  }], ['skill', { id: skill }, result => {
    assert.ok(result.includes(content.trimEnd()) && result.includes(`Base directory for this skill: ${base}`));
  }]];
  calls.push(readCall(file('personas/tracker.md'), tracker));
  const reference = path.join(base, 'references/deciding.md');
  calls.push(readCall(reference, read(reference)));
  calls.push(['shell', { command: batch }, result => pending(result, report, ids)]);
  calls.push(readCall(audit(report), files[report]), readCall(file('guide.md'), guide));
  for (const [index, id] of ids.entries()) {
    const command = `aidrian audits record '${report}' '${report}#${id}' defer`;
    calls.push(['shell', { command }, result => {
      assert.match(result, /^recorded .+: defer$/mu);
      checkFiles(ids.slice(0, index + 1));
    }]);
  }
  calls.push(['shell', { command: batch }, result => pending(result, report, [])],
    ['shell', { command: list }, result => listed(result, report, 0)]);
  let completed = 0;
  return {
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      if (!step) assert.ok(JSON.stringify(body).includes(description));
      else calls[step - 1][2](results.at(-1).content);
      const call = calls[step]?.slice(0, 2) ?? null;
      if (call?.[1].command?.endsWith(' defer')) {
        checkFiles(ids.slice(0, completed));
        completed++;
      }
      if (call === null) completed++;
      return call;
    },
    leafSteps: () => completed,
    verify() {
      checkFiles(ids);
      pending(run(cli, 'audits', 'pending', report, '--json'), report, []);
      listed(run(cli, 'audits', 'list', '--json'), report, 0);
      checkCheckout();
      console.log('Synthetic finding and access gap deferred separately. No pending items.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
