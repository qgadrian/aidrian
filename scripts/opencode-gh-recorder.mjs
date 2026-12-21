import { writeFileSync } from 'node:fs';

// The executable has no fallback to a host gh. Handlers run in a fresh Node process.
export function recorder(file, issue, handle, options = {}) {
  const state = file(options.state ?? 'issue.json');
  writeFileSync(state, JSON.stringify(issue));
  writeFileSync(file('bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const file = ${JSON.stringify(state)};
const issue = JSON.parse(fs.readFileSync(file));
const args = process.argv.slice(2);
const stdin = () => fs.readFileSync(0, 'utf8');
const save = () => fs.writeFileSync(file, JSON.stringify(issue));
(${handle})(args, issue, stdin, save, fs, ${JSON.stringify(options)});
`, { mode: 0o700 });
}
