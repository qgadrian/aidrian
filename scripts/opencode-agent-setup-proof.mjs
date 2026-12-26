import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatch, run } from './opencode-identity-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const explorer = 'aidrian-explorer';
const catalog = agentSnippet(['aidrian-orchestrator', explorer]).agents;
const expected = {
  [coordinator]: { ...catalog['aidrian-orchestrator'], mode: 'primary' },
  [explorer]: catalog[explorer],
};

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

export function verify(agents, requests, disabled) {
  const ids = disabled ? [coordinator] : [coordinator, explorer];
  assert.deepEqual(agents.map(role => role.id).sort(), ids);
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
  function check(operation, apply, first, second) {
    const flags = apply ? ['--apply'] : [];
    const args = [cli, ...flags, operation, coordinator, explorer];
    const output = execFileSync(process.execPath, args, { cwd: dir, env, timeout: 10000 });
    assert.deepEqual(JSON.parse(output), { root, apply, roles: [
      row(coordinator, first), row(explorer, second),
    ] });
    assert.deepEqual(readFileSync(config), operator);
  }
  check('install', false, 'install', 'install');
  assert.deepEqual(readdirSync(root), ['opencode.json']);
  check('install', true, 'install', 'install');
  const files = [coordinator, explorer].map(id => `${id}.md`);
  const snapshot = () => {
    assert.deepEqual(readdirSync(folder).sort(), files);
    return files.map(name => readFileSync(join(folder, name)));
  };
  const original = snapshot();
  check('install', true, 'unchanged', 'unchanged');
  assert.deepEqual(snapshot(), original);
  return () => {
    assert.deepEqual(snapshot(), original);
    const edited = Buffer.concat([original[1], Buffer.from('\nFixture edit.\n')]);
    const path = join(folder, files[1]);
    writeFileSync(path, edited);
    check('remove', true, 'remove', 'preserve');
    assert.deepEqual(readdirSync(folder), [files[1]]);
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
