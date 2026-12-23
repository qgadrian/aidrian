// Read-only snapshot for an attended run. A match is not consent or a lock.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, versionFloorProblem } from '../lib/config.mjs';
import { projectAt } from '../lib/project.mjs';
import { linksOutside, readOnce } from '../lib/fs.mjs';

export function confirmTriage(start, expected) {
  try {
    const project = projectAt(realpathSync(start));
    if (project.errors.length || project.unreadable.length || project.warnings.length) return null;
    const file = path.join(project.root, project.paths.config);
    if (linksOutside(project.root, project.paths.config)) return null;
    const source = readOnce(file).bytes;
    if (!source) return null;
    const { config, current, errors, warnings } = loadConfig(project);
    if (!current || errors.length || warnings.length || versionFloorProblem(config)) return null;
    if (config.audits.triage.issueCreation !== 'confirm' || !source.equals(readOnce(file).bytes)) return null;
    const fingerprint = createHash('sha256').update(JSON.stringify([project.root, realpathSync(file), config.audits.triage]))
      .update(source).digest('hex');
    if (expected !== undefined && expected !== fingerprint) return null;
    return fingerprint;
  } catch {
    return null;
  }
}

if (process.argv[1] === import.meta.filename) {
  const fingerprint = process.argv.length <= 3 && confirmTriage(process.cwd(), process.argv[2]);
  if (fingerprint) console.log(`confirm ${fingerprint}`);
  else {
    console.error('Stop: unchanged confirm mode could not be verified.');
    process.exitCode = 1;
  }
}
