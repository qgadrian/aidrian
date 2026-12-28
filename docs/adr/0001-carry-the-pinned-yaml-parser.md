# 0001. Carry the pinned yaml parser in the plugin

The first decision record in this repository. A rule every change keeps belongs in
[working-agreement.md](../working-agreement.md) and a surface's shape in that surface's page; a decision whose
**reasoning** is the thing worth keeping belongs here, where no route reads it whole and search finds it by summary.
[architecture.md](../architecture.md) points here from the layout entry for `lib/vendor/yaml/`.

- Date: 2026-12-28
- Deciders: Adrian, on `architect`'s ruling for slice S1 of the `#1322` split
- Status: Accepted
- Shipped on `#1322`. S1 (`#1344`) carried the same decision and grew past the split; its substance was carried onto
  `#1322` and that pull request closed, so one branch holds the parser, its controls and this record.

## Context

`aidrian agents sync --opencode` reads a project agent definition's YAML frontmatter to decide what permissions a
generated OpenCode role carries. A grant it reads wrong is destructive in both directions: a refusal of a document a
host loads deletes an installed role's grants, and an acceptance of a document no host loads registers permissions from
a source nothing reads.

`plugins/aidrian/lib/` ran that read on a hand-rolled scanner, because of the rule in
[working-agreement.md](../working-agreement.md): `lib/` and its scripts use Node 22 built-ins only, since they run
from the installed plugin with no `npm ci`. Over nine review rounds of `#1322` that scanner failed on ordinary YAML; three
findings recurred in every round from the fifth to the ninth, each fix opening an adjacent one.

Two measurements decided it. Against a deduplicated corpus of 2,136 real agent definitions and `SKILL.md` files on a
development machine — this repository, both hosts' plugin caches, and the installed plugins of other publishers — the
scanner on `main` refuses 162, of which 158 are refusals of documents the `yaml` loader reads without complaint, and it
accepts one document the loader rejects. 149 of the 158 are one shape: `description: >-`, a block scalar, which is the
most common idiom in this ecosystem's own frontmatter and which Anthropic's official plugins use throughout. Over a
wider corpus of 38,034 frontmatter blocks the scanner refuses 133, 132 of them falsely. The `yaml` loader reads every
document the scanner misreads, and refuses only what is not YAML.

A dependency cannot answer it. Two of the three hosts install this plugin as a Git clone and never run `npm install`:
`~/.claude/plugins/marketplaces/aidrian-harness` and `~/.codex/plugins/cache/aidrian-harness` both hold the checkout
with no `node_modules` anywhere beneath them, and `import('yaml')` with either as the working directory throws
`ERR_MODULE_NOT_FOUND`. Codex copies the plugin folder alone, so nothing outside `plugins/aidrian/` is even present
there. Only OpenCode installs the folder as a package, where a dependency resolves. One `dependencies` entry would
therefore work on one host and break two.

The working agreement's other rule points the same way as the measurements: keep each mechanism small, and when review
keeps finding edge cases of one mechanism, simplify or remove it rather than adding a gate for every case. Nine rounds
of edge cases of one scanner is exactly the condition that rule names.

## Decision

The plugin **carries** the `yaml` package at `plugins/aidrian/lib/vendor/yaml/`, byte for byte, and reads a
definition's frontmatter with it. `lib/yaml.mjs` is the only module that names that path; it reaches the copy through
one `createRequire` and re-exports the surfaces this plugin reads with — `LineCounter`, `isMap` and `isScalar` — wraps
`parseDocument` so that no read of a definition can be made with the parser's own debug switches left on or its
warnings printing, and exports `sameKey`, the parser's own doubled-key comparator, for a reader that wants that
judgement by name rather than by inheriting a default. Nothing is re-exported that no reader here calls: a surface of a
carried package that this repository exposes is a surface a review has to cover.

- **The pin is `package.json`'s `devDependencies.yaml`.** The same pin serves the repository's own tooling, which
  imports `yaml` from `node_modules`, so the carried copy and the checkout's tooling agree by construction rather than
  by review. `YAML_VERSION` in `lib/yaml.mjs` repeats the pin and a test holds the two equal.
- **`scripts/vendor-yaml.mjs` writes the copy and `--check` proves it.** `--check` compares every file byte for byte
  with the installed package and reports a differing file, a missing file, an extra file, a carried path that is no
  regular file, and a pin raised without a re-vendor. It runs in `npm run check:static`, so a drifted copy fails the
  same check CI runs.
- **The copy is never hand-edited.** A diff inside `lib/vendor/` in a pull request that does not also raise the pin is
  a defect, not a change.
- **The subset is the compiled CommonJS tree**, `dist/**/*.js`, plus the package's `LICENSE`; not the CLI
  (`bin.mjs`, `dist/cli.mjs`), not the 78 `.d.ts` declarations, not the `browser/` ESM build, not `dist/test-events.js`,
  the package's own test harness, which nothing in the carried tree requires, and not the package's own `package.json`,
  whose presence would change how Node resolves the module type of the tree. 74 files, 8,103 lines. The subset is
  stated twice, in `scripts/vendor-yaml.mjs` and in `test/vendored-yaml.test.mjs`, each from its own reading, so
  changing it is a decision made in two places rather than an edit made in one.
- **`lib/vendor/` is not a guarded path.** The bytes are held by an exact machine check, which is a stronger control
  than a review gate; `GUARDED_PATHS` holds the files whose content no machine can check, such as the text that
  instructs a session. The modules that read through the parser — `yaml.mjs`, `definition-fields.mjs` and
  `agent-registration.mjs`, with `frontmatter.mjs` framing the block they read and importing no parser at all, since
  `lib/hosts/` loads it and may import nothing but Node's built-ins — are unguarded too, so guarding the copy alone
  would protect the least load-bearing file of the chain.
- **The copy is committed.** `.gitignore`'s `dist/` line matches this tree at any depth, so a negation keeps it in the
  commit; without it the plugin every host clones carries no parser at all, and a hook that reads a frontmatter fails.
  A test asks git, not the filesystem, whether the index holds **exactly** the package's own file set, each as a regular
  file, and whether any ignore rule still matches one.

**Carry nothing else without the same proof** — that a dependency cannot serve all three hosts, that the package is
permissively licensed with no dependencies of its own, and that a byte check holds the copy to a pin.

## The controls on the copy

The branch carries the copy, the script, the `.gitignore` negation and the `NOTICE` attribution.
Each control below is in `test/vendored-yaml.test.mjs` unless named otherwise, and each has a case of its own:

1. `node scripts/vendor-yaml.mjs --check` runs from `check:static`, which CI's `Static checks (Node N)` job runs, **and**
   from a `test/` case. Both are wanted: the check gives the fast signal, the test gives the one CI cannot skip.
2. The byte comparison is made by the test itself and routes through none of the script's code, and the script's own
   answer must then agree, so the two witnesses have to be broken separately. `scripts/vendor-yaml.mjs` is an unguarded
   root script outside the workflow carve-out, so one edit returning `[]` would otherwise silence the check and the test
   together; a known-bad fixture — a copy edited, dropped from, added to and linked — is run against the real script.
3. `plugins/aidrian/package.json` is held to declaring no `"type"`, with the break reproduced on the copy itself.
4. `--check` **reports** a pin the installed package does not match, and a missing package, rather than raising a stack
   trace, per the working agreement's rule that a reader that cannot read says which read failed.
5. Every carried path is in git's index, compared path for path against the package's own file set rather than counted,
   and each is held to being a **regular file**, the tree's own root and every directory above it included: both
   readers of the copy follow a symbolic link, so a carried file linked to the installed package matches the pin byte
   for byte while the repository carries none of those bytes, and a *root*, or any parent of it, linked to another
   checkout's matching copy was read straight through by both until each walked the whole path with `lstat`. Measured:
   with `plugins/aidrian/lib/vendor` a link, `statSync` reports a directory, `readdirSync` lists through it, and
   `rmSync` with `recursive` deletes the tree it points at and leaves the link — so the **write** refuses the link too,
   and the report names replacing it rather than naming the re-vendor that would perform that deletion.
6. Nothing the parser may print about what it was handed is left on. `LOG_TOKENS` and `LOG_STREAM`, its own debug
   switches, print every lexical token and the whole token tree to **stdout**, both treating `0` as on, since
   `process.env` holds strings; a warning it raises goes to **stderr** through `process.emitWarning` carrying the
   construct it warns about, which for a key that resolves to no string is the decoded key, out of a *conversion* that
   needs no switch and raises no fault. The copy may not be edited, so what the parser may print is controlled where it
   is run instead, and in one place: `lib/yaml.mjs` holds the switches off and `logLevel` at `'error'` for every read
   in the plugin, and the checkout exporter's two parses — a definition's frontmatter and the project's own
   `opencode.json` — pass through the same guard at the same level.

## Raising the pin

- **Trigger.** A security advisory on `yaml`, or a frontmatter shape a host accepts and the pinned version misreads.
  Nothing else: the parser is a settled dependency, and chasing versions only spends review attention.
- **Who.** Whoever raises `devDependencies.yaml`, in the same pull request. The two are one change by construction,
  because `--check` fails on a raised pin that was not re-vendored.
- **How.** `npm ci`, then `node scripts/vendor-yaml.mjs`, then commit what changes.
- **Evidence in the pull request body.** The `yaml` changelog entry for every version between the old pin and the new,
  why the raise was needed, and `node scripts/vendor-yaml.mjs --check` exiting 0.
- **How a reviewer confirms the copy's provenance.** Reading the vendored diff cannot establish provenance: a diff of
  8,103 lines read by hand shows what the bytes are, never that they are the published release's. What establishes it
  is the pin in `package.json`, `YAML_VERSION` in `lib/yaml.mjs`, and a green `check:static`, reproducible with
  `npm ci && node scripts/vendor-yaml.mjs && git diff --exit-code`, which leaves no change when the committed copy is
  the pinned package.

  **Provenance is all that establishes, and it narrows no other part of a review.** How the copy behaves *here* is in
  scope and a reviewer should look: which of its surfaces this repository exposes, what it does with an input this
  repository hands it, what it reads from the environment it is run in, and how every module that reads through it
  treats what it returns. The exposures in control 6 above were each found that way, in a copy whose every byte matched
  the pin — the check was green and the findings were real, which is the relationship between the two.

## Alternatives

- **Keep a hand-rolled reader.** Rejected on the measurements above and on nine rounds of review evidence in
  `frontmatter.mjs`'s history. A reader of this kind has to decide what *every* YAML spelling means, and it is wrong
  until it is complete; the carried parser is complete because it is the definition of the answer.
- **Write a smaller, bounded parser for the subset a definition's frontmatter can hold.** Rejected: the subset is not
  the project's to choose. A foreign definition is written for a host, and the host loads it with a general YAML
  loader, so the shapes that can appear are every shape YAML has. Narrowing the subset does not narrow the input; it
  only moves each unsupported shape from "read correctly" to "refused", and a refusal here revokes grants. The nine
  rounds are what that loop looks like, and each round narrowed the subset by exactly one spelling.
- **Make the cloning hosts resolve a dependency, or ship the plugin pre-bundled.** Rejected: the install behaviour of
  Claude Code and Codex is not this repository's to change, and the working agreement's provider-agnostic rule makes
  waiting on one host's feature the worst of the three options. A committed bundle is the same bytes through a
  bundler — fewer files, but a *modified* artifact that matches no published release, so the byte check that is this
  decision's whole defence would no longer have anything to compare against, and the bundler itself becomes a
  dependency.
- **Read no foreign YAML at all**, and detect the mapped keys by over-approximation as the identity rule does.
  Rejected: it fails on this repository's own sources. A `tools:` or `skills:` value has to be *read* to build a role's
  permissions, not merely detected.
- **Do nothing** — ship the reader as it stands. Rejected: 24.7% of the documents a loader reads are refused on the
  measurement `#1322` recorded, and every such refusal deletes an installed role's grants.

## Consequences

- 8,103 lines of third-party code enter the repository. The byte comparison establishes **exactly one** thing about
  them: that these bytes are the published release's, which it establishes exactly. It is not a substitute for reading
  them, it does not make content unreviewable or provenance the thing reviewed **instead of** content, and it narrows
  no part of a review — not the vendored source, not how the copy behaves when this repository runs it, and not how the
  modules that read through it treat what it returns. A green check and a real defect are compatible, and both of this
  carry's review rounds found one in a copy whose every byte matched the pin, and both were reproduced here before
  they were fixed: the whole of an `opencode.json` on a command's stdout under an inherited debug switch — measured, an
  MCP server's token among it, with the JSON report no longer parsing — and a definition's own decoded key on stderr
  out of a conversion that raised nothing. What the check does rule out is an *edited* copy, which is why
  the copy may not be edited — see *How a reviewer confirms the copy's provenance* above for what a reviewer looks at.
- `lib/vendor/` depends on `plugins/aidrian/package.json` declaring no `"type"`, which is what makes `.js` there
  CommonJS. Adding `"type": "module"` to that manifest breaks every carried file with
  `ReferenceError: require is not defined in ES module scope`, reproduced on the copy. A test holds the manifest to no
  `"type"` (control 3 above).
- `scripts/vendor-yaml.mjs` would otherwise be the only witness to the copy's provenance, and it is neither a guarded
  path nor inside the workflow carve-out, so the test compares the bytes itself and asserts the refusal on a known-bad
  fixture as well as calling the script's own `drift()` (control 2 above). Guarding the script through
  `PLUGIN_REPOSITORY_PATHS`, as `scripts/version.mjs` is, is a second belt and not a substitute: a guard asks a person,
  and the fixture asks a machine.
- `--check` resolves the installed `yaml` through `createRequire`, so it needs `npm ci` and cannot run from the
  installed plugin. That is correct — it is a repository check, not a runtime one — and it means a contributor runs
  `npm ci` before `npm run check:static`.
- The parse layer is fixed; the field-shape policy above it is not. `definition-fields.mjs` still refuses a needed key
  whose value is a nested map, and OpenCode's own native `tools: {read: true, …}` form is such a map, so definitions
  written in it are still refused — now by a stated policy rather than by a reader defect, and refused by the checkout
  exporter too, which decodes the map and then cannot map it, so the two agree on the source and differ only in which
  stage says so ([the guide](../providers/opencode.md), and a row of the equivalence table). Naming that residual, and
  deciding whether the policy should read the map, belongs to the slice that owns what the sync does with a read value.
- The same slice owns a second residual of that policy, and this one **does** part the two commands: `definition-fields.mjs`
  refuses a *root* key that is no string, where the exporter's `toJS` stringifies it, so `5: note` and `true: note` are
  an ignored key named `5` or `true` to the exporter and a refusal to `aidrian agents sync`. Both readers *decode* such
  a document; what differs is the mapping, which reads a key by `typeof key.value === 'string'` rather than by the
  stringification every loader uses. Closing it means picking one of the two and saying so at both commands, and it is
  the same question as a needed key whose value is a nested map, so the two belong to one decision rather than to two
  fixes. Until then it is stated where a person meets it ([the guide](../providers/opencode.md)) and in both scripts'
  own comments, and the containment corpus does not reach it, so no test claims otherwise.
- **For part of that shape the refusal is new here, and it retires a role on upgrade** — which is this change's, even
  though the alignment above is the other slice's. The reader this change replaces matched a bare root key against
  `[A-Za-z_][\w-]*`, so it read `true`, `false` and `null` in any of YAML's spellings (`true`, `True`, `TRUE`,
  `false`, `False`, `FALSE`, `null`, `Null`, `NULL`) as an ordinary ignored key, and the definition around one
  registered. The parser resolves those nine to a boolean or to null, so the same bytes are now refused, and a sync
  after the upgrade **retires the role an earlier sync generated from them**, with no edit by anyone. An operator whose
  source carries such a root key quotes it — `"true": note` — and the role registers again;
  `aidrian agents sync --opencode --dry-run` names the removal as `would remove` before a sync performs it, and
  `aidrian agents preview` reports it without writing. `5: note`, `1.5`, `~`, `.inf` and `0x1f` are **not** in that set:
  the earlier reader refused those too, so for them this is export divergence alone and no role was ever generated.
  Measured end to end over one source carrying `true: note`, by running the two readers in turn against the same
  checkout: the reader on `origin/main` wrote `.opencode/agents/local-reviewer.md`, this branch's removed it naming
  `this reader could not establish its source`, and the quoted key registered it again.
