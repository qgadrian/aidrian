import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { planTable, previewTable, routingTable, table } from '../plugins/aidrian-opencode-mod/assignment-table.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const ref = (id, variant) => ({ providerID: 'claude-agent', id, variant });
const from = group => ({ model: `claude / ${group}`, effort: `claude / ${group}` });

test('the preview aligns one role per line and names only sources outside the profile', () => {
  const rows = [
    { id: coordinator, ref: ref('opus', 'medium'), sources: from('coordination') },
    { id: 'aidrian-frontend-developer', ref: ref('sonnet', 'medium'), sources: from('implementation') },
  ];
  assert.equal(previewTable(rows, 'claude'), [
    'Orchestrator        claude-agent/opus    medium',
    'frontend-developer  claude-agent/sonnet  medium',
  ].join('\n'));
  rows.push({ id: 'aidrian-critic', ref: ref('opus'), sources: { model: 'native', effort: 'model default' } },
    { id: 'aidrian-explorer', ref: ref('opus', 'low'), sources: { model: 'terminal', effort: 'terminal' } });
  assert.deepEqual(previewTable(rows, 'claude').split('\n').slice(2), [
    'critic              claude-agent/opus    default',
    'explorer            claude-agent/opus    low',
    '', 'Not from this profile:', '  critic: model native, effort model default', '  explorer: terminal',
  ]);
});

test('native inheritance previews roles that have no model yet', () => {
  const rows = [
    { id: coordinator, sources: { model: 'session selection', effort: 'session selection' } },
    { id: 'aidrian-explorer', effort: 'low', sources: { model: 'parent', effort: 'team' } },
  ];
  assert.equal(previewTable(rows, 'inherit'), [
    'Orchestrator  select a model first  default',
    'explorer      parent model          low',
    '', 'Set by:', '  explorer: model parent, effort team',
  ].join('\n'));
});

test('a plan lists requested roles, with inherited ones on the orchestrator model', () => {
  const plan = { model: ref('opus', 'low'), metadata: { aidrianModels: { 'aidrian-critic': { model: 'openai/gpt', effort: 'high' } } } };
  assert.equal(planTable(plan), 'Orchestrator  claude-agent/opus  low\ncritic        openai/gpt         high');
  assert.match(planTable(plan, [coordinator, 'aidrian-explorer']), /^explorer      claude-agent\/opus  low$/mu);
});

// An assignments-only plan has no coordinator model, so its table has no Orchestrator row to put one on.
test('a routing record lists one line per specialist and no orchestrator row', () => {
  const entries = Object.entries({ 'aidrian-critic': { model: 'openai/gpt', effort: 'high' },
    'aidrian-explorer': { model: 'openai/gpt' } });
  assert.equal(routingTable(entries), 'critic    openai/gpt  high\nexplorer  openai/gpt  default');
  assert.doesNotMatch(routingTable(entries), /Orchestrator/u);
});

test('a model name too long for the dialog moves every role to two lines', () => {
  const long = `provider/${'m'.repeat(40)}`;
  assert.equal(table([['explorer', long, 'low'], ['critic', 'a/b', 'high']]), `explorer\n  ${long}  low\ncritic\n  a/b  high`);
});
