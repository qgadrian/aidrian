// What GitHub Actions workflow files ask of a runner, for a project run's runner check (lib/project-runners.mjs): each
// job's id, its name, and the labels of its `runs-on`, read from the YAML text with no parser, since lib/ has no
// dependencies. It reads the shapes GitHub documents for `runs-on`: a label, a list of labels, in flow or block style,
// and a mapping with `labels` (and a `group`, which it does not check). A `runs-on` that holds an expression, as
// `${{ matrix.os }}`, names no labels it can know, and nor does a job that calls a reusable workflow.

// The folder of a repository whose workflow files the forge runs on a push or a pull request.
export const CI_FOLDER = '.github/workflows';

// The label every self-hosted runner carries, which GitHub's hosted runners never do. GitHub compares labels in any case.
const SELF_HOSTED = 'self-hosted';

const EXPRESSION = /\$\{\{/u;
const JOB_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:$/u;

// `text` without a trailing comment: a `#` after whitespace, outside quotes.
function uncommented(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === '\'') quote = c;
    else if (c === '#' && (i === 0 || /\s/u.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

// A YAML scalar's text, its quotes taken off.
function scalar(text) {
  const value = text.trim();
  if (value.length > 1 && value.startsWith('\'') && value.endsWith('\'')) return value.slice(1, -1).replaceAll('\'\'', '\'');
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(.)/gu, '$1');
  return value;
}

// The items of a flow collection's inside, split at the commas outside quotes, brackets, and braces.
function flowItems(inside) {
  const items = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < inside.length; i += 1) {
    const c = inside[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === '\'') quote = c;
    else if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') depth -= 1;
    else if (c === ',' && depth === 0) {
      items.push(inside.slice(start, i));
      start = i + 1;
    }
  }
  items.push(inside.slice(start));
  return items.map((item) => item.trim()).filter(Boolean);
}

// The labels an inline `runs-on` value, or the value of its `labels` key, names: a label, or a flow list of them; a
// flow mapping reads its `labels`. Null for an expression, an empty value, or a mapping with no labels.
function inlineLabels(value) {
  if (!value || EXPRESSION.test(value)) return null;
  if (value.startsWith('[') && value.endsWith(']')) {
    const labels = flowItems(value.slice(1, -1)).map(scalar).filter(Boolean);
    return labels.length ? labels : null;
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const entry = flowItems(value.slice(1, -1)).map((item) => /^labels\s*:\s*(.*)$/su.exec(item)).find(Boolean);
    return entry ? inlineLabels(entry[1].trim()) : null;
  }
  const label = scalar(value);
  return label ? [label] : null;
}

// The labels a block `runs-on` value names, from its lines `rows` ({ indent, body }): a block list, or a block mapping
// whose `labels` key holds a label or a list, inline or as a block list below it.
function blockLabels(rows) {
  if (!rows.length || rows.some((row) => EXPRESSION.test(row.body))) return null;
  const items = (list) => {
    const labels = list.filter((row) => row.indent === list[0].indent && row.body.startsWith('-')).map((row) => scalar(row.body.slice(1)));
    return labels.length && labels.every(Boolean) ? labels : null;
  };
  if (rows[0].body.startsWith('-')) return items(rows);
  const at = rows.findIndex((row) => row.indent === rows[0].indent && /^labels\s*:/u.test(row.body));
  if (at === -1) return null;
  const inline = rows[at].body.replace(/^labels\s*:\s*/u, '');
  if (inline) return inlineLabels(inline);
  const below = [];
  for (const row of rows.slice(at + 1)) {
    if (row.indent <= rows[at].indent && !(row.indent === rows[at].indent && row.body.startsWith('-'))) break;
    below.push(row);
  }
  return below.length ? items(below) : null;
}

// The jobs of the workflow file `text`, each { id, name, labels, selfHosted }: `name` its `name`, or null with none;
// `labels` what its `runs-on` names, or null when that holds an expression or no label; `selfHosted` whether those
// labels ask for a self-hosted runner. A text with no top-level `jobs` has none.
export function workflowJobs(text) {
  const rows = String(text ?? '').split(/\r?\n/u)
    .map((raw) => ({ indent: /^ */u.exec(raw)[0].length, body: uncommented(raw.trim()) }))
    .filter((row) => row.body !== '' && !row.body.startsWith('#'));
  const at = rows.findIndex((row) => row.indent === 0 && /^jobs\s*:$/u.test(row.body));
  if (at === -1) return [];
  const block = [];
  for (const row of rows.slice(at + 1)) {
    if (row.indent === 0) break;
    block.push(row);
  }
  if (!block.length) return [];
  const level = block[0].indent;
  const starts = block.map((row, index) => (row.indent === level && JOB_KEY.test(row.body) ? index : -1)).filter((index) => index !== -1);
  return starts.map((start, n) => {
    const id = JOB_KEY.exec(block[start].body)[1];
    const children = block.slice(start + 1, starts[n + 1] ?? block.length);
    const own = children[0]?.indent;
    const key = (name) => children.findIndex((row) => row.indent === own && new RegExp(`^${name}\\s*:`, 'u').test(row.body));
    const named = key('name');
    const name = named === -1 ? null : scalar(children[named].body.replace(/^name\s*:\s*/u, '')) || null;
    const runsOn = key('runs-on');
    let labels = null;
    if (runsOn !== -1) {
      const inline = children[runsOn].body.replace(/^runs-on\s*:\s*/u, '');
      if (inline) labels = inlineLabels(inline);
      else {
        const below = [];
        for (const row of children.slice(runsOn + 1)) {
          // A block list may sit at its key's own indent.
          if (row.indent < own || (row.indent === own && !row.body.startsWith('-'))) break;
          below.push(row);
        }
        labels = blockLabels(below);
      }
    }
    return { id, name, labels, selfHosted: Boolean(labels?.some((label) => label.toLowerCase() === SELF_HOSTED)) };
  });
}

// The runners the forge lists for a repository, from the pages of GitHub's runners read: each { name, online, labels }.
export function runnerRows(pages) {
  return (Array.isArray(pages) ? pages : []).flatMap((page) => (Array.isArray(page?.runners) ? page.runners : []))
    .map((runner) => ({
      name: String(runner?.name ?? runner?.id ?? 'unnamed'),
      online: runner?.status === 'online',
      labels: (Array.isArray(runner?.labels) ? runner.labels : []).map((label) => (typeof label === 'string' ? label : label?.name)).filter((label) => typeof label === 'string'),
    }));
}
