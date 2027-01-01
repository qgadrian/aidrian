// `aidrian check` validates a project folder end to end, knowledge budgets included; `aidrian init` sets one up;
// `aidrian state` prints the machine-local state folder, and with `--id` the project id that names it.
// docs/project-folder.md describes all three.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { commandConfig, VERSION, versionFloorProblem } from './config.mjs';
import { DEFAULTS } from './config-defaults.mjs';
import { autoMergeConsent } from './config-local.mjs';
import { place, scanDecisions } from './decisions-cli.mjs';
import { decisionWarnings, escalateDocWarnings, lowerMode } from './decisions.mjs';
import { isDirectory, isWithin, linksOutside, readJson } from './fs.mjs';
import { checkoutRoots, isIgnored, runGit } from './git.mjs';
import { hooksPathProblem } from './hooks-path.mjs';
import { HOSTS } from './hosts/index.mjs';
import { checkBudgets, indexRows, loadKnowledge, summaryRoom, tagWarnings } from './knowledge.mjs';
import { findProject, noProjectMessage, projectAt, projectId, stateDir, worktreesDir } from './project.mjs';
import { readiness, readinessLine, readinessProblems } from './readiness.mjs';
import { ROUTED_DOMAINS } from './quorum.mjs';
import { insideCheckout } from './review/in-force.mjs';
import { unseenScreenWarnings } from './screen-check.mjs';
import { projectAgentWarnings } from './agent-check.mjs';
import { laterPluginWarnings, trackerWarnings, unguardedWarnings, unreadWarnings } from './tracker-check.mjs';
import { loadTerms } from './terms.mjs';
import { bannedFileProblems } from './banned-terms.mjs';

const OPTIONS = { project: { type: 'string' } };

// The paths git tracks under the project root, or null outside git or when git fails, since nothing then says what is
// tracked. `-z` keeps a path git would otherwise quote as it is on disk.
function trackedFiles(project) {
  const listed = runGit(['ls-files', '-z'], project.root, { maxBuffer: 64 * 1024 * 1024 });
  return listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : null;
}

// The warnings for `decisions.escalateDocs` entries no tracked path matches; none when nothing says what is tracked.
function untrackedDocs(project, config) {
  const entries = config.decisions.escalateDocs;
  if (!entries.length) return [];
  const tracked = trackedFiles(project);
  return tracked ? escalateDocWarnings(entries, tracked) : [];
}

// The warnings for `quorum.product` settings that have no effect. "Set" reads the file itself, since a key set to its
// default looks unset once merged. As decisionWarnings does, this reads the working copy, the local file's `decisions` over it.
function quorumProductWarnings(project, { quorum: { product }, decisions }) {
  const written = readJson(project.root, project.paths.config, [])?.quorum?.product ?? {};
  const warnings = [];
  const asks = (domain) => {
    const own = decisions.domains[domain];
    return lowerMode(own === undefined || own === 'inherit' ? decisions.mode : own, decisions.maxMode) === 'ask';
  };
  if (product.approval === 'review-later' && ROUTED_DOMAINS.every(asks)) {
    warnings.push('quorum.product.approval: "review-later" can never apply while the product and ux domains both resolve to "ask"; commit decisions.maxMode "decide-reversible" with a mode, domains.product, or domains.ux of the same, or set approval to "first"');
  }
  if (product.autoStart) return warnings;
  for (const key of ['approval', 'maxAutoRuns']) {
    if (Object.hasOwn(written, key)) warnings.push(`quorum.product.${key} is set, but quorum.product.autoStart is off, so it has no effect`);
  }
  return warnings;
}

// The warning for `review.productFeedback.allWidths` set with no viewports to walk. Its default is null, so the merged
// value says whether it is set.
function allWidthsWarnings({ review }) {
  if (review.productFeedback.allWidths === null || review.visual?.viewports?.length) return [];
  return ['review.productFeedback.allWidths is set, but review.visual lists no viewports, so it has no effect'];
}

// The warnings for each host whose own config files this check could not read whole, where the tracker key does not
// report them already: `trackerWarnings` reads nothing while the tracker is off, so off is where this read was missing.
// A host's setup probe answers false for a config it cannot parse, the same false it answers where that host is not
// installed, so without this the check falls silent on the install it understands least: one whose config names this
// plugin, may well ask for every optional guard, and cannot be read by anybody. A reader that cannot read refuses
// instead of reporting absence.
function unreadHostWarnings(project, config) {
  if (config.tracker?.enabled === true) return [];
  const ask = { env: process.env, root: project.root };
  return HOSTS.flatMap((host) => unreadWarnings(host, ask));
}

// The warnings about the checkout and this machine's switches.
function checkoutWarnings(project, config) {
  const warnings = [];
  // The record commands and the merge guard refuse this folder; everything else keeps using it, so a warning. Outside
  // a repository there is nothing to warn about; when git fails inside one, the check stays silent.
  const inside = insideCheckout(project, config, () => ({}));
  if (inside.problem && !inside.unread) warnings.push(inside.problem);
  // A machine opted in under a ceiling the team keeps closed merges nothing: a warning, since the local file is valid.
  // A config.json that was not read (loadConfig's DEFAULTS itself: missing, not parsed, or of another version) says
  // nothing the team allows or refuses, and its own error already names the failed read: no warning of the team's keys.
  if (config === DEFAULTS) return warnings;
  if (project.localAutoMerge === 'on' && !config.github.autoMerge.allow) warnings.push('auto-merge is on locally but the team does not allow it');
  if (project.localUnattendedWaiver === 'on' && !config.github.unattendedWaiver.allow) warnings.push('unattended waiver is on locally but the team does not allow it');
  if (project.localFullAutonomy === 'on' && !config.autonomy.full.allow) warnings.push('full autonomy is on locally but the team does not allow it');
  warnings.push(...policyFilesWarnings(config));
  // What the two check lists permit is a warning once the team allows a merge nobody reads the skipped names of, and a
  // note otherwise (unnamedSkipLine, checkNotes).
  const skip = unnamedSkipLine(config);
  if (skip?.fix) warnings.push(skip.line);
  return warnings;
}

// The notes the check prints after its warnings: the knowledge tags' own, this machine's consent to merging with
// nobody watching, where a person reading their own machine sees it at all (config-local.mjs autoMergeConsent), and
// what the two check lists permit while nothing merges unattended (unnamedSkipLine). The consent is a note and never a
// warning: a machine that opted in on purpose is not misconfigured, and only the silence was the problem. The warning
// beside it is the different case of an opt-in under a team that does not allow it.
const checkNotes = (project, config, tags) => {
  const skip = unnamedSkipLine(config);
  return [...tags.notes, autoMergeConsent(project), skip && !skip.fix ? skip.line : null].filter((note) => note !== null);
};

// The warning while `github.autoMerge.includePolicyFiles` is on in this checkout's config: a session may then change the
// policy that reviews and merges its own pull request. The gate reads the key from GitHub, so this only names the risk.
function policyFilesWarnings({ github: { autoMerge } }) {
  if (autoMerge.includePolicyFiles !== true) return [];
  const counts = autoMerge.includeGuardedPaths === true
    ? 'once both the default branch and the base commit it'
    : 'but it counts for nothing while github.autoMerge.includeGuardedPaths is off';
  return [`github.autoMerge.includePolicyFiles is on, ${counts}: a session may change and auto-merge a policy file such as config.json, the policy that reviews and merges its pull requests, and the next pull request runs under that change`];
}

// What a project's two check lists permit, or null: while `github.conditionalChecks` is empty, every name may skip
// (pr-checks.mjs maySkip), so a check no `github.requiredChecks` entry names can report SKIPPED or NEUTRAL and the head
// still reads ready. The line states that from the configuration in front of it: it reads no workflow file and no check
// a forge reported, so it never says whether the entries cover the checks that run, which no read of past heads could
// establish anyway, only that a context went unnamed. A project that configures no required checks at all is the
// empty-list case the project run's auto-merge check refuses with its own line (project-preflight.mjs
// autoMergeProblem), so this leaves it alone rather than reporting it twice.
// What differs between a warning and a note is who reads the verdict, not the fact: `aidrian pr checks` prints every
// skipped name, so with auto-merge off a person reads them before merging and this is information; once the team
// allows auto-merge nobody reads them and the verdict alone decides, so it is something to fix. An empty
// `conditionalChecks` is the default, which nobody opts into, so the consent note's register does not reach it.
function unnamedSkipLine({ github: { requiredChecks, conditionalChecks, autoMerge } }) {
  if (!requiredChecks.length || conditionalChecks.length) return null;
  const entries = `${requiredChecks.length} ${requiredChecks.length === 1 ? 'entry' : 'entries'}`;
  const line = `github.conditionalChecks is empty while github.requiredChecks has ${entries}, so any check those entries do not name may report SKIPPED or NEUTRAL and a head with it still reads ready; name the checks a path filter may turn off in github.conditionalChecks, and every other skip is an unexpected skip that fails`;
  return { line, fix: autoMerge.allow === true };
}

export const commands = {
  check: {
    usage: '[--project DIR]',
    about: 'validate the project folder: its root files, config.json, every knowledge index and its budgets, and the .gitignore lines',
    run(args) {
      const start = path.resolve(parseArgs({ args, options: OPTIONS }).values.project ?? '.');
      const project = findProject(start);
      if (!project) {
        console.error(noProjectMessage(start));
        return 1;
      }
      const { config, buckets, errors, indexed, warnings } = loadKnowledge(project);
      // An index that did not load leaves out docs: its error says so, and the budgets then judge no doc by that absence.
      const budgets = checkBudgets(project.root, buckets, config.knowledge.budgets, { complete: indexed });
      errors.push(...budgets.problems);
      errors.push(...(loadTerms(project, config)?.errors ?? []));
      // The private words file: never its text, only where it is wrong.
      errors.push(...bannedFileProblems(project.root));
      const floor = versionFloorProblem(config);
      if (floor) errors.push(floor);
      // A hooks path that names nothing runs every guard of a commit silently past: it is refused by the path, never
      // only warned about, since nothing else in this checkout can say it (lib/hooks-path.mjs).
      const hooks = hooksPathProblem(project.root);
      if (hooks) errors.push(hooks);
      // The specialists, skills, and model pins a session has before it starts work: a catalog this copy cannot read,
      // or a pin its host does not ship, is an error, since a session must name it rather than proceed past it.
      const ready = readiness(config.models);
      errors.push(...readinessProblems(ready));
      for (const { line, gitignore, state } of unignored(project, config)) {
        const move = state && config.state.dir ? `in ${project.paths.config} set "state": { "dir": null } to move the state folder out of the repository, or while it stays ` : '';
        errors.push(`${line} is not git-ignored: ${move}add the line "${line}" to ${gitignore}, or run aidrian init`);
      }
      warnings.push(...checkoutWarnings(project, config));
      const tags = tagWarnings(buckets);
      // Only a project with no errors: an index problem is an error already, and scanDecisions stops on a bad config.
      const markers = errors.length ? [] : scanDecisions(project).problems.map((each) => `${place(each)}: ${each.problem}`);
      // Only with no errors too: a `review.visual` with an error reads as unset, and its error already says what to fix.
      const screens = errors.length ? [] : [...unseenScreenWarnings(project, config, () => trackedFiles(project)), ...allWidthsWarnings(config)];
      const decisions = [...decisionWarnings(config), ...quorumProductWarnings(project, config), ...untrackedDocs(project, config), ...markers, ...trackerWarnings(config.tracker, { root: project.root }), ...unreadHostWarnings(project, config), ...unguardedWarnings({ root: project.root }), ...laterPluginWarnings({ root: project.root }), ...projectAgentWarnings({ root: project.root }), ...screens];
      const shown = [...[...budgets.warnings, ...warnings, ...tags.warnings, ...decisions].map((warning) => `warning: ${warning}`), ...checkNotes(project, config, tags).map((note) => `note: ${note}`)];
      if (shown.length) console.error(shown.join('\n'));
      if (errors.length) {
        console.error(errors.join('\n'));
        return 1;
      }
      const counts = project.sources.map((source) => {
        const own = buckets.filter((bucket) => bucket.source === (source.local ? source.label : null));
        const docs = indexRows(own).length;
        return `${source.label} (${own.length} bucket${own.length === 1 ? '' : 's'}, ${docs} doc${docs === 1 ? '' : 's'})`;
      });
      // The summary limit is no budget: `knowledge.budgets.enforce` does not reach it and nothing about it is pinned, so
      // the room left under it is its own line rather than more of the `budget:` one, which is bytes and pins alone.
      const room = summaryRoom(buckets, config.knowledge.summaryChars);
      console.log(`ok: ${counts.join(', ')}\nstate: ${stateDir(project, { config })}\nbudget: ${budgets.summary}\nsummaries: ${room}\n${readinessLine(ready)}`);
      return 0;
    },
  },
  init: {
    usage: '[--project DIR]',
    about: `create the project folder with a version ${VERSION} config.json, and add its local files to .gitignore`,
    run(args) {
      const start = path.resolve(parseArgs({ args, options: OPTIONS }).values.project ?? '.');
      const project = projectAt(start);
      if (project.errors.length) {
        console.error(project.errors.join('\n'));
        return 1;
      }
      const done = [];
      const setUp = existsSync(path.join(project.root, project.paths.config));
      const missing = Map.groupBy(unignored(project, commandConfig(project)), (entry) => entry.gitignore);
      // Every write must land in its folder once symlinks are resolved: the project folder's files in the project, and
      // each .gitignore in its own folder. One that would not stops init before it writes anything.
      const writes = [
        ...(setUp ? [] : [project.paths.knowledge, project.paths.config].map((rel) => ({ root: project.root, rel, shown: rel }))),
        ...[...missing.keys()].map((gitignore) => ({ root: path.dirname(path.join(project.root, gitignore)), rel: '.gitignore', shown: gitignore })),
      ];
      const outside = writes.filter(({ root, rel }) => linksOutside(root, rel));
      if (outside.length) {
        console.error(outside.map(({ root, shown }) => `${shown}: links outside ${root}; init wrote nothing`).join('\n'));
        return 1;
      }
      if (!setUp) {
        mkdirSync(path.join(project.root, project.paths.knowledge), { recursive: true });
        writeFileSync(path.join(project.root, project.paths.config), `${JSON.stringify({ version: VERSION }, null, 2)}\n`);
        done.push(`wrote ${project.paths.config}`);
      }
      for (const [gitignore, entries] of missing) {
        const lines = entries.map((entry) => entry.line);
        const file = path.join(project.root, gitignore);
        const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
        writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`);
        done.push(`added to ${gitignore}: ${lines.join(', ')}`);
      }
      if (!done.length) {
        console.log(`nothing to do: ${project.dir} is set up`);
        return 0;
      }
      console.log([...done, 'next: add a knowledge index with aidrian-knowledge init <folder of docs>, then run aidrian check'].join('\n'));
      return 0;
    },
  },
  state: {
    usage: '[--project DIR] [--id]',
    about: 'print the machine-local state folder: plans, handoffs, lessons, and the dispatch log; --id prints the project id that names it instead',
    run(args) {
      const { project: given, id } = parseArgs({ args, options: { ...OPTIONS, id: { type: 'boolean' } } }).values;
      // The folder the project is looked up at, resolved the one way projectAt resolves it: `..` collapses lexically,
      // before any link is followed, so `/tmp/../x` is `/x` here and the check, the message, and the lookup below all
      // name that same folder. Stat the given path instead and a link above a `..` moves the folder checked away from
      // the folder read.
      const target = path.resolve(given ?? '.');
      // The id is what the default folder is keyed by, so it is no part of the path when `state.dir` moves the folder:
      // a reader that needs the id asks for it, and never takes the folder's last segment for it.
      if (!id) {
        const project = projectAt(target);
        console.log(stateDir(project, { config: commandConfig(project) }));
        return 0;
      }
      // `--project ''` names no folder, and an empty path resolves to this session's own, so the id of whichever
      // project the session sits in would answer for the one the caller meant to name: a checkout variable left unset
      // and passed quoted reads exactly like that. Leaving `--project` out still means `.`, which names this folder on
      // purpose. The folder form is unchanged, since it answers about a path rather than identifying a project.
      if (given === '') {
        console.error('cannot read the project id: --project was given no folder');
        return 1;
      }
      // An absent folder has no project to identify, and an id computed from a path that is not there is a guess: the
      // lookup walks up to the nearest project folder, so it would answer with another folder's project. This says
      // which read failed rather than printing one. The folder form still answers, since it names where the state of a
      // project would go whether or not the folder is there yet.
      if (!isDirectory(target)) {
        console.error(`cannot read the project id: ${target} is not a folder on this machine`);
        return 1;
      }
      console.log(projectId(projectAt(target)));
      return 0;
    },
  },
};

// What git must ignore, as { line, gitignore, state }: the local sources file, and the state and worktrees folders when
// they are inside the checkout the project is in, with `state` true for the state folder. A line goes in the project
// root's .gitignore, or the checkout root's when it lies outside the project; `gitignore` is that file's path from the
// project root.
// In a linked worktree the checkout is that worktree, not the main checkout: a folder that resolves into the main
// checkout, such as the default `.worktrees`, is the main checkout's to ignore, and init never writes there.
function localEntries(project, config) {
  const repo = checkoutRoots(project.root)?.current ?? project.root;
  const state = stateDir(project, { config });
  const worktrees = worktreesDir(project, { config });
  const folders = [state, ...(isWithin(state, worktrees) ? [] : [worktrees])].filter((dir) => isWithin(repo, dir));
  const entry = (file, suffix) => {
    const home = isWithin(project.root, file) ? project.root : repo;
    const line = `${path.relative(home, file).split(path.sep).join('/')}${suffix}`;
    // The probe keeps the trailing slash: git matches a folder pattern to a path it knows is a folder.
    return { probe: `${file}${suffix}`, line, gitignore: path.relative(project.root, path.join(home, '.gitignore')).split(path.sep).join('/'), state: file === state };
  };
  return [entry(path.join(project.root, project.paths.local), ''), ...folders.map((dir) => entry(dir, '/'))];
}

// The entries git does not ignore. Outside a git repository, an entry counts as ignored when its .gitignore has its line.
function unignored(project, config) {
  return localEntries(project, config).filter(({ probe, line, gitignore }) => {
    const ignored = isIgnored(project.root, probe);
    if (ignored !== null) return !ignored;
    const text = path.join(project.root, gitignore);
    return !(existsSync(text) ? readFileSync(text, 'utf8').split('\n').map((each) => each.trim()) : []).includes(line);
  });
}
