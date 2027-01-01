// Finds a project and its project folder: `.aidrian/` at the project root, or the folder the committed root file
// `.aidrian.json` names. This is the only file that knows those names; every other file asks it for paths.
// docs/project-folder.md describes the folder, the git-ignored `.aidrian.local.json` that adds local knowledge sources,
// personal model choices, personal names, personal telemetry settings, personal decision settings, and the machine's
// auto-merge, background handoff, and product feedback choices, and the machine-local state folder outside the repository.

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';

import { anchorReaders, RECORDED_SWITCHES } from './attempt-clone.mjs';
import { loadConfig, pluginRepository } from './config.mjs';
import { localForgeTokenKeychain, splitUnknownKeys } from './config-local.mjs';
import { foldPath, insidePath, isDirectory, isFile, isObject, isWithin, joinedInside, knownFields, quoteName, readJson } from './fs.mjs';
import { checkoutRoots, mainRoot, readOriginUrl, readPrefix, readRemoteUrls, repositoryCheckouts, runGit, withoutPathspecSettings } from './git.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { stateRoot } from './state-root.mjs';
import { readUnattendedMark } from './unattended-mark.mjs';

// The readers an attempt clone's link is anchored with (lib/attempt-clone.mjs): the session the host names, its
// unattended mark, and the state folders the project at a main checkout names, its state.dir as the environment and as
// the user's own home resolve it. Given here, where every command and hook loads them, so attempt-clone.mjs, which
// lib/git.mjs loads, imports no local module. Each is called only when a link is read, never on load.
anchorReaders({
  sessionOf: (env) => sessionIdentity(env).session,
  readMark: (session, options) => readUnattendedMark(session, options),
  namedStates(main, { env, home } = {}) {
    const project = findProject(main);
    if (!project) return [];
    const reads = [() => stateDir(project, { env }), () => defaultStateDir(project, home ? { home } : {})];
    return reads.flatMap((read) => {
      try {
        return [read()];
      } catch {
        return [];
      }
    });
  },
});

const DEFAULT_DIR = '.aidrian';
const OVERRIDE = '.aidrian.json';
// The machine's own git-ignored settings file, which other modules name through LOCAL_FILE.
const LOCAL = '.aidrian.local.json';
export const LOCAL_FILE = LOCAL;
// config.json in the default project folder, where a checkout looks when its `.aidrian.json` names no usable folder.
export const DEFAULT_CONFIG = `${DEFAULT_DIR}/config.json`;
// A git read with runGit's own options.
const defaultRead = () => undefined;
// The changed files that keep auto-merge off, in any case (lib/pr-auto-merge.mjs): what instructs an AI session, and
// what decides CI's verdict, and this plugin's own code that decides auto-merge, so the gate never approves a change to
// itself. Not configurable. What instructs an AI session is every host's, not one host's: HOST_NAMES and HOST_PATHS.
// The knowledge docs the start hook loads differ per project, so the gate reads them from the default branch beside this
// list (pr-auto-merge.mjs startDocs). Under plugins/aidrian/: bin/; the module each bin/ script starts (lib/cli.mjs,
// lib/knowledge-cli.mjs), `aidrian pr` (lib/pr.mjs), the gate, the review that writes its record, every hook that
// hooks.json runs, and every module and data file those load (test/auto-merge-guard.test.mjs walks them and fails on a
// load it cannot follow); the agents that review, as generated and as sources; the skills with every reference and step
// file they tell a session to read; the Codex install; the OpenCode bridge (opencode/) and the package manifest that
// names it (package.json, at the plugin folder's top only); and the plugin manifests. The modules behind the other `aidrian`
// subcommands, such as check.mjs, lint.mjs, worktree.mjs, and report-*.mjs, are not guarded, except project-run.mjs,
// project-run-cli.mjs, project-run-gate.mjs, project-run-guard.mjs, project-recheck.mjs, and project-stops.mjs: they decide
// which session may start a project run, which issue it starts, which session records its result, when a halt lifts,
// and what an issue whose merge stopped does, so a pull request that auto-merged itself cannot change them.
// At the repository root: the marketplace manifests that install the plugin, and the optional `aidrian-mod`
// plugin's folder, `plugins/aidrian-claude-mod/`, whole, since it picks and runs the aidrian binary.
const GUARDED_LIB = [
  'agent-gates', 'agent-models', 'attempt-clone', 'attribution', 'audit-import', 'audits', 'banned-terms', 'bin-command', 'bounded-regexp', 'brief-markers', 'check-names',
  'check-runs', 'child-send-backs', 'clean-text', 'cli', 'closing-words', 'code-words', 'command-args', 'config', 'config-committed', 'config-defaults', 'config-guard',
  'config-local', 'config-merge', 'config-schema', 'config-tracker', 'config-types', 'config-version', 'confine-guard', 'continuation', 'deadline', 'decisions',
  'delivery-check', 'dispatch-log', 'dispatch-owed', 'dispatch-rows', 'drop-file', 'feedback-handover', 'feedback-record', 'finding-disposition', 'foreground-dispatch', 'fs', 'full-autonomy', 'gate-snapshot', 'git', 'git-answers',
  'git-push', 'glob-links', 'guard-receipt', 'handoff-continue', 'handoff-guard', 'handoff-markers', 'handoff-sections', 'hidden-text', 'hook-attempt-warning', 'hook-deny', 'hook-io', 'hook-result', 'hooks-path', 'index-edits', 'issue-forge-guard', 'issue-push-checkout',
  'jsonl', 'knowledge', 'knowledge-cli', 'lesson-inbox', 'lesson-signals', 'linked-checkout', 'main-commits', 'markdown-prose', 'markdown-sections', 'markdown-wrap',
  'merge-consent', 'merge-narrowings', 'model-prices', 'names', 'names-reminder', 'override-guard', 'package-runner', 'personas', 'plugin-manifest', 'pr', 'pr-auto-merge', 'pr-auto-merge-docs', 'pr-auto-merge-verdicts', 'pr-await-review', 'pr-checks', 'pr-diff',
  'pr-product-feedback', 'pr-ready-wait', 'pr-resolve', 'pr-signoff-status', 'project', 'project-checkpoint', 'project-confine', 'project-decision', 'project-decision-store', 'project-feedback', 'project-forge-holds', 'project-full-auto', 'project-human-merges', 'project-issue-text', 'project-kept', 'project-kept-budget', 'project-kept-classifier', 'project-kept-files', 'project-limit', 'project-linger', 'project-pause', 'project-preflight', 'project-recheck', 'project-recovery-choice', 'project-recovery-policy', 'project-registries', 'project-report',
  'project-result', 'project-run', 'project-run-cli', 'project-run-gate', 'project-run-guard', 'project-run-policy', 'project-runners', 'project-setup-doc', 'project-start', 'project-start-row', 'project-stops', 'project-token', 'project-tree', 'project-trust', 'project-unattended-start', 'push-preflight',
  'readiness', 'remotes', 'resume-tokens', 'review-dispatch', 'review-gate', 'run-driver', 'session-folder', 'session-length', 'session-links', 'session-links-writer', 'session-origins',
  'session-prs', 'session-rows', 'session-start-gate', 'shell-init', 'shell-lex', 'solo', 'state-root', 'stop-announce', 'stop-handback', 'stop-history', 'stop-judge-brief', 'stop-review-loop',
  'summary-context', 'terminal-replace', 'terms', 'test-changed', 'test-run', 'tracker-check', 'tracker-guard', 'transcript', 'transcript-actions', 'transcript-guard', 'transcript-lines', 'transcript-prompts', 'unattended-mark', 'unattended-shell',
  'unattended-spelling', 'unattended-write', 'usage', 'wait-advice', 'worktree', 'write-grant',
].join('|');
const GUARDED_PLUGIN = String.raw`bin/|scripts/|hooks/|lib/(?:forges|rules|review|hosts|trackers)/|lib/(?:${GUARDED_LIB})\.(?:mjs|json)$|agents/|codex/|agents-src/|providers/|agent-addons/|skills/|opencode/|package\.json$|(?:\.claude-plugin/)?plugin\.json$`;
// The instruction files AI hosts read by name, at any depth and in any case: AGENTS.md, CLAUDE.md, and GEMINI.md, with
// any infix, such as AGENTS.override.md, which Codex reads first, or CLAUDE.local.md; and AGENT.md, QWEN.md, WARP.md,
// CRUSH.md, and CONVENTIONS.md.
const HOST_NAMES = String.raw`(?:AGENTS?|CLAUDE|GEMINI|QWEN|WARP|CRUSH|CONVENTIONS)(?:\.[^/]+)?\.md`;
// The instruction files and folders AI hosts read by path: Cursor's, Cline's, Windsurf's, and OpenCode's, its `.agents`
// skills folder included, at any depth, since they read nested ones or may; GitHub Copilot's at the repository root or
// the project root.
const HOST_PATHS = String.raw`(?:^|/)(?:\.cursor|\.windsurf|\.clinerules|\.opencode|\.agents)(?:/|$)|(?:^|/)(?:\.cursorrules|\.windsurfrules)$` +
  String.raw`|^\.github/copilot-instructions\.md$|^\.github/instructions(?:/|$)`;
export const GUARDED_PATHS = new RegExp(
  String.raw`(?:^|/)(?:${HOST_NAMES}|SKILL\.md|CODEOWNERS|opencode\.jsonc?|\.aidrian\.json|\.aidrian\.local\.json|\.banned-terms\.local)$` +
    `|${HOST_PATHS}` +
    // A `.claude` folder at any depth, which Claude Code reads in a nested project too; the others at the root.
    String.raw`|(?:^|/)\.claude(?:/|$)|^(?:\.codex|\.aidrian|\.github/workflows|\.github/actions)(?:/|$)` +
    String.raw`|^(?:\.claude-plugin|\.agents/plugins)/marketplace\.json$` +
    `|^plugins/aidrian/(?:${GUARDED_PLUGIN})` +
    String.raw`|^plugins/aidrian-claude-mod/`,
  'iu',
);

// The paths, from the top of the repository, a review trail reads each branch's policy files at for the project folder
// `prefix` (the forge's reviewTrail `paths`): the pointer file, the default folder's config.json, and its knowledge folder.
export const trailPaths = (prefix = '') => ({ pointer: `${prefix}${OVERRIDE}`, config: `${prefix}${DEFAULT_DIR}/config.json`, knowledge: `${prefix}${DEFAULT_DIR}/knowledge` });
// Guarded only in the plugin's own repository (isPluginRepository), from its root: the release script, which runs in the
// release job that holds the write token. Another project's file at that path is its own, and stays unguarded.
export const PLUGIN_REPOSITORY_PATHS = /^scripts\/version\.mjs$/iu;

// The knowledge index folder beside a config.json path, such as one configPathIn located: `<folder>/knowledge`, with the
// same prefix, as openProject's `paths.knowledge` is.
export const knowledgeIn = (configFile) => `${path.posix.dirname(configFile)}/knowledge`;

// The files the gate reads its policy from, as names at any depth and in any case: config.json in a default project
// folder, the pointer file, the local switch, and the default project folder's own entry. pr-auto-merge.mjs refuses them
// even under `github.autoMerge.includeGuardedPaths`, so no pull request edits the policy that judges the next one, unless
// `github.autoMerge.includePolicyFiles` counts too, the team's acceptance of that risk on both branches; with the first
// key off, GUARDED_PATHS decides. A folder `.aidrian.json` names is no fixed name, so the gate also refuses the exact
// paths it read on each branch (pr-auto-merge.mjs branchPolicies). Not configurable.
export const POLICY_PATHS = /(?:^|\/)(?:\.aidrian\/config\.json|\.aidrian\.json|\.aidrian\.local\.json|\.aidrian)$/iu;

// The paths that produce CI's verdicts, from the top of the repository or from a project root: the forge's workflow
// folder and the actions a workflow calls. A guarded path (GUARDED_PATHS) like any other, and the one kind
// `github.autoMerge.includeGuardedPaths` never lifts, carved out exactly as POLICY_PATHS is (pr-auto-merge.mjs
// pathsProblem, and the merge guard through it): every check conclusion the gate trusts is emitted by these files, so a
// pull request that rewrites them and merges on the green it wrote for itself is its own witness. The carve-out refuses
// a change to a workflow or an action under those folders, and nothing else: every other path the lift releases, such
// as a `SKILL.md` or an instruction file, still merges under it. It covers the files that define the checks, never the
// commands those checks run: a workflow job that executes the repository root's `package.json` scripts or `scripts/`
// files leaves those paths outside both this carve-out and GUARDED_PATHS, which holds the plugin folder's own `scripts/`
// and `package.json` alone, so no setting of `includeGuardedPaths` protects that chain (docs/config.md#auto-merge).
// Not configurable, by no key and on no branch.
export const WORKFLOW_PATHS = /^\.github\/(?:workflows|actions)(?:\/|$)/iu;

// Whether `file`, from the top of the repository or from a project root, is a workflow path (WORKFLOW_PATHS), as it is
// or by its fold, as isGuardedPath asks it of a guarded path.
export const isWorkflowPath = (file) => WORKFLOW_PATHS.test(file) || WORKFLOW_PATHS.test(foldPath(file));

// The fold every guard compares a refused path by, defined in fs.mjs, so the host adapters use it without this module.
export { foldPath };

// Whether `file` is a guarded path (GUARDED_PATHS), as it is or by its fold. Every guard asks this, never the pattern
// itself (test/auto-merge-guard.test.mjs).
export const isGuardedPath = (file) => GUARDED_PATHS.test(file) || GUARDED_PATHS.test(foldPath(file));

// The most folders a path may lie below, and the most bytes it may take, for the spelling rule to judge it.
const [PATH_DEPTH, PATH_BYTES] = [64, 4096];

// The one spelling rule, for `names`, the paths the harness holds by their exact spelling, a folder's with a trailing
// `/`: (file) => why `file` is one of them in another spelling, or null. That is when its fold (foldPath) is a name's,
// a file's in a folder name, or a folder's that holds a name, and either its own spelling is none of them or two
// spellings share that fold; or when it is a guarded path (isGuardedPath) by its fold alone. Each path is folded once, a
// part at a time: a path's fold is its parts' folds joined by `/`, so each folder's fold is a join of the first parts'. A disk that ignores case or
// Unicode form reads it as that name, so the rule refuses each such path wherever the harness reads one.
export function spellingRule(names) {
  const [files, folders, parents] = [new Map(), new Map(), new Map()];
  const add = (map, exact) => map.set(foldPath(exact), new Set([...(map.get(foldPath(exact)) ?? []), exact]));
  for (const name of names) {
    const exact = name.replace(/\/$/u, '');
    add(name.endsWith('/') ? folders : files, exact);
    exact.split('/').slice(0, -1).forEach((_, at, parts) => add(parents, parts.slice(0, at + 1).join('/')));
  }
  const line = (file, spellings) => `${JSON.stringify(file).slice(0, 200)} is ${JSON.stringify([...spellings].find((each) => each !== file) ?? file).slice(0, 200)} in another spelling, which a disk that ignores case or Unicode form reads as the same path`;
  const other = (map, key, spelled) => {
    const spellings = map.get(key);
    return spellings && (spellings.size > 1 || !spellings.has(spelled)) ? spellings : null;
  };
  return (file) => {
    // A path past these bounds is refused before it is folded, never judged in part.
    if (Buffer.byteLength(file) > PATH_BYTES || file.split('/').length > PATH_DEPTH + 1) return `${JSON.stringify(file.slice(0, 200))} is deeper than ${PATH_DEPTH} folders or longer than ${PATH_BYTES} bytes, which no guard judges`;
    const parts = file.split('/');
    const foldedParts = parts.map(foldPath);
    const folded = foldedParts.join('/');
    let at = other(files, folded, file) ?? other(parents, folded, file) ?? other(folders, folded, file);
    for (let end = 1; !at && end < parts.length; end += 1) at = other(folders, foldedParts.slice(0, end).join('/'), parts.slice(0, end).join('/'));
    if (at) return line(file, at);
    return isGuardedPath(file) && !GUARDED_PATHS.test(file) ? `${JSON.stringify(file).slice(0, 200)} is a guarded path in another spelling, which a disk that ignores case or Unicode form reads as one` : null;
  };
}

// spellingRule's answer for one path.
export const spellingProblem = (file, names) => spellingRule(names)(file);

// Whether `file`, from the top of the repository, is a policy file: a POLICY_PATHS name, or one of `policyFiles`, the
// paths pr-auto-merge.mjs branchPolicies read the gate's policy from, as a config.json a pointer file relocates, each by
// its fold (foldPath).
export const isPolicyPath = (file, policyFiles = []) => policyRule(policyFiles)(file);

// isPolicyPath for one list `policyFiles`, folded once, for a caller that judges many paths against it.
export function policyRule(policyFiles = []) {
  const folds = new Set(policyFiles.filter((each) => typeof each === 'string').map(foldPath));
  return (file) => {
    const folded = foldPath(file);
    return POLICY_PATHS.test(folded) || folds.has(folded);
  };
}

// The project at or above `start`: the nearest folder that has `.aidrian.json` or `.aidrian/config.json`. Null when none.
// In a git checkout the search stops at its top folder, so a worktree whose branch has no project folder has no project,
// even inside a main checkout that has one. Outside git it goes on to the file-system root.
// Every hook starts here, some on every tool call: with no project folder above `start` it runs no git, and with one it
// runs git once, for the checkout's top folder and its main checkout together, and once more when the local auto-merge
// switch is on, to ask whether git tracks that file. `read`, when given, gives the options of each of those reads, as
// stateDir's does, for a caller under a deadline.
export function findProject(start, read) {
  const from = path.resolve(start);
  const found = nearestFolder(from);
  if (found === null) return null;
  let probe = from;
  while (!isDirectory(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const roots = checkoutRoots(probe, typeof read === 'function' ? read() : undefined);
  if (roots !== null) {
    for (let dir = from; ; dir = path.dirname(dir)) {
      if (outside(dir, roots.current)) return null;
      if (dir === found) break;
    }
  }
  return openProject(found, roots, read);
}

// The nearest folder at or above `dir` that has `.aidrian.json` or `.aidrian/config.json`, or null.
function nearestFolder(dir) {
  for (;;) {
    if (isFile(path.join(dir, OVERRIDE)) || isFile(path.join(dir, DEFAULT_DIR, 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Whether `dir`, symlinks resolved, lies outside the folder `top`, which git reports with symlinks resolved. A folder
// that does not exist holds no project and is never outside: the search goes on to its parent.
function outside(dir, top) {
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return false;
  }
  return !isWithin(top, real);
}

// What a command prints when no project is at or above `start`. In a linked git worktree whose main checkout has a
// project folder at the same place, the worktree was made before that folder reached its base branch, so `aidrian init`
// would be the wrong advice: the worktree needs remaking, or the default branch merged in.
export function noProjectMessage(start) {
  const where = `no project folder at or above ${start}`;
  const roots = checkoutRoots(start);
  if (roots && roots.main !== roots.current) {
    const main = findProject(path.join(roots.main, path.relative(roots.current, realPath(start))));
    if (main) {
      const branch = loadConfig(main).config.git.defaultBranch;
      return `${where}: this worktree was created before ${main.dir}/ was committed and pushed; recreate it or merge ${branch}`;
    }
  }
  return `${where}; run aidrian init`;
}

// The project at or above `start`, or one rooted at `start` that has no folder yet. For commands that work either way.
export function projectAt(start) {
  return findProject(start) ?? openProject(path.resolve(start));
}

// The project rooted at `root`, whether or not its folder exists yet:
// { root, dir, paths, sources, checkouts, localModels, localNames, localTelemetry, localAgents, localReview, localDecisions,
// localAutoMerge, localUnattendedWaiver, localReviewApprovals, localHandoffBackground, localHandoffMaxTokens, localFullAutonomy,
// localFeedbackAuto, localForgeTokenKeychain, top, errors, warnings, unreadable }. `top` is the top folder of the checkout `root` is in, or
// null outside git.
// `dir` and every path are POSIX-style and relative to `root`. `sources` lists where knowledge indexes are read from:
// the project folder first, then each local source. `checkouts` is `root`, then, when it is in a git worktree, the same
// folder in the main checkout. `localModels`, `localNames`, `localTelemetry`, `localAgents`, `localReview`, and
// `localDecisions` are the `models`, `names`, `telemetry`, `agents`, `review`, and `decisions` values of
// `.aidrian.local.json`, as written; config.mjs checks them. `localAutoMerge`
// is its `github.autoMerge`: "on" or "off", checked here, "unset" when no file sets it, and "off" for a file with an error; the team's
// ceiling still decides (resolveAutoMerge). `localUnattendedWaiver` is its `github.unattendedWaiver`, read the same way,
// where "unset" is off unless the base branch's `solo` turns it on (config-local.mjs machineSwitch): the team's
// `github.unattendedWaiver.allow` still decides (resolveUnattendedWaiver). `localUnattendedSignoff` and
// `localHandoffBackground` follow `solo` the same way when unset, and so does `localFullAutonomy`, its `autonomy.full`,
// under the team's `autonomy.full.allow` (lib/full-autonomy.mjs).
// `localReviewApprovals` is its `reviewApprovals`, read the same way: "on" or
// "off", "unset" when no file sets it; the team's `review.approvals.allow` still decides (lib/review/approvals.mjs).
// `localHandoffBackground` is its `handoff.background`, read the same way; the base branch's session.handoff still
// decides (lib/handoff-continue.mjs backgroundGate). `localHandoffMaxTokens` is the main checkout's `handoff.maxTokens`, a
// whole number of 0 or more that config.mjs puts over the team's session.handoff.maxTokens, or undefined when unset or
// unusable (mainHandoffMaxTokens), so the team's value holds.
// `localFeedbackAuto` is the main checkout's `review.productFeedback.auto`: true or false, or undefined when unset or
// unusable (mainFeedbackAuto), so the team's value holds. `localForgeTokenKeychain` is the main checkout's
// `projectRun.forgeTokenKeychain`, `{ service, account }`, or null (config-local.mjs localForgeTokenKeychain, mainKeychain). `errors` lists the problems in the root files; a broken
// `.aidrian.json` leaves the default folder in place, and a broken local source is left out. `warnings` lists each key
// of the local file this plugin does not read, which is ignored (config-local.mjs splitUnknownKeys).
// `unreadable` names each of `.aidrian.json` and `.aidrian.local.json` that is there but whose settings are not in force,
// because it could not be read or names no usable folder: from `root`, or absolute when it is in the main checkout.
// `roots` is git's checkoutRoots for a folder in the same checkout, when the caller already asked; null outside git.
// `read`, when given, gives the options of each git read the local file takes, as findProject's does.
export function openProject(root, roots, read) {
  const errors = [];
  const warnings = [];
  const unreadable = [];
  const dir = folderDir(root, errors, unreadable);
  const paths = { config: `${dir}/config.json`, knowledge: `${dir}/knowledge`, local: LOCAL };
  const found = roots === undefined ? safeRoots(root, read) : roots;
  const checkouts = checkoutsOf(root, found);
  const local = cloneLocal(found, checkouts, { errors, warnings }, unreadable, read);
  const sources = [{ label: dir, base: root, index: paths.knowledge, local: false }, ...local.sources];
  return {
    root,
    dir,
    paths,
    sources,
    checkouts,
    localModels: local.models,
    localNames: local.names,
    localTelemetry: local.telemetry,
    localAgents: local.agents,
    localReview: local.review,
    localDecisions: local.decisions,
    localAutoMerge: local.autoMerge,
    localUnattendedWaiver: local.unattendedWaiver,
    localReviewApprovals: local.reviewApprovals,
    localUnattendedSignoff: local.unattendedSignoff,
    localHandoffBackground: local.handoffBackground,
    localHandoffMaxTokens: local.handoffMaxTokens,
    localFullAutonomy: local.fullAutonomy,
    localFeedbackAuto: local.feedbackAuto,
    localForgeTokenKeychain: local.forgeTokenKeychain ?? null,
    // The top folder of the checkout `root` is in, as git reports it, from the read the checkouts came from: no git call more.
    top: found?.current ?? null,
    // A confined attempt's recorded switches: whether git tracked no local file in the main checkout at the start, which
    // mayFollowTeamDefault answers with, since this process cannot ask git there. The start row records a switch "unset"
    // only then (project-run-gate.mjs recordedMachine), and the answer is asked only for an unset switch.
    ...(found?.attempt?.machine ? { recordedFollow: Object.values(found.attempt.machine).includes('unset') } : {}),
    // Where this machine's switches are read, as a refusal names it (switchFile).
    switchFile: switchFileOf(found, checkouts),
    errors,
    warnings,
    unreadable,
  };
}

// Every file that sets the project's configuration, as an absolute path, whether or not it exists yet, in each of its
// checkouts: `.aidrian.json`, config.json in the project folder and in the default one, which a missing `.aidrian.json`
// falls back to, and `.aidrian.local.json`.
export function configFiles(project) {
  const names = [OVERRIDE, project.paths.config, `${DEFAULT_DIR}/config.json`, LOCAL];
  return [...new Set(project.checkouts.flatMap((base) => names.map((name) => path.join(base, name))))];
}

// The mode of the entry `commit` holds at exactly `name`, from the project root: '' when it holds none, and null when
// there is no such commit here. The name is a literal path, never pathspec magic such as a leading colon, and only an
// entry at that very path counts. The `:(literal)` magic rather than git's --literal-pathspecs keeps the question one
// whose answer this process keeps (git-answers.mjs). An inherited pathspec setting, such as GIT_LITERAL_PATHSPECS, would
// read that magic as file name text and list nothing, so the read runs without them. Throws as committedConfigFile does.
function committedMode(project, commit, name, git) {
  const options = git() ?? {};
  const listed = runGit(['ls-tree', '-z', commit, '--', `:(literal)${name}`], project.root, { ...options, env: withoutPathspecSettings(options.env) });
  if (listed.status === 128) return null;
  if (listed.status !== 0) throw new Error(`git ls-tree ${commit} -- ${name} failed`);
  const entry = listed.stdout.split('\0').find((line) => line.includes('\t') && line.slice(line.indexOf('\t') + 1) === name);
  return entry ? entry.split(' ')[0] : '';
}

// Whether a mode is a regular file's: a folder, symlink or submodule at a name is no file a reader opens there.
const isFileMode = (mode) => mode === '100644' || mode === '100755';

// The `.aidrian.json` `commit` holds, parsed: undefined when it has none or there is no such commit here, and
// { broken: true } for text that is no JSON or an entry that is no regular file. The commit's own text, with no read of
// this disk: what the working tree holds at that name cannot change the answer.
// Most commits have none, so the commit's own list is asked first: git's answer that a list lacks a name is one this
// process keeps (git-answers.mjs), and its failure to show a missing file is not.
function committedPointer(project, commit, git) {
  const mode = committedMode(project, commit, OVERRIDE, git);
  if (!mode) return undefined;
  if (!isFileMode(mode)) return { broken: true };
  const shown = runGit(['show', `${commit}:./${OVERRIDE}`, '--'], project.root, git());
  if (shown.status !== 0) throw new Error(`git show ${commit}:./${OVERRIDE} failed`);
  try {
    return { raw: JSON.parse(shown.stdout) };
  } catch {
    return { broken: true };
  }
}

// The config.json path, from the project root, that `commit` names through its own `.aidrian.json`, or the default
// folder's when that commit has none; null when its `.aidrian.json` cannot be read, names no usable folder, holds a key
// besides `dir`, or names a folder that commit holds no config.json in, as strictConfigPathIn reads it. A base with
// neither file is the pull request that adopts aidrian, and keeps the default folder. What a working copy's
// `.aidrian.json` says, committed later or never, cannot move a lookup at the base branch. Throws when git does not
// answer, stopped by a timeout or the like, or cannot read a file the commit does have. 128 on the list is git saying
// there is no such commit here. `git` gives each read's options, asked for before each one, so a hook's reads end inside
// the time it has.
export function committedConfigFile(project, commit, git = () => undefined) {
  const pointer = committedPointer(project, commit, git);
  if (pointer === undefined) return `${DEFAULT_DIR}/config.json`;
  if (pointer.broken || unknownPointerKey(pointer.raw) !== undefined) return null;
  const dir = joinedInside('', pointer.raw?.dir);
  // A folder with no config.json would leave a reader on the default folder's stale file, which the pointer retired.
  return dir && isFileMode(committedMode(project, commit, `${dir}/config.json`, git)) ? `${dir}/config.json` : null;
}

// The config.json path a checkout at `commit` opens, as folderDir picks it from that commit's `.aidrian.json`: the default
// folder's when it has none, does not parse, or names no usable folder, and the folder it names otherwise, whatever other
// key it holds and whether that folder has a config.json. For a preflight that must say what that checkout's own hold
// would say; committedConfigFile is the strict read of a commit's policy. Throws as committedConfigFile does.
export function checkoutConfigFileAt(project, commit, git = () => undefined) {
  const pointer = committedPointer(project, commit, git);
  const dir = isObject(pointer?.raw) ? joinedInside('', pointer.raw.dir) : null;
  return `${dir ?? DEFAULT_DIR}/config.json`;
}

// The config path, from the repository top, that the `.aidrian.json` at `<ref>:<prefix>` names, or null when the ref holds
// none or it names no folder inside the project. Read from the ref alone, for a project the working tree no longer has.
export function relocatedConfigAt(ref, prefix, cwd) {
  const shown = runGit(['show', `${ref}:${prefix}${OVERRIDE}`, '--'], cwd);
  if (shown.status !== 0) return null;
  try {
    const dir = joinedInside('', JSON.parse(shown.stdout)?.dir);
    return dir ? `${prefix}${dir}/config.json` : null;
  } catch {
    return null;
  }
}

function folderDir(root, errors, unreadable) {
  if (!isFile(path.join(root, OVERRIDE))) return DEFAULT_DIR;
  const raw = readJson(root, OVERRIDE, errors);
  if (!raw) {
    unreadable.push(OVERRIDE);
    return DEFAULT_DIR;
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'dir') errors.push(`${OVERRIDE}: unknown key "${key}"`);
  }
  const dir = insidePath(root, '', raw.dir);
  if (dir) return dir;
  errors.push(`${OVERRIDE}: "dir" must be a relative folder inside the project`);
  unreadable.push(OVERRIDE);
  return DEFAULT_DIR;
}

// The path of config.json in a tree that is not checked out, such as a base branch read through GitHub. `read(file)`
// returns the text of `file` at the tree's root, or null when the tree has none, and may throw. As openProject does, a
// missing or broken `.aidrian.json` keeps the default folder; the working copy's `.aidrian.json` is never read.
export function configPathIn(read) {
  const text = read(OVERRIDE);
  let raw = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {}
  return `${(isObject(raw) ? joinedInside('', raw.dir) : null) ?? DEFAULT_DIR}/config.json`;
}

// Only `dir` belongs in the pointer, as a checkout's own read holds it (folderDir): the first other key of the parsed
// `.aidrian.json` `raw`, or undefined.
const unknownPointerKey = (raw) => (isObject(raw) ? Object.keys(raw).find((key) => key !== 'dir') : undefined);

// configPathIn for a reader that must not fall back to the default folder: an `.aidrian.json` that is there but does not
// parse, names no usable folder, or names one with no config.json throws. No `.aidrian.json` is still the default folder.
export function strictConfigPathIn(read) {
  const text = read(OVERRIDE);
  if (text === null) return `${DEFAULT_DIR}/config.json`;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${OVERRIDE}: invalid JSON (${error.message})`);
  }
  const unknown = unknownPointerKey(raw);
  if (unknown !== undefined) throw new Error(`${OVERRIDE}: unknown key ${JSON.stringify(unknown)}`);
  const dir = isObject(raw) ? joinedInside('', raw.dir) : null;
  if (!dir) throw new Error(`${OVERRIDE}: "dir" must be a relative folder inside the project`);
  const file = `${dir}/config.json`;
  if (read(file) === null) throw new Error(`${OVERRIDE}: it names ${dir}, which holds no config.json`);
  return file;
}

// `root`, then, when it is in a git worktree, the same folder in the main checkout.
// checkoutRoots for `root`, with the options `read` gives, or null when it is no folder.
function safeRoots(root, read) {
  try {
    return checkoutRoots(root, typeof read === 'function' ? read() : undefined);
  } catch {
    return null;
  }
}

// The local settings of the checkouts `checkouts` whose roots are `roots`: readLocal's, but for a project run's attempt
// clone (lib/attempt-clone.mjs), whose session writes its folder, only the run's main checkout's file counts, the
// clone's own never; and one whose link cannot be read reads every switch off and no decisions, but the machine
// switches and the product feedback opt-out a confined session's start row recorded, each switch lowered by the run's
// machine file the driver's wait writes (attempt-clone.mjs confinedMachine). `read` is readLocal's.
function cloneLocal(roots, checkouts, problems, unreadable, read) {
  if (!roots?.attempt) return readLocal(checkouts, problems, unreadable, read);
  if (roots.unlinked) {
    const machine = roots.attempt.machine ?? {};
    const recorded = Object.fromEntries(RECORDED_SWITCHES.filter((key) => Object.hasOwn(machine, key)).map((key) => [key, machine[key]]));
    return { sources: [], models: undefined, names: undefined, telemetry: undefined, agents: undefined, ...OFF_SWITCHES, ...recorded, feedbackAuto: machine.feedbackAuto };
  }
  return readLocal([checkouts.at(-1)], problems, unreadable, read);
}

// The local file whose switches a project at the checkout `roots` reads, as a refusal names it: the file itself, but in
// a project run's attempt clone, whose own file counts for nothing, the run's main checkout's, by its full path when the
// link is read, else as its start row recorded it and the run's machine file lowered it, or as unreadable.
function switchFileOf(roots, checkouts) {
  if (!roots?.attempt) return LOCAL;
  if (!roots.unlinked) return path.join(checkouts.at(-1), LOCAL);
  return roots.attempt.machine
    ? `${LOCAL} of the project run's main checkout, as this attempt's start row recorded it, lowered by the run's machine.json from the driver's last wait read`
    : `${LOCAL} of the project run's main checkout, which this attempt clone cannot read, so every switch reads off`;
}

function checkoutsOf(root, roots) {
  const main = inMainCheckout(root, roots);
  return main && main !== realpathSync(root) ? [root, main] : [root];
}

// The project's checkouts and every checkout of its repository (lib/git.mjs repositoryCheckouts): what a state folder
// must lie outside of before a session folder or a continuation marker is kept there. A relative `state.dir` of a project
// below the repository root resolves against that root, so the project's own checkouts are not enough. Null when git
// could not list them, so the caller refuses. `read` gives each git call's options.
export function projectCheckouts(project, read) {
  const repository = repositoryCheckouts(project.root, read);
  return repository && [...new Set([...project.checkouts, ...repository])];
}

// Which kind of root file `project.unreadable` names, as `{ pointer, local }`: the pointer to the project folder, which
// decides where the whole configuration is read from, and this machine's own git-ignored file, which only adds to it.
// A caller that must act differently by kind asks here rather than reading the names, which this module alone spells:
// the local file is named from the project root, or absolute when it is the main checkout's (readLocal), and either
// form is the same kind. lib/session-snapshot.mjs asks, because only the pointer can move the state folder.
export function unreadableKinds({ unreadable }) {
  const local = unreadable.filter((file) => path.basename(file) === LOCAL);
  return { pointer: local.length < unreadable.length, local: local.length > 0 };
}

const LOCAL_KEYS = ['sources', 'models', 'names', 'telemetry', 'agents', 'review', 'decisions', 'github', 'reviewApprovals', 'unattendedSignoff', 'handoff', 'projectRun', 'autonomy'];

// `.aidrian.local.json`: { sources, models, names, telemetry, agents, review, decisions, autoMerge, unattendedWaiver, reviewApprovals, feedbackAuto }. A git worktree has no copy of that git-ignored
// file, so it is read from the main checkout then: from the first of `checkouts` that has it. Each source is a folder with
// its own knowledge/ and, optionally, a config.json with `version`. `decisions`, the machine switches (auto-merge, the
// unattended waiver, and review approvals), and `review.productFeedback.auto` come only from the main checkout's file
// (checkouts.at(-1)): a copy a session writes in its own worktree raises nothing, lowers nothing, and never turns merging on.
// Behind such a copy, the main checkout's file gets every check it gets when it is the one loaded, and its errors are
// reported, so a worktree's copy hides none of them. Whether git tracks the main checkout's file is asked once, and only
// when a switch or `review.productFeedback.auto` needs it, with the options `read` gives, as findProject's reads take them.
// `errors` gets every error, and `warnings` every key the plugin does not read (splitUnknownKeys).
function readLocal(checkouts, { errors, warnings }, unreadable, read) {
  const none = { sources: [], models: undefined, names: undefined, telemetry: undefined, agents: undefined, ...UNSET_SWITCHES };
  const holder = checkouts.find((dir) => isFile(path.join(dir, LOCAL)));
  if (!holder) return none;
  const main = checkouts.at(-1);
  const raw = readJson(holder, LOCAL, errors);
  const own = raw && checkedLocal(raw, holder, holder === main);
  if (own) {
    errors.push(...own.problems);
    warnings.push(...own.unknown);
  } else unreadable.push(holder === checkouts[0] ? LOCAL : path.join(holder, LOCAL));
  const mainFile = holder === main ? own : mainLocal(main, errors, warnings);
  let asked = null;
  const tracked = () => (asked ??= localTracked(main, typeof read === 'function' ? read() : undefined)).status;
  const switches = machineSwitches(mainFile, tracked, errors);
  const feedbackAuto = mainFeedbackAuto(mainFile?.raw, tracked, errors);
  const forgeTokenKeychain = mainKeychain(mainFile, tracked, errors);
  const handoffMaxTokens = mainHandoffMaxTokens(mainFile, tracked, errors);
  if (!own) return { ...none, ...switches, feedbackAuto, forgeTokenKeychain, handoffMaxTokens };
  const { models, names, telemetry, agents, review } = raw;
  return { sources: own.sources, models, names, telemetry, agents, review, decisions: mainFile?.raw.decisions, ...switches, feedbackAuto, forgeTokenKeychain, handoffMaxTokens };
}

// Every check of the local file `raw`, read from `dir`, whichever checkout it is in: { raw, sources, autoMerge,
// unattendedWaiver, reviewApprovals, problems, unknown }, with each switch as the file sets it, `problems` every error in
// it, and `unknown` the warning for each key, top-level or in `github`, that this plugin does not read and ignores.
// `handoff.maxTokens` is checked only when `isMain`, the main checkout's file: a worktree's copy of it is never read.
function checkedLocal(raw, dir, isMain) {
  const found = [];
  for (const key of Object.keys(raw)) {
    if (!LOCAL_KEYS.includes(key)) found.push(`${LOCAL}: unknown key ${quoteName(key)}`);
  }
  const sources = localSources(dir, raw, found);
  const autoMerge = localAutoMerge(raw, found);
  const unattendedWaiver = localUnattendedWaiver(raw);
  const reviewApprovals = localReviewApprovals(raw, found);
  const unattendedSignoff = localUnattendedSignoff(raw, found);
  const handoffBackground = localHandoffBackground(raw, found);
  const handoffMaxTokens = isMain ? localHandoffMaxTokens(raw, found) : undefined;
  const fullAutonomy = localFullAutonomy(raw, found);
  const forgeTokenKeychain = localForgeTokenKeychain(raw, found, LOCAL);
  const { errors: problems, warnings: unknown } = splitUnknownKeys(found, LOCAL);
  return { raw, sources, autoMerge, unattendedWaiver, reviewApprovals, unattendedSignoff, handoffBackground, handoffMaxTokens, fullAutonomy, forgeTokenKeychain, problems, unknown };
}

// The main checkout's local file behind a worktree's own copy, through checkedLocal: undefined when there is none, null
// when it cannot be read. Its errors and warnings are added to `errors` and `warnings`, as they are when it is the file loaded.
function mainLocal(main, errors, warnings) {
  if (!isFile(path.join(main, LOCAL))) return undefined;
  const raw = readJson(main, LOCAL, errors);
  if (!raw) return null;
  const file = checkedLocal(raw, main, true);
  errors.push(...file.problems);
  warnings.push(...file.unknown);
  return file;
}

const UNSET_SWITCHES = Object.freeze({ autoMerge: 'unset', unattendedWaiver: 'unset', reviewApprovals: 'unset', unattendedSignoff: 'unset', handoffBackground: 'unset', fullAutonomy: 'unset' });
const OFF_SWITCHES = Object.freeze({ autoMerge: 'off', unattendedWaiver: 'off', reviewApprovals: 'off', unattendedSignoff: 'off', handoffBackground: 'off', fullAutonomy: 'off' });

// This machine's switches, from the main checkout's file as checkedLocal read it: each "unset" when there is no file,
// and "off" when it cannot be read. An error anywhere in the file, a tracked-file one too, reads an unset auto-merge
// "off", so it never follows a team default of "on", and the waiver "off" though it says "on": a wrong local file never
// turns merging on, nor lets a verdict stand in for the Human. A key the plugin does not read is no error: the switches
// resolve as if it were not there, and the check's warning names it.
// `tracked` gives git's status for the question whether it tracks the file (readLocal).
//
// What an error turns off, in one place, because it is decided in four and three documents each restated it wrongly.
// The rule is cumulative, a shared effect plus what the error's own place adds, and an error can sit in four places:
//   1. The file cannot be read or parsed: every switch reads "off" (OFF_SWITCHES above), whatever it holds.
//   2. Git tracks the file: each switch that says on reads "off" and the tracking is itself an error (untrackedSwitch).
//   3. Anywhere the local file's own check finds it (`file.problems` here, plus the `problems` this function
//      collects). SHARED EFFECT: the four unattended switches read "off", whatever they say, and an *unset*
//      `autoMerge` reads "off" too, so an attended session stops following the team's default. On top of that, an
//      error in the `github` group takes `autoMerge` and `unattendedWaiver` even where each is set (localAutoMerge
//      and localUnattendedWaiver return "off" on any group problem, before this function sees a value), and a
//      switch's own bad value takes that switch (its own local* reader returns "off").
//      So exactly two can survive: an explicitly set `autoMerge`, while the error is outside the `github` group, and
//      `reviewApprovals`, while the error is not its own value.
//   4. Only loadConfig finds it, such as a bad `decisions`: nothing reads "off", the shared effect included, since the
//      switches resolve before that check runs. An operator then sees `aidrian check` fail with every switch on.
// An unknown key is no error at all and changes nothing (splitUnknownKeys).
// docs/config.md#auto-merge restates this for an operator and test/project.test.mjs holds the two together, one case
// per place; a change here that the table does not match fails that test.
function machineSwitches(file, tracked, errors) {
  if (file === undefined) return UNSET_SWITCHES;
  if (!file) return OFF_SWITCHES;
  const problems = [];
  const autoMerge = untrackedSwitch(file.autoMerge, 'github.autoMerge', tracked, problems);
  const unattendedWaiver = untrackedSwitch(file.unattendedWaiver, 'github.unattendedWaiver', tracked, problems);
  const reviewApprovals = untrackedSwitch(file.reviewApprovals, 'reviewApprovals', tracked, problems);
  const unattendedSignoff = untrackedSwitch(file.unattendedSignoff, 'unattendedSignoff', tracked, problems);
  const handoffBackground = untrackedSwitch(file.handoffBackground, 'handoff.background', tracked, problems);
  const fullAutonomy = untrackedSwitch(file.fullAutonomy, 'autonomy.full', tracked, problems);
  errors.push(...problems);
  const broken = file.problems.length > 0 || problems.length > 0;
  return {
    autoMerge: broken && autoMerge === 'unset' ? 'off' : autoMerge,
    unattendedWaiver: broken ? 'off' : unattendedWaiver,
    reviewApprovals,
    unattendedSignoff: broken ? 'off' : unattendedSignoff,
    handoffBackground: broken ? 'off' : handoffBackground,
    fullAutonomy: broken ? 'off' : fullAutonomy,
  };
}

// A switch `value` the main checkout's local file sets, named `key` in its errors; `tracked` gives git's status (readLocal).
// A local file git tracks travels with a branch, so it is no machine's own switch. Only git's answer "untracked" (exit 1) keeps it on: tracked under any case, a
// git that fails or stalls, or no repository at all reads "off". Asked only when the switch is on, so a hook pays no git
// call for a file that keeps it off.
function untrackedSwitch(value, key, tracked, errors) {
  if (value !== 'on') return value;
  const status = tracked();
  if (status === 0) errors.push(`${LOCAL}: git tracks it, so a branch could carry it; "${key}" reads "off" until it is untracked (git rm --cached ${LOCAL})`);
  else if (status !== 1) errors.push(`${LOCAL}: git could not say whether it tracks it, so "${key}" reads "off"`);
  return status === 1 ? 'on' : 'off';
}

// This machine's `review.productFeedback.auto`: the main checkout's. `raw` is that file, undefined when there is none or
// it could not be read. Unset, a value that is no boolean, a broken file, and no file all read as undefined, so the
// team's value holds, never false. A file git tracks travels with a branch, so it is no machine's own: only git's answer
// "untracked" (exit 1) keeps the value. Asked only when a value is set, so a hook pays no git call for a file with none.
// The main checkout's `projectRun.forgeTokenKeychain`, as checkedLocal read it, or null: only while git says it tracks
// no local file there, since a branch that carried one could choose which keychain entry gives a session its token.
function mainKeychain(file, tracked, errors) {
  const entry = file?.forgeTokenKeychain ?? null;
  if (!entry) return null;
  const status = tracked();
  if (status === 1) return entry;
  errors.push(status === 0
    ? `${LOCAL}: git tracks it, so a branch could carry it; "projectRun.forgeTokenKeychain" is ignored until it is untracked (git rm --cached ${LOCAL})`
    : `${LOCAL}: git could not say whether it tracks it, so "projectRun.forgeTokenKeychain" is ignored`);
  return null;
}

// The main checkout's `handoff.maxTokens`, as checkedLocal read it, or undefined, so the team's value holds: only while
// git says it tracks no local file there, since a branch that carried one could turn a session's token reminder off.
// Asked only when a value is set, so a hook pays no git call for a file with none.
function mainHandoffMaxTokens(file, tracked, errors) {
  const value = file?.handoffMaxTokens;
  if (value === undefined) return undefined;
  const status = tracked();
  if (status === 1) return value;
  errors.push(status === 0
    ? `${LOCAL}: git tracks it, so a branch could carry it; "handoff.maxTokens" is ignored until it is untracked (git rm --cached ${LOCAL})`
    : `${LOCAL}: git could not say whether it tracks it, so "handoff.maxTokens" is ignored`);
  return undefined;
}

function mainFeedbackAuto(raw, tracked, errors) {
  const auto = raw?.review?.productFeedback?.auto;
  if (typeof auto !== 'boolean') return undefined;
  const status = tracked();
  if (status === 1) return auto;
  errors.push(status === 0
    ? `${LOCAL}: git tracks it, so a branch could carry it; "review.productFeedback.auto" is ignored until it is untracked (git rm --cached ${LOCAL})`
    : `${LOCAL}: git could not say whether it tracks it, so "review.productFeedback.auto" is ignored`);
  return undefined;
}

// Whether a machine with no setting may follow a team default of "on": git says it tracks no local file in the main
// checkout, under any case, present on disk or not. Asked only when the default applies, so a hook pays no git call. A tracked file, or a git that fails
// or stalls, is no machine's own, as machineSwitch reads it. `options` are runGit's, such as a hook's bounded `timeout`.
// A confined attempt's clone answers from its start row instead (openProject's `recordedFollow`).
export function mayFollowTeamDefault(project, options) {
  if (typeof project.recordedFollow === 'boolean') return project.recordedFollow;
  const main = project.checkouts.at(-1);
  return localTracked(main, options).status === 1;
}

// git's answer to whether the checkout `main` tracks a local file under any case: 0 when it does, 1 when it does not.
// Run without an inherited pathspec setting, which would read the `:(icase)` magic as file name text. `options` are runGit's.
function localTracked(main, options) {
  return runGit(['ls-files', '--error-unmatch', '--', `:(icase)${LOCAL}`], main, { ...options, env: withoutPathspecSettings(options?.env) });
}

// The machine settings of the local file's `github` group, the only keys it takes: { autoMerge, unattendedWaiver, problems }.
// Each is `{ "enabled": true | false }`, the shape of the team's key, or the older "on" and "off", and reads "on", "off",
// or "unset". The team sets the strategy, the cleanup, the default, and both ceilings in config.json, and no machine can
// change them. `problems` lists every error in the group; both readers below read "off" when there is any but an unknown
// key, which is a warning (splitUnknownKeys), so a wrong local file never turns merging on, nor lets a verdict stand in
// for the Human. A key the team sets, such as `strategy` or `allow`, is unknown here, and the team's value holds.
const MACHINE_GITHUB = Object.freeze(['autoMerge', 'unattendedWaiver']);
function githubGroup(raw) {
  const none = { autoMerge: 'unset', unattendedWaiver: 'unset', problems: [] };
  if (!Object.hasOwn(raw, 'github')) return none;
  if (!isObject(raw.github)) return { ...none, problems: [`${LOCAL}: "github" must be an object`] };
  const problems = [];
  for (const key of Object.keys(raw.github)) {
    if (!MACHINE_GITHUB.includes(key)) problems.push(`${LOCAL}: unknown key ${quoteName(`github.${key}`)}; only "github.autoMerge" and "github.unattendedWaiver" are machine settings`);
  }
  const read = (key) => {
    if (!Object.hasOwn(raw.github, key)) return 'unset';
    let value = raw.github[key];
    if (isObject(value)) {
      const { enabled } = knownFields(value, ['enabled'], `github.${key}`, LOCAL, problems);
      value = typeof enabled === 'boolean' ? (enabled ? 'on' : 'off') : null;
    }
    if (value === 'on' || value === 'off') return value;
    problems.push(`${LOCAL}: "github.${key}" must be { "enabled": true } or { "enabled": false }`);
    return 'off';
  };
  const autoMerge = read('autoMerge');
  return { autoMerge, unattendedWaiver: read('unattendedWaiver'), problems };
}

// The local file's `github.autoMerge`: githubGroup's, adding the group's errors, and "off" when it has any. Unset follows
// the team's default.
function localAutoMerge(raw, errors) {
  const { autoMerge, problems } = githubGroup(raw);
  errors.push(...problems);
  return splitUnknownKeys(problems, LOCAL).errors.length ? 'off' : autoMerge;
}

// The local file's `github.unattendedWaiver`: githubGroup's, "off" when the group has any error. It adds none, since
// localAutoMerge reports the group's errors once. Unset is "unset", which reads off unless the team sets solo
// (config-local.mjs machineSwitch): the waiver has no team default of its own.
function localUnattendedWaiver(raw) {
  const { unattendedWaiver, problems } = githubGroup(raw);
  return splitUnknownKeys(problems, LOCAL).errors.length ? 'off' : unattendedWaiver;
}

// The local file's `reviewApprovals` as "on", "off", or "unset": whether this machine lets a named approver's review on
// the forge close an invariant no reviewer could verify, when the team's `review.approvals.allow` is true. Anything but
// "on" or "off" is an error and reads "off".
function localReviewApprovals(raw, errors) {
  if (!Object.hasOwn(raw, 'reviewApprovals')) return 'unset';
  if (raw.reviewApprovals === 'on' || raw.reviewApprovals === 'off') return raw.reviewApprovals;
  errors.push(`${LOCAL}: "reviewApprovals" must be "on" or "off"`);
  return 'off';
}

// The local file's `unattendedSignoff` as "on", "off", or "unset": whether this machine lets a judge's ruling close an
// unverified or disputed invariant, when the team's `review.unattendedSignoff.allow` is true. Anything else is an error
// and reads "off".
function localUnattendedSignoff(raw, errors) {
  if (!Object.hasOwn(raw, 'unattendedSignoff')) return 'unset';
  if (raw.unattendedSignoff === 'on' || raw.unattendedSignoff === 'off') return raw.unattendedSignoff;
  errors.push(`${LOCAL}: "unattendedSignoff" must be "on" or "off"`);
  return 'off';
}

// The local file's `handoff.background` as "on", "off", or "unset": whether this machine lets a handoff start a new
// session in the background with no Human, when the team's base branch resolves session.handoff.continue to
// "background" (docs/handoff.md#the-background-route). `handoff` reads it and `maxTokens` (localHandoffMaxTokens), and any
// other is an unknown key (knownFields); a value that is neither is an error and reads "off".
function localHandoffBackground(raw, errors) {
  if (!Object.hasOwn(raw, 'handoff')) return 'unset';
  const given = isObject(raw.handoff) ? knownFields(raw.handoff, HANDOFF_FIELDS, 'handoff', LOCAL, errors) : null;
  if (given && ['on', 'off', undefined].includes(given.background)) return given.background ?? 'unset';
  errors.push(`${LOCAL}: "handoff" must be an object whose "background" is "on" or "off" and whose "maxTokens" is a whole number, 0 or more`);
  return 'off';
}

const HANDOFF_FIELDS = Object.freeze(['background', 'maxTokens']);

// The local file's `handoff.maxTokens`: this machine's own token ceiling for the handoff reminder, over the team's
// session.handoff.maxTokens (config.mjs loadConfig), 0 to turn it off. A whole number of 0 or more, or undefined when
// unset; any other value is an error and reads unset, so the team's value stands. A `handoff` that is no object is
// localHandoffBackground's error.
function localHandoffMaxTokens(raw, errors) {
  if (!isObject(raw.handoff) || !Object.hasOwn(raw.handoff, 'maxTokens')) return undefined;
  const value = raw.handoff.maxTokens;
  if (Number.isSafeInteger(value) && value >= 0) return value;
  errors.push(`${LOCAL}: "handoff.maxTokens" must be a whole number, 0 or more`);
  return undefined;
}

// The local file's `autonomy.full` as "on", "off", or "unset": whether this machine takes part in full autonomy, when the
// team's `autonomy.full.allow` is true (lib/full-autonomy.mjs). The shape of the team's key, as `github.unattendedWaiver`
// takes it: `{ "enabled": true }` or `{ "enabled": false }`. `autonomy` reads that one key, and `full` that one field;
// any other is an unknown key (knownFields). Any other value is an error and reads "off".
function localFullAutonomy(raw, errors) {
  if (!Object.hasOwn(raw, 'autonomy')) return 'unset';
  const group = isObject(raw.autonomy) ? knownFields(raw.autonomy, ['full'], 'autonomy', LOCAL, errors) : null;
  if (group && !Object.hasOwn(group, 'full')) return 'unset';
  const full = isObject(group?.full) ? knownFields(group.full, ['enabled'], 'autonomy.full', LOCAL, errors) : null;
  if (typeof full?.enabled === 'boolean') return full.enabled ? 'on' : 'off';
  errors.push(`${LOCAL}: "autonomy.full" must be { "enabled": true } or { "enabled": false }`);
  return 'off';
}

function localSources(holder, raw, errors) {
  if (!Object.hasOwn(raw, 'sources')) return [];
  if (!Array.isArray(raw.sources) || !raw.sources.every((each) => typeof each === 'string' && each.trim() !== '')) {
    errors.push(`${LOCAL}: "sources" must be a list of folders`);
    return [];
  }
  const sources = [];
  for (const label of raw.sources) {
    const base = path.resolve(holder, label.replace(/^~(?=$|\/)/, homedir()));
    if (isDirectory(base)) sources.push({ label, base, index: 'knowledge', local: true });
    else errors.push(`${LOCAL}: source ${JSON.stringify(label)} is not a folder`);
  }
  return sources;
}

// The same folder in the main checkout, when `root` is inside a git worktree; null outside git. At most one git call,
// none when the caller passes the `roots` it already has: this runs on every hook that reads the project.
function inMainCheckout(root, roots = checkoutRoots(root)) {
  return roots ? path.join(roots.main, path.relative(roots.current, realpathSync(root))) : null;
}

// The machine-local state folder: plans, handoffs, the lesson inbox, and the dispatch log.
// `$XDG_STATE_HOME/aidrian/projects/<project id>/`, with `~/.local/state` when that variable is unset or relative, so
// git never sees it and every worktree and clone of a repository shares it. config.json `state.dir` moves it.
// `read` gives the options of each git read it makes, for a caller under a deadline, and may throw to stop it.
export function stateDir(project, { config = loadConfig(project).config, env = process.env, read = defaultRead } = {}) {
  if (config.state.dir) return localPath(project, config.state.dir, read);
  return path.join(stateRoot(env), 'projects', projectId(project, read));
}

// The state folder of `project` under `config` as the host's own environment resolves it: stateDir with no
// XDG_STATE_HOME, and with the home folder of the user this process runs as, which no HOME of a command's own moves.
// It only names the folder, for a comparison, and reads none of it: lib/handoff-continue.mjs backgroundGate holds the
// continuation store it opens to this one, so a variable set on the command line alone cannot move the store, and
// lib/handoff-guard.mjs startedUnattended reads a chain floor there too. `home` is for a test, which may not reach the
// user's own home folder.
export function defaultStateDir(project, { config = loadConfig(project).config, read = defaultRead, home = userInfo().homedir } = {}) {
  if (config.state.dir) return localPath(project, config.state.dir, read, home);
  return path.join(home, '.local/state', 'aidrian', 'projects', projectId(project, read));
}

// The folder under the state folder `state` that review records go in: the record's readers and writers and the check that
// holds them all ask here.
export const recordsFolder = (state) => path.join(state, 'reviews');

// The state root lives in lib/state-root.mjs, a leaf, so a store a host adapter reads can find its folder without
// loading this module. This file is where the rest of the plugin asks for it.
export { stateRoot };

// The folder of the hooks' counts and markers: the block counts, a subagent's send-backs, the session-length marker, and
// a tracker refusal's marker. It lies in the state root, which no sandbox of a session the plugin confines may write,
// never in the temporary folder, which one may: a FIFO planted there would stall a hook past its time, after which the
// host runs the call it was refusing, and a link would lead the hook's write outside the sandbox.
export const hookCountsFolder = (env = process.env) => path.join(stateRoot(env), 'hook-counts');

// Task worktrees: config.json `git.worktrees.dir`, `.worktrees` at the repository root by default.
export function worktreesDir(project, { config = loadConfig(project).config } = {}) {
  return localPath(project, config.git.worktrees.dir);
}

// The main checkout's top folder, which every worktree shares; the project root outside git.
export function repoRoot(project, options) {
  return mainRoot(project.root, options) ?? project.root;
}

// `<repository name>-<8 hex digits>`: the name and a hash of the normalized `origin` URL, so every clone agrees.
// Without an origin, the main checkout's folder name and absolute path. A project below the repository root adds its
// path from that root to the hash, so two projects in one repository keep apart; a project at the root keeps its id.
// `read` gives the options of each git read, as for stateDir.
export function projectId(project, read = defaultRead) {
  const { status, stdout } = readOriginUrl(project.root, read());
  const repository = (status === 0 && normalizeRemote(stdout)) || realPath(repoRoot(project, read()));
  const prefix = readPrefix(project.root, read());
  const below = prefix.status === 0 ? prefix.stdout.replace(/\/?\n$/u, '') : '';
  return repositoryId(repository, below);
}

// The default state folders this project would have under each of its remotes' URLs, other than its own, so review state
// survives a change of remotes: `git remote rename origin upstream` and a new origin, as `gh repo fork` does, or a change
// of origin's URL, move the default folder, which is keyed by origin's URL. Empty when config.json sets `state.dir`, which
// no remote changes, or when git cannot answer. A folder found here is one this machine kept for a clone whose origin
// was that remote, so its records are read only for the repository each names (lib/review/state.mjs).
export function remoteStateDirs(project, { config = loadConfig(project).config, env = process.env, read = defaultRead } = {}) {
  if (config.state.dir) return [];
  const own = stateDir(project, { config, env, read });
  const urls = readRemoteUrls(project.root, read());
  if (urls.status !== 0) return [];
  const prefix = readPrefix(project.root, read());
  const below = prefix.status === 0 ? prefix.stdout.replace(/\/?\n$/u, '') : '';
  const dirs = urls.stdout.split('\n').map((line) => line.slice(line.indexOf(' ') + 1).trim()).filter(Boolean)
    .map((url) => path.join(stateRoot(env), 'projects', repositoryId(normalizeRemote(url), below)));
  return [...new Set(dirs)].filter((dir) => dir !== own);
}

// The project id, and the default state folder, of the project at the root of repository `repo` (`owner/name`) on `host`,
// as a checkout whose origin spells the name as `repo` does keeps them, with no checkout to read: how a merge from
// another project finds that repository's review records (review/from-projects.mjs). The id keeps the name's case, as
// projectId keeps origin's, so `Acme/Notes` and `acme/notes` are two folders; a checkout whose config sets `state.dir`
// keeps another folder still.
export const repositoryProjectId = (host, repo) => repositoryId(normalizeRemote(`https://${host}/${repo}`));
export const repositoryStateDir = (host, repo, env = process.env) => path.join(stateRoot(env), 'projects', repositoryProjectId(host, repo));

// The id of the project at `below` (empty at the root) in the repository `repository`, a normalized remote or a path.
function repositoryId(repository, below = '') {
  const key = below ? `${repository}\0${below}` : repository;
  const slug = path.posix.basename(repository).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  return `${slug}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
}

// The project id of the plugin's own repository, the `repository` in its manifest: what projectId gives in any clone of
// it, so every project on a machine finds the plugin's state folder without a checkout. Null when the manifest names none.
let pluginId;
export function pluginProjectId() {
  if (pluginId === undefined) {
    const repository = pluginRepository();
    pluginId = repository ? repositoryId(normalizeRemote(repository)) : null;
  }
  return pluginId;
}

// Whether `project` is a checkout of the plugin's own repository: its project id is the plugin's, the match that sends
// plugin lessons to this checkout's inbox (lib/lesson-inbox.mjs). False when the manifest names no repository.
export const isPluginRepository = (project) => Boolean(pluginProjectId()) && projectId(project) === pluginProjectId();

// One spelling per remote: `git@host:owner/repo.git`, `ssh://git@host:22/owner/repo`, and `https://host/owner/repo/`
// all become `host/owner/repo`.
export function normalizeRemote(url) {
  return url
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/^([^/:]+):(\d+\/)?/, '$1/')
    .replace(/(\.git)?\/*$/, '')
    .replace(/^[^/]+/, (host) => host.toLowerCase());
}

// A configured local path: a leading `~` is the home folder, and a relative path starts at the repository root.
function localPath(project, value, read = defaultRead, home = homedir()) {
  if (/^~(?=$|\/)/.test(value)) return path.join(home, value.slice(1));
  return path.resolve(repoRoot(project, read()), value);
}

function realPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}
