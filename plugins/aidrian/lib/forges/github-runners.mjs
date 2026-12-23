// What GitHub Actions workflow files ask of a runner, for a project run's runner check (lib/project-runners.mjs): each
// job's id, its name, the labels of its `runs-on`, and whether its workflow runs for a change, read from the YAML text
// with no parser, since lib/ has no dependencies. It reads the shapes GitHub documents for `runs-on`: a label, a list of
// labels, in flow style, on one line or several, or block style, and a mapping with `labels` (and a `group`, which it
// does not check). A `runs-on` that holds an expression, as `${{ matrix.os }}`, names no labels it can know, and nor
// does a job that calls a reusable workflow. It also says which check names a job may report, and reads the runner
// and queued-job answers of GitHub's API.

import { jobAlways, jobEnv, jobNeeds, jobUploads, matrixSets, pushBranches } from './github-workflow.mjs';
import { bareKey, flowItems, flowValue, keyAt, scalar, yamlRows } from './github-yaml.mjs';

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
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');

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

// The jobs of the workflow file `text`, each { id, name, matrix, matrixValues, needs, always, env, uploads, labels,
// selfHosted, onChange }: `name` its `name`, or
// null with none; `matrix` whether it declares one; `labels` what its `runs-on` names, or null when that holds an expression or no label; `selfHosted` whether those
// labels ask for a self-hosted runner; `onChange` whether the workflow runs on an event whose checks a pull request
// waits on (CHANGE_EVENTS). A text with no top-level `jobs` has none.
// What the required-check expectation reads of the graph (github-workflow.mjs) comes beside them: `matrixValues` every
// combination of its `strategy.matrix`, `needs` the ids of the jobs it needs, `always` whether its `if:` names
// `always()`, `env` the env entries it and its steps declare, each the tokens of its value, and `uploads` the artifact
// names its upload steps name, filled in over the matrix. `matrixValues`, `needs`, and `uploads` are null for a
// construct the scan cannot read, which the expectation check refuses on.
export function workflowJobs(text) {
  const rows = yamlRows(text);
  const changeEvents = triggers(rows).filter((event) => CHANGE_EVENTS.has(event));
  const onChange = changeEvents.length > 0;
  const pushed = pushBranches(rows);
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
    const key = (name) => keyAt(children, own, name);
    const named = key('name');
    const name = named === -1 ? null : scalar(children[named].body.replace(/^name\s*:\s*/u, '')) || null;
    const labels = jobLabels(children, own, key('runs-on'));
    const matrixValues = matrixSets(children, own);
    return {
      id, name, matrix: hasMatrix(children, own, key('strategy')), labels, onChange,
      selfHosted: Boolean(labels?.some((label) => label.toLowerCase() === SELF_HOSTED)),
      matrixValues, needs: jobNeeds(children, own), always: jobAlways(children, own), env: jobEnv(children), uploads: jobUploads(children, own, matrixValues),
      changeEvents, pushBranches: pushed,
    };
  });
}

// Whether the check name `name`, whose expressions GitHub fills in, may contain `entry`: a part of it between
// expressions does, or the whole name, each expression read as any text, is `entry`. A name of expressions alone, whose
// text no file says, contains nothing the check can know.
function mayContain(name, entry) {
  const parts = name.split(EXPRESSIONS);
  if (parts.some((part) => part.includes(entry))) return true;
  if (parts.length < 2 || parts.every((part) => part.trim() === '')) return false;
  return new RegExp(`^${parts.map(escaped).join('[\\s\\S]*')}$`, 'u').test(entry);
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
