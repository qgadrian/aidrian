// The local plan format's one parser, shared by `aidrian plan` (plan-cli.mjs), which edits a plan's status marks, and
// every read-only reader of a plan, such as the snapshot's. Two readers of one format would drift, and this is the
// module that keeps them from it.
//
//   outline(text)              a plan's text by line, with its frontmatter block, its fenced lines, and its headings
//   slices(plan)               every `### Slice <id>` section
//   ownBlock(plan, slice)      the fenced block that is a slice's own
//   fieldAt(plan, block, key)  a block's top-level field line, and statusOf(...) its status line
//   apply(plan, edits)         a plan's text with those lines replaced and every other byte as it was
//   workspaceDecision(text)    the frontmatter's `workspace_decision`: its `worktree_path` and its `branch_name`
//   planStatus(text)           the frontmatter's own `status:` value
//   sliceCounts(text)          how a plan's slices are marked
//   planFacts(text)            all of one text's readings, from one parse
//
// The parser is tolerant of the shapes real plans hold — a title after a slice's id, quoted and unquoted values, a
// comment after a value, a fenced example that holds a slice heading — and refuses rather than guesses wherever a plan
// holds a field twice or a value a line cannot be read from. A refusal throws with code REFUSED, so a plan `aidrian plan`
// would refuse to mark is a plan the read-only readers refuse to count.

import { decodeScalar } from './frontmatter.mjs';
import { closes, fencedIn, fenceOf } from './markdown-sections.mjs';

export const SLICE_STATUSES = ['pending', 'in_progress', 'complete', 'blocked'];

export const REFUSED = 'EPLANREFUSED';
export function refuse(...lines) {
  throw Object.assign(new Error(lines.join('\n')), { code: REFUSED, lines });
}

// A plan's text by line: `lines` with their line ends, whose join is the text; `texts` without them; `code`, whether a
// line is fenced code or frontmatter; `front`, the frontmatter's lines as { from, to }, or null; and `headings` outside
// both, each { at, level, title }.
export function outline(text) {
  const lines = text.split(/(?<=\n)/u);
  const texts = lines.map((line) => line.replace(/\r?\n$/u, ''));
  const close = texts[0].trimEnd() === '---' ? texts.findIndex((line, at) => at > 0 && line.trimEnd() === '---') : -1;
  const code = [...texts.slice(0, close + 1).fill(true), ...fencedIn(texts.slice(close + 1))];
  const headings = texts.flatMap((line, at) => {
    const found = code[at] ? null : /^ {0,3}(#{1,6})[ \t]+(\S.*)$/u.exec(line);
    return found ? [{ at, level: found[1].length, title: found[2].trimEnd().replace(/(?<=[ \t])#+$/u, '').trimEnd() }] : [];
  });
  return { lines, texts, code, front: close > 0 ? { from: 1, to: close } : null, headings };
}

// The line after the last of the section `heading` opens: the next heading of its level or above, or the end.
export const sectionEnd = ({ headings, lines }, { at, level }) => headings.find((each) => each.at > at && each.level <= level)?.at ?? lines.length;

// Every `### Slice <id>` section, each { id, from, to }. The id is the first word, without the colon a title may follow.
export const slices = (plan) => plan.headings.flatMap((heading) => {
  const id = heading.level === 3 ? /^Slice\s+(\S+)/u.exec(heading.title)?.[1].replace(/:$/u, '') : null;
  return id ? [{ id, from: heading.at + 1, to: sectionEnd(plan, heading) }] : [];
});

// The lines of the slice's own fenced block, as { from, to }: the one whose `slice_id` is the slice's id, or, when no block
// in its section holds a `slice_id`, the first that closes.
export function ownBlock(plan, slice) {
  const blocks = [];
  for (let at = slice.from; at < slice.to; at += 1) {
    if (!plan.code[at]) continue;
    const open = fenceOf(plan.texts[at]);
    const from = at + 1;
    for (at = from; at < slice.to && plan.code[at] && !closes(fenceOf(plan.texts[at]), open); at += 1);
    if (at < slice.to && plan.code[at]) blocks.push({ from, to: at });
  }
  const named = blocks.map((block) => ({ block, at: fieldAt(plan, block, 'slice_id', sliceName(slice)) })).filter(({ at }) => at !== null);
  const own = named.filter(({ at }) => SLICE_ID.exec(plan.texts[at])?.[1] === slice.id);
  if (own.length > 1 || (own.length === 0 && named.length > 0)) refuse(`${sliceName(slice)} has ${own.length || 'no'} fenced blocks with its own slice_id`);
  return own[0]?.block ?? blocks[0] ?? refuse(`${sliceName(slice)} has no fenced block`);
}

// A `slice_id:` line's id: one word, quoted or not.
const SLICE_ID = /^slice_id:[ \t]+["']?([^\s"'#]+)/u;

export const sliceName = ({ id }) => `slice ${JSON.stringify(id)}`;

// The line of the top-level field `key` in a block, or null. One held twice is refused: either could be the one in force.
export function fieldAt({ texts }, { from, to }, key, where) {
  const found = [];
  for (let at = from; at < to; at += 1) if (new RegExp(`^${key}:(?![^ \\t])`, 'u').test(texts[at])) found.push(at);
  if (found.length > 1) refuse(`${where} holds ${found.length} ${key}: lines`);
  return found[0] ?? null;
}

// A `status:` line whose value is one word, quoted or not, with an optional comment after it.
const STATUS = /^status:([ \t]*)(?![ \t])(?:"([^"\\]*)"|'([^']*)'|([A-Za-z][\w-]*))?(?:[ \t]*(?<=[ \t])#.*)?$/u;

// The status line of a block: { at, value, write }, where `write` gives the line with another value, in the line's own
// quotes and without its comment.
export function statusOf(plan, block, where) {
  const at = fieldAt(plan, block, 'status', where) ?? refuse(`${where} has no status: line`);
  const found = STATUS.exec(plan.texts[at].trimEnd());
  if (!found || (at + 1 < block.to && /^[ \t]+[^\s#]/u.test(plan.texts[at + 1]))) refuse(`${where} has a status: line whose value is not one word on that line`);
  const [, space, double, single, bare] = found;
  const quote = single === undefined ? '"' : "'";
  const write = (value) => `status:${space || ' '}${bare === undefined ? `${quote}${value}${quote}` : value}${lineEnd(plan.lines[at])}`;
  return { at, value: double ?? single ?? bare ?? '', write };
}

export const lineEnd = (line) => /\r?\n$/u.exec(line)?.[0] ?? '\n';

// `plan` with each of `edits`, { at, remove, insert }, made: { text, changes }, with every other line as it was. A line
// put after a last line that has no line end gives it one.
export function apply(plan, edits) {
  const lines = [...plan.lines];
  const changes = [];
  for (const { at, remove, insert } of [...edits].sort((a, b) => b.at - a.at)) {
    const lead = at > 0 && !lines[at - 1].endsWith('\n') ? lineEnd(plan.lines[0]) : '';
    lines.splice(at, remove, lead, ...insert);
    changes.unshift({ at, old: plan.lines.slice(at, at + remove), now: insert });
  }
  return { text: lines.join(''), changes };
}

// A field's value without the comment after it, which goes when the value changes, as a status line's does.
export const uncommented = (value) => /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?!["'])(?:(?!(?:^|\s)#).)*)(?:(?:^|\s+)#.*)?$/u.exec(value)?.[1].trim() ?? value;

// A value a field holds nothing in: no value at all, empty quotes, YAML's own null, or a block scalar's opening line.
export const EMPTY = /^(?:""|''|~|null|[|>][+-]?)?$/u;

// The text of a value on the field's own line: in double quotes, in single quotes, or plain. Null for any other.
export function oneLineValue(value) {
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (/^'(?:[^']|'')*'$/u.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  return /^[\p{L}\p{N}]/u.test(value) && !/:(?:\s|$)|\s#/u.test(value) ? value : null;
}

// The keys a plan's frontmatter names its workspace with, under `workspace_decision`, as { worktreePath, branchName }:
// each null when the block or the key is absent, when its value is empty, and when decodeScalar refuses the value, so
// no caller receives a guess; a value that holds is read as it stands, a path never checked against the disk and prose
// where a plan holds prose. The `current_branch` and `new_branch` modes carry no `worktree_path`. No reader takes
// `branch_name` for a checkout — a branch never says which checkout of it a session is in — and the one reader of it,
// the snapshot's progress section, only ever takes a match away with it. The existing frontmatter readers cannot answer
// this: frontmatter() matches column-0 lines only, and definitionFields() refuses a needed key carrying a nested map
// (frontmatter.mjs:184), which is exactly this block's shape.
export const workspaceDecision = (text) => decisionIn(outline(text));

function decisionIn(plan) {
  const block = decisionBlock(plan);
  if (!block) return { worktreePath: null, branchName: null };
  return { worktreePath: leaf(plan, block, 'worktree_path'), branchName: leaf(plan, block, 'branch_name') };
}

// The lines below the frontmatter's own `workspace_decision:` line that YAML folds into it, as { from, to }, or null
// when the text has no frontmatter block or the block holds no such key.
function decisionBlock(plan) {
  if (!plan.front) return null;
  const at = fieldAt(plan, plan.front, 'workspace_decision', 'the frontmatter');
  if (at === null) return null;
  let to = at + 1;
  while (to < plan.front.to && (/^(?:[ \t]|$)/u.test(plan.texts[to]) || COMMENT_ONLY.test(plan.texts[to]))) to += 1;
  return { from: at + 1, to };
}

// A line that holds a comment alone. YAML allows one anywhere in a block mapping, at any column, and it carries neither
// the block's extent nor its keys' indentation: at column zero it would end the block above, and indented deeper than
// the keys it would be taken for the map's own indentation and hide every one of them. Either way a plan that names
// this checkout would vanish with nothing said, so both readers below step over such a line.
const COMMENT_ONLY = /^[ \t]*#/u;

// The value of `key` in the map lines `block`, read as decodeScalar reads a scalar once uncommented has taken a trailing
// `#` comment off it: both steps are needed, since real plans hold quoted and unquoted forms of these keys and
// decodeScalar alone refuses a plain value holding `' #'` (frontmatter.mjs:46). Only a key at the map's own indentation
// is this key; one indented deeper belongs to a map nested inside it. A key held twice is refused, as fieldAt refuses one.
function leaf(plan, { from, to }, key) {
  const first = plan.texts.slice(from, to).find((line) => line.trim() !== '' && !COMMENT_ONLY.test(line)) ?? '';
  const indent = /^[ \t]*/u.exec(first)[0];
  const found = [];
  for (let at = from; at < to; at += 1) {
    const field = new RegExp(`^${indent}${key}:(?![^ \\t])[ \\t]*(.*)$`, 'u').exec(plan.texts[at]);
    if (field) found.push(field[1]);
  }
  if (found.length > 1) refuse(`the frontmatter's workspace_decision holds ${found.length} ${key}: lines`);
  if (found.length === 0) return null;
  // An empty value, which YAML reads as null, and a value decodeScalar refuses both name no path, so neither is handed
  // on as one: the caller matches nothing rather than matching a guess.
  return decodeScalar(uncommented(found[0].trimEnd())).value || null;
}

// The frontmatter's own `status:` value, or null when the text has no frontmatter block or none there: a plan with no
// status line has not said where it stands, which is an answer, not a failed read. A frontmatter holding two status:
// lines, or one whose value is not one word on its line, is refused as statusOf refuses it.
export const planStatus = (text) => statusIn(outline(text));

function statusIn(plan) {
  if (!plan.front || fieldAt(plan, plan.front, 'status', 'the frontmatter') === null) return null;
  return statusOf(plan, plan.front, 'the frontmatter').value;
}

// Which count a slice's status belongs to. The four `aidrian plan` writes have their own; any other word, such as the
// `done` and `skipped` real plans hold, counts in `other` and never in `complete`, since reading `done` as complete
// would be a guess about a word no command writes. Looked up with Object.hasOwn: a slice marked `constructor` or
// `toString` names a property every object inherits, which a plain lookup would answer with, and the count of a word no
// command writes would land somewhere no reader of these counts names.
const COUNTED = { pending: 'pending', in_progress: 'inProgress', complete: 'complete', blocked: 'blocked' };
const countOf = (value) => (Object.hasOwn(COUNTED, value) ? COUNTED[value] : 'other');

// How a plan's slices are marked: { total, complete, inProgress, blocked, pending, other }. `total` counts every
// `### Slice <id>` section the parser finds, the `INTEGRATION-REVIEW` slice included: it is a slice of the plan and it is
// marked like one. What a slice holds is what its caller declared — no gate checks a slice's own marker — so a caller
// reporting these counts says it counts slices marked complete. A slice whose own fenced block or status line the parser
// refuses refuses the whole count, exactly as `aidrian plan` refuses to mark that slice.
export const sliceCounts = (text) => countsIn(outline(text));

function countsIn(plan) {
  const counts = { total: 0, complete: 0, inProgress: 0, blocked: 0, pending: 0, other: 0 };
  for (const slice of slices(plan)) {
    const { value } = statusOf(plan, ownBlock(plan, slice), sliceName(slice));
    counts.total += 1;
    counts[countOf(value)] += 1;
  }
  return counts;
}

// All of one text's readings, from one parse: { worktreePath, branchName, status, counts }, each as the reader of its
// own name above gives it, and each refusing what that reader refuses. A caller that needs more than one of them asks
// here, so what it reports can never mix two revisions of a file that was replaced between two reads, as the snapshot's
// progress section would otherwise do with a phase from the head read and counts from the whole one.
export function planFacts(text) {
  const plan = outline(text);
  return { ...decisionIn(plan), status: statusIn(plan), counts: countsIn(plan) };
}
