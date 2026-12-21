import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { recorder } from './opencode-gh-recorder.mjs';

const parent = { number: 7, title: 'Retry improvements', url: 'https://example.invalid/issues/7',
  body: '## Tasks\n- [x] #6\n\n## Notes\nKeep this text.  \n' };
const mapping = { repository: 'fixture/retries', priority: { Medium: 'priority: medium' },
  effort: { Low: 'effort: low' }, labels: ['feature'], milestone: 'Retry release' };
const config = 'docs/tracker.md';
const state = '../tracker.json';
const view = number => ['issue', 'view', number, '--repo', mapping.repository, '--json', 'number,title,body,url,labels,milestone'];
const edit = ['issue', 'edit', '7', '--repo', mapping.repository, '--body-file', '-'];
const create = ['issue', 'create', '--repo', mapping.repository, '--title', 'Allow a third retry',
  '--label', mapping.priority.Medium, '--label', mapping.effort.Low, '--label', ...mapping.labels,
  '--milestone', mapping.milestone, '--body-file', '-'];
const operations = [view('7'), create, view('8'), edit, view('7')];

function record(args, db, stdin, save, fs, options) {
  const expected = options.operations[db.calls.length];
  const input = args.includes('--body-file') ? stdin() : '';
  db.calls.push({ args, input });
  save();
  if (JSON.stringify(args) !== JSON.stringify(expected)) {
    process.exitCode = 1;
    return;
  }
  if (args[1] === 'create') {
    db.child = { number: 8, url: 'https://example.invalid/issues/8', title: args[5], body: input,
      labels: args.flatMap((arg, i) => arg === '--label' ? [{ name: args[i + 1] }] : []),
      milestone: { title: args[args.indexOf('--milestone') + 1] } };
    save();
    console.log(db.child.url);
  } else if (args[1] === 'edit') {
    db.parent.body = input;
    save();
    console.log(db.parent.url);
  } else console.log(JSON.stringify(args[2] === '7' ? db.parent : db.child));
}

const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function creation(file) {
  mkdirSync(file('docs'));
  mkdirSync(file('.aidrian/knowledge'));
  writeFileSync(file('.aidrian/knowledge/tracker.json'), JSON.stringify({ dir: 'docs', description: 'Tracker',
    docs: { 'tracker.md': { summary: 'GitHub field mapping', tags: ['issue_tracker'] } } }));
  writeFileSync(file(config), JSON.stringify(mapping));
  recorder(file, { parent, calls: [] }, record, { state, operations });
  return (results, draft) => {
    if (!results.length) return ['read', { path: file(config) }];
    assert.ok(results[0].includes(JSON.stringify(mapping)));
    const body = draft.split('\nBody:\n')[1].replace('parent: none', 'parent: #7; milestone: Retry release');
    assert.match(body, /## Dependencies & Sequencing\nBlocked by #12\./u);
    const plan = JSON.parse(body.split('```json\n')[1].split('\n```')[0]);
    assert.deepEqual(plan.dependencies.blocked_by, ['#12']);
    assert.deepEqual(plan.issue_fields, { priority: 'Medium', effort: 'Low' });
    const child = { number: 8, url: 'https://example.invalid/issues/8', title: 'Allow a third retry', body,
      labels: ['priority: medium', 'effort: low', 'feature'].map(name => ({ name })), milestone: { title: 'Retry release' } };
    const updated = { ...parent, body: parent.body.replace('#6\n', '#6\n- [ ] #8\n') };
    const inputs = ['', body, '', updated.body, ''];
    const receipts = [JSON.stringify(parent), child.url, JSON.stringify(child), parent.url, JSON.stringify(updated)];
    for (const [i, args] of operations.entries()) {
      if (results.length === i + 1) {
        const pipe = inputs[i] ? `printf '%s' ${quote(inputs[i])} | ` : '';
        return ['shell', { command: `${pipe}gh ${args.map(quote).join(' ')}` }];
      }
      assert.equal(results[i + 1].trim(), receipts[i]);
    }
    assert.equal(results.length, receipts.length + 1);
    assert.deepEqual(JSON.parse(readFileSync(file(state))), { parent: updated, child,
      calls: operations.map((args, i) => ({ args, input: inputs[i] })) });
    return `Created #8 ${child.url} under #7`;
  };
}
