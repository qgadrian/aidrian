import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatch, run } from './opencode-identity-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { dispatchClosure } from '../plugins/aidrian/scripts/opencode-agent-setup.mjs';

const explorer = 'aidrian-explorer';
const catalog = agentSnippet(Object.keys(readCatalog())).agents;
const expected = { ...catalog, [coordinator]: { ...catalog['aidrian-orchestrator'], mode: 'primary' } };
// The roles an install of the coordinator and the explorer writes: the two, then every role the coordinator dispatches.
export const installed = dispatchClosure([coordinator, explorer]);

function fingerprint(messages) {
  return createHash('sha256').update(JSON.stringify(messages)).digest('hex');
}

export function primaryRequests(requests, observations) {
  return requests.flatMap(({ key, ...request }) => {
    const matches = observations.filter(row => row.key === key);
    assert.equal(matches.length, 1, 'Expected one native request per observed message list');
    const [{ kind, agent }] = matches;
    if (kind === 'title') return [];
    assert.equal(kind, 'primary');
    assert.equal(agent, request.id);
    return [request];
  });
}

// `listed` is every role the install wrote; the disabled explorer is not listed, and only the coordinator and the
// explorer are dispatched.
export function verify(agents, requests, disabled, listed = installed) {
  const ids = disabled ? [coordinator] : [coordinator, explorer];
  assert.deepEqual(agents.map(role => role.id).sort(), listed.filter(id => !disabled || id !== explorer).sort());
  for (const { id, description, mode, system, permissions, model } of agents) {
    const role = expected[id];
    assert.ok(model == null, `${id} must inherit its model`);
    const effective = role.permissions.map(rule =>
      permissions.findLast(p => p.action === rule.action || p.action === '*'));
    assert.deepEqual({ description, mode, system, permissions: effective }, role);
  }
  assert.deepEqual(requests, ids.map(id => ({ id, model: 'parent', instructions: true })));
}

const cli = fileURLToPath(new URL('../plugins/aidrian/scripts/opencode-agent-setup.mjs', import.meta.url));

export function setupEnv(dir) {
  assert.ok(isAbsolute(dir));
  return {
    HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_DATA_HOME: join(dir, 'data'), XDG_STATE_HOME: join(dir, 'state'), XDG_CACHE_HOME: join(dir, 'cache'),
  };
}

export function installFixture(dir) {
  const env = setupEnv(dir);
  const root = join(dir, 'config/opencode');
  const folder = join(root, 'agents');
  const config = join(root, 'opencode.json');
  const operator = Buffer.from('{\n  "agents": {}\n}\n');
  mkdirSync(root, { recursive: true });
  writeFileSync(config, operator, { flag: 'wx' });
  const row = (id, action) => action === 'preserve'
    ? { id, action, reason: 'edited', path: join(folder, `${id}.md`) }
    : { id, action };
  // Install names the two roles and writes the roles the coordinator dispatches after them; removal takes only the
  // roles it is given, so it is given every one the install wrote.
  function check(operation, apply, first, second) {
    const flags = apply ? ['--apply'] : [];
    const named = operation === 'remove' ? installed : [coordinator, explorer];
    const args = [cli, ...flags, operation, ...named];
    const output = execFileSync(process.execPath, args, { cwd: dir, env, timeout: 10000 });
    assert.deepEqual(JSON.parse(output), { root, apply, roles: installed.map(id => row(id, id === explorer ? second : first)) });
    assert.deepEqual(readFileSync(config), operator);
  }
  check('install', false, 'install', 'install');
  assert.deepEqual(readdirSync(root), ['opencode.json']);
  check('install', true, 'install', 'install');
  const files = installed.map(id => `${id}.md`).sort();
  const edit = files.indexOf(`${explorer}.md`);
  const snapshot = () => {
    assert.deepEqual(readdirSync(folder).sort(), files);
    return files.map(name => readFileSync(join(folder, name)));
  };
  const original = snapshot();
  check('install', true, 'unchanged', 'unchanged');
  assert.deepEqual(snapshot(), original);
  return () => {
    assert.deepEqual(snapshot(), original);
    const edited = Buffer.concat([original[edit], Buffer.from('\nFixture edit.\n')]);
    const path = join(folder, files[edit]);
    writeFileSync(path, edited);
    check('remove', true, 'remove', 'preserve');
    assert.deepEqual(readdirSync(folder), [files[edit]]);
    assert.deepEqual(readFileSync(path), edited);
  };
}

export function verifyRemoval(agents) {
  assert.deepEqual(agents.map(role => role.id), [explorer]);
  assert.equal(agents[0].system, `${expected[explorer].system}\n\nFixture edit.`);
}

function probe(variant) {
  const removed = variant === 'removed';
  const disabled = variant === 'disabled';
  let remove;
  const requests = [];
  return {
    rootModel: 'parent',
    models: { parent: { name: 'parent', tool_call: true } },
    configure(dir, write) {
      remove = installFixture(dir);
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
      // The runner passes localprobe/parent explicitly. Falling back to the
      // project default must be distinguishable from inheriting that selection.
      config.model = 'localprobe/probe';
      if (removed) remove();
      else config.default_agent = coordinator;
      if (disabled) config.agents = { [explorer]: { disabled: true } };
      write('opencode.json', config);
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync, writeFileSync } from 'node:fs';
        import { createHash } from 'node:crypto';
        ${fingerprint}
        export default { id: 'identity-proof', async setup(ctx) {
          await ctx.session.hook('http.request', async ({ request, kind, agent }) => {
            const { messages } = await request.clone().json();
            const row = { key: fingerprint(messages), kind, agent };
            appendFileSync(${JSON.stringify(join(dir, 'kinds'))}, JSON.stringify(row) + '\\n');
          });
          let recorded = false;
          await ctx.session.hook('prompt', async () => {
            if (recorded) return;
            recorded = true;
            const { data } = await ctx.agent.list({});
            const agents = data.filter(a => a.id.startsWith('aidrian-'));
            writeFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify({ version: ctx.app.version, agents }) + '\\n');
          });
        } };
      `);
    },
    calls(child) {
      if (removed || disabled || child) return [];
      return [['subagent', { ...dispatch, agent: explorer }]];
    },
    observe({ model, messages }, { root, child, index }) {
      if (removed || index || (!root && !child)) return;
      const id = child ? explorer : coordinator;
      const instructions = messages.some(m => m.role === 'system' &&
        typeof m.content === 'string' && m.content.includes(expected[id].system));
      requests.push({ id, model, instructions, key: fingerprint(messages) });
    },
    verify(_, [{ version, agents }], load) {
      if (removed) {
        verifyRemoval(agents);
        console.log(`OpenCode ${version}: fresh host listed only the edited explorer among managed roles.`);
        return;
      }
      const observations = load('kinds').trim().split('\n').map(JSON.parse);
      console.log('Native request kinds:', observations.map(row => row.kind).join(', '));
      verify(agents, primaryRequests(requests, observations), disabled);
      remove();
      console.log(`OpenCode ${version}: managed roles verified (explorer disabled: ${disabled}).`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  await run(probe('installed'));
  await run(probe('disabled'));
  await run(probe('removed'));
}
