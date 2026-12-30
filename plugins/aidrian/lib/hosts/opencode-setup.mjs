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

// Each error of a path that cannot exist, which is a config absent and no read that failed: no entry of that name, a
// path through something that is no folder, such as an `.opencode` file where the walk expects the folder, and a name
// no filesystem can hold. A warning an operator cannot act on costs the warnings they can their place under UNREAD_MAX.
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG']);

// The text of the config file `file`, read through the one descriptor whose kind and size were checked, so a file swapped
// after the check is never what is read: { text } for one that was read, { why } for one that exists and could not be,
// in the words a warning uses, and null for one that cannot exist (ABSENT), which is no failure. A named pipe opens without
// waiting (O_NONBLOCK) and is refused. A link is followed: a person's config may live in a dotfiles folder.
function configRead(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { why: 'it is no regular file' };
    if (stat.size > MAX_BYTES) return { why: `it is over ${MAX_BYTES} bytes` };
    const buffer = Buffer.alloc(stat.size);
    return { text: buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8') };
  } catch (error) {
    return ABSENT.has(error?.code) ? null : { why: 'it could not be opened' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The config of the file `file`: { config } for one that parsed to an object, { why } for one that exists and could not
// be read or parsed, and null for one that is missing. A document that is no object holds no key this reader reads.
function configOf(file) {
  const read = configRead(file);
  if (read === null || read.why) return read;
  const config = jsoncValue(read.text);
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return { why: 'it is no JSONC document' };
  return { config };
}

// A config's plugin entries, in the order OpenCode loads them: its own normalization concatenates the legacy singular
// key first and `plugins` after it, which only `laterPlugins` reads anything into; the other readers here ask set
// questions of the entries, which no order answers differently.
const pluginEntries = (config) => [config.plugin, config.plugins].flatMap((list) => (Array.isArray(list) ? list : []));

// Whether the config file `file` lists this plugin. A file that is missing, no regular file, too large, or not JSONC counts as none.
function listsThisPlugin(file) {
  try {
    const { config } = configOf(file) ?? {};
    return Boolean(config) && pluginEntries(config).some((entry) => namesThisPlugin(typeof entry === 'string' ? entry : entry?.package));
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

// The `experimental` object of each config document OpenCode reads for the project at `root`: each config file
// `configFiles` walks, and the document OPENCODE_CONFIG_CONTENT holds inline. { experimental, unread }, where
// `experimental` lists each document's object and `unread` names each document that exists and could not be read,
// which the bridge reads as every Code Mode flag on (opencode/bridge.mjs codeModeRefusal, through configCodeModeFlags
// in opencode-names.mjs). A managed config and an integration document are no file this reads; the registry's tool
// list and OPENCODE_FLAGS are the bridge's other sources. It imports nothing but built-ins, so the bridge may load it
// in OpenCode's Bun. Never throws.
export function configExperimental({ env = process.env, root } = {}) {
  const experimental = [];
  const unread = [];
  const take = (config) => { if (typeof config.experimental === 'object' && config.experimental !== null) experimental.push(config.experimental); };
  try {
    const content = (env ?? {}).OPENCODE_CONFIG_CONTENT;
    if (typeof content === 'string' && content.trim() !== '') {
      const config = jsoncValue(content);
      if (typeof config !== 'object' || config === null || Array.isArray(config)) unread.push({ file: 'OPENCODE_CONFIG_CONTENT', why: 'it is no JSONC document' });
      else take(config);
    }
    for (const file of configFiles(env ?? {}, root)) {
      const read = configOf(file);
      if (read === null) continue;
      if (read.why) unread.push({ file, why: read.why });
      else take(read.config);
    }
  } catch {
    unread.push({ file: null, why: 'this reader failed' });
  }
  return { experimental, unread };
}

// The most servers read, the longest name read, and the most unread files reported: a config past either cap is no
// config a person wrote, and a folder a walk cannot enter would otherwise report every name it tried.
const SERVERS_MAX = 64;
const NAME_MAX = 64;
const UNREAD_MAX = 8;

// What the plugin entries OpenCode would load for the project at `root` ask of the session guards, which `setUp` cannot
// say: it reads only whether this plugin is listed, so a default install and an opted-in one are one answer there.
// `sessionGuards` is 'on' when an entry naming this plugin carries `sessionGuards: true`, the value the plugin itself
// consumes (opencode/install.mjs), so another type is that consumer's own no, and one entry that asks is enough, since
// OpenCode installs the plugin for each entry it loads; 'off' when every entry read asks nothing; and 'unknown' when a
// read failed and none that was read asks, so no caller reports a default install for a config it could not read.
// `unread` names each read this reader could not make, { file, why }, as `mcpServers` does, an entry whose `options` is
// no object among them: that shape names no option, which is not naming none. Never throws, and says nothing of whether
// a registration took effect, which is in no config file.
export function sessionGuardsOption({ env = process.env, root } = {}) {
  const unread = [];
  let on = false;
  const fail = (file, why) => { if (unread.length < UNREAD_MAX) unread.push({ file, why }); };
  try {
    for (const file of configFiles(env ?? {}, root)) {
      const read = configOf(file);
      if (read === null) continue;
      if (read.why) {
        fail(file, read.why);
        continue;
      }
      for (const entry of pluginEntries(read.config)) {
        if (typeof entry === 'string' || !namesThisPlugin(entry?.package)) continue;
        const { options } = entry;
        if (options === undefined) continue;
        if (typeof options !== 'object' || options === null || Array.isArray(options)) fail(file, 'it lists this plugin with an "options" key that holds no object');
        else if (options.sessionGuards === true) on = true;
      }
    }
  } catch {
    fail(null, 'this reader failed');
  }
  const read = unread.length === 0 ? 'off' : 'unknown';
  return { sessionGuards: on ? 'on' : read, unread };
}

// The most plugin entries `laterPlugins` names. A list cut short is no answer, so a config past this cap is refused by
// name, as a config past the others here is.
const LATER_MAX = 16;

// Every config file OpenCode applies for the project at `root`, in the order it applies them, which is the order the
// plugin entries of those files load in: its global config, the file OPENCODE_CONFIG names, then each folder from the
// topmost down to `root`, and after all of those the `.opencode` folder of each folder of that same walk, the nearest
// last. `configFiles` walks the same files in the order the probe reads them, which answers whether any file holds
// something and so needs no order; only this reader reads an order into them.
// Read from OpenCode 2.6.7's binary as text, not from a run: `ConfigPluginSource.scan` flat-maps each document's
// `plugins` in the order `Config.load` assembles the documents, which is the order above. Plugins of a folder,
// `<folder>/plugin` and `<folder>/plugins`, are scanned before every entry a config file names, so one of those never
// loads after this plugin; a managed config, `OPENCODE_CONFIG_CONTENT`, and an integration document are no file this
// reader reads, and docs/providers/opencode.md#limits names them as what it does not see.
function loadOrder(env, root) {
  const folders = absolute(root) ? ancestors(root).toReversed() : [];
  const files = (folder) => NAMES.map((name) => path.join(folder, name));
  return [
    ...files(globalFolder(env)),
    ...(absolute(env.OPENCODE_CONFIG) ? [env.OPENCODE_CONFIG] : []),
    ...folders.flatMap((folder) => files(folder)),
    ...folders.flatMap((folder) => files(path.join(folder, '.opencode'))),
  ];
}

// The plugin one entry loads, or null for an entry that loads none: a string is a package or a path, and one that
// opens with `-` removes a plugin instead of loading one, which OpenCode reads in that form alone; the object form
// carries the name under `package`.
function pluginNamed(entry) {
  const spec = typeof entry === 'string' ? entry : entry?.package;
  if (typeof spec !== 'string' || spec.trim() === '') return null;
  return typeof entry === 'string' && spec.startsWith('-') ? null : spec;
}

// The plugin entries OpenCode's config files order after this plugin's own, for the project at `root`, as
// { later, unread }: `later` names each of them, in the order they load, and `unread` names each read this reader
// could not make, { file, why }, as `mcpServers` does. An entry ordered after this one loads after it, where a call's
// `tool` and `input` are both still mutable once this plugin's guards have answered, so the install that carries that
// risk is named instead of left for a reader to work out.
// It reads configuration alone, so it says which entries load later and nothing of whether one of them registered a
// callback, ran, or changed a call, none of which is in a config file. An entry that names this plugin is none of
// them, and the first such entry is where "after" starts: OpenCode loads one plugin per target, so a second entry
// naming it adds nothing, and starting at the first keeps every entry between the two named rather than dropped. A
// name already listed is listed once, since it loads once.
// `unread` is sticky, as it is for `sessionGuardsOption`: a file nobody could read could have carried this plugin's
// entry, or an entry after it, so a caller says a read failed instead of reporting that no plugin loads later. Never
// throws: a failure of the walk itself is one more unread entry.
export function laterPlugins({ env = process.env, root } = {}) {
  const later = [];
  const unread = [];
  const fail = (file, why) => { if (unread.length < UNREAD_MAX) unread.push({ file, why }); };
  try {
    let found = false;
    for (const file of loadOrder(env ?? {}, root)) {
      const read = configOf(file);
      if (read === null) continue;
      if (read.why) {
        fail(file, read.why);
        continue;
      }
      for (const entry of pluginEntries(read.config)) {
        const named = pluginNamed(entry);
        if (named === null) continue;
        if (namesThisPlugin(named)) {
          found = true;
          continue;
        }
        if (!found || later.includes(named)) continue;
        if (later.length >= LATER_MAX) {
          fail(file, `it lists more plugin entries after this one than this check reads, ${LATER_MAX}`);
          return { later, unread };
        }
        later.push(named);
      }
    }
  } catch {
    fail(null, 'this reader failed');
  }
  return { later, unread };
}

// A reference to a variable, which a client expands in its own environment and this reader never resolves
// (docs/project-folder.md). Two constants, since a global one carries its lastIndex from one test to the next.
const REFERENCE = /\{env:[A-Za-z_][A-Za-z0-9_]*\}/u;
const REFERENCES = /\{env:[A-Za-z_][A-Za-z0-9_]*\}/gu;
// A value that is one reference whole, which may stand for an endpoint: a remote server's `url` is often written so.
const WHOLE_REFERENCE = /^\{env:[A-Za-z_][A-Za-z0-9_]*\}$/u;
// What a reference stands in for while a value is parsed. A URL that still holds it past the scheme, host and port
// is one whose endpoint this reader cannot name.
const PLACEHOLDER = 'reference.invalid';

// What the HTTP URL `value` says of its endpoint: its scheme, host and port, which is all `trackerOfEndpoint` reads and
// the only part no credential can hide in; `unresolved` for a value a variable reference leaves without a host this
// reader can name, whether the reference stands for the host or for the whole value, as the `url` of a remote server
// often does; null for anything else, a credential argument such as `Authorization: Bearer …` among it, which parses as
// a URL of another scheme. A userinfo, path, query and fragment are each dropped unread.
function originOf(value) {
  const referenced = REFERENCE.test(value);
  const url = URL.parse(referenced ? value.replaceAll(REFERENCES, PLACEHOLDER) : value);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return referenced && WHOLE_REFERENCE.test(value) ? 'unresolved' : null;
  const origin = `${url.protocol}//${url.host}`;
  return referenced && origin.includes(PLACEHOLDER) ? 'unresolved' : origin;
}
// The keys of `mcp` that name no server, from its config schema, https://opencode.ai/config.json, which takes a server
// both under `mcp.servers` and as a key of `mcp` itself: `servers` holds them, and `timeout` their limits.
const RESERVED = new Set(['servers', 'timeout']);

// What one entry of `mcp` gives the reader, or null for one that defines no running server: the scheme, host and port of
// its `url` and of each argument of its command that is a URL, and `unresolved`, whether a variable reference left one
// of those without a host. A local server has no `url`, so its command line is the only path to its endpoint; its
// executable, every argument that is no URL, and the headers, environment, OAuth record and identity of either
// transport are dropped unread, so no value this reader returns can hold a credential.
function endpointOnly(definition) {
  if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) return null;
  if (definition.disabled === true || definition.enabled === false) return null;
  const command = Array.isArray(definition.command) ? definition.command.slice(1) : [];
  const read = [typeof definition.url === 'string' ? definition.url : undefined, ...command]
    .map((each) => (typeof each === 'string' ? originOf(each) : null));
  const [url, ...args] = read;
  return {
    url: url === 'unresolved' ? undefined : url ?? undefined,
    args: args.filter((each) => each !== null && each !== 'unresolved'),
    unresolved: read.includes('unresolved'),
  };
}

// The MCP servers OpenCode's config files define for the project at `root`, as { servers, unread }: `servers` is
// { name: { url, args, unresolved } }, the union over every file, since a name any file defines as a running server may
// run, and one every file disables or turns off is read from none; a server is read from `mcp.servers` and from `mcp`'s
// own keys beside it, which OpenCode reads too. `unread` is each read this reader could not make, { file, why }, so a
// caller says which one failed instead of reporting an empty success: a file that exists and cannot be opened, read,
// parsed, or read whole, past either cap. Never throws: a failure of the walk itself is one more unread entry.
export function mcpServers({ env = process.env, root } = {}) {
  const servers = Object.create(null);
  const unread = [];
  const fail = (file, why) => {
    if (unread.length < UNREAD_MAX) unread.push({ file, why });
  };
  try {
    for (const file of configFiles(env ?? {}, root)) {
      const read = configOf(file);
      if (read === null) continue;
      if (read.why) {
        fail(file, read.why);
        continue;
      }
      const mcp = read.config.mcp;
      if (mcp === undefined) continue;
      if (typeof mcp !== 'object' || mcp === null || Array.isArray(mcp)) {
        fail(file, 'its "mcp" key holds no object');
        continue;
      }
      const entries = [...Object.entries(mcp).filter(([name]) => !RESERVED.has(name)),
        ...(typeof mcp.servers === 'object' && mcp.servers !== null && !Array.isArray(mcp.servers) ? Object.entries(mcp.servers) : [])];
      for (const [name, definition] of entries) {
        if (Object.keys(servers).length >= SERVERS_MAX) {
          fail(file, `it defines more MCP servers than this check reads, ${SERVERS_MAX}`);
          return { servers, unread };
        }
        if (name.length > NAME_MAX) {
          fail(file, `it names an MCP server in over ${NAME_MAX} characters`);
          continue;
        }
        if (name.trim() === '' || name in servers) continue;
        const server = endpointOnly(definition);
        if (server) servers[name] = server;
      }
    }
  } catch {
    fail(null, 'this reader failed');
  }
  return { servers, unread };
}
