// OpenCode's adapter, for OpenCode 2.0 and later. docs/providers/adding-a-host.md lists the fields.
// OpenCode runs no hooks.json: the aidrian bridge, a server plugin, sends a hook script the standard envelope with
// OpenCode's own tool name, input, and result inside, and a top-level `opencode` object that marks the payload as
// OpenCode's. This file maps that to the standard names, so the hook scripts read it as they read any host's.
// The facts below come from OpenCode 2.4.0: the types of @opencode/plugin@2.4.0 and the embedded source of its binary.

import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GUARDS, SESSION_GUARDS, STAND_INS } from './opencode-guard-rows.mjs';
import { foldPath } from '../fs.mjs';
import { attachCommand, attachLine, findLine, sessionEnded, startBackground, startFolder, stopBackground, stopLine } from './opencode-background.mjs';
import { mcpToolName, NATIVE_NAMES, RAW_NAMES, standardToolName } from './opencode-names.mjs';
import { dispatchedChild, dispatchRunning, sessionId } from './opencode-dispatch.mjs';
import { laterPlugins, mcpServers, sessionGuardsOption, setUp } from './opencode-setup.mjs';
import { GRANT_ENV, GRANT_FOLDER_ENV } from '../write-grant.mjs';
import { patchEdit } from './patch.mjs';
import { runCommand } from './process.mjs';
import { responseObjects } from './response.mjs';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// The service module the compact route runs as its own command line, and that call's bound: the call's own 10 seconds
// and the start of a node process.
const SERVICE = fileURLToPath(new URL('./opencode-service.mjs', import.meta.url));
const CALL_TIMEOUT = 20_000;
const SERVICE_SESSION = /^ses[\w-]{1,125}$/u;
const HASH = /^[0-9a-f]{64}$/u;

// The compact route's act (handoff-continue.mjs compactInPlace): asks the running service to compact `session`, the
// gate's own session, once its current turn ends, and answers `{ ok: true, id }` or `{ ok: false, reason, sent }`.
// The gate is synchronous, so the call runs as opencode-service.mjs's command line through `run`, spawnSync's shape:
// that process reads the service record itself, so the credential never crosses a process boundary, and the arguments
// carry the call's name, the session id and the compaction's message id alone. The message id is derived from the
// session and the brief's `sha256`, so a second run on the same bytes asks for the same compaction. It starts no session.
// `authorize(message)` is the gate's: it issues the single-use grant for this session and that message id and answers
// `{ token, folder }`, which go to the child in its environment alone (lib/write-grant.mjs); with no grant nothing runs,
// and the service module refuses a call without one in any case.
// `sent` is false only when the request cannot have reached the service: this file refused it, or the service module
// answered `sent: false`. A child that timed out, printed nothing readable, or answered a compaction under another id
// may have sent it, so the session may have been compacted: `sent: true`, never a success.
export function compactSession({ session, sha256, env, run = runCommand, authorize }) {
  if (typeof session !== 'string' || !SERVICE_SESSION.test(session) || typeof sha256 !== 'string' || !HASH.test(sha256)) {
    return { ok: false, reason: 'invalid', sent: false };
  }
  const digest = createHash('sha256').update(`aidrian compact\u0000${session}\u0000${sha256}`).digest('hex');
  const request = { session, message: `msg_aidrian${digest.slice(0, 24)}` };
  const grant = typeof authorize === 'function' ? authorize(request.message) : null;
  if (typeof grant?.token !== 'string' || typeof grant.folder !== 'string') return { ok: false, reason: 'ungranted', sent: false };
  const result = run(process.execPath, [SERVICE, 'compact', JSON.stringify(request)],
    { timeout: CALL_TIMEOUT, env: { ...(env ?? process.env), [GRANT_ENV]: grant.token, [GRANT_FOLDER_ENV]: grant.folder } });
  const line = String(result?.stdout ?? '').trim().split('\n').at(-1) ?? '';
  let answer = null;
  try {
    answer = JSON.parse(line);
  } catch {
    // No answer it can read: the process may have sent the request before it ended.
  }
  if (answer?.ok === true && answer.id === request.message && answer.session === session) return { ok: true, id: answer.id };
  if (answer?.ok === true) return { ok: false, reason: 'malformed', sent: true };
  if (answer?.ok === false && typeof answer.reason === 'string') return { ok: false, reason: answer.reason, sent: answer.sent !== false };
  return { ok: false, reason: 'no-answer', sent: true };
}

// The folder a project keeps its OpenCode agent definitions in, the one `aidrian agents sync` generates into and the
// lint and the review check read. Declared here, where `projectFolders` is, so the one constant costs a hook's load of
// this file nothing: lib/hosts/opencode-agent-files.mjs, which the sync reads the whole mapping from, imports it.
// The host loads a role from this folder on 2.6.6 and 2.6.7 (scripts/opencode-agent-defaults-proof.mjs), and its
// config-agent scan on 2.6.7 reads the `agent` spelling of the name too (lib/hosts/opencode-agent-files.mjs).
export const PROJECT_AGENT_FOLDER = '.opencode/agents';

// Every folder the host reads a project role from, and whether it reads subfolders of it: what a scan for a definition
// that already claims an ID must walk before it calls a source unregistered (lib/hosts/opencode-agent-files.mjs).
export const DISCOVERY_FOLDERS = Object.freeze([
  { folder: '.opencode/agent', recursive: true },
  { folder: '.opencode/agents', recursive: true },
  { folder: '.opencode/mode', recursive: false },
  { folder: '.opencode/modes', recursive: false },
]);

// Every config file whose `agent` or `agents` map can claim a role's ID for the project.
export const AGENT_CONFIG_FILES = Object.freeze(['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']);

// The bridge puts the mark at the top level of the payload, where only the host process writes; a tool's own input sits
// under `tool_input`, so no tool call can add it.
const payloadMark = (input) => isObject(input?.opencode);

// Whether the path whose parts from a confined clone's root are `segments` is a host file of OpenCode at any depth: a
// `.opencode` folder and all it holds, or a config file, either of which can load plugins, or an `.agents` folder and
// all it holds, whose `skills` it loads. OpenCode 2.4.0 looks for `.claude`, `.agents`, `.opencode`, and both config
// files in the folder a session starts in and in every folder above it up to `/`, with no stop at the git root
// (ConfigDiscovery.discover, read as text from its binary), so a nested one loads into every session started below it.
// Names are compared by their folds (foldPath), as a disk that folds full Unicode case reads them, so `.agentſ` is `.agents`.
function nestedProtected(segments) {
  const folded = segments.filter(Boolean).map(foldPath);
  const last = folded.at(-1);
  return folded.includes('.opencode') || folded.includes('.agents') || last === 'opencode.json' || last === 'opencode.jsonc';
}

// Its command line that starts, resumes, attaches to, or serves a session, which lib/handoff-guard.mjs
// hostSessionStartDenial refuses a subagent and a session the background handoff route started. Read from the help of
// an isolated OpenCode 2.4.0 on 2026-11-23, failing closed: each entry below is a word and its subcommand whose help
// was read in full, says it starts no session, and takes no `--server` flag. A command that takes one talks to the
// background service, which OpenCode "discovers or starts" (2.4.0's own text), and a started service serves sessions,
// so every such command is a start: `models`, `stats`, `reload`, and the subcommands of `session`, `machine`, and
// `auth`, `debug agents`, `config`, and `heap-dump`, and `mcp list`, `auth`, and `logout`, and `plugin list`, `check`,
// and `update`. So are no argument, a directory, `run`, `mini`, `acp`, `serve`, `api`, `pair`, `service start` and
// `restart`, `upgrade` and `update`, which may restart the service, `uninstall`, a word a later version adds, and
// `auth export`, whose help was not read. A word that takes subcommands is never listed alone. A `-h` or `--help`
// anywhere before a `--` prints a command's help and starts nothing, as `opencode serve --help` does; `-v`, `--version`,
// and `--completions` count only as the first word. A help flag past the first word on a line with a word the shell
// expands, such as a variable or a brace list, is no help read: the line stays a start.
const INFO = new Set(['-h', '--help', '-v', '--version', '--completions']);
const HELP = new Set(['-h', '--help']);
export const NO_SESSION = Object.freeze([
  ['debug', 'paths'], ['mcp', 'add'], ['plugin', 'add'], ['plugin', 'remove'],
  ['service', 'status'], ['service', 'stop'], ['service', 'get'], ['service', 'set'], ['service', 'unset'],
].map((entry) => Object.freeze(entry)));

// The folders of its own the user's account holds, under `env`'s XDG folders and their defaults below `home`, as the
// 2.4.0 binary names them: `opencode` in the data folder, which holds auth.json and opencode.db, whose `credential`
// table 2.4.0 imports auth.json into; in the state folder, which holds the background service's registration
// (service.json, service-<channel>.json); and in the config folder and OPENCODE_CONFIG_DIR, which hold the service's
// config, whose `service set env` values may be secrets, and opencode.json, which may hold a provider's key.
function credentialStores({ env = {}, home }) {
  const user = typeof home === 'string' && path.isAbsolute(home) ? home : homedir();
  const named = (name) => (typeof env[name] === 'string' && path.isAbsolute(env[name]) ? [env[name]] : []);
  const folders = [
    ...named('XDG_DATA_HOME'), path.join(user, '.local', 'share'), ...named('XDG_STATE_HOME'), path.join(user, '.local', 'state'),
    ...named('XDG_CONFIG_HOME'), path.join(user, '.config'),
  ].map((each) => path.join(each, 'opencode'));
  return [...new Set([...folders, ...named('OPENCODE_CONFIG_DIR')])];
}
// The idle hook's `background` entries, as the bridge sends them under the mark, read as Claude Code's
// `background_tasks`: { id, type, status, description }. `type` is the entry's `kind` and `status` is `running`, since
// OpenCode lists only work that still runs. The id is the one its kind names: a shell's `shellID`, a subagent's
// `childSessionID`, a Code Mode job's `jobID`. Only an entry of the session going idle (`owner`) gets one, since its end
// wakes that session; work a descendant owns wakes the descendant, and an `image` or `video` entry names no id. The stop
// checks count only an entry with a string id (lib/stop-announce.mjs backgroundRunning).
const BACKGROUND_IDS = Object.freeze({ shell: 'shellID', subagent: 'childSessionID', codemode: 'jobID' });
const text = (value) => (typeof value === 'string' && value !== '' ? value : null);
function backgroundTasks(entries, owner) {
  return entries.filter((entry) => isObject(entry) && typeof entry.kind === 'string').map((entry) => {
    const field = Object.hasOwn(BACKGROUND_IDS, entry.kind) ? BACKGROUND_IDS[entry.kind] : null;
    const id = field !== null && owner !== null && entry.sessionID === owner ? text(entry[field]) : null;
    const description = text(entry.description) ?? text(entry.command);
    return { ...(id === null ? {} : { id }), type: entry.kind, status: 'running', ...(description === null ? {} : { description }) };
  });
}

// The `subagent` tool's input with its `agent` as the Agent tool's `subagent_type`, which wins over a key of that name
// the call gives; an input that names no agent stays as it is.
const agentInput = (given) => (isObject(given) && text(given.agent) !== null ? { ...given, subagent_type: given.agent } : given);

// The bridge forwards completed dispatches only. Both native IDs must agree
// with each other and, on a follow-up, with the requested child.
function dispatchResult(input, args) {
  const native = { ...input.tool_response };
  delete native.agentId;
  delete native.resumedAgentId;
  delete native.status;
  const id = dispatchedChild(native, args, input.session_id, input.agent_id);
  if (id) native.agentId = id;
  if (id && dispatchRunning(native)) native.status = 'async_launched';
  return native;
}

const PREFIX = 'aidrian-';
const AGENTS = path.resolve(import.meta.dirname, '../../opencode/agents');
// Config accepts free text. Allow only a single provider/model pair, without variant syntax.
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;

function agentCallValues({ models, name, toolInput }) {
  // No start guidance while the route is disabled. Only fresh dispatches have a native rewrite proof.
  if (name === undefined) return null;
  if (toolInput?.sessionID !== undefined || toolInput?.model !== undefined) return [];
  const agents = models?.opencode?.agents;
  const model = agents && Object.hasOwn(agents, name) && agents[name]?.model;
  if (typeof model !== 'string' || !MODEL.test(model) || model.includes('..')) return [];
  try {
    const file = `${PREFIX}${name}.md`;
    if (readdirSync(AGENTS, { withFileTypes: true }).some(entry => entry.name === file && entry.isFile())) {
      return [[name, { model }]];
    }
  } catch {
    // A package without the native catalog supplies no defaults.
  }
  return [];
}

// A marked payload in the standard names: the tool's, by the leaf from the name and the info the bridge read, with
// `raw_tool_name` keeping what OpenCode sent (lib/hosts/index.mjs toolNames), a subagent call's agent (agentInput), and
// the idle hook's background work as `background_tasks`. A name the leaf cannot read stays as it came.
function standardPayload(input) {
  const standard = standardToolName(input.tool_name, input.opencode.info);
  let named = standard === null || standard === input.tool_name ? input : { ...input, tool_name: standard, raw_tool_name: input.tool_name };
  if (input.tool_name === 'subagent' && standard === 'Agent') {
    let args = agentInput(input.tool_input);
    // Only the dispatch log needs these aliases. Keep native rewrite inputs intact.
    if (input.hook_event_name === 'PostToolUse' && isObject(args)) {
      args = { ...args };
      delete args.resume;
      delete args.run_in_background;
      if (sessionId(args.sessionID)) args.resume = args.sessionID;
    }
    named = { ...named, tool_input: args };
    if (input.hook_event_name === 'PostToolUse' && isObject(input.tool_response)) {
      named.tool_response = dispatchResult(input, args);
    }
  }
  const { background } = input.opencode;
  if (!Array.isArray(background)) return named;
  return { ...named, background_tasks: backgroundTasks(background, text(input.agent_id) ?? text(input.session_id)) };
}

const starts = (args) => {
  const words = args.map((token) => (token.dynamic ? null : token.text));
  if (words.length === 0 || words[0] === null) return true;
  if (INFO.has(words[0])) return false;
  // A help flag past the first word counts only on a line the shell passes as written.
  const options = words.includes('--') ? words.slice(0, words.indexOf('--')) : words;
  if (!args.some((token) => token.dynamic || token.expands) && options.some((word) => HELP.has(word))) return false;
  return !NO_SESSION.some((entry) => entry.every((word, at) => words[at] === word));
};

export default {
  id: 'opencode',
  name: 'OpenCode',
  ai: 'OpenCode',
  // How the plugin's hooks reach it: a bridge plugin runs the hook scripts its routes name, on OpenCode's events
  // (docs/providers/adding-a-host.md). A hook no route names does not run here.
  delivery: 'bridge',
  modelsKey: 'opencode',
  // Configuration accepts free text. Only agentCallValues selects a native model.
  modelChoices: { model: null, effort: null },
  modelPrices: {
    models: [],
    rows: [
      { match: 'openai/gpt-5.5', input: 5, output: 30, cacheRead: 0.1, over: { prompt: 272000, input: 10, output: 45 } },
      { match: 'openai/gpt-6.3-astra', input: 8, output: 40, cacheRead: 0.05, over: { prompt: 272000, input: 16, output: 60 } },
    ].map((row) => ({
      ...row, exactIdentity: true, cacheWrites: false,
      source: 'https://developers.openai.com/api/docs/pricing/', readOn: '2026-12-21',
    })),
  },
  identityVars: ['OPENCODE_SESSION_ID'],
  detectVars: ['OPENCODE', 'OPENCODE_SESSION_ID'],
  payloadMark,
  // Every command its shell tool runs has OPENCODE=1 and OPENCODE_SESSION_ID, the calling session's id. Those variables
  // claim a process only when it holds no hook payload: a payload the bridge sent carries the mark, so one without it,
  // under variables inherited from an OpenCode shell, is another host's hook that lost its own marks, and the unknown host
  // reads it through every adapter. It names no other host's variable: lib/hosts/index.mjs asks it last, so a process
  // another host's detection claims is never read as OpenCode's.
  detect: ({ env, input }) => payloadMark(input)
    || (typeof input?.hook_event_name !== 'string' && env.OPENCODE === '1' && Boolean(env.OPENCODE_SESSION_ID)),
  sessionId: (env) => env.OPENCODE_SESSION_ID || null,
  agentName: () => null,
  attribution: (input) => ({ version: input.opencode?.version, provider: input.opencode?.provider, model: input.opencode?.model }),
  attributionHint: { provider: 'CURRENT_PROVIDER', model: 'CURRENT_MODEL' },
  effort: () => null,
  subagentEffort: () => null,
  runEnv: () => null,
  pluginAgentPrefix: PREFIX,
  agentAliases: (type) => (type.startsWith(PREFIX) ? [type.slice(PREFIX.length)] : []),
  // Its tool names come from one table, opencode-names.mjs. A name alone reads only a built-in tool's: an MCP tool's
  // standard name needs the info the bridge reads (hookInput).
  toolName: (name) => standardToolName(name) ?? name,
  // An MCP server's namespace, as its registry spells the server's name (core/src/tool/mcp.ts).
  serverSpelling: (server) => server.replace(/[^a-zA-Z0-9_-]/gu, '_'),
  // The name the model calls: an MCP tool's as OpenCode's registry gives it. A hook receives an MCP tool's standard name
  // with that one as `raw_tool_name`, but rawToolName keeps the standard one, since a name alone cannot be read back.
  nativeToolName: (standard) => NATIVE_NAMES[standard] ?? mcpToolName(standard) ?? standard,
  rawToolName: (standard) => RAW_NAMES[standard] ?? standard,
  // An MCP call's result, direct or inside Code Mode, is `{ output, content }` (OpenCode 2.7.0). `output` is the
  // server's structuredContent when it sent one, its only top-level name; an MCP app's answer also keeps it at
  // `metadata.mcpApp.structuredContent`. Without it, `output` is the text blocks joined by newlines: null when that
  // text is empty, and, when the tool declares no output schema and the text starts with `{` or `[`, parsed as JSON or
  // left as the string when that fails. So an object `output` alone does not show the server sent structuredContent.
  // `content` is the blocks, whose text need not be JSON (test/fixtures/hosts/opencode/tracker-read-structured.json
  // shows structured `output` beside plain text). The candidates run: the result, `output` when it is a non-array
  // object, then the first text block that parses, only when that value is a non-array object, as Codex's
  // structuredContent does. Each caller picks among them its own way: the workspace reader takes the first with a
  // usable value, so `output` wins only when it holds the field (opencode-adapter.test.mjs, the conflicting workspaces
  // case), and the issue-text reader keeps the later of two equally complete reads of one issue
  // (project-issue-text.test.mjs, the later of equals).
  toolResponse(response) {
    const [direct, ...rest] = responseObjects(response);
    return [direct, ...(isObject(direct?.output) ? [direct.output] : []), ...rest].filter(Boolean);
  },
  // A shell call's result, `{ output: { output, exitCode }, content, metadata }`: the command's output is the text under
  // `output.output`. The bridge sends only a call that completed, so none is interrupted.
  shellOutput: (response) => ({ output: typeof response?.output?.output === 'string' ? response.output.output : null, interrupted: false }),
  shellRun(response) {
    const { output, exitCode } = response?.output ?? {};
    const finished = response?.metadata?.status === 'completed' && typeof output === 'string' &&
      Number.isSafeInteger(exitCode) && exitCode >= 0;
    return { output: finished ? output : null, finished, exitZero: finished && exitCode === 0, exitNonzero: finished && exitCode !== 0 };
  },
  // A marked call reads under its standard name, as the shell tool reads as Bash and the file tools as Edit and Write.
  hookInput: (input) => (payloadMark(input) ? standardPayload(input) : input),
  // Its file tools and their inputs, read on 2026-12-29 from the installed OpenCode 2.7.0's own tool schemas and not
  // from a recorded live payload: `write` { path, content }, `edit` { path, oldString, newString, replaceAll }, and
  // `patch` { patchText }, whose `*** Begin Patch` format that same bundle carries. `write`'s schema declares those
  // two keys and no others — `path`, "Path to the file to write to", and `content` — so `filePath` is none of its
  // input: where that bundle reads `path ?? filePath` it is a consumer mapping a call to file locations, and what the
  // adapter owes that spelling belongs to a reader of these schemas rather than to this list. A call reaches a hook as
  // Edit or Write with its input as OpenCode gave it, and lib/hosts/index.mjs fileEditOf reads it by `raw_tool_name`,
  // the name this list holds.
  fileEditTools: ['edit', 'write', 'patch'],
  fileEdit(tool, given) {
    if (tool === 'write') return { shape: 'write', file: given.path, content: given.content, targets: [given.path] };
    if (tool === 'edit') {
      return { shape: 'edit', file: given.path, edits: [{ old_string: given.oldString, new_string: given.newString, replace_all: given.replaceAll === true }], newText: given.newString, replaceAll: given.replaceAll === true, targets: [given.path] };
    }
    return patchEdit(String(given.patchText ?? ''));
  },
  // A path its file tools name, as they resolve it (core/src/file-access.ts resolvePath): a leading `~` or `~/` is the
  // home folder, folded as text. A path that names another machine, behind the `machines` flag, is read as a local one.
  filePath(file) {
    if (file === '~') return homedir();
    return file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : file;
  },
  // Its file tools that read, and the path each names, from the same schemas: `read` { path }, and `grep` and `glob`
  // { path }, the call's folder when unset, which `glob` also reads the words `undefined` and `null` as. A glob's pattern
  // and a grep's `include` name no folder: ripgrep matches them inside the one it searches, and follows no link there.
  fileReadTools: ['read', 'grep', 'glob'],
  fileRead(tool, given) {
    if (typeof given.path !== 'string') return [null];
    return [tool === 'glob' && (given.path === 'undefined' || given.path === 'null') ? null : given.path];
  },
  sessionStart: { programs: ['opencode'], starts },
  // The npm packages that install its program, which a package runner runs as `opencode` (lib/package-runner.mjs).
  packages: { '@opencode/cli': 'opencode', 'opencode-ai': 'opencode' },
  // The subcommands of its program that write its config, a credential, a pairing, the session store, or the program
  // itself, and its global options that take the next word: the agent gate hook refuses them to a session no Human
  // attends (lib/unattended-write.mjs). From the same reading of 2.4.0's help as NO_SESSION: the first twelve were listed
  // before it; `machine add` and `remove` and `pair` write a pairing; `auth` stands whole, as its `export` help was not
  // read; `session import` and `delete` write the store `opencode -c` resumes from; `uninstall`, `upgrade`, and `update`
  // replace or remove the program; and `service stop` stops the service every OpenCode session on the machine uses.
  // `auth` whole does not shadow the four `auth` entries: a lone word matches only as the first word, and an entry of two
  // anywhere in the call, as past the value of an option this list does not name (unattended-shell.mjs runsDeclared).
  configCommands: {
    programs: ['opencode'],
    subcommands: [
      ['mcp', 'add'], ['mcp', 'auth'], ['mcp', 'logout'], ['auth', 'login'], ['auth', 'logout'], ['auth', 'import'], ['auth', 'switch'],
      ['plugin', 'add'], ['plugin', 'remove'], ['plugin', 'update'], ['service', 'set'], ['service', 'unset'],
      ['machine', 'add'], ['machine', 'remove'], ['pair'], ['auth'],
      ['session', 'import'], ['session', 'delete'], ['uninstall'], ['upgrade'], ['update'], ['service', 'stop'],
    ],
    valueOptions: ['--server', '--log-level', '--completions', '--session', '-s', '--prompt'],
  },
  // Its logins and its service's state, which Claude Code's confined sandbox denies reading and its sandbox proof tries;
  // Codex's sandbox takes no such list (lib/hosts/index.mjs credentialStores).
  credentialStores,
  // Its background service, which runs sessions and shell commands as the user for any caller that holds the password
  // in `service.json` of its state folder, one of credentialStores: the port 2.4.0's source gives it on the release
  // channel, on the loopback address. The agent gate hook refuses a session no Human attends a shell command that names
  // the port or a credential store, since root Stop checks cannot guard tool calls in a session the service starts
  // (lib/handoff-guard.mjs hostServiceDenial).
  localService: { ports: [49374] },
  projectFolders: { agents: PROJECT_AGENT_FOLDER },
  // Where a project defines a role of its own, which the host loads in place of a packaged one of the same ID
  // (lib/hosts/agent-ids.mjs).
  projectAgentFiles: { folders: DISCOVERY_FOLDERS, configs: AGENT_CONFIG_FILES },
  // The host files of a checkout a session no Human attends never writes, from its root: `.opencode/plugins/` loads code
  // into the next session there, either config file can name plugins, and 2.4.0 loads skills from the `skills` folder of
  // `.agents` (its opencode.config.compatibility plugin), held whole (lib/unattended-write.mjs).
  protectedPaths: ['.opencode', 'opencode.json', 'opencode.jsonc', '.agents'],
  nestedProtected,
  // The same files at any depth, as globs from a clone's root in the `**` form git and the sandbox both read: a confined
  // session's sandbox denies them, and the write guard lists the git index's links among them.
  nestedGlobs: ['**/.opencode', '**/.opencode/**', '**/opencode.json', '**/opencode.jsonc', '**/.agents', '**/.agents/**'],
  mainCheckoutPaths: { folders: [], settings: [] },
  capabilities: {
    attemptWarningDelivery: ({ event, code }) => (code === 0 && ['SessionStart', 'PostToolUse'].includes(event))
      || (code === 2 && ['PreToolUse', 'PostToolUse', 'Stop'].includes(event)),
    // Tool guards are optional and cannot attest to a question answer. Even a partial
    // shell marker keeps feedback decisions in the Human's independent shell.
    feedbackOwnShell: env => env.OPENCODE === '1' || Boolean(env.OPENCODE_SESSION_ID),
    // Both results arrive in a new turn, including shell failures and timeouts.
    wakesOnChildReport: { taskTypes: ['subagent', 'shell'] },
    // The bridge's dispatch hook writes a `dispatch` row of the dispatch log (opencode/bridge.mjs, its limits in
    // docs/providers/opencode.md#limits). That row is what closes a `dispatch_owed` row, so this host is reminded of an
    // owed review dispatch (lib/dispatch-owed.mjs).
    dispatchRows: true,
    taskOwnerCheck(input) {
      const owned = new Map();
      const seen = new Set();
      if (input.hook_event_name === 'SubagentStop' && sessionId(input.agent_id) && sessionId(input.session_id) &&
          input.session_id !== input.agent_id && Array.isArray(input.opencode?.background)) {
        for (const entry of input.opencode.background) {
          if (entry?.kind !== 'subagent' && entry?.kind !== 'shell') continue;
          const id = entry[BACKGROUND_IDS[entry.kind]];
          if (entry.kind === 'subagent' ? !sessionId(id) : typeof id !== 'string' || !/^sh_[a-zA-Z0-9]+$/u.test(id)) continue;
          if (seen.has(id)) owned.delete(id);
          else if (entry.sessionID === input.agent_id && id !== input.session_id) owned.set(id, entry.kind);
          seen.add(id);
        }
      }
      return task => owned.has(task.id) && owned.get(task.id) === task.type;
    },
    // The root session's creation time, which the bridge reads with the session's parents before a guarded shell call.
    sessionStartedAt: (input) => input.opencode?.started_at,
    promptReply: true,
    contextSample: true,
    agentCallValues,
    foregroundFlag: () => false,
    transcripts: false,
    mergeGuard: false,
    // This host's guards write a guard receipt, which is the weaker claim it can make where `mergeGuard` cannot be
    // declared at all: not that delivery is unconditional, but that a guard of the setup now running judged a call of
    // this session, or of a descendant whose ancestry walk finished, lately. `hostGuardReceipt` in lib/guard-receipt.mjs
    // reads it and answers `live`, `stale`, `foreign`, `absent`, or `unreadable`, of which only `live` permits anything;
    // that file says what each state means, why none of the other four may ever be exempted, and why the receipt is a
    // discipline boundary and not a security one. The read is there and not here because an adapter may import only
    // leaf modules of Node's built-ins. A guard writes a receipt only under a setup the bridge published, which it does
    // only once the blocking tool hook and the shell callback both registered, so a default install, which routes no
    // tool guard at all, leaves no receipt to read.
    mergeGuardReceipt: true,
    trackerGuard: {
      verified: 'none',
      evidence: 'the bridge records tracker reads by default; checking tracker writes requires sessionGuards: true and successful guard setup',
      unguardedRoutes: [{ name: 'any MCP tool without active session guards', reason: 'the sessionGuards plugin option defaults to false' }],
    },
    // Whether OpenCode is set up to run this plugin here, `setUp({ env, root })`, from its config files alone
    // (opencode-setup.mjs): `aidrian check` names OpenCode's unguarded routes, and the gap below, only then
    // (lib/tracker-check.mjs).
    setUp,
    // The MCP servers OpenCode's own config files define here, `mcpServers({ env, root })`, by name and endpoint alone
    // (opencode-setup.mjs): `aidrian check` reads them to name a tracker connection the guard's patterns miss, and
    // prints the name only, never a header, an environment, an OAuth record or a URL (lib/tracker-check.mjs).
    mcpServers,
    // What the plugin entries of those same config files ask of the optional guards, `sessionGuardsOption({ env, root })`
    // (opencode-setup.mjs): `aidrian check` adds its answer to the `unguarded` warning as the one clause that tells a
    // default install from an opted-in one (lib/tracker-check.mjs). It reads the entry's `options`, so it says what an
    // install asks for and never that a callback is live, which no config file holds; an install whose setup registered
    // nothing is therefore the opt-in it is written as, and `unguarded.what` names that path uncovered.
    sessionGuardsOption,
    // The bridge's route rows and stand-ins, from the leaf lib/hosts/opencode-guard-rows.mjs that opencode/routes.mjs re-exports:
    // `aidrian check` names each blocking script of hooks.json that `guards`, or `sessionGuards` where
    // `sessionGuardsOption` answers 'on', leaves unrouted, and no stand-in (lib/tracker-check.mjs unroutedGuards).
    guardRoutes: { guards: GUARDS, sessionGuards: SESSION_GUARDS, standIns: STAND_INS },
    // The plugin entries those same config files order after this plugin's, `laterPlugins({ env, root })`
    // (opencode-setup.mjs): one of them loads after this plugin, where a call's `tool` and `input` are both still
    // mutable once the guards have answered, which is the path `unguarded.what` names as `later plugins`.
    // `aidrian check` names the entries an install is configured with (lib/tracker-check.mjs laterPluginWarnings) and,
    // reading configuration alone, says nothing of whether one of them ran or changed a call.
    laterPlugins,
    // Setup detection cannot confirm which guards run in a session.
    unguarded: { what: 'tool guards are off by default. The plugin option sessionGuards: true turns them on after setup; until it is on, a call through any tool they check passes unchecked. Root and child Stop run either way, so the subagent delivery check writes the `Handoff file:` a brief named when the agent itself did not and sends the agent back for one it still owes. Independent shells, later plugins and setup failures can bypass checks. Its skills run with a Human attending; a session the handoff\'s background route starts runs with none, under the same gaps', doc: 'docs/providers/opencode.md#limits' },
    // Nothing here says whether OpenCode would let a session push to the remote.
    pushPermission: () => ({ answer: 'unknown' }),
    // How a session goes on after its handoff (session.handoff.continue), both over the machine's managed service. The
    // background route, the default: the gate starts the new session over the service's session routes
    // (lib/hosts/opencode-background.mjs), in the folder the service records the handing-off session in, `startFolder`,
    // under that session's agent and model, with the gate's first message; `stopBackground` stops its agent,
    // `sessionEnded` says whether it runs no more, and `attachLine` and `attachCommand` say how to open it. The compact
    // route: the gate asks the service to compact the session that ran it, in place, once its turn ends (`compact`,
    // compactSession above), and arms nothing. Each write runs only with the single-use grant the gate issues once its
    // checks passed, `authorize` (lib/write-grant.mjs). No clear route: it needs a person to type the clear command. No
    // `replaceTerminal`: nothing here ends a session from inside it, so the handing-off session stays open. No
    // `startChoice`: the new session runs the handing-off session's own model, and session.handoff.models.opencode is
    // read by nothing.
    handoffContinue: {
      routes: ['compact', 'background'],
      steps: {
        compact: 'nothing to type, since a session the machine\'s managed OpenCode service serves, never one started with --standalone or --server, compacts in place once this turn ends and goes on with a summary of its own conversation',
        background: 'nothing to type, since a new session starts on the machine\'s managed OpenCode service and resumes from the brief by itself',
      },
      compact: ({ session, sha256, env, run, authorize }) => compactSession({ session, sha256, env, run, authorize }),
      startBackground: ({ session, slug, chain, env, prompt, hold, identify, attempt, run, start, unjudged, authorize }) => startBackground({ session, slug, chain, env, prompt, hold, identify, attempt, run, start, unjudged, authorize }),
      startFolder: ({ session, env, run }) => startFolder({ session, env, run }),
      stopBackground: ({ id, env, run, authorize }) => stopBackground({ id, env, run, authorize }),
      sessionEnded: ({ id, session, env, run }) => sessionEnded({ id, session, env, run }),
      stopLine,
      findLine,
      attachLine,
      attachCommand,
    },
    // The handoff's background route starts sessions here, which `aidrian sessions idle` cannot list: one the route
    // started stays open after its work, and `opencode --session <id>` opens it. No project start. docs/providers/opencode.md#limits.
    backgroundSessions: { unsupported: 'the handoff\'s background route starts sessions here that the harness cannot list; one stays open after its work, and `opencode --session <id>` opens it' },
  },
};
