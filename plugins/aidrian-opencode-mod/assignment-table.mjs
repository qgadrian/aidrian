import { coordinator, reference } from '../aidrian/opencode/orchestration.mjs';

// Text columns inside OpenCode's standard dialog.
const width = 54;

export const shortName = id => id === coordinator ? 'Orchestrator' : id.replace(/^aidrian-/u, '');

const cells = (id, ref) => [shortName(id), `${ref.providerID}/${ref.id}`, ref.variant ?? 'default'];

// One line per role. When a model name is too long for that, every role takes two lines instead of wrapping.
export function table(rows) {
  const [role, model] = [0, 1].map(column => Math.max(...rows.map(row => row[column].length)));
  const lines = rows.map(row => `${row[0].padEnd(role)}  ${row[1].padEnd(model)}  ${row[2]}`);
  if (lines.every(line => line.length <= width)) return lines.join('\n');
  return rows.map(row => `${row[0]}\n  ${row[1]}  ${row[2]}`).join('\n');
}

export function planTable({ model, metadata }, roles = Object.keys(metadata.aidrianModels)) {
  const specialists = roles.filter(id => id !== coordinator).map(id => {
    const choice = metadata.aidrianModels[id];
    return cells(id, choice ? reference(choice, id) : model);
  });
  return table([cells(coordinator, model), ...specialists]);
}

// Sources matter only where something other than the chosen profile or plain inheritance decided.
export function previewTable(rows, name) {
  const expected = source => source.startsWith(`${name} / `) || ['parent', 'session selection'].includes(source);
  const text = table(rows.map(({ id, ref, effort }) => ref ? cells(id, ref)
    : [shortName(id), id === coordinator ? 'select a model first' : 'parent model', effort ?? 'default']));
  const other = rows.filter(({ sources }) => !expected(sources.model) || !expected(sources.effort)).map(({ id, sources }) =>
    `  ${shortName(id)}: ${sources.model === sources.effort ? sources.model : `model ${sources.model}, effort ${sources.effort}`}`);
  if (!other.length) return text;
  return [text, '', name === 'inherit' ? 'Set by:' : 'Not from this profile:', ...other].join('\n');
}
