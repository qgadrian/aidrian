// Whether OpenCode is set up to run this plugin for a project, from OpenCode's config files alone. It reads only the
// variables that locate those files (OPENCODE_CONFIG, OPENCODE_CONFIG_DIR, XDG_CONFIG_HOME, HOME) and no host-detection
// variable, so its answer does not depend on which host's shell runs `aidrian check`; the check also counts that host as
// set up (lib/tracker-check.mjs). OpenCode 2.4.0 reads its global config from OPENCODE_CONFIG_DIR, else from opencode
// under the user's config folder, the file OPENCODE_CONFIG names, and opencode.json or opencode.jsonc, in a folder and
// in its .opencode folder, in the folder a session starts in and every folder above it up to `/` (the embedded source of
// its binary, ConfigDiscovery.discover). The probe reads the project's root and every folder above it up to `/`, the
// folders above the home folder too, at most ANCESTORS_MAX of them. A
// plugin is an entry of the `plugins` list, a string or `{ package, options }` (opencode.ai/docs/plugins); `plugin`, the
// key's singular form, is read too, since a name read where it does not count only adds a warning.

import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const NAMES = ['opencode.json', 'opencode.jsonc'];
// A config larger than this is no config a person wrote, and is not read.
const MAX_BYTES = 1024 * 1024;
// The most folders the walk up from a project's root reads, the root among them.
const ANCESTORS_MAX = 64;

const absolute = (value) => typeof value === 'string' && path.isAbsolute(value);

// The index just past the string that opens with the quote at `start`, or the text's length when it never closes.
function stringEnd(text, start) {
  for (let at = start + 1; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '"') return at + 1;
  }
  return text.length;
}

// `text` without the parts `drop(text, at)` names outside strings: each returns the index to go on from, or -1 to keep.
function outsideStrings(text, drop) {
  let kept = '';
  for (let at = 0; at < text.length;) {
    if (text[at] === '"') {
      const end = stringEnd(text, at);
      kept += text.slice(at, end);
      at = end;
      continue;
    }
    const next = drop(text, at);
    if (next < 0) kept += text[at];
    at = next < 0 ? at + 1 : next;
  }
  return kept;
}

// A line or block comment's end, or -1 when no comment opens at `at`. An unclosed block comment runs to the end.
const comment = (text, at) => {
  if (text.startsWith('//', at)) return text.includes('\n', at) ? text.indexOf('\n', at) : text.length;
  if (text.startsWith('/*', at)) return text.includes('*/', at + 2) ? text.indexOf('*/', at + 2) + 2 : text.length;
  return -1;
};

// A comma whose next mark is a closing bracket: JSONC's trailing comma, dropped.
const CLOSES = /\s*[}\]]/uy;
const trailingComma = (text, at) => {
  if (text[at] !== ',') return -1;
  CLOSES.lastIndex = at + 1;
  return CLOSES.test(text) ? at + 1 : -1;
};

// The value of a JSONC text, or undefined when it does not parse.
export function jsoncValue(text) {
  try {
    return JSON.parse(outsideStrings(outsideStrings(text, comment), trailingComma));
  } catch {
    return undefined;
  }
}

// Whether a plugin specifier names this plugin: the package name aidrian, at a version or not, or a Git specifier or
// path whose last part is plugins/aidrian, the folder the package is.
export function namesThisPlugin(spec) {
  if (typeof spec !== 'string') return false;
  const plain = spec.trim().replaceAll('\\', '/').replace(/\/+$/u, '');
  return plain === 'aidrian' || plain.startsWith('aidrian@') || /(?:^|[/:])plugins\/aidrian$/u.test(plain);
}

// The text of the config file `file`, read through the one descriptor whose kind and size were checked, so a file swapped
// after the check is never what is read; null for a file that is missing, no regular file, or over MAX_BYTES. A named
// pipe opens without waiting (O_NONBLOCK) and is refused. A link is followed: a person's config may live in a dotfiles folder.
function configText(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    return buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Whether the config file `file` lists this plugin. A file that is missing, no regular file, too large, or not JSONC counts as none.
function listsThisPlugin(file) {
  const text = configText(file);
  if (text === null) return false;
  try {
    const config = jsoncValue(text);
    if (typeof config !== 'object' || config === null) return false;
    const entries = [config.plugins, config.plugin].flatMap((list) => (Array.isArray(list) ? list : []));
    return entries.some((entry) => namesThisPlugin(typeof entry === 'string' ? entry : entry?.package));
  } catch {
    return false;
  }
}

const homeOf = (env) => (absolute(env.HOME) ? env.HOME : homedir());

// The folder OpenCode reads its global config from.
function globalFolder(env) {
  if (absolute(env.OPENCODE_CONFIG_DIR)) return env.OPENCODE_CONFIG_DIR;
  return path.join(absolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(homeOf(env), '.config'), 'opencode');
}

// `root` and each folder above it, up to `/`, at most ANCESTORS_MAX of them.
function ancestors(root) {
  const folders = [];
  for (let folder = path.resolve(root); folders.length < ANCESTORS_MAX; folder = path.dirname(folder)) {
    folders.push(folder);
    if (path.dirname(folder) === folder) break;
  }
  return folders;
}

// Every config file OpenCode reads for the project at `root`: the file OPENCODE_CONFIG names, the global config, then
// each folder from `root` up, its .opencode folder beside it. `root` left out reads the global config alone.
function configFiles(env, root) {
  const folders = absolute(root) ? ancestors(root).flatMap((folder) => [folder, path.join(folder, '.opencode')]) : [];
  return [
    ...(absolute(env.OPENCODE_CONFIG) ? [env.OPENCODE_CONFIG] : []),
    ...[globalFolder(env), ...folders].flatMap((folder) => NAMES.map((name) => path.join(folder, name))),
  ];
}

// Whether OpenCode's global config, the file OPENCODE_CONFIG names, or the config of the project at `root`, or of a
// folder above it, when `root` is given, lists this plugin. Never throws.
export function setUp({ env = process.env, root } = {}) {
  try {
    return configFiles(env ?? {}, root).some(listsThisPlugin);
  } catch {
    return false;
  }
}

// The most servers read, and the longest name read: a config past either is no config a person wrote.
const SERVERS_MAX = 64;
const NAME_MAX = 64;
// The keys of `mcp` that name no server, from its config schema, https://opencode.ai/config.json, which takes a server
// both under `mcp.servers` and as a key of `mcp` itself: `servers` holds them, and `timeout` their limits.
const RESERVED = new Set(['servers', 'timeout']);

// What one entry of `mcp` gives the reader, or null for one that defines no running server: only the strings that locate
// its endpoint, its `url` and the arguments of its command, never its executable, headers, environment, OAuth record or
// identity, so no credential a config holds can leave this reader whatever its caller prints.
function endpointOnly(definition) {
  if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) return null;
  if (definition.disabled === true || definition.enabled === false) return null;
  const command = Array.isArray(definition.command) ? definition.command.slice(1).filter((each) => typeof each === 'string') : [];
  return { url: typeof definition.url === 'string' ? definition.url : undefined, args: command };
}

// The MCP servers OpenCode's config files define for the project at `root`, as { name: { url, args } }, the union over
// every file: a name any file defines as a running server is read, since a caller that warns of a server must warn
// wherever one may run, and one every file disables or turns off is read from none. A server is read from `mcp.servers`
// and from `mcp`'s own keys beside it, which OpenCode reads too. Never throws: a file it cannot read or parse holds none.
export function mcpServers({ env = process.env, root } = {}) {
  const found = Object.create(null);
  try {
    for (const file of configFiles(env ?? {}, root)) {
      const text = configText(file);
      const config = text === null ? undefined : jsoncValue(text);
      const mcp = config?.mcp;
      if (typeof mcp !== 'object' || mcp === null || Array.isArray(mcp)) continue;
      const entries = [...Object.entries(mcp).filter(([name]) => !RESERVED.has(name)),
        ...(typeof mcp.servers === 'object' && mcp.servers !== null && !Array.isArray(mcp.servers) ? Object.entries(mcp.servers) : [])];
      for (const [name, definition] of entries) {
        if (Object.keys(found).length >= SERVERS_MAX) return found;
        if (name.trim() === '' || name.length > NAME_MAX || name in found) continue;
        const server = endpointOnly(definition);
        if (server) found[name] = server;
      }
    }
  } catch {
    return found;
  }
  return found;
}
