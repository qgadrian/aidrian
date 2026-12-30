// `aidrian lint`: checks that keep a project's AI instructions cheap and portable. Limits come from config.json,
// except the SKILL.md size, which is Codex's.
//   skills  every <dir>/<name>/SKILL.md: a one-line YAML `description` within skills.descriptionChars, all skill
//           names and descriptions within skills.listingBytes (both hosts list them in every session), and a file
//           under SKILL_CUT_BYTES, with a warning above SKILL_WARN_BYTES. No Markdown file of the skill, its
//           references/, steps/, modes/, and brief templates included, asks for an amend (amendAsks)
//   agents  every <dir>/*.md: `name` equals the file name, a `description` like a skill's, a known model and effort,
//           and no ask for an amend
//   paths   tracked and untracked, non-ignored files hold no personal home folder such as /Users/<name>/; --staged reads what the index holds
//   budget  the knowledge budgets that `aidrian check` also runs: the `always` docs and each doc (knowledge.mjs);
//           --pin rewrites knowledge.budgets.baseline in config.json to the docs over budget now, at their sizes
//   terms   tracked files hold no banned term of the terms file (terms.mjs): a `block` hit fails, a `warn` hit warns;
//           --staged reads what the index holds, --rule <id> runs one rule. `code` rules are left to the project's
//           linter. Off while config.json `terms.file` is null
//   review  the review config's flows and reviewers point at real files and stay within budget (review/lint.mjs)
//   personas  every knowledge doc tagged `personas` has the persona sections, a Success: line per task, and no two
//           tasks with one title; a quoted span in a Success: paragraph warns (personas.mjs)

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { commandConfig } from './config.mjs';
import { decodeScalar, frontmatter } from './frontmatter.mjs';
import { isDirectory, isFile, isObject, readJson } from './fs.mjs';
import { runGit } from './git.mjs';
import { projectAgentFolders, projectFolders } from './hosts/index.mjs';
import { checkBudgets, loadKnowledge } from './knowledge.mjs';
import { lintPersonas } from './personas.mjs';
import { projectAt } from './project.mjs';
import { lintReview } from './review/lint.mjs';
import { formatHit, loadTerms, NOT_TEXT, numbered, scanLines } from './terms.mjs';

const KINDS = ['skills', 'agents', 'paths', 'budget', 'terms', 'review', 'personas'];
const MODELS = new Set(['haiku', 'sonnet', 'opus', 'fable', 'inherit']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// Home folders of placeholder or CI users are not personal.
const PERSONAL_PATH = /\/(?:Users|home)\/(?!(?:runner|you|user|example)\/)[A-Za-z_][A-Za-z0-9_.-]*\//;
// Files no lint reads: binaries, lockfiles, and minified bundles (terms.mjs, which the write hook shares).
const BINARY = NOT_TEXT;
// Codex cuts a SKILL.md longer than 8,000 bytes when it loads it: MAX_SKILL_PROMPT_BYTES in
// codex-rs/ext/skills/src/render.rs. A file at the cut has no room left, so it fails there; the warning leaves a margin.
const SKILL_CUT_BYTES = 8000;
const SKILL_WARN_BYTES = 7500;
// A line that asks for `git commit --amend`, which the git-amend rule (rules/git-amend.mjs) refuses, so a skill or brief
// that asks for one wastes the dispatch it starts. The line names an amend of a commit (AMEND_LINE), and one of its
// mentions (AMEND) is not a direct prohibition. The check is strict on purpose: a negation counts only when it governs
// the mention, right before it with at most a few filler words ("never `git commit --amend`", "a new commit instead of
// amending") or right after it ("`git commit --amend` is blocked"). So "if no tests fail, amend the commit" still asks,
// and so does a prohibition the check cannot tie to the amend, such as "never rewrite history, including an amend":
// the problem says to write it directly. The rule's own name, such as "the amend guard" or `git-amend`, is no mention.
const AMEND_LINE = /--amend\b|\bamend(?:ing|s)?\b[^.]*\b(?:commit|HEAD|tip)\b|\b(?:commit|HEAD)\b[^.]*\bamend(?:ing|s)?\b/iu;
const AMEND = /--amend\b|(?<![-\w])amend(?:ing|s)?\b(?!\s+(?:guard|rule|hook)\b)/giu;
// The words that may stand between a prohibition and the amend it governs.
const FILLER = '(?:use|using|run|running|ask|asking|for|a|an|the|any|with|git|commit)';
const PROHIBITS_BEFORE = new RegExp(`(?<![-\\w])(?:never|not|no|don't|without|instead of|rather than|avoid|avoiding|refuses?|denies|blocks?|forbids?)\\s+(?:${FILLER}\\s+){0,4}$`, 'iu');
const NEGATED = /(?<![-\w])(?:not|no|never|don't|doesn't|won't)\s+(?:\w+\s+){0,1}$/iu;
const PROHIBITS_AFTER = /^(?:\s+--?[\w-]+)*\s+(?:is|are|stays?)\s+(?:blocked|refused|denied|forbidden|not allowed)\b/iu;
// Room for one staged file read through git: Node's default 1 MiB would leave a larger file unread.
const STAGED_MAX_BYTES = 64 * 1024 * 1024;

export const commands = {
  lint: {
    usage: '[skills|agents|paths|budget|terms|review|personas] [DIR...] [--staged] [--rule ID] [--pin] [--project DIR]',
    about: 'lint skills, agents, personal paths, the knowledge budgets, the banned terms, the review config, and the persona docs; DIR replaces .claude/skills or .claude/agents',
    run(args) {
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: 'string' }, staged: { type: 'boolean' }, rule: { type: 'string' }, pin: { type: 'boolean' } } });
      const [kind, ...dirs] = positionals;
      if (kind !== undefined && !KINDS.includes(kind)) {
        console.error(`unknown lint: ${kind}; use one of ${KINDS.join(', ')}`);
        return 1;
      }
      if (values.pin && kind !== 'budget') {
        console.error('--pin works only with aidrian lint budget');
        return 1;
      }
      const project = projectAt(path.resolve(values.project ?? '.'));
      const config = commandConfig(project);
      const { buckets, errors, indexErrors, indexed } = loadKnowledge(project);
      if (values.pin) return pinBudget(project, config.knowledge.budgets, buckets, errors);
      const at = (rel) => path.join(project.root, rel);
      const runs = {
        skills: () => lintSkills(dirs.length ? dirs : projectFolders('skills').map(at), config.skills),
        agents: () => lintAgents(dirs.length ? dirs.map(namedFolder) : projectAgentFolders().map(({ folder, models }) => ({ dir: at(folder), models })), config.skills),
        paths: () => lintPaths(project.root, values.staged),
        // An index that did not load is reported as what it is, never as docs that are gone: a budget read off a partial
        // index would name pins to drop that the unread bucket still indexes. `aidrian check` reports the same errors.
        // Only the index errors, so a folder with no project folder still lints its default budget, as it did before,
        // and a setting of the local file that has nothing to do with the indexes never silences a doc over its budget.
        budget: () => {
          const budget = checkBudgets(project.root, buckets, config.knowledge.budgets, { complete: indexed });
          return { ...budget, problems: [...indexErrors, ...budget.problems] };
        },
        terms: () => lintTerms(project, config, values.staged, values.rule ?? null),
        review: () => lintReview(project, config),
        personas: () => lintPersonas(project, buckets),
      };
      const results = (kind ? [kind] : KINDS).map((name) => [name, runs[name]()]);
      for (const [name, { problems, warnings = [], summary }] of results) {
        if (warnings.length) console.error(warnings.map((warning) => `${name}: warning: ${warning}`).join('\n'));
        if (problems.length) console.error(problems.map((problem) => `${name}: ${problem}`).join('\n'));
        else console.log(`${name}: ${summary}`);
      }
      return results.some(([, { problems }]) => problems.length) ? 1 : 0;
    },
  },
};

// Rewrites knowledge.budgets.baseline in the team's config.json to the docs over budget now, at their sizes, and removes
// the key when no doc is over. Under "warn" it pins every such doc, to adopt "fail"; under "fail" it only lowers and drops
// pins, so a run never lets a new doc off: pinning one then is a hand edit to config.json the Human sees in review.
// It refuses while an index has an error, since a bucket it could not read would lose its pins, and it pins only the
// team's buckets: a local source is one developer's, at a path no one else has.
function pinBudget(project, budgets, buckets, errors) {
  if (errors.length) {
    console.error(`budget: --pin changes nothing while the knowledge indexes have errors:\n${errors.join('\n')}`);
    return 1;
  }
  const { enforce, baseline } = budgets;
  const current = checkBudgets(project.root, buckets.filter((bucket) => bucket.source === null), budgets).pins;
  const pins = enforce === 'fail'
    ? Object.fromEntries(Object.entries(current).filter(([doc]) => Object.hasOwn(baseline, doc)).map(([doc, bytes]) => [doc, Math.min(bytes, baseline[doc])]))
    : current;
  const left = Object.keys(current).filter((doc) => !Object.hasOwn(pins, doc) || current[doc] > pins[doc]);
  const file = path.join(project.root, project.paths.config);
  const config = readJson(project.root, project.paths.config, []);
  if (!isObject(config)) {
    console.error(`budget: cannot read ${project.paths.config}: run aidrian check`);
    return 1;
  }
  const written = isObject(config.knowledge?.budgets) ? { ...config.knowledge.budgets } : {};
  const before = JSON.stringify(written.baseline ?? {});
  if (Object.keys(pins).length) written.baseline = pins;
  else delete written.baseline;
  config.knowledge = { ...(isObject(config.knowledge) ? config.knowledge : {}), budgets: written };
  if (!Object.keys(written).length) delete config.knowledge.budgets;
  if (!Object.keys(config.knowledge).length) delete config.knowledge;
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  const count = Object.keys(pins).length;
  const changed = JSON.stringify(pins) === before ? 'unchanged' : 'rewritten';
  console.log(`budget: ${count} doc${count === 1 ? '' : 's'} pinned in ${project.paths.config} knowledge.budgets.baseline, ${changed}`);
  if (left.length) console.error(`budget: knowledge.budgets.enforce is "fail", so --pin adds and raises no pin; still over budget: ${left.join(', ')}`);
  return left.length ? 1 : 0;
}

export function lintSkills(dirs, { descriptionChars, listingBytes }) {
  const problems = [];
  const warnings = [];
  const move = 'move detail into references/, steps/, or modes/ files that SKILL.md names';
  let bytes = 0;
  let count = 0;
  for (const dir of dirs.filter(isDirectory)) {
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'SKILL.md');
      if (!isFile(file)) continue;
      count += 1;
      const size = statSync(file).size;
      if (size >= SKILL_CUT_BYTES) problems.push(`${file}: ${size} bytes; Codex cuts a SKILL.md at ${SKILL_CUT_BYTES}, so ${move}`);
      else if (size > SKILL_WARN_BYTES) warnings.push(`${file}: ${size} bytes, near Codex's ${SKILL_CUT_BYTES}-byte cut; ${move}`);
      const meta = frontmatter(readFileSync(file, 'utf8'));
      const description = checkDescription(meta, file, descriptionChars, problems);
      if (description === null) continue;
      if (meta['disable-model-invocation'] === 'true' && meta['user-invocable'] === 'false') {
        problems.push(`${file}: disable-model-invocation true and user-invocable false leave nobody able to run it`);
      }
      bytes += Buffer.byteLength(meta.name ?? name) + Buffer.byteLength(description);
    }
    for (const name of readdirSync(dir, { recursive: true }).filter((each) => String(each).endsWith('.md')).sort()) {
      const file = path.join(dir, String(name));
      if (isFile(file)) problems.push(...amendAsks(file, readFileSync(file, 'utf8')));
    }
  }
  if (bytes > listingBytes) {
    problems.push(`the ${count} skills list ${bytes} bytes of names and descriptions; the limit is skills.listingBytes, ${listingBytes}`);
  }
  return { problems, warnings, summary: `${count} skills, ${bytes} of ${listingBytes} listing bytes` };
}

// `folders` is a folder path, which is held to the declared agent vocabulary, or { dir, models }, a folder with the
// model vocabulary its own host declares (lib/hosts/index.mjs projectAgentFolders). A folder whose host takes free text
// for a model declares `model: null`, and then only the description limit and the amend asks apply: that host takes a
// role's ID from the file name, so a definition there carries no `name`, and its models are `provider/model`, which
// this vocabulary does not hold. Judging one host's folder by another's would make a false problem of every definition
// a sync writes there.
export function lintAgents(folders, { descriptionChars }) {
  const problems = [];
  let count = 0;
  for (const { dir, named } of folders.map(folderOf).filter(({ dir }) => isDirectory(dir))) {
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.md')).sort()) {
      const file = path.join(dir, name);
      count += 1;
      const text = readFileSync(file, 'utf8');
      const meta = frontmatter(text);
      if (checkDescription(meta, file, descriptionChars, problems) === null) continue;
      if (named) problems.push(...agentFields(meta, file, name));
      problems.push(...amendAsks(file, text));
    }
  }
  return { problems, summary: `${count} agents` };
}

// A folder to lint and whether its host names the models and efforts a definition there may ask for.
const folderOf = (each) => (typeof each === 'string' ? { dir: each, named: true } : { dir: each.dir, named: Array.isArray(each.models?.model) });

// A folder named on the command line, read as the host folder it is: a path that resolves to one host's own project
// agents folder is held to that host's vocabulary, the same as the default run holds it. Without this, the documented
// `aidrian lint agents .opencode/agents` would make a problem of every definition `aidrian agents sync --opencode`
// writes there, since a file that passes the default lint must pass the targeted one.
function namedFolder(dir) {
  const resolved = path.resolve(dir);
  const host = projectAgentFolders().find(({ folder }) => resolved.endsWith(`${path.sep}${folder.split('/').join(path.sep)}`));
  return host ? { dir, models: host.models } : dir;
}

// The problems of the fields only a host with a declared vocabulary has: the name, the model and the effort.
function agentFields(meta, file, name) {
  const problems = [];
  if (meta.name !== name.slice(0, -3)) problems.push(`${file}: name must be "${name.slice(0, -3)}", the file name`);
  if (meta.model !== undefined && !MODELS.has(meta.model) && !/^claude-[a-z0-9.-]+$/.test(meta.model)) {
    problems.push(`${file}: model "${meta.model}" is not one of ${[...MODELS].join(', ')}, or a claude-* model id`);
  }
  if (meta.effort !== undefined && !EFFORTS.has(meta.effort)) problems.push(`${file}: effort "${meta.effort}" is not one of ${[...EFFORTS].join(', ')}`);
  return problems;
}

export function lintPaths(root, staged = false) {
  // A command, not a hook: listing a large repository's files may take longer than a hook's git call may.
  const list = (args) => {
    const { status, stdout } = runGit(args, root, { timeout: 0 });
    return status === 0 ? stdout.split('\0').filter((file) => file && !BINARY.test(file)) : null;
  };
  // Untracked, non-ignored files are the next commit's candidates, so the full check reads them too.
  const lists = staged
    ? [list(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])]
    : [list(['ls-files', '-z']), list(['ls-files', '--others', '--exclude-standard', '-z'])];
  if (lists.includes(null)) return { problems: [`git ${staged ? 'diff' : 'ls-files'} failed in ${root}`], summary: '' };
  const problems = [];
  for (const file of lists.flat()) {
    const text = staged ? stagedText(root, file) : workingText(root, file);
    if (text === null || text.includes('\0')) continue; // an unreadable file holds nothing to report
    text.split('\n').forEach((line, index) => {
      if (PERSONAL_PATH.test(line)) problems.push(`${file}:${index + 1}: a personal home folder: ${line.trim().slice(0, 120)}`);
    });
  }
  const counted = staged ? `${lists[0].length} staged` : `${lists[0].length} tracked and ${lists[1].length} untracked`;
  return { problems, summary: `no personal paths in ${counted} files` };
}

// `only`, a rule id, runs that rule alone: the way to read a new rule's hits at `warn` before it blocks.
export function lintTerms(project, config, staged = false, only = null) {
  const terms = loadTerms(project, config);
  if (terms === null) return { problems: [], summary: 'off (config.json terms.file is null)' };
  if (terms.errors.length) return { problems: terms.errors, summary: '' };
  const rules = only === null ? terms.rules : terms.rules.filter((rule) => rule.id === only);
  if (only !== null && !rules.length) return { problems: [`no rule "${only}" in ${terms.file}`], summary: '' };
  const args = staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--relative'] : ['ls-files', '-z'];
  const { status, stdout } = runGit(args, project.root, { timeout: 0 });
  if (status !== 0) return { problems: [`git ${args[0]} failed in ${project.root}`], summary: '' };
  const problems = [];
  const warnings = [];
  let files = 0;
  for (const file of stdout.split('\0').filter((name) => name && !BINARY.test(name))) {
    // Paths are relative to the project, which may sit below the repository root: `:./` reads the index from there.
    const text = staged ? stagedText(project.root, `./${file}`) : workingText(project.root, file);
    if (text === null || text.includes('\0')) continue;
    files += 1;
    for (const hit of scanLines(numbered(text), file, rules, { text, code: false })) (hit.severity === 'block' ? problems : warnings).push(formatHit(file, hit));
  }
  return { problems, warnings, summary: `no banned terms in ${files} ${staged ? 'staged' : 'tracked'} files (${rules.length} rules)` };
}

// Whether the mention `mention` in `line`, backticks removed, is directly prohibited. A prohibition that is itself
// negated, as in "does not block" or "do not avoid", permits the amend.
function prohibited(line, mention) {
  const before = PROHIBITS_BEFORE.exec(line.slice(0, mention.index));
  if (before) return !NEGATED.test(line.slice(0, before.index));
  const after = line.slice(mention.index + mention[0].length);
  return PROHIBITS_AFTER.test(after);
}

// Each line of `text` that asks for an amend, as a problem naming `file` and the line.
export function amendAsks(file, text) {
  return String(text).split('\n').map((line) => line.replaceAll('`', '')).flatMap((line, index) => (AMEND_LINE.test(line) && [...line.matchAll(AMEND)].some((mention) => !prohibited(line, mention))
    ? [`${file}:${index + 1}: asks for \`git commit --amend\`, which the git-amend hook refuses; ask for a new commit on the branch instead, which a squash merge folds in, or write a prohibition directly, as "never \`git commit --amend\`"`]
    : []));
}

function workingText(root, file) {
  try {
    return readFileSync(path.join(root, file), 'utf8');
  } catch {
    return null;
  }
}

// The file as the index holds it, which is what a commit takes: a later unstaged edit or deletion does not change it.
function stagedText(root, file) {
  const { status, stdout } = runGit(['show', `:${file}`, '--'], root, { maxBuffer: STAGED_MAX_BYTES, timeout: 0 });
  return status === 0 ? stdout : null;
}

// The checked description of an agent or skill, or null after adding the problem.
function checkDescription(meta, file, limit, problems) {
  if (meta === null) {
    problems.push(`${file}: no YAML frontmatter`);
    return null;
  }
  const decoded = decodeScalar(meta.description ?? '');
  const problem =
    meta.description === undefined ? 'no description'
      : decoded.problem ? `description is not a one-line YAML string: ${decoded.problem}`
      : meta.descriptionContinues ? 'description continues on another line, which hides its length; keep it on one line'
      : decoded.value.trim() === '' ? 'description is empty'
      : decoded.value.length > limit ? `description is ${decoded.value.length} characters; the limit is ${limit}`
      : null;
  if (problem) problems.push(`${file}: ${problem}`);
  return problem ? null : decoded.value;
}

// The frontmatter readers moved to lib/frontmatter.mjs, which a project agent's definition is read through too
// (lib/hosts/opencode-agent-files.mjs). Re-exported here, so every importer of this module is unchanged.
export { decodeScalar, frontmatter };
