// What GitHub Actions workflow files ask of a runner, for a project run's runner check (lib/project-runners.mjs): each
// job's id, its name, the labels of its `runs-on`, and whether its workflow runs for a change, read from the YAML text
// with no parser, since lib/ has no dependencies. It reads the shapes GitHub documents for `runs-on`: a label, a list of
// labels, in flow style, on one line or several, or block style, and a mapping with `labels` (and a `group`, which it
// does not check). A `runs-on` that holds an expression, as `${{ matrix.os }}`, names no labels it can know, and nor
// does a job that calls a reusable workflow. It also says which check names a job may report, and reads the runner
// and queued-job answers of GitHub's API.

import { wholeName } from '../check-names.mjs';

// The folder of a repository whose workflow files the forge runs on a push or a pull request.
export const CI_FOLDER = '.github/workflows';

// The label every self-hosted runner carries, which GitHub's hosted runners never do. GitHub compares labels in any case.
const SELF_HOSTED = 'self-hosted';

// The events whose runs report checks on a pull request's head: a pull request's own, a push to its branch, and a merge
// queue's; and a review or a deployment of it, whose checks GitHub counts too. A workflow that runs on none of them, as
// on a release, a schedule, or a manual dispatch alone, gives no check a merge waits on.
const CHANGE_EVENTS = new Set(['pull_request', 'pull_request_target', 'pull_request_review', 'push', 'merge_group', 'deployment', 'deployment_status']);

const EXPRESSION = /\$\{\{/u;
const EXPRESSIONS = /\$\{\{[\s\S]*?\}\}/gu;
const JOB_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:$/u;
const ON_KEY = /^on\s*:\s*(.*)$/u;
const QUOTED_KEY = /^(["'])([A-Za-z0-9_-]+)\1\s*:/u;
// `text` with the quotes of the key it starts with taken off, so `"runs-on": x` reads as `runs-on: x`.
const bareKey = (text) => text.replace(QUOTED_KEY, '$2:');
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');

// Whether a quote at `text[i]` opens a quoted scalar: only at a scalar's start, after a key's colon, an item's dash, or a
// flow collection's bracket, brace, or comma, so an apostrophe inside a word, as in `Don't`, opens none.
const opensQuote = (text, i) => /(?:^|[:\-[{,])\s*$/u.test(text.slice(0, i)) && (i === 0 || /[\s[{,]/u.test(text[i - 1]));

// Walks `text` outside quotes, calling `step(c, i)` for each character there, and answers the index where it first
// answers true, or -1.
function unquoted(text, step) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if ((c === '"' || c === '\'') && opensQuote(text, i)) quote = c;
    else if (step(c, i)) return i;
  }
  return -1;
}

// `text` without a trailing comment: a `#` after whitespace, outside quotes.
function uncommented(text) {
  const at = unquoted(text, (c, i) => c === '#' && (i === 0 || /\s/u.test(text[i - 1])));
  return (at === -1 ? text : text.slice(0, at)).trimEnd();
}

// The bracket and brace depth at the end of `text`, outside quotes: above 0 for a flow collection still open.
function depthOf(text) {
  let depth = 0;
  unquoted(text, (c) => {
    if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') depth -= 1;
    return false;
  });
  return depth;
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
  let start = 0;
  unquoted(inside, (c, i) => {
    if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') depth -= 1;
    else if (c === ',' && depth === 0) {
      items.push(inside.slice(start, i));
      start = i + 1;
    }
    return false;
  });
  items.push(inside.slice(start));
  return items.map((item) => item.trim()).filter(Boolean);
}

// The inline value `value` of a key, joined with the bodies of the lines `rows` after it while a flow collection it
// opens stays open, or null for a collection no line closes.
function flowValue(value, rows) {
  let joined = value;
  for (let used = 0; depthOf(joined) > 0; used += 1) {
    if (used === rows.length) return null;
    joined = `${joined} ${rows[used].body}`;
  }
  return joined;
}

// The labels an inline `runs-on` value, or the value of its `labels` key, names: a label, or a flow list of them; a
// flow mapping reads its `labels`. Null for an expression, an empty value, a mapping with no labels, or a collection
// that does not close.
function inlineLabels(value) {
  if (!value || EXPRESSION.test(value)) return null;
  if (value.startsWith('[') && value.endsWith(']')) {
    const labels = flowItems(value.slice(1, -1)).map(scalar).filter(Boolean);
    return labels.length ? labels : null;
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const entry = flowItems(value.slice(1, -1)).map((item) => /^labels\s*:\s*(.*)$/su.exec(bareKey(item))).find(Boolean);
    return entry ? inlineLabels(entry[1].trim()) : null;
  }
  if (value.startsWith('[') || value.startsWith('{')) return null;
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
  if (inline) return inlineLabels(flowValue(inline, rows.slice(at + 1)));
  const below = [];
  for (const row of rows.slice(at + 1)) {
    if (row.indent <= rows[at].indent && !(row.indent === rows[at].indent && row.body.startsWith('-'))) break;
    below.push(row);
  }
  return below.length ? items(below) : null;
}

// The events the top-level `on` of a workflow's lines `rows` names: a scalar, a flow list or mapping, on one line or
// several, or a block list or mapping below it. None with no `on`.
function triggers(rows) {
  const at = rows.findIndex((row) => row.indent === 0 && ON_KEY.test(row.body));
  if (at === -1) return [];
  const inline = ON_KEY.exec(rows[at].body)[1];
  if (inline) {
    const value = flowValue(inline, rows.slice(at + 1)) ?? '';
    if (value.startsWith('[') && value.endsWith(']')) return flowItems(value.slice(1, -1)).map(scalar);
    if (value.startsWith('{') && value.endsWith('}')) return flowItems(value.slice(1, -1)).map((item) => scalar(item.split(':')[0]));
    return [scalar(value)];
  }
  const below = [];
  for (const row of rows.slice(at + 1)) {
    if (row.indent === 0 && !row.body.startsWith('-')) break;
    below.push(row);
  }
  const level = below[0]?.indent;
  return below.filter((row) => row.indent === level)
    .map((row) => (row.body.startsWith('-') ? scalar(row.body.slice(1)) : scalar(/^([^:]+):/u.exec(row.body)?.[1] ?? '')))
    .filter(Boolean);
}

// The labels the `runs-on` at `at` among a job's own lines `children`, at indent `own`, names, or null.
function jobLabels(children, own, at) {
  if (at === -1) return null;
  const inline = children[at].body.replace(/^runs-on\s*:\s*/u, '');
  if (inline) return inlineLabels(flowValue(inline, children.slice(at + 1)));
  const below = [];
  for (const row of children.slice(at + 1)) {
    // A block list may sit at its key's own indent.
    if (row.indent < own || (row.indent === own && !row.body.startsWith('-'))) break;
    below.push(row);
  }
  return blockLabels(below);
}

// Whether the `strategy` at `at` among a job's own lines `children`, at indent `own`, declares a matrix.
function hasMatrix(children, own, at) {
  if (at === -1) return false;
  const inline = children[at].body.replace(/^strategy\s*:\s*/u, '');
  const below = children[at + 1];
  const opened = inline || (below?.indent > own && below.body.startsWith('{') ? below.body : '');
  if (opened) return flowItems((flowValue(opened, children.slice(at + (inline ? 1 : 2))) ?? '').slice(1, -1)).some((item) => /^matrix\s*:/u.test(bareKey(item)));
  const level = below?.indent;
  for (const row of children.slice(at + 1)) {
    if (row.indent <= own) return false;
    if (row.indent === level && /^matrix\s*:/u.test(row.body)) return true;
  }
  return false;
}

// The jobs of the workflow file `text`, each { id, name, matrix, labels, selfHosted, onChange }: `name` its `name`, or
// null with none; `matrix` whether it declares one; `labels` what its `runs-on` names, or null when that holds an expression or no label; `selfHosted` whether those
// labels ask for a self-hosted runner; `onChange` whether the workflow runs on an event whose checks a pull request
// waits on (CHANGE_EVENTS). A text with no top-level `jobs` has none.
export function workflowJobs(text) {
  const rows = String(text ?? '').split(/\r?\n/u)
    .map((raw) => ({ indent: /^ */u.exec(raw)[0].length, body: bareKey(uncommented(raw.trim())) }))
    .filter((row) => row.body !== '' && !row.body.startsWith('#'));
  const onChange = triggers(rows).some((event) => CHANGE_EVENTS.has(event));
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
    const labels = jobLabels(children, own, key('runs-on'));
    return { id, name, matrix: hasMatrix(children, own, key('strategy')), labels, selfHosted: Boolean(labels?.some((label) => label.toLowerCase() === SELF_HOSTED)), onChange };
  });
}

// Whether the check name `name`, whose expressions GitHub fills in, may be the one `entry` names (check-names.mjs): a
// part of it between expressions holds the entry, or the whole name, each expression read as any text, is the entry. A
// name of expressions alone, whose text no file says, contains nothing the check can know. An entry that names a whole
// name asks only the second question: a job whose name holds that text in part reports another check.
function mayContain(name, entry) {
  const whole = wholeName(entry);
  const wanted = whole ?? entry;
  const parts = name.split(EXPRESSIONS);
  if (whole === null && parts.some((part) => part.includes(entry))) return true;
  if (whole !== null && parts.length === 1) return parts[0] === whole;
  if (parts.length < 2 || parts.every((part) => part.trim() === '')) return false;
  return new RegExp(`^${parts.map(escaped).join('[\\s\\S]*')}$`, 'u').test(wanted);
}

// Whether a check whose name contains `entry` may come from the job `job` ({ id, name, matrix }): GitHub names a job's check by
// its `name`, and a job with none by its id, with a matrix its id and the matrix values in brackets.
export function mayReport(job, entry) {
  if (typeof entry !== 'string' || entry === '') return false;
  const names = job.name ? [job.name] : [job.id, ...(job.matrix ? [`${job.id} (\${{ matrix }})`] : [])];
  return names.some((name) => mayContain(name, entry));
}

// What a failed read says, from gh's error: { refused, reason }, `refused` true for GitHub's answer that this user may
// not read it (401, 403, or 404), and `reason` gh's last line on stderr, else the error's first line, as a timeout's.
export function readFailure(error) {
  const said = `${error?.message ?? ''}\n${error?.stderr ?? ''}`;
  const lines = String(error?.stderr ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  return { refused: /\(HTTP 40[134]\)/u.test(said), reason: lines.at(-1) ?? String(error?.message ?? error).split('\n')[0] };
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
