// The YAML reader the plugin carries, as the plugin's own file: `lib/vendor/yaml`, a byte-for-byte copy of the `yaml`
// package this repository pins, written and checked by `scripts/vendor-yaml.mjs`.
//
// **Why a copy and not a dependency.** Two of the three hosts install this plugin as a Git checkout with no
// `node_modules` beside it -- `claude plugin install` and `codex plugin marketplace` clone the repository, and nothing
// runs `npm install` for either -- so a bare `import 'yaml'` throws ERR_MODULE_NOT_FOUND in every hook that loads it.
// Only OpenCode installs the plugin folder as a package, where a dependency would resolve. One parser has to serve all
// three, so it is carried here (docs/working-agreement.md).
//
// The plugin folder declares no `type`, so the vendored `.js` is CommonJS and `createRequire` loads it exactly as the
// package's own entry does. This module is the only place that path is named.
import { createRequire } from 'node:module';

const vendored = createRequire(import.meta.url)('./vendor/yaml/dist/index.js');

export const { LineCounter, isMap, isScalar } = vendored;

// **The parser's own debug switches, held off while it runs.** `LOG_TOKENS` makes it `console.log` every lexical token
// of the source and `LOG_STREAM` makes the composer `console.dir` the whole token tree (vendor/yaml/dist/parse/parser.js
// and dist/compose/composer.js), both straight to **stdout** and neither through this project's own escaping. What they
// are handed here is a project agent's frontmatter, or a project's whole root `opencode.json` with an MCP server's
// environment in it, so either switch puts that text into whatever captured the command's output, and into the stdout a
// caller is parsing as this command's machine-readable answer.
//
// Neither switch is anything a session sets on purpose: both are inherited, from an exported shell variable or from a
// parent process, and **both count `0` as on**, since `process.env` holds strings and `'0'` is truthy. That is what
// makes this a boundary and not a debug flag: nobody who sets `LOG_TOKENS=0` to turn logging off is asking for a
// definition on stdout. The carried tree may not be edited -- the byte check against the pin is the carry's whole
// defence (docs/adr/0001-carry-the-pinned-yaml-parser.md) -- so the environment the parser runs in is controlled here
// instead, which is also the only place the vendored path is named. An unset variable is left unset, and one that was
// set is restored, so nothing downstream of a caller that does want it loses it.
const DEBUG_SWITCHES = ['LOG_TOKENS', 'LOG_STREAM'];

export function withoutParserLogging(read) {
  const held = DEBUG_SWITCHES.filter((name) => name in process.env).map((name) => [name, process.env[name]]);
  if (held.length === 0) return read();
  for (const [name] of held) delete process.env[name];
  try {
    return read();
  } finally {
    for (const [name, value] of held) process.env[name] = value;
  }
}

// **And the parser's own warning channel, held off for every read.** `logLevel` is `'warn'` by default
// (dist/doc/Document.js), and a warning raised while a document is **converted** goes out through
// `process.emitWarning`, which Node prints to stderr -- with the construct it warns about in the text. A key whose
// resolved value is no string is stringified for a JS object key and the warning quotes the **decoded** key
// (dist/nodes/addPairToJSMap.js), so a definition's own bytes reach stderr out of a read this reader then refuses by
// its own mapping policy, having raised nothing itself. `logLevel` is therefore set here, where the environment
// switches are held: the two are one boundary -- what the parser may print about what it was handed -- and a caller
// that remembered one would have had to remember the other. It is `'error'`, the level the checkout exporter already
// read at, and a caller may still pass its own.
//
// What a warning *means* is unaffected: `logLevel` governs printing alone. A document's warnings stay on
// `document.warnings`, which is where this plugin's reader reads them from (lib/definition-fields.mjs), so a warned
// value is refused exactly as before and only the printing stops.
export const parseDocument = (source, options) => withoutParserLogging(() => vendored.parseDocument(source, { logLevel: 'error', ...options }));

// **One key written twice, as the parser itself decides it.** This is the comparator the parser's `uniqueKeys` option
// uses when it is left at its default (dist/compose/util-map-includes.js), and it is exported so that a reader which
// wants that judgement asks for it by name instead of inheriting whatever the pinned package happens to default to.
// The checkout exporter passes it (scripts/opencode-specialist-source.mjs), where a doubled key at any depth is a
// refusal that retires the role an earlier sync generated, so which pair of keys is one key twice may not be left to a
// default that a raised pin could change under it. A test holds this function against the parser's own answer.
export const sameKey = (a, b) => a === b || (vendored.isScalar(a) && vendored.isScalar(b) && a.value === b.value);

// The version the copy is of. `scripts/vendor-yaml.mjs --check` holds the tree to the version package.json pins, and a
// test holds this constant to the same pin, so a raised pin that was not re-vendored cannot pass as this one.
export const YAML_VERSION = '2.9.1';
