// What `aidrian check` says of the agents a project keeps that a host it is set up for cannot dispatch: the wording of
// that one warning, over the state lib/agent-registration.mjs reads. It sits beside the check rather than in the state
// module, which holds no wording of any command, and apart from the other setup-probe warnings in lib/tracker-check.mjs,
// which the merge gate loads: what that gate loads keeps auto-merge off, and the readers behind this inventory have no
// part in a merge decision.

import { realpathSync } from 'node:fs';

import { registration } from './agent-registration.mjs';
import { runGit } from './git.mjs';
import { HOSTS, probedSetUp } from './hosts/index.mjs';
import { ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT, TARGET_FOLDER, shownLine } from './hosts/opencode-agent-files.mjs';

// The lines `aidrian check` prints where a host this project is set up for cannot dispatch the agents it keeps: one
// per such host, naming the sources it has no definition for, each refused source with its reason, each generated
// definition a sync would retire, each ID two layers define, and the one command that fixes it. A project no host's own
// setup probe answers for adds nothing, and so does one with every source registered, kept by hand, or left to a config
// entry. The gap is a warning: the check's exit code does not change, so this reports the inventory's own refusals,
// including a read that failed, rather than raising them. Every line it returns leaves through the one escape
// (shownLine), the fallback below included: the claim that this boundary is total has to hold for a throw added later.
// It asks for the inventory by name alone (`names`), since none of these lines needs a definition rendered.
// The state itself is lib/agent-registration.mjs, which holds no wording of this check or of `aidrian agents`.
// `read` is the inventory itself, which only a test replaces: the fallback below is unreachable through a project, since
// every read on that path returns a `problem` rather than throwing, and a claim that this boundary is total is worth
// no more than a case that holds it.
export function projectAgentWarnings({ env = process.env, hosts = HOSTS, root, read = registration } = {}) {
  const targets = hosts.filter((host) => host.projectFolders.agents === TARGET_FOLDER && probedSetUp(host, { env, root }));
  if (!targets.length) return [];
  let state;
  try {
    state = read(root, { names: true });
  } catch (error) {
    return targets.map((host) => shownLine(`${host.name} is set up here, and the agents this project keeps could not be read: ${error.code ?? error.message}`));
  }
  const { stop, roles, removals } = state;
  // The escape covers this line like every other: a stop carries a repository-controlled path and a decoded frontmatter
  // key, and the check prints what it returns verbatim, so a newline in one would forge a warning line of its own.
  if (stop) return targets.map((host) => shownLine(`${host.name} is set up here, and no agent of this project can be registered for it: ${stop}`));
  const missing = roles.filter((role) => role.state === 'unregistered').map((role) => role.id);
  const refused = roles.filter((role) => role.state === 'refused');
  const conflicts = roles.filter((role) => role.state === 'conflict');
  const gone = removals.filter((each) => each.why === 'gone').map((each) => each.id);
  const retired = removals.filter((each) => each.why !== 'gone' && each.why !== 'unestablished').map((each) => each.id);
  // A definition a sync would take because this reader could not establish its source is its own claim, not the
  // `refused source` one: the source was read, nothing was understood about it, and whatever it now grants -- a
  // revocation included -- is not installed until its frontmatter is fixed.
  const unestablished = removals.filter((each) => each.why === 'unestablished').map((each) => each.id);
  if (!missing.length && !refused.length && !conflicts.length && !removals.length) return [];
  return targets.map((host) => shownLine([
    `${host.name} is set up here, and ${agentsCounted({ missing, refused, conflicts, gone, retired, unestablished })}.`,
    ...(missing.length ? [` Not registered: ${atMostTen(missing)}.`] : []),
    ...refused.map((role) => ` Refused: ${role.id} (${role.reason}).`),
    ...conflicts.map((role) => ` Defined twice: ${role.id} (${role.reason}).`),
    ...(gone.length ? [` Generated with no source left: ${atMostTen(gone)}.`] : []),
    ...(retired.length ? [` Still generated for a refused source: ${atMostTen(retired)}.`] : []),
    ...(unestablished.length ? [` Generated for a source this reader could not establish, so what that source now grants is not installed: ${atMostTen(unestablished)}.`] : []),
    ` ${PERMISSION_CAVEAT} ${EXTERNAL_CAVEAT} ${PRECEDENCE_CAVEAT} ${ATTENDED_CAVEAT}`,
    ` ${advice(root)}`,
  ].join('')));
}

// What to do about it: the command, or, where it would act on another set of roles, what makes it unusable here. The
// check inventories the project it was pointed at; `aidrian agents` reads the whole checkout from its top level. In a
// repository whose aidrian project sits below that top level, running the command from the project would leave these
// definitions untouched and rewrite a different set, so it is not offered. The warning is the whole answer either way.
// The line is composed only once a gap is found, so the common run pays for no git call.
const real = (dir) => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

function advice(root) {
  const { status, stdout } = runGit(['rev-parse', '--show-toplevel'], root, { timeout: 10_000 });
  const top = status === 0 && stdout.trim() !== '' ? stdout.trim() : null;
  // No checkout established, no command: `aidrian agents` refuses to run outside one, and which checkout it would read
  // is exactly what this read failed to say. A command offered on a failed read is a command for whatever checkout the
  // shell that runs it happens to stand in.
  if (top === null) return 'The checkout these definitions live in could not be read, so no sync command is offered for them: register them by hand, or run aidrian check again where git can read it';
  // Both through the same resolver: git answers with the real path, and a project root may reach the same folder
  // through a link, as every temporary folder on macOS does.
  // The command names the checkout even where the project is its top: `aidrian agents` resolves git from the folder it
  // is run in, not from the project this check was pointed at, so a bare command after `--project` would register the
  // roles of whichever checkout it was later run from, and not these.
  return real(top) === real(root)
    ? `Run aidrian agents sync --opencode in ${shownLine(top)}, the checkout these definitions live in, to bring them in line`
    : `This project is not the top of its checkout (${shownLine(top)}), which is the only folder aidrian agents reads, so that command would register another set of roles and not these: move the project to the top of a checkout of its own, or register them by hand`;
}

// What the first sentence counts, so a refused source is never counted as merely unregistered.
function agentsCounted({ missing, refused, conflicts, gone, retired, unestablished }) {
  const parts = [];
  if (missing.length) {
    parts.push(missing.length === 1
      ? '1 of its own agents is registered for no host but the one whose folder it lives in'
      : `${missing.length} of its own agents are registered for no host but the one whose folder they live in`);
  }
  if (refused.length) parts.push(`${refused.length} ${refused.length === 1 ? 'is' : 'are'} refused by the translation`);
  if (conflicts.length) parts.push(`${conflicts.length} ${conflicts.length === 1 ? 'is' : 'are'} defined in two layers at once`);
  if (gone.length) parts.push(`${gone.length} generated definition${gone.length === 1 ? ' has' : 's have'} no source left`);
  if (retired.length) parts.push(`${retired.length} generated definition${retired.length === 1 ? ' is' : 's are'} still installed for a refused source`);
  if (unestablished.length) parts.push(`${unestablished.length} ${unestablished.length === 1 ? 'is' : 'are'} installed for a source this reader could not establish`);
  return parts.join(', and ');
}

// At most ten IDs, so one folder of agents cannot fill the check's output.
const atMostTen = (ids) => (ids.length > 10 ? `${ids.slice(0, 10).join(', ')} and ${ids.length - 10} more` : ids.join(', '));
