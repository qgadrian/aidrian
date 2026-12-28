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

export const { LineCounter, parseDocument, isMap, isScalar, isSeq } = vendored;

// The version the copy is of. `scripts/vendor-yaml.mjs --check` holds the tree to the version package.json pins, and a
// test holds this constant to the same pin, so a raised pin that was not re-vendored cannot pass as this one.
export const YAML_VERSION = '2.9.1';
