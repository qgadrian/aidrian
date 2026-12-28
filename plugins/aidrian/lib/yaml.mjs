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

export const { LineCounter, isAlias, isMap, isScalar, isSeq, visit } = vendored;

// **The parser's own debug switches, held off while it runs.** `LOG_TOKENS` makes it `console.log` every lexical token
// of the source and `LOG_STREAM` makes the composer `console.dir` the whole token tree (vendor/yaml/dist/parse/parser.js
// and dist/compose/composer.js), both straight to **stdout** and neither through this project's own escaping. What it
// is handed is a project agent's frontmatter, so either switch puts the text of a definition -- an ignored key's value
// among it, which nothing else here ever prints -- into whatever captured the command's output, and into the stdout a
// caller is parsing as this command's machine-readable answer.
//
// Neither switch is anything a session sets on purpose: both are inherited, from an exported shell variable or from a
// parent process, and **both count `0` as on**, since `process.env` holds strings and `'0'` is truthy. That is what
// makes this a boundary and not a debug flag: nobody who sets `LOG_TOKENS=0` to turn logging off is asking for a
// definition on stdout. The carried tree may not be edited -- the byte check against the pin is the carry's whole
// defence (docs/adr/0001-carry-the-pinned-yaml-parser.md) -- so the environment the parser runs in is controlled here
// instead, which is also the only place the vendored path is named. An unset variable is left unset, and one that was
// set is restored, so nothing downstream of a caller that does want it loses it.
//
// **The read it wraps has to be synchronous**, and one that is not is refused by name rather than run unguarded: see
// `synchronous` below for why that is the limit and not a missing feature.
const DEBUG_SWITCHES = ['LOG_TOKENS', 'LOG_STREAM'];

export function withoutParserLogging(read) {
  const held = DEBUG_SWITCHES.filter((name) => name in process.env).map((name) => [name, process.env[name]]);
  if (held.length === 0) return synchronous(read());
  for (const [name] of held) delete process.env[name];
  try {
    return synchronous(read());
  } finally {
    for (const [name, value] of held) process.env[name] = value;
  }
}

// **A read this cannot guard, refused by name.** The switches go back in a `finally` that runs when `read` *returns*,
// so a `read` that returns a thenable has them back on while the parse they were held off for is still running: the
// guard would report success and the parser would print the definition anyway -- the one thing it exists to stop.
// Every read here is synchronous (`parseDocument` below, `lib/definition-fields.mjs`, and the checkout exporter's two
// parses), so no caller is in that state and none is meant to be. An asynchronous one is refused in the way the rest
// of this code refuses what it does not model, rather than being given support that would widen a boundary whose
// point is to be narrow. The refusal does not wait for a switch to be set: one that did would let such a caller pass
// on every machine where neither is and throw only on the one where one is, which is the shape of a latent hole and
// not of a guard. A caller that really needs an asynchronous read holds the switches around the whole of it itself.
//
// **And the refusal is what the caller sees.** The one moment this fires is the moment someone wrote the asynchronous
// read it exists to catch, which is exactly when they need the message that says what to do instead. A read like that
// is often a rejected promise -- `async () => parse(...)` on a parse that throws -- and a rejection nobody handles
// reaches Node's own handler, which ends the process with that rejection as an uncaught exception, on top of and after
// this refusal. So a handler that ignores both answers is attached to the thenable before the throw: the read is
// refused whatever it settles to, and none of the caller's own logic runs here, so there is nothing to ignore but the
// one rejection of the one thenable being refused. `then` is taken from the result once and called **on the result**,
// so a bare thenable is settled as well as a promise, and a `then` that throws when it is called is caught: neither
// may become the error the caller sees in place of this one.
//
// **Two residuals, both of a hostile `then`, stated rather than gated.** A `then` **getter** that throws is left to its
// own error, which is loud and names the read, rather than to this message: that read happens inside the guard's own
// `try`, so every switch it held goes back before the error propagates, and gating it would have to either return a
// result this could not inspect -- the silence the refusal exists to remove -- or claim in the message more than the
// guard established. And a `then` that throws when it is *called* attaches nothing, so a result that is itself a
// tracked rejected promise -- a `Promise` subclass whose `then` throws -- still ends the process with its own rejection
// after the refusal, which is the masking the handler above exists to prevent; gating that would mean a second way of
// attaching, such as `Promise.prototype.then` on a result whose own `then` threw. Neither shape is reachable from a
// native promise or from an `async` function, whose `then` is `Promise.prototype.then` and cannot throw, and no value
// any caller here returns is either. A small mechanism states its residual rather than gating every case
// (docs/working-agreement.md).
const ASYNCHRONOUS_READ = [
  'withoutParserLogging cannot guard an asynchronous read: it restores LOG_TOKENS and LOG_STREAM when the read returns,',
  'which for a thenable is before the parse has finished, so the parser would print what it was handed after all.',
  'Pass a synchronous read, or hold the switches around the whole asynchronous read in the caller.',
].join(' ');

const IGNORE = () => {};

function synchronous(result) {
  const then = result?.then;
  if (typeof then !== 'function') return result;
  try {
    then.call(result, IGNORE, IGNORE);
  } catch {
    // Only so that a `then` throwing here is not the error raised in place of the refusal. What such a `then` leaves
    // unattached is the second residual above.
  }
  throw new Error(ASYNCHRONOUS_READ);
}

// **And the parser's own warning channel, held off for every read.** `logLevel` is `'warn'` by default, and a warning
// the parser raises is written with `process.emitWarning`, which Node prints to **stderr** -- with the construct it
// warns about in the text. Converting a document is one of the places that happens: a key whose resolved value is no
// string, such as a scalar tagged `!!binary` or `!!timestamp`, is stringified for a JS object key and the warning
// quotes the **decoded** key, so a definition's own bytes reach stderr out of a read that returned success and raised
// nothing (dist/nodes/addPairToJSMap.js stringifyKey). `logLevel` is therefore set here, where the environment
// switches are held, rather than at each call: the two are one boundary -- what the parser may print about what it was
// handed -- and a caller that forgot one would have had to remember the other. It is `'error'`, the level the checkout
// exporter already read at, and a caller may still pass its own.
//
// What a warning *means* is unaffected: `logLevel` governs printing alone. A document's warnings stay on
// `document.warnings`, which is where this plugin's own reader reads them from (lib/definition-fields.mjs soundness),
// so a warned document is refused exactly as before and only the printing stops.
//
// Every read of a definition in this plugin goes through here, so none of them can print one.
export const parseDocument = (source, options) => withoutParserLogging(() => vendored.parseDocument(source, { logLevel: 'error', ...options }));

// **One key written twice, as one definition.** This is the comparator the parser's own `uniqueKeys` option uses when
// it is left at its default (dist/compose/util-map-includes.js), and it is exported so that every reader of a
// definition in this repository compares keys by it rather than by a second rule of its own: the plugin's reader
// applies this repository's own words to a doubled key at every depth, and the checkout exporter leaves the judgement
// to the parser, so the two agreed only for as long as nobody wrote a key the two rules compare differently. `Set`
// membership was such a rule: it equates `NaN` with itself where `===` does not, so `{.nan: a, .nan: b}` was one key
// twice to the plugin -- which retires the role an earlier sync generated -- and two keys to the parser the exporter
// and every host load with. A test holds this function against the parser's own answer over a table (R2-9).
export const sameKey = (a, b) => a === b || (vendored.isScalar(a) && vendored.isScalar(b) && a.value === b.value);

// The version the copy is of. `scripts/vendor-yaml.mjs --check` holds the tree to the version package.json pins, and a
// test holds this constant to the same pin, so a raised pin that was not re-vendored cannot pass as this one.
export const YAML_VERSION = '2.9.1';
