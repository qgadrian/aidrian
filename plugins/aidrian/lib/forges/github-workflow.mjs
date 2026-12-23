// What a workflow job says about the graph it sits in, for the required-check expectation (lib/check-expectation.mjs):
// the jobs it `needs`, whether its `if:` names `always()`, the values of its `strategy.matrix`, the env entries it and
// its steps declare, and the artifact names its upload steps name. It reads the same indentation line scan as the runner
// check (github-yaml.mjs), since lib/ may import no YAML parser, and answers null for a construct the scan cannot read:
// the expectation check refuses on a null rather than crediting a job it could not read.

import { blockUnder, flowItems, flowValue, keyAt, scalar } from './github-yaml.mjs';

const EXPRESSION = /\$\{\{/u;
const MATRIX_REF = /\$\{\{\s*matrix\.([A-Za-z_][\w-]*)\s*\}\}/gu;
// The keys of `strategy.matrix` that name no axis: a combination they add or take away is not expanded here, so a
// matrix holding one is a matrix this scan does not know the values of.
const UNREAD_MATRIX_KEYS = new Set(['include', 'exclude']);
const UPLOAD_ACTION = /^actions\/upload-artifact(?:@|$)/u;
const FOLD = /^[>|][-+]?$/u;

// The value of the key at `at` among `rows`: its inline text, the flow collection it opens, or the block below it joined
// with spaces, which reads a folded or a literal block as one line. Null for a flow collection no line closes.
function valueAt(rows, at) {
  const inline = rows[at].body.replace(/^[^:]*:\s*/u, '');
  if (inline && !FOLD.test(inline)) return flowValue(inline, rows.slice(at + 1));
  return blockUnder(rows, at).map((row) => row.body).join(' ');
}

// The items of the key at `at`: a flow list's, a block list's, or the one scalar it names. Null when the scan cannot read it.
function itemsAt(rows, at) {
  const value = valueAt(rows, at);
  if (value === null) return null;
  if (value.startsWith('[') && value.endsWith(']')) return flowItems(value.slice(1, -1)).map(scalar).filter(Boolean);
  if (value.startsWith('[') || value.startsWith('{')) return null;
  const below = blockUnder(rows, at).filter((row) => row.body.startsWith('-'));
  if (below.length) return below.map((row) => scalar(row.body.slice(1))).filter(Boolean);
  const one = scalar(value);
  return one ? [one] : [];
}

// The branch patterns the workflow's `push` trigger names, from its whole lines `rows`: a push restricted to the default
// branch alone reports on no pull request head. Null when the workflow has no push trigger, names it inline, filters by
// `branches-ignore`, or names a filter this scan cannot read, which its reader takes as reporting on a change.
export function pushBranches(rows) {
  const at = keyAt(rows, 0, 'on');
  if (at === -1 || rows[at].body.replace(/^on\s*:\s*/u, '')) return null;
  const below = blockUnder(rows, at);
  const level = below[0]?.indent;
  const push = below.findIndex((row) => row.indent === level && /^push\s*:/u.test(row.body));
  if (push === -1) return null;
  const inside = blockUnder(below, push);
  const branches = keyAt(inside, inside[0]?.indent, 'branches');
  return branches === -1 ? null : itemsAt(inside, branches);
}

// The ids of the jobs the job's lines `children`, at indent `own`, name in `needs`. None with no `needs`, null when the
// scan cannot read it.
export function jobNeeds(children, own) {
  const at = keyAt(children, own, 'needs');
  return at === -1 ? [] : itemsAt(children, at);
}

// Whether the job's `if:` names `always()`, so a failed or cancelled job it needs fails it instead of skipping it.
export function jobAlways(children, own) {
  const at = keyAt(children, own, 'if');
  if (at === -1) return false;
  return /\balways\s*\(\s*\)/u.test(valueAt(children, at) ?? '');
}

// Every combination of the job's `strategy.matrix`, each an object of its axes, in the order the file names them. An
// empty list with no matrix; null for a matrix this scan cannot read: an expression, `include`, `exclude`, a flow
// mapping, or an axis whose values it cannot list.
export function matrixSets(children, own) {
  const strategy = keyAt(children, own, 'strategy');
  if (strategy === -1) return [];
  const rows = blockUnder(children, strategy);
  const level = rows[0]?.indent;
  const at = rows.findIndex((row) => row.indent === level && /^matrix\s*:/u.test(row.body));
  if (at === -1) return children[strategy].body.replace(/^strategy\s*:\s*/u, '') ? null : [];
  if (valueAt(rows, at)?.startsWith('{')) return null;
  const axes = blockUnder(rows, at).filter((row) => row.indent === blockUnder(rows, at)[0]?.indent);
  if (!axes.length) return null;
  let sets = [{}];
  for (const [index, row] of axes.entries()) {
    const key = /^([^:]+)\s*:/u.exec(row.body)?.[1]?.trim();
    if (!key || UNREAD_MATRIX_KEYS.has(key) || EXPRESSION.test(row.body)) return null;
    const values = itemsAt(axes, index);
    if (!values?.length || values.some((value) => EXPRESSION.test(value))) return null;
    sets = sets.flatMap((set) => values.map((value) => ({ ...set, [key]: value })));
  }
  return sets;
}

// Every env entry the job and its steps declare, each key holding the whitespace-separated tokens of its value: what the
// job's own text names, so a reader can ask whether it requires a record by name. A key declared twice keeps the last.
export function jobEnv(children) {
  const entries = {};
  for (const [at, row] of children.entries()) {
    if (!/^env\s*:$/u.test(row.body)) continue;
    const rows = blockUnder(children, at);
    const level = rows[0]?.indent;
    for (const [index, entry] of rows.entries()) {
      const key = entry.indent === level ? /^([A-Za-z_][\w-]*)\s*:/u.exec(entry.body)?.[1] : null;
      if (!key) continue;
      entries[key] = scalar(valueAt(rows, index) ?? '').split(/\s+/u).filter(Boolean);
    }
  }
  return entries;
}

// The lines of each step of the job's lines `children`, at indent `own`, the dash of the item's first line taken off.
function stepBlocks(children, own) {
  const at = keyAt(children, own, 'steps');
  if (at === -1) return [];
  const rows = blockUnder(children, at);
  const starts = rows.map((row, index) => (row.body.startsWith('-') ? index : -1)).filter((index) => index !== -1);
  return starts.map((start, n) => {
    const block = rows.slice(start, starts[n + 1] ?? rows.length);
    return [{ indent: block[0].indent + 2, body: block[0].body.replace(/^-\s*/u, '') }, ...block.slice(1)];
  });
}

// The artifact names the job's upload steps name, each filled in over the combinations `sets`: [] when it uploads none,
// null when a step uploads a name this scan cannot read or cannot fill in.
export function jobUploads(children, own, sets) {
  const names = [];
  for (const step of stepBlocks(children, own)) {
    const level = step[0].indent;
    const uses = keyAt(step, level, 'uses');
    if (uses === -1 || !UPLOAD_ACTION.test(scalar(valueAt(step, uses) ?? ''))) continue;
    const withAt = keyAt(step, level, 'with');
    const inside = withAt === -1 ? [] : blockUnder(step, withAt);
    const nameAt = keyAt(inside, inside[0]?.indent, 'name');
    const template = nameAt === -1 ? null : scalar(valueAt(inside, nameAt) ?? '');
    if (!template || sets === null) return null;
    const filled = (sets.length ? sets : [{}]).map((values) => fillMatrix(template, values));
    if (filled.some((name) => name === null)) return null;
    names.push(...filled);
  }
  return names;
}

// `template` with every `${{ matrix.<key> }}` filled from `values`, or null when an expression is left that no matrix
// value answers, since GitHub fills that in from something this scan cannot read.
export function fillMatrix(template, values) {
  let unknown = false;
  const filled = String(template).replace(MATRIX_REF, (whole, key) => {
    if (!Object.hasOwn(values, key)) unknown = true;
    return Object.hasOwn(values, key) ? String(values[key]) : whole;
  });
  return unknown || EXPRESSION.test(filled) ? null : filled;
}

// The check names the job `job` reports, each matrix combination its own: its `name` filled in, or, with no name, its id,
// and with a matrix the id and the values in brackets, as GitHub names them. Null when the scan could not read the
// matrix, or when an expression is left that no matrix value answers.
export function jobCheckNames(job) {
  const sets = job.matrixValues;
  if (sets === null) return null;
  if (!job.name) return sets.length ? sets.map((values) => `${job.id} (${Object.values(values).join(', ')})`) : [job.id];
  const names = (sets.length ? sets : [{}]).map((values) => fillMatrix(job.name, values));
  return names.some((name) => name === null) ? null : names;
}
