// The hosts the plugin runs on, one adapter a file, and the calls the shared code makes instead of reading a host's
// variables or naming its tools. docs/providers/adding-a-host.md says what an adapter declares; test/adapters.test.mjs
// checks each one. Hooks load this file on every call, so it and the adapters stay small and read no file when loaded.

import path from 'node:path';

import { plainLine } from '../hidden-text.mjs';
import { readAgentIds } from './agent-ids.mjs';
import claudeCode from './claude-code.mjs';
import codex from './codex.mjs';
import opencode from './opencode.mjs';

// Detection order (detectHost): Codex first, because a Codex started from a Claude Code shell inherits that shell's
// variables; OpenCode last, because its environment rule is the weakest: any process started from an OpenCode shell
// inherits OPENCODE=1 and OPENCODE_SESSION_ID, so that rule answers only when no other host's whole detection does.
export const HOSTS = Object.freeze([codex, claudeCode, opencode]);

// A process no adapter claims. Never reported as one of the hosts: its name says it is unknown, and its AI has no brand.
// Payloads and responses pass through every adapter, so a host detection cannot fail open on what a known host sends.
// It is no proof of a Human at a terminal either: an agent whose host variables were unset reads as this, and the
// session itself controls them. So a rule that decides how far a session may go without the Human asks for an
// affirmative capability and refuses this host like any other that declares none (pr-auto-merge.mjs gateVerdict).
export const UNKNOWN_HOST = Object.freeze({
  id: 'unknown',
  name: 'unknown',
  ai: 'the AI',
  sessionId: () => null,
  agentName: () => null,
  effort: () => null,
  subagentEffort: () => null,
  runEnv: () => null,
  toolName: (name) => HOSTS.reduce((each, host) => host.toolName(each), name),
  serverSpelling: (server) => server,
  nativeToolName: (standard) => standard,
  rawToolName: (standard) => standard,
  toolResponse: (response) => HOSTS.flatMap((host) => host.toolResponse(response)),
  // Every adapter's reading of a shell call's response: the first output one reads, and interrupted when any says so.
  shellOutput: (response) => {
    const read = HOSTS.map((host) => host.shellOutput?.(response) ?? { output: null, interrupted: false });
    return { output: read.find((each) => typeof each.output === 'string')?.output ?? null, interrupted: read.some((each) => each.interrupted === true) };
  },
  // A host no adapter claims: its exit status is unknown, so a run is judged by its counts alone.
  shellRun: (response) => {
    const read = HOSTS.map((host) => host.shellRun?.(response)).find((each) => each?.finished);
    return read ? { ...read, exitZero: false } : { output: null, finished: false, exitZero: false };
  },
  hookInput: (input) => HOSTS.reduce((each, host) => host.hookInput(each), input),
  // Nothing says whether this host would let a session push, so a run starts.
  capabilities: Object.freeze({ pushPermission: () => ({ answer: 'unknown' }) }),
});

// The host of this process, from its environment and, in a hook, its payload, in two passes. First, the host whose mark
// the payload carries (an adapter's optional `payloadMark`), in HOSTS order, before any environment is read: a hook's
// payload is written by its host alone, so a hook a bridge runs is that host's whatever variables its process
// inherited. Then each host's whole `detect`, in HOSTS order. A host that declares no mark, as a test's own host does,
// is read by its `detect` alone.
export const detectHost = ({ env = process.env, input = {} } = {}, hosts = HOSTS) =>
  hosts.find((host) => host.payloadMark?.(input) === true)
  ?? hosts.find((host) => host.detect({ env, input }))
  ?? UNKNOWN_HOST;

// Affirmative delivery only: unsupported/unknown hosts cannot consume the attempt's one warning.
export function attemptWarningDelivery(input, event, code, { env = process.env, hosts = HOSTS } = {}) {
  try {
    return detectHost({ input, env }, hosts).capabilities?.attemptWarningDelivery?.({ event, code }) === true;
  } catch {
    return false;
  }
}

// The session and agent a command runs under, from its environment, each null when the host does not tell.
export function sessionIdentity(env = process.env) {
  const host = detectHost({ env });
  return { session: host.sessionId(env), agent: host.agentName(env) };
}

// When the session of a hook's payload began, in epoch milliseconds, as the host's adapter tells it from that payload
// (`capabilities.sessionStartedAt`), or null: a host that declares none, a check that throws, no time, or one still to
// come. A session the host resumes began when it first did.
export function sessionStartedAt(input, { env = process.env, hosts = HOSTS, now = Date.now() } = {}) {
  try {
    const at = detectHost({ env, input }, hosts).capabilities?.sessionStartedAt?.(input);
    return Number.isFinite(at) && at > 0 && at <= now ? at : null;
  } catch {
    return null;
  }
}

// Whether `entry`, an AskUserQuestion result entry of a session transcript, carries a host's positive marks of an answer
// the Human gave in its terminal, by an adapter's `humanAnswer`. A host whose adapter has none never gives such an answer,
// so a rule that needs one refuses there.
export const humanAnswer = (entry, hosts = HOSTS) => hosts.some((host) => host.humanAnswer?.(entry) === true);

// Whether a SubagentStop payload comes from an agent its host runs for itself, such as the one that writes a compaction
// summary, and not from one a session dispatched (an adapter's `capabilities.sideAgentStop`). Only `true` counts, so a
// host that declares none, or a check that throws, has every stop read as a dispatched agent's.
export function isSideAgentStop(input, { env = process.env, hosts = HOSTS } = {}) {
  try {
    return detectHost({ env, input }, hosts).capabilities?.sideAgentStop?.(input) === true;
  } catch {
    return false;
  }
}

// An inherited marker for another host must not suppress a restriction on this shell.
export const feedbackOwnShell = (env = process.env) => HOSTS.some(host => host.capabilities.feedbackOwnShell?.(env));

// The name of the first host whose marker reserves feedback decisions for the Human's own shell, or null: what the
// refusal of `--by human` names, so the message says which setup it is of rather than claiming it of every one.
export const feedbackOwnShellHost = (env = process.env) => HOSTS.find(host => host.capabilities.feedbackOwnShell?.(env))?.name ?? null;

// The commands the Human ran in a session's own prompt, as a shell line the host ran for them (`!` in Claude Code), from
// the transcript's `text`, by an adapter's `humanShellRuns`: [{ command, at, line, stdout }], oldest first, `stdout`
// what the run printed to its standard output when it exited 0, and '' when it did not. A host whose adapter has none
// records no such run, so a rule that reads one finds none there.
export const humanShellRuns = (text, hosts = HOSTS) => hosts.flatMap((host) => host.humanShellRuns?.(text) ?? []).sort((a, b) => a.line - b.line);

// The folders where any host keeps the transcripts its `ownTranscript` vouches for, and a project run reads the
// driver's continuation from (`capabilities.continuedIn`): under the account's home folder `home`, and where `env`
// moves a host's config folder. The write guard refuses them to every unattended session (lib/unattended-write.mjs),
// and the transcripts in them to every session while a project run is under way (lib/transcript-guard.mjs).
export const transcriptFolders = (home, { env = process.env, hosts = HOSTS } = {}) => hosts.flatMap((host) => host.transcriptFolders?.(home, env) ?? []);

// Where a host gives a session a scratch folder of its own, by an adapter's `sessionScratch`: [{ under, read, variable }],
// `under` the folder all of them lie in under the account's home folder `home`, and `read()` those of the session
// `session` alone, by the host's own records. Apart, so the write guard (lib/unattended-write.mjs) reads those records
// only for a write into `under`. `variable`, { name, folder } or null, is the variable the host's shell holds the
// session's own folder in, and that folder as the session's id tells it, or null when it cannot.
export const sessionScratch = ({ session, home }, hosts = HOSTS) => hosts.map((host) => host.sessionScratch).filter(Boolean)
  .map(({ under, folders, variable }) => ({
    under: under(home), read: () => folders({ session, home }), variable: variable ? { name: variable.name, folder: variable.folder({ session, home }) } : null,
  }));
// The names of those variables, for a quick look at a command before anything is read.
export const scratchVariables = (hosts = HOSTS) => hosts.map((host) => host.sessionScratch?.variable?.name).filter(Boolean);

// The prompt the Human typed into a session, as the adapter of the host the call runs under (`input`, a hook's
// payload) reads its transcript: { file, isHuman, timeOf, shellRuns, still }, where `file` is the real path of the
// session's own transcript, kept where the session cannot write (an adapter's `ownTranscript`), `isHuman(entry)` its
// `humanPrompt`, `timeOf(entry)` when the entry was written, in epoch milliseconds, by its `entryTime`, NaN when it
// cannot tell or declares none, `shellRuns(entries)` the shell commands the main session ran, by its `shellRuns`, none
// for an adapter without one, and `still()` whether the path names that transcript yet; null when that host has neither
// `humanPrompt` nor `ownTranscript`, or the payload's transcript is not the session's own. Never another host's adapter.
export const humanPrompts = (input, hosts = HOSTS) => promptReader(detectHost({ input }, hosts), input?.transcript_path, input?.session_id);

// The same reader, by the adapter `host`, of the transcript `transcript` of the session `session`, for a caller that
// knows its host, as the last hop's helper does (lib/handoff-continue.mjs lastHopFinal). `home` is a test's account home.
export function promptReader(host, transcript, session, { home } = {}) {
  if (typeof host?.humanPrompt !== 'function' || typeof host.ownTranscript !== 'function') return null;
  const file = host.ownTranscript(transcript, { session, home });
  // Checked again after the read: the entries count only while the path still names the session's own transcript.
  const timeOf = (entry) => {
    const time = host.entryTime?.(entry);
    return Number.isFinite(time) ? time : Number.NaN;
  };
  // The main session's shell commands, for a host that reads them (an adapter's `shellRuns`), else none.
  const shellRuns = (entries) => (typeof host.shellRuns === 'function' ? host.shellRuns(entries) : []);
  return file ? { file, isHuman: (entry) => host.humanPrompt(entry) === true, timeOf, shellRuns, still: () => host.ownTranscript(file, { session, home }) === file } : null;
}

// The real path of the transcript of `ask.session` that `host` keeps where the session cannot write, the one the Stop
// hook trusts (an adapter's `ownTranscript`), as the adapter finds it from the command's own environment, `ask` being
// { session, cwd, env, home }: by its `trustedTranscript`; null for an adapter without one, or one that finds none,
// as for a transcript under a config folder of the session's own (lib/handoff-continue.mjs endOwnSession).
export function trustedTranscript(host, ask) {
  if (typeof host?.trustedTranscript !== 'function') return null;
  try {
    const file = host.trustedTranscript(ask);
    return typeof file === 'string' ? file : null;
  } catch {
    return null;
  }
}

// `raw`, a hook's payload, in the standard names the shared code reads: `tool_name` as mcp__<server>__<tool> for an MCP tool.
export const normalizeHookInput = (raw, env = process.env) => detectHost({ env, input: raw }).hookInput(raw);

// The names a call goes by: the standard one, and what the host sent when that differs. A project's pattern may name either,
// so a gate or the guard matches both: it is the pattern a project wrote before the layer existed that must not stop matching.
export const toolNames = ({ tool_name: name, raw_tool_name: raw }) => [name, raw].filter((each) => typeof each === 'string' && each !== '');

// The names a deny matches the call by: toolNames; `permission_tool_name`, the standard tool whose permission rules the
// host runs this call under when that is another tool, as an adapter's `hookInput` sets it; and, for a command in a shell
// the lexer cannot read (opaqueShellCommand), the standard Bash. A Bash deny cannot be held to a command no lexer reads,
// so every Bash deny, bare or by prefix, covers it on every platform; a host may do the like only in some setups, as
// Claude Code turns its PowerShell tool off for a Bash deny only on Windows with Git Bash installed
// (code.claude.com/docs/en/tools-reference#bash-deny-rules-also-turn-off-the-powershell-tool). lib/agent-gates.mjs
// reads such a call as matching every Bash(<prefix>) pattern.
// A mixed patch still needs its own permission. Only a denial also sees the file creation.
export function deniedNames(input) {
  const names = [...toolNames(input), input.permission_tool_name, opaqueShellCommand(input) === null ? null : 'Bash'];
  if (fileEditOf(input)?.operations?.some(operation => operation.kind === 'add')) names.push('Write');
  return names.filter((each, i, all) => typeof each === 'string' && each !== '' && all.indexOf(each) === i);
}

// The command of a call that runs one in a shell the shared lexer cannot read, from an adapter's `opaqueShellTools`, or null.
// The guards read it as opaque text, never as Bash, and fail closed for a subagent (lib/config-guard.mjs opaqueWords).
export function opaqueShellCommand({ tool_name: tool, tool_input: given }) {
  const command = given?.command;
  return typeof command === 'string' && HOSTS.some((host) => host.opaqueShellTools?.includes(tool)) ? command : null;
}

// A GitHub tool call as { tool, given }, in the terms of the GitHub MCP server's tool: what a host's connector stands for, from the
// adapter's `githubTools`, with its repository split into `owner` and `repo`, and the adapter's `fixed` values, the inputs its
// tool implies without taking them, such as `draft: false` for a tool that only marks ready. A server alias can reach
// the same matcher through another host. Resolve it here without changing the names checked by permission rules.
export function githubCall(name, given) {
  const tool = HOSTS.map((host) => host.githubTools?.[name]).find(Boolean);
  if (!tool) {
    const standard = typeof name === 'string' && name.startsWith('mcp__') ? UNKNOWN_HOST.toolName(name) : name;
    return { tool: standard, given };
  }
  const [, owner, repo] = /^([^/]+)\/([^/]+)$/u.exec(given[tool.repo]) ?? [];
  const fields = Object.entries(tool.fields).map(([standard, own]) => [standard, given[own]]);
  return { tool: tool.as, given: { owner, repo, ...Object.fromEntries(fields), ...tool.fixed } };
}

// The forms the tool `name` reaches a hook in: the standard one, and as each host sends it.
export const hookForms = (name, hosts = HOSTS) => {
  const standard = UNKNOWN_HOST.toolName(name);
  return [...new Set([standard, ...hosts.map((host) => host.rawToolName(standard))])];
};

// Whether `name` as written is one of those. The form only a model sees reaches no hook.
export const reachesAHook = (name, hosts = HOSTS) => hookForms(name, hosts).includes(name);

// Every way hosts spell a server's name, the written one first.
export const serverSpellings = (server, hosts = HOSTS) => [...new Set([server, ...hosts.map((host) => host.serverSpelling(server))])];

// The variables that say which session a process belongs to, whether a Human attends that session, and its host
// process. A reviewer or a test runs without them.
export const IDENTITY_VARS = Object.freeze([...new Set(HOSTS.flatMap((host) => host.identityVars))]);
// The variables that say which host runs a process. The test suite runs without them, so it gives one result everywhere.
export const DETECT_VARS = Object.freeze([...new Set(HOSTS.flatMap((host) => host.detectVars))]);

// An agent's name without the plugin's prefix, in any host's form.
export const pluginAgentName = (name) => {
  const prefix = HOSTS.map((host) => host.pluginAgentPrefix).find((each) => name.startsWith(each));
  return prefix ? name.slice(prefix.length) : name;
};

// The agent IDs the project at `root` defines itself, over every host's `projectAgentFiles`: { ids, problem }, `ids`
// unknown while `problem` names the read that failed (lib/hosts/agent-ids.mjs).
export const projectAgentIds = (root, hosts = HOSTS) => readAgentIds(root, hosts.map((host) => host.projectAgentFiles).filter(Boolean));

// Whether `type` is in the spelling of a host that namespaces a plugin's agents itself (`pluginAgentsNamespaced`), where
// no project definition can take the name. Any other host's prefix is a plain ID a project may define.
export const namespacedPluginAgent = (type) =>
  HOSTS.some((host) => host.pluginAgentsNamespaced === true && type.startsWith(host.pluginAgentPrefix));

// Every name that `type`, an agent type from a payload, answers to. A host's short form may hold another's, so this repeats
// until no adapter adds one.
export function agentAliases(type) {
  const names = new Set([type]);
  for (const name of names) for (const host of HOSTS) for (const alias of host.agentAliases(name)) names.add(alias);
  return names;
}

// Whether `tool` edits a file, on any host; a host's tool names are its own, so the host need not be known.
export const isFileEditTool = (tool) => HOSTS.some((host) => host.fileEditTools.includes(tool));

// The file edit in a tool call, in one of these shapes, or null when the tool edits no file. Every shape has `targets`, the
// paths it writes as it names them.
//   write     { file, content }: a whole file
//   edit      { file, edits, newText, replaceAll }: replacements in a file
//   notebook  { file }: a cell of a notebook
//   patch     { text, files: [{ kind, file, added }], operations: [{ kind, file, move, text }] }: a patch naming its
//             files, whose text is never known here
// Every path in it is as the host's file tool resolves it (hostPath), as a leading `~` the host expands: the one resolver
// every guard of a file tool reads it through. The tool is the one the host sent (sentName), whose input shape this is.
export function fileEditOf(input) {
  const tool = sentName(input, 'fileEditTools');
  const given = input.tool_input;
  const host = HOSTS.find((each) => each.fileEditTools.includes(tool));
  const edit = host ? host.fileEdit(tool, given ?? {}) : null;
  if (!edit) return edit;
  const resolve = (file) => hostPath(host, file);
  return {
    ...edit,
    ...(edit.file === undefined ? {} : { file: resolve(edit.file) }),
    ...(Array.isArray(edit.files) ? { files: edit.files.map((each) => ({ ...each, file: resolve(each.file) })) } : {}),
    ...(Array.isArray(edit.operations) ? { operations: edit.operations.map((each) => ({ ...each, file: resolve(each.file), move: resolve(each.move) })) } : {}),
    targets: (edit.targets ?? []).map(resolve),
  };
}

// The name of the file tool the host sent the call `input` as: `raw_tool_name`, which an adapter's `hookInput` keeps when
// it gives the call a standard name, else `tool_name`. The input stays in that tool's shape, so its host reads it: an
// OpenCode `edit` call that reads as Edit holds OpenCode's fields, not Claude Code's. `raw_tool_name` counts only as a
// file tool, one of the list `tools` (`fileEditTools` or `fileReadTools`), of the host whose mark the payload carries,
// which that host itself reads as `tool_name`; any other value changes nothing.
function sentName(input, tools) {
  const { tool_name: tool, raw_tool_name: raw } = input;
  const renamed = HOSTS.some((host) => host.payloadMark?.(input) === true && (host[tools] ?? []).includes(raw) && host.toolName(raw) === tool);
  return renamed ? raw : tool;
}

// A path a file tool of `host` names, as the host resolves it: its `filePath`, such as Claude Code's expansion of a
// leading `~`, or the path as it is.
const hostPath = (host, file) => (typeof file === 'string' && typeof host.filePath === 'function' ? host.filePath(file) : file);

// The paths a file-tool read in a tool call names, as the tool names them, a null one standing for the call's folder,
// or null when the tool reads no file through the host's own file tools: a host lists its read tools in
// `fileReadTools` and names their paths with `fileRead(tool, input)`. A host whose reads all run in its shell lists none.
// The tool is the one the host sent (sentName), whose input shape this is.
export function fileReadOf(input) {
  const tool = sentName(input, 'fileReadTools');
  const host = HOSTS.find((each) => (each.fileReadTools ?? []).includes(tool));
  return host ? host.fileRead(tool, input.tool_input ?? {}).map((file) => hostPath(host, file)) : null;
}

// The folders a project keeps `kind` (skills or agents) in, on every host that reads them.
export const projectFolders = (kind) => HOSTS.flatMap((host) => host.projectFolders[kind] ?? []);

// Each host's project agents folder with the model vocabulary that host declares: [{ host, folder, models }], from the
// `projectFolders.agents` and `modelChoices` the adapters already declare. A lint of one of those folders is held to
// its own host's vocabulary, never to another's: a host whose `modelChoices.model` is a list names the models and
// efforts a definition there may ask for, and one whose `model` is null takes free text, so there is nothing to check.
export const projectAgentFolders = (hosts = HOSTS) => hosts
  .filter((host) => typeof host.projectFolders.agents === 'string')
  .map((host) => ({ host: host.id, folder: host.projectFolders.agents, models: host.modelChoices }));

// Whether `host`'s own probe of its config files, `capabilities.setUp({ env, root })`, finds it set up to run this
// plugin for the project at `root`. A host without one, or one that throws, is not found so. The probe reads files
// alone, so a check gives one answer whichever host's shell runs it.
export function probedSetUp(host, ask) {
  try {
    return host.capabilities?.setUp?.(ask) === true;
  } catch {
    return false;
  }
}

// `models` in config.json, per host: { <key>: { model, effort } }.
export const modelChoices = () => Object.fromEntries(HOSTS.map((host) => [host.modelsKey, host.modelChoices]));

// The names of the hosts that keep no transcript the harness can read (`capabilities.transcripts` false), and so write
// no `session` row in the dispatch log: a session on one of them is absent from every figure `aidrian report sessions`
// gives, and absent is not zero (docs/dispatch-log.md#sessions). Names, because a reader of the view is a person.
export const hostsWithoutSessionUsage = (hosts = HOSTS) =>
  hosts.filter((host) => host.capabilities.transcripts === false).map((host) => host.name);

// The names of the hosts whose sessions that view does measure: the rest.
export const hostsWithSessionUsage = (hosts = HOSTS) =>
  hosts.filter((host) => host.capabilities.transcripts !== false).map((host) => host.name);

// Every host's model prices, as { host, models, rows }: the data lib/model-prices.mjs reads. A host with none has no rows.
export const priceTables = (hosts = HOSTS) => hosts.map((host) => ({ host: host.id, models: host.modelPrices?.models ?? [], rows: host.modelPrices?.rows ?? [] }));

// The host instruction files and folders every host loads from the folders above where a session starts, as { files,
// folders, users }: the names of each, and each host's own user folder under `env`, which it reads for every session,
// with the names of the files in it that host loads as the user's own instructions, each { folder, names }.
export function instructionNames(env = process.env, hosts = HOSTS) {
  const declared = hosts.map((host) => host.instructionFiles).filter(Boolean);
  return {
    files: [...new Set(declared.flatMap((each) => each.files ?? []))],
    folders: [...new Set(declared.flatMap((each) => each.folders ?? []))],
    users: declared.map((each) => ({ folder: each.userFolder?.(env), names: each.globalNames ?? [] })).filter(({ folder }) => typeof folder === 'string' && folder !== ''),
  };
}

// The main checkout's paths every host reads from a session in a linked worktree, as { folders, settings }: the
// folders, from the checkout's root, and the settings files, each { file }.
export function mainCheckoutPaths(hosts = HOSTS) {
  const declared = hosts.map((host) => host.mainCheckoutPaths).filter(Boolean);
  return {
    folders: [...new Set(declared.flatMap((each) => each.folders ?? []))],
    settings: declared.flatMap((each) => each.settings ?? []).filter((each) => typeof each?.file === 'string'),
  };
}

// The host programs' subcommands that write the host's own config, as { programs, subcommands, valueOptions }, from
// each adapter's `configCommands`: each subcommand a list of words, as `['mcp', 'add']`, and `valueOptions` the global
// options that take the next word, skipped before it. A host that names none adds none.
export const configCommands = (hosts = HOSTS) => hosts.map((host) => host.configCommands)
  .filter((each) => Array.isArray(each?.programs) && Array.isArray(each.subcommands));

// Every host's own programs, as `claude` and `opencode`: those that start its sessions (`sessionStart`) and those whose
// subcommands write its config (`configCommands`), which a package runner's call may name anywhere (package-runner.mjs).
export const hostPrograms = (hosts = HOSTS) => [...new Set(hosts.flatMap((host) => [...(host.sessionStart?.programs ?? []), ...(host.configCommands?.programs ?? [])]))];

// The npm packages that install a host's program, as { package: program }, from each adapter's optional `packages`: a
// package runner's call of one runs that program (package-runner.mjs), whatever the package's last part is named.
export const packagePrograms = (hosts = HOSTS) => Object.fromEntries(hosts.flatMap((host) => Object.entries(host.packages ?? {})));

// The files and folders where the hosts keep their own logins and the state of their services, for the user whose home
// is `home` under `env`, which Claude Code's confined sandbox denies reading and its sandbox proof tries; Codex's sandbox
// takes no such list (docs/providers/codex.md, its residuals). From each adapter's optional `credentialStores({ env,
// home })`: their union, each an absolute path of plain text.
export const credentialStores = ({ env = process.env, home } = {}, hosts = HOSTS) => [...new Set(hosts.flatMap((host) => host.credentialStores?.({ env, home }) ?? []))]
  .filter((each) => typeof each === 'string' && path.isAbsolute(each) && !CONTROL.test(each));

// The local services the hosts run that start a session no guard holds, each { name, ports, stores }: from each
// adapter's optional `localService` ({ ports }, its fixed ports), with `stores` its own credentialStores, which hold the
// service's password, for the user whose home is `home` under `env`.
export const localServices = ({ env = process.env, home } = {}, hosts = HOSTS) => hosts
  .filter((host) => Array.isArray(host.localService?.ports))
  .map((host) => ({ name: host.name, ports: host.localService.ports, stores: credentialStores({ env, home }, [host]) }));

// The host files of a checkout no session no Human attends writes, from its root, as every host declares them
// (`protectedPaths`): their union, so a session of one host cannot plant what another loads. The write guard refuses
// them at the root of the session's worktree, of each checkout nested in it, of each folder between the two, and of its
// attempt's clone (lib/unattended-write.mjs hostRefused).
// The settings files of every host whose `env` reaches the later sessions started in each of `roots`, and their hooks
// (capabilities.envSettings), and the user's, each once: where an AIDRIAN_ALLOW_* override would turn a guard off unseen.
// A host that names none, as Codex and OpenCode, adds none.
export const envSettingsFiles = (roots, env = process.env, hosts = HOSTS) => [...new Set(hosts.flatMap((host) => host.capabilities?.envSettings?.(roots, env) ?? []))];
export const protectedPaths = (hosts = HOSTS) => [...new Set(hosts.flatMap((host) => host.protectedPaths ?? []))];

// Whether the path whose parts from a confined attempt's clone root, or from a temporary folder, are `segments` is a
// host file some host loads from any depth (`nestedProtected`), which no session no Human attends writes there.
export const nestedProtected = (segments, hosts = HOSTS) => hosts.some((host) => typeof host.nestedProtected === 'function' && host.nestedProtected(segments) === true);

// The globs, from a confined clone's root, of the host files the hosts load from any depth (an adapter's optional
// `nestedGlobs`): their union, in the `**` form git and a sandbox both read.
export const nestedGlobs = (hosts = HOSTS) => [...new Set(hosts.flatMap((host) => host.nestedGlobs ?? []))];
// The same globs as git pathspecs, in any case: git's glob magic matches a `**/` glob at the root too.
export const nestedPathspecs = (hosts = HOSTS) => nestedGlobs(hosts).map((glob) => `:(glob,icase)${glob}`);

// Whether a protected name is a file: one ending .json or .jsonc. Any other is a folder.
export const protectedFile = (name) => /\.jsonc?$/u.test(name);

// The placeholders of the root host files the hosts other than `host` protect: a folder, or a file holding `{}`. The
// starting host's own protected paths are left out, not only its own placeholders, since it may leave one out on purpose.
export const otherPlaceholders = (host, hosts = HOSTS) => protectedPaths(hosts)
  .filter((each) => !(host?.protectedPaths ?? []).includes(each))
  .map((each) => (protectedFile(each) ? { path: each, text: '{}\n' } : { path: each, folder: true }));

// The handoff continue routes `host` can do, of CONTINUE_ROUTES in lib/config-schema.mjs; none for a host that names none.
export const continueRoutes = (host) => host.capabilities.handoffContinue?.routes ?? [];

// What a host says of a push to the repository's remote, before a run no Human attends starts work
// (docs/providers/adding-a-host.md, capabilities.pushPermission). `ask` is { repository, session, cwd, env }, with
// `repository` as `host/owner/repo`.
export const PUSH_ANSWERS = Object.freeze(['allowed', 'denied', 'unknown']);
const DENIAL_FIELDS = ['setting', 'file', 'why', 'fix'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const UNKNOWN_PERMISSION = Object.freeze({ answer: 'unknown' });

// The host's answer, never thrown: { answer: 'allowed' }, { answer: 'unknown' }, or { answer: 'denied', setting, file,
// why, fix }. Unknown for a host without the capability, one that throws or answers outside PUSH_ANSWERS, and a denial
// missing one of its four strings, with a control character in one, or with a `file` that is not absolute: a denial that
// cannot name its setting and its file is not clear.
export const pushPermission = (host, ask) => askPermission(host, 'pushPermission', ask, { answers: PUSH_ANSWERS, named: 'denied', fields: DENIAL_FIELDS });

// What a host says of a merge no human approved, for a note before a run no Human attends
// (docs/providers/adding-a-host.md, capabilities.mergePermission). `ask` is { session, cwd, env }. It allows nothing and
// blocks nothing: 'uncovered' says only that the host blocks such a merge by default, and that no setting it can read
// names one: prose that names none may still cover it.
export const MERGE_ANSWERS = Object.freeze(['uncovered', 'unknown']);
const UNCOVERED_FIELDS = ['setting', 'file', 'why'];

// The host's answer, never thrown: { answer: 'unknown' }, or { answer: 'uncovered', setting, file, why }, as guarded as a
// push denial is.
export const mergePermission = (host, ask) => askPermission(host, 'mergePermission', ask, { answers: MERGE_ANSWERS, named: 'uncovered', fields: UNCOVERED_FIELDS });

// The answer of the host's permission capability `member` to `ask`: one of `answers` alone, or, for the answer `named`,
// with each of `fields`, strings on one line of which `file` is an absolute path. Anything else is unknown.
function askPermission(host, member, ask, { answers, named, fields }) {
  try {
    const read = host?.capabilities?.[member]?.(ask);
    if (typeof read?.then === 'function') {
      Promise.resolve(read).catch(() => {});
      return UNKNOWN_PERMISSION;
    }
    const answer = read?.answer;
    if (!answers.includes(answer)) return UNKNOWN_PERMISSION;
    if (answer !== named) return { answer };
    const said = Object.fromEntries(fields.map((field) => [field, read[field]]));
    const clear = Object.values(said).every((value) => typeof value === 'string' && value.trim() !== '' && !CONTROL.test(value));
    return clear && path.isAbsolute(said.file) ? { answer, ...said } : UNKNOWN_PERMISSION;
  } catch {
    return UNKNOWN_PERMISSION;
  }
}

// What a host says of the background sessions it holds (docs/providers/adding-a-host.md, capabilities.backgroundSessions).
// Each wrapper below never throws and answers one of three shapes: the answer; { unsupported, byDesign: true }, a
// one-line reason the host by design holds no such session, from a host that declares `unsupported` as its whole
// capability; or { problem }, a one-line reason it cannot say now, for a host with no capability, a call that throws or
// answers a promise, and an answer of the wrong shape.
const isLine = (text) => plainLine(text) !== null;
const isRow = (row) => row !== null && typeof row === 'object' && isLine(row.id);

// The wrappers' own reasons, each one line that follows the host's name, as `note <host name>: <reason>` prints it.
const NO_CAPABILITY = 'its adapter says nothing of the background sessions it holds';
const LATE = 'its adapter answered later than asked about its background sessions';
const FAILED = 'its adapter failed while it read its background sessions';
const BAD_LIST = 'its adapter gave background sessions in a shape the harness cannot read';
const BAD_HELD = 'its adapter answered which background sessions it holds in a shape the harness cannot read';
const NO_TYPED = 'its adapter could not read whether a person typed into the session';

// The host's call `member` of capabilities.backgroundSessions with `ask`: { answer }, or a wrapper's other shape.
function askBackground(host, member, ask) {
  try {
    const capability = host?.capabilities?.backgroundSessions;
    if (isLine(capability?.unsupported)) return { unsupported: capability.unsupported, byDesign: true };
    if (typeof capability?.[member] !== 'function') return { problem: NO_CAPABILITY };
    const read = capability[member](ask);
    if (typeof read?.then === 'function') {
      Promise.resolve(read).catch(() => {});
      return { problem: LATE };
    }
    if (read !== null && typeof read === 'object' && !Array.isArray(read) && isLine(read.problem)) return { problem: read.problem };
    return { answer: read };
  } catch {
    return { problem: FAILED };
  }
}

// A host's name for a person, or its id, read through a guard: what a wrapper's reason follows.
export function hostName(host) {
  try {
    return plainLine(host?.name) ?? plainLine(host?.id) ?? 'a host';
  } catch {
    return 'a host';
  }
}

// The background sessions `host` holds, `ask` being { env, run }: { sessions: [{ id, session, name, cwd, startedAt,
// idle, waiting, finished }] }, with `id` one line of plain text, `session`, `name`, and `cwd` plain text or null,
// `startedAt` in milliseconds or null, and `idle`, `waiting`, and `finished` booleans, `finished` true only for a session
// the host says runs no more turn; or a wrapper's other shape.
export function backgroundList(host, ask) {
  const read = askBackground(host, 'list', ask);
  if (!('answer' in read)) return read;
  try {
    const sessions = read.answer?.sessions;
    if (!Array.isArray(sessions) || !sessions.every(isRow)) return { problem: BAD_LIST };
    return {
      sessions: sessions.map((row) => ({
        id: row.id,
        session: plainLine(row.session),
        name: plainLine(row.name),
        cwd: plainLine(row.cwd),
        startedAt: Number.isFinite(row.startedAt) ? row.startedAt : null,
        idle: row.idle === true,
        waiting: row.waiting === true,
        finished: row.finished === true,
      })),
    };
  } catch {
    return { problem: FAILED };
  }
}

// Whether a person typed into the background session `ask.session`, as `host` reads it, `ask` being { session, cwd, env,
// home }: { typed } with `typed` a boolean, or a wrapper's other shape, such as { problem } for a host whose adapter
// declares no `typed`, or one that cannot tell, answering null, so a caller that lists sessions to stop lists none it
// cannot clear.
export function backgroundTyped(host, ask) {
  const read = askBackground(host, 'typed', ask);
  if (!('answer' in read)) return read;
  return typeof read.answer === 'boolean' ? { typed: read.answer } : { problem: NO_TYPED };
}

// Which of `ask.sessions`, each { id, session } as a start record names it, `host` still holds: { held: [true | false
// | null, ...] } in their order, null where it cannot tell; or a wrapper's other shape, which an answer of another
// length or with another value is.
export function backgroundHeld(host, ask) {
  try {
    const sessions = ask?.sessions;
    if (!Array.isArray(sessions) || !sessions.every((each) => each !== null && typeof each === 'object')) {
      return { problem: 'the sessions to look for are not a list of start records' };
    }
    const read = askBackground(host, 'held', ask);
    if (!('answer' in read)) return read;
    const held = read.answer?.held;
    const clear = Array.isArray(held) && held.length === sessions.length && held.every((each) => each === true || each === false || each === null);
    return clear ? { held: [...held] } : { problem: BAD_HELD };
  } catch {
    return { problem: FAILED };
  }
}

// Whether `host` wakes a subagent that ended its turn with the report of `child`, one of its background tasks, from the
// adapter's `capabilities.wakesOnChildReport`. A host that declares none wakes it for no task.
export const wakesOnReport = (host, child) => host.capabilities.wakesOnChildReport?.taskTypes?.includes(child?.type) === true;

// Whether `host` starts a subagent that ended its turn again when `child`, one of its background tasks, finishes: with the
// child agent's report (wakesOnReport) or with the notice of a shell's end (`capabilities.wakesOnTaskEnd`).
export const wakesOnEnd = (host, child) => wakesOnReport(host, child) || host.capabilities.wakesOnTaskEnd?.taskTypes?.includes(child?.type) === true;

// A background task's id, as a host's payloads name one and `aidrian wait` takes one.
export const TASK_ID = /^[\w-]+$/u;

// The longest one wait call may last on every host, in seconds: the shortest `capabilities.waitCall` of one.
export const WAIT_CALL_SECONDS = Math.min(...HOSTS.flatMap((host) => host.capabilities.waitCall?.seconds ?? []));

// Whether `aidrian wait` can wait for `child`, a background task, on `host` (`capabilities.taskOutput`).
export const waitsFor = (host, child) => host.capabilities.taskOutput?.taskTypes?.includes(child?.type) === true;

// What each host says about the tracker guard, as { host, ...capability }.
export const trackerGuards = (hosts = HOSTS) => hosts.map((host) => ({ host, ...host.capabilities.trackerGuard }));
