import { compareProject } from './opencode-specialist-comparison.mjs';

const { status, stdout, stderr } = compareProject(...process.argv.slice(2));
process.stdout.write(stdout);
process.stderr.write(stderr);
process.exitCode = status;
