// `aidrian agents`: a project's own agents, and their state on a host that does not read the folder they live in.
//   preview                          one line per source with its state and what it lost; writes nothing, exits 0
//   sync --opencode                  writes .opencode/agents/<id>.md per supported source, and removes a generated
//                                    definition whose source is gone; exits 1 when any role was refused
//   sync --opencode --dry-run        what it would write; writes nothing
//   sync --opencode --check          what is out of sync, refused or ambiguous; writes nothing, exits 1 when anything is
// A definition already there under the same ID is never overwritten: it is kept and reported, which is also how a
// project keeps one agent off this host or shapes it differently. The state itself is lib/agent-registration.mjs, and
// what a definition becomes is lib/hosts/opencode-agent-files.mjs.

import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { SOURCE_FOLDER, registration } from './agent-registration.mjs';
import { checkDirectory, checkout, stat, writeText } from './checkout-writes.mjs';
import { readRegularFile } from './fs.mjs';
import { TARGET_FOLDER } from './hosts/opencode-agent-files.mjs';
import { withLocks } from './jsonl.mjs';

const usage = 'preview | sync --opencode [--dry-run | --check]';
// The states a sync leaves alone, because the project already answered for that ID.
const SETTLED = ['hand-written', 'also-in-config'];
const WORDS = {
  registered: 'up to date',
  'out-of-sync': 'out of sync',
  unregistered: 'not registered',
};

// The one line a role's state reads as, without ever printing a definition's body.
function stateLine({ id, state, reason, target }) {
  if (state === 'refused') return `${id}: refused: ${reason}`;
  if (SETTLED.includes(state)) return `${id}: ${state === 'hand-written' ? 'hand-written' : 'also defined in a config file'}; ${reason}`;
  return `${id}: ${WORDS[state]}${state === 'registered' ? '' : ` (${target})`}`;
}

const report = (role) => [stateLine(role), ...role.warnings.map((warning) => `  ${role.id}: ${warning}`)];

function preview(root) {
  const { stop, roles, removals } = registration(root);
  if (stop) throw new Error(stop);
  for (const role of roles) console.log(report(role).join('\n'));
  for (const { id, target } of removals) console.log(`${id}: generated with no source left (${target})`);
  if (!roles.length && !removals.length) console.log(`No project agents found in ${SOURCE_FOLDER}`);
  return 0;
}

// Reads the file again before replacing or removing it, so a definition another writer changed is never overwritten.
const reread = (root, file) => readRegularFile(path.join(root, file)) ?? undefined;

function remove(root, { id, target, current }) {
  if (reread(root, target) !== current) throw new Error(`${target}: file changed during sync`);
  unlinkSync(path.join(root, target));
  console.log(`${id}: removed ${target}`);
}

// The roles a sync would write: an unregistered one, and one whose generated definition no longer matches its source.
const changed = (roles) => roles.filter((role) => ['unregistered', 'out-of-sync'].includes(role.state));

function sync(root, values) {
  const { stop, roles, removals } = registration(root);
  if (stop) throw new Error(stop);
  const refused = roles.filter((role) => role.state === 'refused');
  const updates = changed(roles);
  for (const role of roles) console.log(report(role).join('\n'));
  if (values.check || values['dry-run']) {
    for (const { id, target } of removals) console.log(`${id}: ${values.check ? 'generated with no source left' : 'would remove'} (${target})`);
    if (!updates.length && !removals.length && !refused.length) console.log('Project agents are up to date for OpenCode');
    const drift = updates.length + removals.length + refused.length;
    return (values.check && drift) || refused.length ? 1 : 0;
  }
  for (const role of updates) {
    writeText({ root, file: role.target, current: role.current, text: role.text, read: () => reread(root, role.target) });
    console.log(`${role.id}: wrote ${role.target}`);
  }
  for (const removal of removals) remove(root, removal);
  if (!updates.length && !removals.length) console.log('Project agents are up to date for OpenCode');
  return refused.length ? 1 : 0;
}

function run(args) {
  const [action, ...rest] = args;
  const help = `usage: aidrian agents ${usage}`;
  if (action === '--help' || action === '-h') {
    console.log(help);
    return 0;
  }
  try {
    const { values } = parseArgs({ args: rest, options: {
      opencode: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      check: { type: 'boolean' },
    } });
    const inventory = action === 'preview' && !rest.length;
    const validSync = action === 'sync' && values.opencode && !(values['dry-run'] && values.check);
    if (!inventory && !validSync) throw new Error(help);
    const { root, gitDir } = checkout();
    for (const folder of [SOURCE_FOLDER, path.dirname(TARGET_FOLDER), TARGET_FOLDER]) checkDirectory(root, folder);
    if (inventory) return preview(root);
    if (values.check || values['dry-run']) return sync(root, values);
    return withLocks([path.join(gitDir, 'aidrian-agents-sync')], () => sync(root, values));
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

export const commands = {
  agents: {
    usage,
    about: 'Review a project\'s own agents and register them for OpenCode as generated definitions it loads.',
    run,
  },
};
