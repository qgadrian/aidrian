import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { validProfileName } from '../plugins/aidrian-opencode-mod/rows.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/skill-catalog.mjs';
import { applyChoices, coordinator, inspectRoles, nativeRoles, OutsideProfile } from '../plugins/aidrian/opencode/orchestration.mjs';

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
    agent.length && inventory(request, 'agent.list', directory),
    skills.length && inventory(request, 'skill.list', directory),
    session && request('session.get', '--param', `sessionID=${session}`),
  ]);
  const catalog = readCatalog();
  const agents = agentStates(agent, data, catalog);
  const report = { agents, skills: Object.fromEntries(skills.map(id => [id, 'unknown'])) };
  if (visible) {
    for (const id of skills) report.skills[id] = visible.some(row => row.id === id) ? 'visible' : 'missing';
  }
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
