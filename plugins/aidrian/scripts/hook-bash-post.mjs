// PostToolUse hook for Bash, three records in the session folder (lib/session-folder.mjs), none of which it ever refuses on.
// The pull request ledger and its links (docs/hooks.md#session-ledger): after a shell call that succeeded, it appends
// one row to `<state>/sessions/<session id>/prs.jsonl` for each change request the call created, pushed a branch of, or
// acted on, as lib/session-prs.mjs reads the command, and one row to `links.jsonl` for each worktree an
// `aidrian worktree new` of the call created, as lib/session-links-writer.mjs reads the command and the command's printed
// result; the call's output comes from the host's adapter (`shellOutput`), never from a payload field. The ledger is
// written first, and the links apart from it, under their own time budget, so a link that fails or a git that stalls
// loses no ledger row. The check-run record (docs/hooks.md#check-runs): one row in `checks.jsonl` for each test run on the
// call's top level that the call ran to its end, with its status and counts (lib/check-runs.mjs), read through the
// adapter's `shellRun`, and from the tail of the file the host kept a long output in; a call stopped, or started in or moved to the background, records none. The hook writes nothing
// outside the session folders but the dispatch-log rows below, and always exits 0. Incomplete configuration reads emit a bounded, content-free
// additionalContext diagnostic; healthy check recording is silent. It
// writes nothing for a call the host stopped, a session id that fails SESSION_ID, or a folder with no project; a test run is
// filed in the project of the call's folder, and in that of the folder it runs in, after a `cd` or with `env -C`.
// On a host whose transcript the Stop hook does not read, it also appends the dispatch log's `draft_opened` and
// `draft_settled` rows, the record the review-loop check's draft half reads there, and its `call_actions` row, the record
// the merge hand-back check reads there (recordShellRows, docs/dispatch-log.md).

import path from 'node:path';

import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { detectHost } from '../lib/hosts/index.mjs';

// A command that holds none of these words can record no pull request or link; one of only programs that run no tests,
// such as git and grep, no check run (lib/check-runs.mjs mayRunTests).
const MAY_RECORD = /push|\bpr\b|\bworktree\b/u;
// The most milliseconds the links' git reads take together: the ledger's own git reads, each stopped at 2 s, come first,
// and both must end inside the host's 5 second hook timeout.
const LINKS_BUDGET_MS = 1000;

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  const command = input.tool_input?.command;
  if (typeof command !== 'string') return;
  if (typeof input.session_id !== 'string' || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return;
  const { mayRunTests } = await import('../lib/check-runs.mjs');
  const mayTest = mayRunTests(command, input.cwd);
  if (!MAY_RECORD.test(command) && !mayTest) return;
  const snapshots = new Map();
  if (mayTest) {
    try {
      await recordCheckRuns(input, command, snapshots);
    } catch {
      // A record that cannot be written leaves the ledger to record.
    }
  }
  if (!MAY_RECORD.test(command)) return;
  const response = detectHost({ input }).shellOutput?.(input.tool_response) ?? { output: null, interrupted: false };
  if (response.interrupted) return;
  const [{ findProject, projectCheckouts, stateDir }, { sessionFolder }, { forgeFor }, { appendLedger, ledgerRows }, calls] = await Promise.all([
    import('../lib/project.mjs'),
    import('../lib/session-folder.mjs'),
    import('../lib/forges/index.mjs'),
    import('../lib/session-prs.mjs'),
    import('../lib/rules/github/session-calls.mjs'),
  ]);
  // The state folder lies outside every checkout of the repository, as the snapshot holds it; none when git cannot list them.
  const folderOf = (project, read) => {
    const snapshot = snapshots.get(path.resolve(project.root, project.paths.config));
    const options = { ...(read ? { read } : {}), ...(snapshot ? { config: snapshot.result.config } : {}) };
    return sessionFolder(stateDir(project, options), input.session_id, { checkouts: projectCheckouts(project, read) });
  };
  const project = findProject(input.cwd);
  if (project) {
    // Each forge's reader of its own command, by its adapter's id.
    const readers = { [calls.FORGE]: calls };
    // A call the host saw finish with exit 0: Claude Code reports exit 0 for one started in the background, which has not.
    const run = detectHost({ input }).shellRun?.(input.tool_response);
    const exitZero = run?.finished === true && run.exitZero === true;
    const rows = ledgerRows({ command, cwd: input.cwd, output: response.output, exitZero, env: process.env, forge: forgeFor(input.cwd), readers, agentId: input.agent_id });
    const folder = rows.length ? folderOf(project) : null;
    if (folder) appendLedger(folder, rows);
    try {
      await recordShellRows(input, command, project);
    } catch {
      // A hook never breaks a session: a draft or hand-back row that cannot be written is a missed reminder. The draft
      // rows are written first, so a throw while the hand-back row is read or written loses only that row.
    }
  }
  try {
    await recordWorktrees(command, input.cwd, response.output, { findProject, folderOf });
  } catch {
    // Display data: a link that cannot be recorded is left out.
  }
}

export const handle = withAttemptWarning('PostToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);

// The dispatch-log rows of the call, on a host whose transcript the Stop hook does not read, where they are the only
// record of what the turn did: a host that reads its transcript folds the turn instead, and gets none.
// - The draft rows, the record of a draft a turn opened (lib/dispatch-owed.mjs draftObligation,
//   docs/hooks.md#review-loop-check), read by lib/transcript-actions.mjs shellCall. An opening's repository is the one
//   its link names, else the project's origin; the Stop hook drops a row of any other.
// - The `call_actions` row, the record the merge hand-back check reads (lib/dispatch-owed.mjs handBackActions,
//   docs/hooks.md#merge-hand-back-check): the call's gate verdicts, filings, pushes and merges, read by shellActions. Only
//   an exit the host reports as zero credits a filing, push or merge: a host that reports none, and a call the host saw
//   not complete, credit none, so the reminder stays. Its gate verdicts are what the output printed either way.
async function recordShellRows(input, command, project) {
  const host = detectHost({ input });
  if (host.capabilities?.transcripts === true) return;
  const run = host.shellRun?.(input.tool_response);
  const output = host.shellOutput?.(input.tool_response)?.output ?? '';
  const { shellActions, shellCall } = await import('../lib/transcript-actions.mjs');
  const call = shellCall(command, output, { error: run?.exitNonzero === true });
  let actions = [];
  try {
    actions = shellActions(command, output, { error: run?.exitZero !== true });
  } catch {
    // A call that cannot be read for its hand-back actions loses that row alone, never its draft rows.
  }
  if (!call && actions.length === 0) return;
  const [{ loadConfig }, { appendEvent, stamp }, { callActionsRow, draftOpenedRow, draftSettledRow }, { GIT_TIMEOUT_MS }, { originRepo, repoName }] = await Promise.all([
    import('../lib/config.mjs'), import('../lib/dispatch-log.mjs'), import('../lib/dispatch-owed.mjs'),
    import('../lib/git.mjs'), import('../lib/remotes.mjs'),
  ]);
  const { config } = loadConfig(project);
  const base = { ts: stamp(Date.now()), session: input.session_id,
    mainThread: !(typeof input.agent_id === 'string' && input.agent_id !== '') };
  if (call) {
    const linked = () => {
      const url = output.split('\n').map((line) => line.trim()).find((line) => /^https:\/\/\S+\/pull\/\d+$/u.test(line));
      return (url ? repoName(url) : null) ?? originRepo(project, { timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });
    };
    if (call.draft) appendEvent(project, config, draftOpenedRow({ ...base, repo: linked(), pr: call.opened ? call.pull : null }));
    // A settle is the repository and pull request a printed review result names itself, so nothing is inferred from the
    // command's words, and a result that names neither settles nothing.
    for (const { repo, pr } of call.reviewed) {
      const name = repoName(repo);
      if (name) appendEvent(project, config, draftSettledRow({ ...base, repo: name, pr }));
    }
  }
  // No repository and no git call: the merge hand-back check matches gates by pull request alone, as the fold does.
  // Accepted residual: `project` follows OpenCode's shell `workdir`, while Stop reads the session folder's log, so a
  // check run in another project's folder is filed there and its refusal is never sent back, one send-back at most.
  if (actions.length) appendEvent(project, config, callActionsRow({ ...base, actions }));
}

// The check-run rows of a finished call, appended to the session's record: all of them in the project of the call's
// folder, one whose folder is unknown too, so a refusal can name it, though it supports no claim held to a tree; and
// each run in the project of the folder it runs in, as that project's config reads the line, when that is another one: its
// pull request body rule reads the record there. A run whose folder is unknown is in no such project. Two worktrees of
// one repository share a state folder but may differ in config, so a run in the other one is filed once, as
// that one reads it, or as the session's own does when only that config names it.
async function recordCheckRuns(input, command, snapshots) {
  const run = detectHost({ input }).shellRun?.(input.tool_response);
  if (!run?.finished) return;
  const [{ checkRows, appendCheckRuns, contributorContext, testFolders, testRuns, statedTrees, treelessRun, workingTree }, { findProject, projectCheckouts, stateDir }, { DEFAULTS, loadConfig }, { sessionFolder }, { walkCommands }] = await Promise.all([
    import('../lib/check-runs.mjs'),
    import('../lib/project.mjs'),
    import('../lib/config.mjs'),
    import('../lib/session-folder.mjs'),
    import('../lib/shell-lex.mjs'),
  ]);
  const agentId = typeof input.agent_id === 'string' ? input.agent_id : null;
  const treeless = treelessRun(command, run);
  const stated = statedTrees(command, run);
  let moved = false;
  // Each folder's trees are read once a call, however many projects its runs are filed in.
  const trees = new Map();
  const tree = (folder) => {
    if (treeless) return {};
    if (!trees.has(folder)) trees.set(folder, workingTree(folder));
    const read = trees.get(folder);
    if (stated.every((each) => read.tree?.startsWith(each))) return read;
    moved = Boolean(read.tree);
    return {};
  };
  const snapshotOf = (project) => {
    const file = path.resolve(project.root, project.paths.config);
    if (!snapshots.has(file)) {
      const result = loadConfig(project);
      const testing = result.current === true && result.errors.length === 0 ? result.config.testing : {};
      snapshots.set(file, { project, file, result, testing,
        origin: { kind: 'project', id: project.root, root: project.root, folder: path.resolve(project.root, project.dir) } });
    }
    return snapshots.get(file);
  };
  const record = (project, keep, lineRuns, contributors) => {
    const { result: { config }, testing } = snapshotOf(project);
    const rows = checkRows({ command, cwd: input.cwd, output: run.output, persisted: run.persisted ?? null,
      exitZero: run.exitZero, exitNonzero: run.exitNonzero, testing, agentId, turnId: input.evidence_turn_id, tree, keep, lineRuns, contributors }).map((row) => ({ ...row, ...treeless, ...(moved && !row.tree ? { filesChanged: true } : {}) }));
    const folder = rows.length ? sessionFolder(stateDir(project, { config }), input.session_id, { checkouts: projectCheckouts(project) }) : null;
    if (folder) appendCheckRuns(folder, rows);
  };
  const home = findProject(input.cwd);
  // A session opened in one project runs tests in another's worktree, and one whose starting folder another session
  // removed gets the home folder as its cwd from the host: both after a `cd` into a worktree, or with `env -C`. Finding
  // a project may ask git, and this runs before the ledger's row, so with a home only the folders a test may have run in
  // are looked at.
  const folders = (home ? testFolders(command, input.cwd) : walkCommands(command, input.cwd).map((entry) => entry.folder))
    .filter((folder) => typeof folder === 'string' && path.isAbsolute(folder) && folder !== input.cwd);
  const projects = new Map();
  for (const folder of new Set(folders)) {
    const project = findProject(folder);
    if (project && !projects.has(project.root) && project.root !== home?.root) projects.set(project.root, project);
  }
  const sources = [
    { origin: { kind: 'defaults', id: 'defaults', root: null, folder: null }, testing: DEFAULTS.testing },
    ...[...(home ? [home] : []), ...projects.values()].map(project => {
      const { origin, testing, file, result } = snapshotOf(project);
      return { origin, testing, read: { file, current: result.current, errors: result.errors } };
    }),
  ];
  const contributors = contributorContext(sources);
  if (!contributors.complete) reportIncomplete(contributors.failures);
  const stateOf = project => stateDir(project, { config: snapshotOf(project).result.config });
  const homeState = home ? stateOf(home) : null;
  if (home && projects.size === 0) {
    record(home, undefined, undefined, contributors);
    return;
  }
  const keeps = [...projects.values()].map((project) => [project, (folder) => folder !== null && findProject(folder)?.root === project.root]);
  // The runs of the whole line: every run any config of the line, the defaults included, reads on it, each once, by its
  // command and folder, as often as the config that reads it most often does. So a run in no project, or one only another
  // project reads, counts too: the line's one count goes to a lone run only, and a count too high only withholds it.
  const most = new Map();
  for (const { testing } of sources) {
    const seen = new Map();
    for (const { key, folder } of testRuns(command, input.cwd, testing)) {
      const id = `${key}\u0000${folder ?? ''}`;
      seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    for (const [id, count] of seen) most.set(id, Math.max(most.get(id) ?? 0, count));
  }
  const lineRuns = [...most.values()].reduce((sum, count) => sum + count, 0);
  const id = (key, folder) => `${key}\u0000${folder ?? ''}`;
  const shared = new Set(keeps.filter(([project]) => home && stateOf(project) === homeState).flatMap(([project, keep]) =>
    testRuns(command, input.cwd, snapshotOf(project).testing).filter(({ folder }) => keep(folder)).map(({ key, folder }) => id(key, folder))));
  if (home) record(home, (folder, key) => !shared.has(id(key, folder)), lineRuns, contributors);
  for (const [project, keep] of keeps) record(project, keep, lineRuns, contributors);
}

// Only independently held source paths and fixed categories leave the invocation.
// JSON path encoding precedes clipping, so control characters cannot create another diagnostic line.
function reportIncomplete(failures) {
  const display = value => {
    const encoded = JSON.stringify(value);
    const suffix = '… [truncated]';
    return encoded.length <= 512 ? encoded : encoded.slice(0, 512 - suffix.length) + suffix;
  };
  const explanation = 'Test counts were withheld because configuration recognition is incomplete.';
  let message = explanation;
  let included = 0;
  for (const failure of failures) {
    const reason = failure.current === true ? 'configuration validation failed' : 'configuration unavailable or invalid';
    const entry = `\nSource ${display(failure.origin.root)}; config ${display(failure.file)}: ${reason}.`;
    const omitted = failures.length - included - 1;
    const notice = `\nAdditional incomplete sources omitted: ${omitted}.`;
    if (message.length + entry.length + notice.length > 8192) break;
    message += entry;
    included += 1;
  }
  if (included < failures.length) message += `\nAdditional incomplete sources omitted: ${failures.length - included}.`;
  print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: message } }));
}

// Records the links of `command`, run from `cwd`, whose output was `output`: for each `aidrian worktree new` of the line
// whose own result, at its place among the line's results, says it created its worktree (session-links-writer.mjs
// createdWorktrees), the worktree git now lists for its branch, in the main checkout of the project of the folder that
// command ran in, with origin as that folder's checkout reads it, filed in that project's session folder. Every step
// after the worktree reader loads, finding each project, its main checkout, origin, the list, and the session folder,
// runs inside LINKS_BUDGET_MS, the calls of one line together: each git read, the tracked-file check of project
// discovery's local file too, is stopped at what is left of it, by SIGKILL, and none starts once it is spent.
async function recordWorktrees(command, cwd, output, { findProject, folderOf }) {
  if (!/\bworktree\b/u.test(command)) return;
  const links = await import('../lib/session-links-writer.mjs');
  const created = links.createdWorktrees(command, cwd, output);
  if (created.length === 0) return;
  const [{ mainRoot }, { listWorktrees }, { canonical }] = await Promise.all([
    import('../lib/git.mjs'), import('../lib/worktree.mjs'), import('../lib/rules/main-checkout.mjs'),
  ]);
  const until = Date.now() + LINKS_BUDGET_MS;
  const left = () => until - Date.now();
  const git = () => ({ timeout: Math.max(1, left()), killSignal: 'SIGKILL' });
  const list = (dir) => listWorktrees(dir, { timeoutMs: Math.max(1, left()), killSignal: 'SIGKILL' });
  const same = (listed, printed) => listed === printed || canonical(listed) === canonical(printed);
  // The calls by the folder they ran in, in the line's order.
  const byFolder = Map.groupBy(created, ({ folder }) => folder);
  for (const [ran, made] of byFolder) {
    if (left() <= 0) return;
    const project = findProject(ran, git);
    if (!project || left() <= 0) continue;
    const main = mainRoot(project.root, git());
    if (!main || left() <= 0) continue;
    const origin = links.originRepository(ran, git());
    const rows = left() > 0 ? links.worktreeRows({ branches: made.map(({ branch }) => branch), created: made, main, origin, list, same }) : [];
    const folder = rows.length && left() > 0 ? folderOf(project, git) : null;
    if (folder) links.recordLinks(folder, rows);
  }
}
