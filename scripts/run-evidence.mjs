// Private, per-run output and interval records shared by runners using the same temporary directory.
// Overlap is diagnostic only: it never changes a failure into a pass or proves why a test failed.
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { macAcl } from './mac-acl.mjs';

function privateRoot(temp, hasAcl) {
  const root = path.join(temp, `aidrian-test-runs-${process.getuid()}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) || hasAcl(root)) throw new Error('test evidence directory is not private');
  return root;
}

export function runEvidence({ temp = tmpdir(), outputDir = temp, now = Date.now, pid = process.pid, cwd = process.cwd(), args = process.argv.slice(2) } = {}, hasAcl = macAcl) {
  const root = privateRoot(temp, hasAcl);
  const outputRoot = outputDir === temp ? root : privateRoot(outputDir, hasAcl);
  const folder = mkdtempSync(path.join(root, 'run-'));
  const output = outputRoot === root ? folder : mkdtempSync(path.join(outputRoot, 'run-'));
  const file = path.join(output, 'output.log');
  const record = path.join(folder, 'run.json');
  const records = [...new Set([record, path.join(output, 'run.json')])];
  const own = { pid, cwd, args, started: now(), ended: null };
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  for (const target of records) writeFileSync(target, JSON.stringify(own), { flag: 'wx', mode: 0o600 });
  const append = (text) => appendFileSync(file, text);
  return {
    file,
    append,
    finish() {
      own.ended = now();
      for (const target of records) writeFileSync(target, JSON.stringify(own));
      let overlaps = 0;
      let unreadable = 0;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('run-') || entry.name === path.basename(folder)) continue;
        try {
          const other = JSON.parse(readFileSync(path.join(root, entry.name, 'run.json'), 'utf8'));
          if (!Number.isSafeInteger(other.pid) || other.pid <= 0 || !Number.isFinite(other.started) ||
            !(other.ended === null || (Number.isFinite(other.ended) && other.ended >= other.started))) throw new Error('invalid interval');
          if (other.started > own.ended || (other.ended !== null && other.ended < own.started)) continue;
          if (other.ended === null) {
            try {
              process.kill(other.pid, 0);
            } catch (error) {
              if (error.code === 'ESRCH') continue;
              throw error;
            }
          }
          overlaps += 1;
        } catch {
          unreadable += 1;
        }
      }
      return { overlaps, unreadable };
    },
  };
}
