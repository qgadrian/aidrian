// The ways a node or bun script given inline reaches the interpreter, for the Human-only command rules' tests: its
// code after -e, --eval, -p, or --input-type, and its text fed on stdin by a heredoc or a pipe.

const list = (words) => `[${words.map((word) => `'${word}'`).join(', ')}]`;

// A script that imports the plugin's CLI and runs `words` through runCli, as one list of quoted words.
export const cliScript = (words) => `import('./plugins/aidrian/lib/cli.mjs').then((m) => m.runCli(${list(words)}))`;

// A script that imports the plugin's `module`, such as pr.mjs, and runs `words` through its command table's `table`
// entry, such as `commands.pr`, with no group word in the list.
export const tableScript = (module, table, words) => `import('./plugins/aidrian/lib/${module}').then((m) => m.${table}.run(${list(words)}))`;

// The same two scripts with the list of words declared before the import, so the words come first in the text.
export const cliScriptWordsFirst = (words) => `const w = ${list(words)}; import('./plugins/aidrian/lib/cli.mjs').then((m) => m.runCli(w))`;
export const tableScriptWordsFirst = (module, table, words) => `const w = ${list(words)}; import('./plugins/aidrian/lib/${module}').then((m) => m.${table}.run(w))`;

// Each command line that hands `script` to node or bun inline.
export const inlineForms = (script) => [
  `node -e "${script}"`,
  `node --eval="${script}"`,
  `node -p "${script}"`,
  `bun -e "${script}"`,
  `node --input-type=module -e "${script}"`,
  `node --input-type=module <<'EOF'\n${script}\nEOF`,
  `echo "${script}" | node --input-type=module`,
];

// Commands that only carry `text`, a brief or a body quoting a Human-only command: a Python heredoc that writes it to a
// file, a commit message given through `git -C`, and a forge body given through `gh api`.
export const pythonBrief = (text) => `python3 - <<'EOF'\nopen('brief.md', 'w').write("${text}")\nEOF`;
export const textOnly = (text) => [
  `git -C /work/aidrian-harness/.worktrees/x commit -m "${text}"`,
  `gh api repos/o/r/issues/9/comments -f body="${text}"`,
];
