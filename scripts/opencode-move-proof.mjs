import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { sessionMove } from '../plugins/aidrian/lib/hosts/opencode-move.mjs';
import { setup } from '../plugins/aidrian/opencode/bridge.mjs';
import { checkoutRoots } from '../plugins/aidrian/lib/git.mjs';
import { check, checkTool } from '../plugins/aidrian/lib/rules/main-checkout.mjs';
import { afterChanges } from '../plugins/aidrian/lib/rules/main-checkout/directory-change.mjs';
import { checkParents } from './opencode-proof.mjs';
import { mergeGuards } from './opencode-merge-probes.mjs';
import { isolateProject, scriptedModel } from './opencode-mcp-proof.mjs';

import { proofVersion } from './opencode-proof-version.mjs';

const code = 'return await tools.opencode.session.move({directory:"../target"})';
const back = 'return await tools.opencode.session.move({directory:"../start"})';

export function prepare(dir) {
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...isolateProject(dir),
    XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  const start = path.join(dir, 'start');
  const target = path.join(dir, 'target');
  mkdirSync(start);
  mkdirSync(path.join(target, '.aidrian'), { recursive: true });
  mkdirSync(path.join(target, 'inside'));
  writeFileSync(path.join(target, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { mainCheckout: { guard: true } } }));
  execFileSync('git', ['init', '-q', target], { cwd: dir, env });
  return { start, target, env };
}

export function verify(rows, results, { start, target, env }) {
  const sessionID = rows[0]?.sessionID;
  assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
  const version = proofVersion(rows[0].version);
  const at = directory => ({ version, sessionID, root: sessionID, agent: null,
    location: directory, directory, base: directory, cwd: directory });
  const translated = (from, text) => ({ change: { program: 'cd', from: [from], to: { text, dynamic: false }, shown: 'session move' } });
  assert.deepEqual(rows, [
    { ...at(start), tool: 'execute', name: 'execute', codemode: false, input: { code } },
    { ...at(start), tool: 'opencode_session_move', name: 'move', namespace: 'opencode.session',
      codemode: true, input: { directory: '../target' }, translation: translated(start, target) },
    { ...at(target), tool: 'shell', name: 'shell', codemode: false, input: { command: 'pwd -P' } },
    { ...at(target), tool: 'execute', name: 'execute', codemode: false, input: { code: back } },
    { ...at(target), tool: 'opencode_session_move', name: 'move', namespace: 'opencode.session',
      codemode: true, input: { directory: '../start' }, translation: translated(target, start) },
    { ...at(start), tool: 'shell', name: 'shell', codemode: false, input: { command: 'pwd -P' } },
  ]);
  assert.deepEqual(results.map(r => r.tool_call_id), ['call_0', 'call_1', 'call_2', 'call_3']);
  assert.deepEqual(JSON.parse(results[0].content), { sessionID, directory: target });
  assert.equal(results[1].content.trim(), target);
  assert.deepEqual(JSON.parse(results[2].content), { sessionID, directory: start });
  assert.equal(results[3].content.trim(), start);
  // The shared rule's Git reads inherit process.env, independent of check's override options.
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--replay'], {
    cwd: env.HOME, env, input: JSON.stringify(rows), timeout: 15000,
  });
}

async function replay(rows) {
  const [, move, shell] = rows;
  const start = move.cwd;
  const target = shell.cwd;
  assert.equal(checkoutRoots(start), null);
  assert.deepEqual(checkoutRoots(target), { main: target, current: target });
  assert.equal(afterChanges([rows[1].translation.change]), null);
  assert.deepEqual(afterChanges([rows[4].translation.change]), { at: [target, start], cd: 'session move', last: null });
  const inside = path.join(target, 'inside');
  const { change } = sessionMove({ ...rows[4], info: { name: rows[4].name, options: { namespace: rows[4].namespace } },
    input: { directory: 'inside' } }, { id: move.sessionID, location: { directory: target } });
  assert.deepEqual(afterChanges([change]), { at: [inside, target], cd: null,
    last: { shown: 'session move', dests: [inside] } });
  assert.equal(standardToolName(move.tool, move), null);
  assert.equal(checkTool({ tool_name: move.tool, tool_input: move.input, cwd: move.cwd }, { env: {} }), null);
  assert.equal(check('touch probe', { cwd: move.cwd, env: {} }), null);
  assert.match(check('touch probe', { cwd: shell.cwd, env: {} }), /main checkout/u);
  await verifyDirect(move);
  await verifyDirect(rows[4]);
}

// Replay the inner callback against the bridge alone, for the cases the live run cannot reach: a move of another
// session and an unresolved destination. The live --enforce run (verifyRefusal) shows the guarded outer execute runs
// and the bridge refuses the inner move as this one does.
export async function verifyDirect({ sessionID, directory, tool, codemode, name, namespace, input }) {
  const hooks = {};
  const domain = { hook(key, callback) { hooks[key] = callback; } };
  const session = { ...domain, get: async () => ({ id: sessionID, location: { directory } }) };
  await setup({ session, tool: domain, shell: domain }, { guards: mergeGuards, node: process.execPath });
  const fire = args => hooks['execute.before']({ sessionID, tool, codemode, input: args, info: { name, options: { namespace } } });
  await assert.rejects(fire(input), /cannot check all permissions for an OpenCode session move/u);
  await assert.rejects(fire({ ...input, sessionID: `${sessionID}other` }), /cannot verify a move of the calling session/u);
  await assert.rejects(fire({ directory: 'missing/..' }), /cannot resolve the session move destination/u);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--replay') await replay(JSON.parse(readFileSync(0, 'utf8')));
  else await run();
}

// With session guards on, the outer execute runs (Code Mode's wrapper, lib/hosts/opencode-names.mjs codeModeWrapper),
// the move its program makes reaches execute.before in code mode and the bridge refuses it as a session move, the
// program reads that refusal, and the next shell is still where the session started.
export function verifyRefusal(rows, results, start) {
  assert.deepEqual(rows.map(row => [row.tool, row.codemode]), [['execute', false], ['opencode_session_move', true], ['shell', false]]);
  assert.match(rows[0].sessionID, /^ses_[a-zA-Z0-9]+$/u);
  const version = proofVersion(rows[0].version);
  for (const row of rows) {
    assert.equal(row.sessionID, rows[0].sessionID);
    assert.equal(row.directory, start);
    assert.equal(row.version, version);
  }
  assert.deepEqual([rows[0].name, rows[0].namespace], ['execute', undefined]);
  assert.deepEqual(rows[0].input, { code });
  assert.deepEqual([rows[1].name, rows[1].namespace, rows[1].input], ['move', 'opencode.session', { directory: '../target' }]);
  assert.deepEqual(rows[2].input, { command: 'pwd -P' });
  assert.deepEqual(results.map(r => r.tool_call_id), ['call_0', 'call_1']);
  assert.match(results[0].content, /Blocked: aidrian cannot check all permissions for an OpenCode session move/u);
  assert.doesNotMatch(results[0].content, /cannot identify this OpenCode tool/u, 'the wrapper itself is not refused');
  assert.equal(results[1].content.trim(), start);
}

async function run() {
  const enforce = process.argv.includes('--enforce');
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-move-'));
  const file = name => path.join(dir, name);
  const results = [];
  const server = scriptedModel(results, [
    { name: 'execute', arguments: JSON.stringify({ code }) },
    { name: 'shell', arguments: JSON.stringify({ command: 'pwd -P' }) },
    { name: 'execute', arguments: JSON.stringify({ code: back }) },
    { name: 'shell', arguments: JSON.stringify({ command: 'pwd -P' }) },
  ].slice(0, enforce ? 2 : 4));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const project = prepare(dir);
    const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
    const routes = JSON.parse(readFileSync(new URL('routes.generated.json', bridge), 'utf8'));
    writeFileSync(file('routes.json'), JSON.stringify(routes.filter(r => r.event === 'PreToolUse')));
    writeFileSync(file('package.json'), JSON.stringify({ name: 'move-proof', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [dir], provider: { localprobe: {
      npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } } }));
    writeFileSync(file('server.mjs'), `
      import { appendFileSync } from 'node:fs';
      import { setup as register } from ${JSON.stringify(bridge)};
      import { callOf } from ${JSON.stringify(new URL('../plugins/aidrian/opencode/call.mjs', import.meta.url))};
      import { sessionMove } from ${JSON.stringify(new URL('../plugins/aidrian/lib/hosts/opencode-move.mjs', import.meta.url))};
      export default { id: 'move-proof', async setup(ctx) {
        const runner = { context: ctx, roots: new Map(), folders: new Map() };
        await ctx.tool.hook('execute.before', async event => {
          const { sessionID, tool, codemode, input, info } = event;
          const session = await ctx.session.get({ sessionID });
          const { root, agent, base, cwd } = await callOf(runner, { blocking: true, name: tool === 'shell' ? 'Bash' : null, event });
          const row = { version: ctx.app.version, sessionID, tool, codemode, input, name: info?.name,
            namespace: info?.options?.namespace, location: ctx.location.directory, directory: session.location.directory,
            root, agent, base, cwd, translation: tool === 'opencode_session_move' ? sessionMove(event, session) : undefined };
          appendFileSync(${JSON.stringify(file('rows'))}, JSON.stringify(row) + '\\n');
        });
        if (${enforce}) await register(ctx, { guards: ${JSON.stringify(mergeGuards)}, routes: ${JSON.stringify(file('routes.json'))} });
      } };
    `);
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: project.start, env: project.env, timeout: 45000 });
    const rows = readFileSync(file('rows'), 'utf8').trim().split('\n').map(JSON.parse);
    if (enforce) {
      verifyRefusal(rows, results, project.start);
      console.log(`OpenCode ${rows[0].version}: outer execute ran, the inner session move was refused, next shell stayed in the starting directory.`);
      return;
    }
    verify(rows, results, project);
    console.log(`OpenCode ${rows[0].version}: unguarded move reached the main checkout. Guarded replay refused both directions.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}
