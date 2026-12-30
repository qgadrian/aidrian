import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/skill-catalog.mjs';
import { applyChoices, coordinator, inspectRoles, nativeRoles, OutsideProfile, validProfileName } from '../plugins/aidrian/opencode/orchestration.mjs';
import { deliveredBody, requiredRoles } from './opencode-required-roles.mjs';

const usage = 'Usage: node scripts/opencode-readiness.mjs /absolute/directory [--agent ID]... [--skill ID]... [--session ses_ID] (select at least one agent or skill)';
const selection = { type: 'string', multiple: true, default: [] };

function inputs(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true,
    options: { agent: selection, skill: selection, session: { type: 'string' } } });
  const [directory] = positionals;
  const { agent, session } = values;
  const skills = values.skill.map(projectSkillId);
  if (positionals.length !== 1 || !isAbsolute(directory) || /[\p{C}]/u.test(directory) ||
      !agent.length && !skills.length || agent.some(id => !/^[\w-]+$/u.test(id)) || skills.includes(null) ||
      session !== undefined && !/^ses_[\w-]+$/u.test(session)) throw Error(usage);
  return { directory, agent, skills, session };
}

async function local(argv) {
  const env = Object.fromEntries(['PATH', 'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME', 'TMPDIR'].map(key => [key, process.env[key]]));
  const { stdout } = await promisify(execFile)('opencode', argv, { env, timeout: 10000, maxBuffer: 8 * 1024 ** 2 });
  return JSON.parse(stdout);
}

async function inventory(request, operation, directory) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(250);
    const page = await request(operation);
    if (page?.location?.directory !== directory || !Array.isArray(page.data) ||
        !page.data.every(row => typeof row?.id === 'string' && row.id)) return;
    if (page.data.length) return page.data;
  }
}

function agentStates(ids, data, catalog) {
  const states = Object.fromEntries(ids.map(id => [id, 'unknown']));
  if (!data) return states;
  try {
    const { roles, conflicts } = inspectRoles(data, catalog);
    const native = nativeRoles(data, catalog);
    for (const id of ids) {
      const matches = data.filter(row => row.id === id);
      if (!matches.length) states[id] = 'missing';
      else if (matches.length > 1 || conflicts.includes(id)) states[id] = 'conflict';
      else if (matches[0].disabled || matches[0].hidden) states[id] = 'ineligible';
      else if (roles.some(role => role.id === id)) states[id] = 'packaged';
      else if (native.some(role => role.id === id)) states[id] = 'native';
      else states[id] = 'ineligible';
    }
  } catch {
    // An incompatible inventory cannot establish readiness.
  }
  return states;
}

// What this host does not offer, read from the adapter's own declarations so the report cannot drift from the host.
// Each line names the capability and nothing else: what a session would have been able to do with it is not a readiness
// fact, and a report that guessed at one would be read as a plan.
// The merge-guard line answers from the adapter and from nothing else, as every other line here does. It was briefly
// keyed on `mergeGuardDelivery` over this process's environment, which answers for THE SHELL THAT RAN THE REPORT while
// every other answer here is about the directory asked for: an operator running the documented command in a plain
// terminal would have read a gap for a configured service, and a shell carrying an identifier would have hidden one for
// a default directory. Both directions are wrong, and no environment this script can read settles whether a service
// registered its guards. So the line states the condition instead: unconditional delivery is absent here, and whether a
// conditional one is live is this install's own answer, which the session's start line and the delivered skills key on.
export function unsupportedCapabilities(capabilities = opencode.capabilities) {
  const lines = [];
  if (capabilities.transcripts === false) lines.push('capability transcripts');
  if (capabilities.mergeGuard !== true) lines.push(capabilities.mergeGuardReceipt === true ? 'capability merge guard unless configured' : 'capability merge guard');
  if (!capabilities.handoffContinue?.routes?.length) lines.push('capability handoff continuation');
  if (capabilities.backgroundSessions?.unsupported) lines.push('capability background sessions');
  if (!capabilities.projectStart) lines.push('capability confined project start');
  return lines;
}

// The roles each selected packaged skill's own delivered body names, against the agent list of this directory. A role
// the list does not hold is `missing`; without a readable list every role is `unknown`, because an unread inventory is
// not an absent role. A skill this plugin does not ship, such as a project's own, has no body to read here and is left
// out rather than reported as needing nothing.
function skillRoleStates(skills, data, catalog) {
  const states = {};
  for (const id of skills) {
    const body = deliveredBody(id);
    if (body === null) continue;
    const roles = requiredRoles(body, catalog);
    if (!roles.length) continue;
    states[id] = Object.fromEntries(roles.map(role => [role,
      !data ? 'unknown' : data.some(row => row.id === role && !row.disabled && !row.hidden) ? 'present' : 'missing']));
  }
  return states;
}

async function profile(root, session, directory, agents, data, catalog) {
  const unknown = { mode: 'unknown' };
  if (root?.id !== session || root.parentID != null || root.fork != null || root.revert != null ||
      root.location?.directory !== directory) return unknown;
  if (root.agent === 'build') return { mode: 'build' };
  if (root.agent !== coordinator) return unknown;
  const name = root.metadata?.coordinatorProfile;
  if (name === undefined) return { mode: 'native inheritance' };
  if (!validProfileName(name)) return unknown;

  // Replay only the choice transform on a disposable input. Neither callback reaches the host.
  const context = { location: { directory }, session: { get: async () => root }, agent: { list: async () => ({ data }) } };
  const roles = Object.fromEntries(Object.keys(agents).map(id => [id, 'unknown']));
  for (const [id, state] of Object.entries(agents)) {
    if (!['native', 'packaged'].includes(state) || id === coordinator) continue;
    const event = { agent: coordinator, tool: 'subagent', sessionID: session, input: { agent: id } };
    try {
      await applyChoices(context, event, catalog);
      if (event.input.model) roles[id] = 'confirmed';
    } catch (error) {
      if (error instanceof OutsideProfile) roles[id] = 'outside profile';
    }
  }
  return { mode: 'named', roles };
}

export async function readiness(args, transport = local) {
  const { directory, agent, skills, session } = inputs(args);
  const request = async (operation, ...params) => {
    try {
      return await transport(['api', operation, '--header', `x-opencode-directory:${directory}`, ...params]);
    } catch {
      return undefined;
    }
  };
  const [data, visible, root] = await Promise.all([
    // A selected skill reads the agent inventory too: the roles its steps reach for are named in that list or nowhere.
    (agent.length || skills.length) && inventory(request, 'agent.list', directory),
    skills.length && inventory(request, 'skill.list', directory),
    session && request('session.get', '--param', `sessionID=${session}`),
  ]);
  const catalog = readCatalog();
  const agents = agentStates(agent, data, catalog);
  const report = { agents, skills: Object.fromEntries(skills.map(id => [id, 'unknown'])) };
  if (visible) {
    for (const id of skills) report.skills[id] = visible.some(row => row.id === id) ? 'visible' : 'missing';
  }
  const roles = skillRoleStates(skills, data, catalog);
  if (Object.keys(roles).length) report.roles = roles;
  // The explicit report: this host's unsupported capabilities, then each required role of a selected skill that the
  // directory's own agent list does not offer. Both name what is unsupported, and no more than that.
  const missing = [...new Set(Object.values(roles).flatMap(states =>
    Object.entries(states).filter(([, state]) => state === 'missing').map(([role]) => role)))].sort();
  report.unsupported = [...unsupportedCapabilities(), ...missing.map(role => `role ${role}`)];
  if (session) report.session = await profile(root?.data, session, directory, agents, data, catalog);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await readiness(process.argv.slice(2)), null, 2));
  } catch {
    console.error(`${usage}\nCheck the arguments and generated catalog (npm run build).`);
    process.exitCode = 1;
  }
}
