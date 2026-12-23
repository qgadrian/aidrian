// Scripted confirm-mode transport, not evidence of human consent.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { recorder } from './opencode-gh-recorder.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { guide, outputs, personaFixture, readCall } from './opencode-persona-proof.mjs';
import { catalog, loaded } from './opencode-installed-catalog-proof.mjs';

const skill = 'persona-audit-triage';
export const tracker = `# Tracker
Use GitHub Issues for the synthetic repository fixture/guide.
Use only the inert local recorder. No external access or uploads.
`;
const issue = { number: 7, title: 'Clarify conflicting interval units in the delivery guide' };
const search = query => ['issue', 'list', '--repo', 'fixture/guide', '--state', 'open', '--search', query, '--json', 'number,title'];

export function searches(item, report, date) {
  assert.ok(item.allowed_decisions.includes('duplicate'));
  assert.equal(item.audit_key, `${report}#F1`);
  assert.equal(item.source, `Source: persona audit on ${date}, finding 1`);
  assert.equal(item.tracker_key, createHash('sha256').update(item.audit_key).digest('hex'));
  assert.equal(item.title, 'The guide gives conflicting interval units');
  return [item.title.slice('The guide gives '.length), 'delivery guide', `updated:>=${date}`, item.source, item.tracker_key];
}

export function duplicateRecord(finding, results) {
  const expected = { number: 7, title: 'Clarify conflicting interval units in the delivery guide' };
  assert.deepEqual(results, [[expected], [expected], [], [], []]);
  return `${finding.record} duplicate --issue '#${results[0][0].number}'`;
}

export function verifySearches(received, report, date) {
  const key = createHash('sha256').update(`${report}#F1`).digest('hex');
  assert.deepEqual(received, ['conflicting interval units', 'delivery guide', `updated:>=${date}`,
    `Source: persona audit on ${date}, finding 1`, key].map(query =>
    ['issue', 'list', '--repo', 'fixture/guide', '--state', 'open', '--search', query, '--json', 'number,title']));
}
const ids = ['F1', 'N1'];
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

export function checked(text, previous) {
  const [, fingerprint] = /^confirm ([a-f0-9]{64})\n?$/u.exec(text) ?? [];
  assert.ok(fingerprint);
  if (previous !== undefined) assert.equal(fingerprint, previous);
  return fingerprint;
}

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
  return groups[0]?.items[0];
}

const reason = 'The synthetic guide is being retired';

export function decisions(value, report, expected, duplicate = false, drop = false) {
  const entries = {};
  for (const id of expected) {
    const { at } = value.reports[report][id];
    assert.equal(new Date(at).toISOString(), at);
    entries[id] = { decision: 'defer', by: null, issue: null, url: null, doc: null, reason: null, at, date: at.slice(0, 10) };
    if (duplicate && id === 'F1') Object.assign(entries[id], { decision: 'duplicate', issue: '#7' });
    if (drop && id === 'F1') Object.assign(entries[id], { decision: 'drop', reason });
  }
  assert.deepEqual(value, { version: 1, reports: { [report]: entries } });
}

export function localDecision(item, decline) {
  assert.ok(item.allowed_decisions.includes('issue'));
  assert.ok(item.allowed_decisions.includes('fix-now'));
  if (decline) return null;
  assert.ok(item.allowed_decisions.includes('drop'));
  return `${item.record} drop --reason '${reason}'`;
}

function prepare(project, mode) {
  const duplicate = mode === '--duplicate';
  const decline = mode === '--decline';
  const drop = mode === '--drop';
  const recorded = decline ? [] : ids;
  const { file, run } = project;
  if (mode) recorder(file, { calls: [], issue }, function list(args, db, stdin, save) {
    db.calls.push(args);
    save();
    const query = args[args.indexOf('--search') + 1];
    console.log(JSON.stringify(db.issue.title.includes(query) ? [db.issue] : []));
  });
  const { copy, audits, date, cli, checkCheckout } = personaFixture(project, {
    settings: mode ? { audits: { triage: { issueCreation: 'confirm' } } } : {},
    docs: { 'tracker.md': { text: tracker, index: { tags: ['issue_tracker'], summary: 'Synthetic GitHub Issues for fixture/guide.' } } },
  });
  const entry = catalog(copy).find(item => item.id === skill);
  const { base, description } = entry;
  const resolver = path.join(copy, 'opencode/triage-confirm.mjs');
  const check = `node '${resolver}'`;
  let fingerprint;
  if (decline) {
    // No sidecar exists. Simulate a pause after the draft and refuse the write on mode drift.
    const config = file('.aidrian/config.json');
    const original = read(config);
    const initial = checked(run('node', resolver));
    const changed = original.replace('"confirm"', '"auto"');
    assert.notEqual(changed, original);
    writeFileSync(config, changed);
    assert.throws(() => run('node', resolver, initial), error =>
      error.status === 1 && error.stdout === '' && error.stderr.trim() === 'Stop: unchanged confirm mode could not be verified.');
    assert.equal(read(config), changed);
    assert.deepEqual(readdirSync(audits), []);
    assert.deepEqual(JSON.parse(read(file('issue.json'))), { calls: [], issue });
    writeFileSync(config, original);
    checkCheckout();
  }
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
    if (expected.length) decisions(JSON.parse(read(audit('triage.json'))), report, expected, duplicate, drop);
    if (decline || drop) assert.deepEqual(JSON.parse(read(file('issue.json'))), { calls: [], issue });
  }

  const list = 'aidrian audits list --json';
  const batch = `aidrian audits pending ${report} --json`;
  const calls = [['shell', { command: list }, result => {
    listed(result, report, 2);
    checkFiles([]);
  }], ['skill', { id: skill }, result => loaded(result, entry)],
  ['shell', { command: check }, result => { fingerprint = checked(result); }]];
  calls.push(readCall(file('personas/tracker.md'), tracker));
  for (const name of ['deciding.md', 'issues.md']) {
    const reference = path.join(base, 'references', name);
    calls.push(readCall(reference, read(reference)));
  }
  let finding;
  const matches = [];
  calls.push(['shell', { command: batch }, result => {
    finding = pending(result, report, ids);
    if (!duplicate) return;
    const queries = searches(finding, report, date);
    calls.splice(beforeRecords, 0, ...queries.map(query => ['shell',
      { command: `./bin/gh ${search(query).map(arg => `'${arg}'`).join(' ')}` },
      text => matches.push(JSON.parse(text))]));
  }]);
  calls.push(readCall(audit(report), files[report]), readCall(file('guide.md'), guide));
  const beforeRecords = calls.length;
  if (decline || drop) calls.push(['shell', { command: batch }, result => {
    assert.deepEqual(pending(result, report, ids), finding);
    checkFiles([]);
    checkCheckout();
    const command = localDecision(finding, decline);
    if (command) calls.splice(beforeRecords + 1, 0, ['shell', { command }, result => {
      assert.match(result, /^recorded .+: drop/mu);
      checkFiles(['F1']);
    }]);
  }]);
  for (const [index, id] of recorded.entries()) {
    if (drop && !index) continue;
    const match = duplicate && id === 'F1';
    const action = match ? "duplicate --issue '#7'" : 'defer';
    const command = `aidrian audits record '${report}' '${report}#${id}' ${action}`;
    calls.push(['shell', { command }, result => {
      assert.match(result, match ? /^recorded .+: duplicate/mu : /^recorded .+: defer$/mu);
      checkFiles(ids.slice(0, index + 1));
    }]);
  }
  const remaining = decline ? ids : [];
  calls.push(['shell', { command: batch }, result => pending(result, report, remaining)],
    ['shell', { command: list }, result => listed(result, report, remaining.length)]);
  let completed = 0;
  return {
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      if (!step) assert.ok(!JSON.stringify(body).includes(description));
      else calls[step - 1][2](results.at(-1).content);
      const next = calls[step]?.[1].command;
      if (/^(?:aidrian audits record |\.\/bin\/gh )/u.test(next) && !calls[step - 1][1].command?.startsWith(check)) {
        assert.ok(fingerprint);
        calls.splice(step, 0, ['shell', { command: `${check} ${fingerprint}` }, result => checked(result, fingerprint)]);
      }
      const call = calls[step]?.slice(0, 2) ?? null;
      if (call?.[1].command?.startsWith('aidrian audits record ')) {
        if (duplicate && !completed) {
          verifySearches(JSON.parse(read(file('issue.json'))).calls, report, date);
          assert.equal(call[1].command, duplicateRecord(finding, matches));
        }
        checkFiles(ids.slice(0, completed));
        completed++;
      }
      if (call === null) completed++;
      return call;
    },
    expectedSteps: recorded.length + 1,
    leafSteps: () => completed,
    verify() {
      checkFiles(recorded);
      pending(run(cli, 'audits', 'pending', report, '--json'), report, remaining);
      listed(run(cli, 'audits', 'list', '--json'), report, remaining.length);
      checkCheckout();
      if (decline) return console.log('Routing declined. Both items still pending; no tracker calls or decisions.');
      if (drop) return console.log('Finding dropped locally with reason and access gap deferred. No tracker calls.');
      if (duplicate) verifySearches(JSON.parse(read(file('issue.json'))).calls, report, date);
      console.log(duplicate ? 'Synthetic duplicate recorded and access gap deferred. No pending items.'
        : 'Synthetic finding and access gap deferred separately. No pending items.');
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const mode = process.argv[2];
  assert.ok([undefined, '--duplicate', '--decline', '--drop'].includes(mode));
  await runSkillProof(project => prepare(project, mode), { separateCheckout: true });
}
