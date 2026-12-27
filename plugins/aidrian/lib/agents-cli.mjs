// `aidrian agents`: a project's own agents, and their state on a host that does not read the folder they live in.
//   preview                          one line per source with its state and what it lost; writes nothing, exits 0
//   sync --opencode                  writes .opencode/agents/<id>.md per supported source, and removes a generated
//                                    definition whose source is gone or is no longer one the translation carries over;
//                                    exits 1 when any role was refused
//   sync --opencode --dry-run        what it would write; writes nothing
//   sync --opencode --check          what is out of sync, refused, conflicting or ambiguous; writes nothing, exits 1
//                                    when anything is
// A definition already there under the same ID is never overwritten: it is kept and reported, which is also how a
// project keeps one agent off this host or shapes it differently. The state itself is lib/agent-registration.mjs, and
// what a definition becomes is lib/hosts/opencode-agent-files.mjs.
// Every mode ends with the same caveat about the rules a generated role carries (PERMISSION_CAVEAT), so a preview, a
// dry run, a write and a check all say the same thing about the same state.

import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { SOURCE_FOLDER, registration } from './agent-registration.mjs';
import { checkDirectory, checkout, writeText } from './checkout-writes.mjs';
import { readRegularFile } from './fs.mjs';
import { ATTENDED_CAVEAT, PERMISSION_CAVEAT, SHELL_CAVEAT, TARGET_FOLDER } from './hosts/opencode-agent-files.mjs';
import { withLocks } from './jsonl.mjs';

const usage = 'preview | sync --opencode [--dry-run | --check]';
// The states a sync leaves alone, because the project already answered for that ID.
const SETTLED = ['hand-written', 'also-in-config'];
const WORDS = {
  registered: 'up to date',
  'out-of-sync': 'out of sync',
  unregistered: 'not registered',
};
// What a retired generated definition is retired for, in each mode's own words.
const RETIRED = {
  gone: 'generated with no source left',
  refused: 'generated for a source the translation no longer carries over',
};

// The one line a role's state reads as, without ever printing a definition's body.
function stateLine({ id, state, reason, target }) {
  if (state === 'refused') return `${id}: refused: ${reason}`;
  if (state === 'conflict') return `${id}: defined twice; ${reason}`;
  if (SETTLED.includes(state)) return `${id}: ${state === 'hand-written' ? 'hand-written' : 'also defined in a config file'}; ${reason}`;
  return `${id}: ${WORDS[state]}${state === 'registered' ? '' : ` (${target})`}`;
}

const report = (role) => [stateLine(role), ...role.warnings.map((warning) => `  ${role.id}: ${warning}`)];

function preview(root) {
  const { stop, roles, removals } = registration(root);
  if (stop) throw new Error(stop);
  for (const role of roles) console.log(report(role).join('\n'));
  for (const { id, target, why } of removals) console.log(`${id}: ${RETIRED[why]} (${target})`);
  if (!roles.length && !removals.length) console.log(`No project agents found in ${SOURCE_FOLDER}`);
  else console.log(caveats(roles));
  return 0;
}

// What every mode says about the rules the roles it reported carry, so a preview, a dry run, a write and a check all
// say the same thing about the same state. The person who runs the sync is the one who will dispatch the role, so the
// attended-session limit is said here and not only in the docs; the shell line is said only where a role got that rule.
function caveats(roles) {
  const lines = [PERMISSION_CAVEAT, ATTENDED_CAVEAT];
  if (roles.some((role) => (role.actions ?? []).includes('shell'))) lines.push(SHELL_CAVEAT);
  return lines.join('\n');
}

// Reads the file again before replacing or removing it, so a definition another writer changed is never overwritten.
const reread = (root, file) => readRegularFile(path.join(root, file)) ?? undefined;

// A failed write names the file it was for: the roles written before it keep their own lines above, so the output says
// what stands and what did not.
function write(root, { target, current, text }) {
  try {
    writeText({ root, file: target, current, text, read: () => reread(root, target) });
  } catch (error) {
    throw new Error(`${target}: not written (${error.code ?? error.message}); rerun sync after resolving it`);
  }
}

function remove(root, { id, target, current }) {
  if (reread(root, target) !== current) throw new Error(`${target}: file changed during sync`);
  unlinkSync(path.join(root, target));
  console.log(`${id}: removed ${target}`);
}

// The roles a sync would write: an unregistered one, and one whose generated definition no longer matches its source.
const changed = (roles) => roles.filter((role) => ['unregistered', 'out-of-sync'].includes(role.state));

// What a run says it did or would do to a role it writes, so a dry run never reads as a write and a check never reads
// as either: a state alone for `--check`, and the file for the other two.
function wording(values) {
  if (values.check) return (role) => `${WORDS[role.state]} (${role.target})`;
  const verb = values['dry-run'] ? ['would write', 'would rewrite'] : ['wrote', 'rewrote'];
  return (role) => `${role.state === 'unregistered' ? verb[0] : verb[1]} ${role.target}`;
}

function sync(root, values) {
  const { stop, roles, removals } = registration(root);
  if (stop) throw new Error(stop);
  const refused = roles.filter((role) => role.state === 'refused');
  const conflicts = roles.filter((role) => role.state === 'conflict');
  const updates = changed(roles);
  const writing = !values.check && !values['dry-run'];
  const said = wording(values);
  for (const role of roles) {
    if (updates.includes(role) && writing) write(root, role);
    console.log([updates.includes(role) ? `${role.id}: ${said(role)}` : stateLine(role), ...role.warnings.map((warning) => `  ${role.id}: ${warning}`)].join('\n'));
  }
  for (const removal of removals) {
    if (writing) remove(root, removal);
    else console.log(`${removal.id}: ${values.check ? RETIRED[removal.why] : 'would remove'} (${removal.target})`);
  }
  const drift = updates.length + removals.length + refused.length + conflicts.length;
  if (!drift) console.log('Project agents are up to date for OpenCode');
  console.log(caveats(roles));
  return (values.check && drift) || refused.length || conflicts.length ? 1 : 0;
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
    const { root, gitDir } = checkout('aidrian agents');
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
