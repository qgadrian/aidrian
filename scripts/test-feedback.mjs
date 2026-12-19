// Advisory local feedback for explicit paths. A direct import says nothing about indirect or runtime users.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// Check each spelling against the directory itself, even on a case-insensitive disk.
// Never descend through a symlink or normalize away a traversal.
function pluginSource(root, file) {
  if (!/^plugins\/aidrian\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.mjs$/u.test(file)) return false;
  const parts = file.split('/');
  let dir = root;
  return parts.every((name, i) => {
    const entry = readdirSync(dir, { withFileTypes: true }).find((item) => item.name === name);
    dir = path.join(dir, name);
    return i === parts.length - 1 ? entry?.isFile() : entry?.isDirectory();
  });
}

// Match lines of text, including examples inside comments or template literals. Resolve from the importing file
// so that equal basenames in different folders do not match.
function directImports(root, file) {
  const text = readFileSync(path.join(root, file), 'utf8');
  const imports = /^[ \t]*import[ \t]+(?:[^'"\n]+?[ \t]+from[ \t]+)?['"](\.[^'"\n]+)['"][ \t]*;?[ \t]*(?:\/\/.*)?$/gmu;
  return new Set(Array.from(text.matchAll(imports), ([, name]) => path.posix.join(path.posix.dirname(file), name)));
}

export function selectFeedback(root, files) {
  if (!files.length) return { error: 'Supply at least one repository-relative path.' };
  const testDir = path.join(root, 'test');
  if (!lstatSync(testDir, { throwIfNoEntry: false })?.isDirectory()) return { error: 'Expected a local test directory.' };
  const tests = readdirSync(testDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^[\w.-]+\.test\.mjs$/u.test(entry.name))
    .map((entry) => `test/${entry.name}`);
  const selected = new Set();
  const imports = new Map();
  for (const file of files) {
    if (tests.includes(file)) {
      selected.add(file);
      continue;
    }
    if (!pluginSource(root, file)) return { error: `Unsupported path: ${file}.` };
    const matches = tests.filter((test) => {
      if (!imports.has(test)) imports.set(test, directImports(root, test));
      return imports.get(test).has(file);
    });
    if (!matches.length) return { error: `No direct test selection for ${file}.` };
    for (const test of matches) selected.add(test);
  }
  return { targets: [...selected].sort() };
}

function feedback(args) {
  console.error('Advisory only: evidence covers only tests actually executed. Run aidrian test changed before pushing.');
  const root = path.resolve(import.meta.dirname, '..');
  const list = args[0] === '--list';
  const { targets, error } = selectFeedback(root, list ? args.slice(1) : args);
  if (error) {
    console.error(`${error} Nothing ran. Use aidrian test changed for the checkout.`);
    return 2;
  }
  if (list) {
    console.error('Preview only. Nothing ran.');
    console.log(targets.join('\n'));
    return 0;
  }
  console.error(`Requested tests:\n${targets.join('\n')}`);
  const result = spawnSync(process.execPath, ['scripts/run-tests.mjs', '--test-concurrency=2', ...targets], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) process.exitCode = feedback(process.argv.slice(2));
