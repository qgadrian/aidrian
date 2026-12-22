import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { runGit, withoutLocation } from '../plugins/aidrian/lib/git.mjs';
import { advance } from './supervised-locales/flow.mjs';
import { readProposal } from './supervised-locales/opencode.mjs';
import * as workspace from './supervised-locales/workspace.mjs';
import * as publication from './supervised-locales/publication.mjs';

function clean({ cwd }) {
  const result = runGit(['status', '--porcelain', '--untracked-files=all'], cwd, { env: withoutLocation() });
  return !result.error && result.status === 0 && result.stdout === '';
}

function snapshot(spec) {
  const files = workspace.inspectWorkspace(spec);
  const digest = createHash('sha256').update(JSON.stringify([...files]));
  return digest.update(readFileSync(join(spec.cwd, spec.generated))).digest('hex');
}

export const ops = { ...workspace, ...publication, clean, snapshot };

async function main([dir, action, id, ...extra]) {
  if (!dir || !['status', 'new-key', 'sync', 'commit', 'push'].includes(action) || extra.length ||
      Boolean(id) !== ['new-key', 'sync'].includes(action)) {
    throw new Error('Expected private run directory, action and (for proposals only) message ID');
  }
  const info = statSync(dir);
  if (realpathSync(dir) !== dir || !info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('Use an absolute, private operator directory');
  }
  const spec = JSON.parse(readFileSync(join(dir, 'assignment.json'), 'utf8'));
  if (realpathSync(spec.cwd) !== spec.cwd || dir === spec.cwd || dir.startsWith(spec.cwd + sep)) {
    throw new Error('Keep operator state outside the checkout');
  }
  spec.paths = workspace.localePaths(spec);
  const attended = { ...ops, runChecks(input, stage) {
    const report = workspace.runChecks(input, stage);
    writeFileSync(join(dir, `${stage}-audit.json`), report, { flag: 'wx', mode: 0o600 });
  } };
  const status = advance(dir, spec, 'status', null, attended);
  if (action === 'status') return status;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Attended terminal required');
  const proposal = id ? await readProposal(spec, id) : undefined;
  if (action === 'commit' || action === 'push') {
    if (status.stage !== (action === 'commit' ? 'review' : 'committed')) throw new Error('Review unavailable');
    const diff = runGit(['diff', '--no-color', spec.base, status.tree, '--'], spec.cwd, { env: withoutLocation() });
    if (diff.error || diff.status !== 0 || !diff.stdout) throw new Error('Cannot display reviewed tree');
    for (const line of diff.stdout.split('\n')) console.log(JSON.stringify(line));
  }
  console.log(JSON.stringify({ spec, status, proposal }, null, 2));
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const approval = proposal ? action : `${action} ${status.digest}`;
    const answer = await terminal.question(`After independent review, type ${approval} to proceed: `);
    if (answer !== approval) throw new Error('Cancelled');
    return advance(dir, spec, action, proposal ?? status.digest, attended);
  } finally {
    terminal.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(JSON.stringify(error.message));
    process.exitCode = 1;
  }
}
