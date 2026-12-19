import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { check, checkTool } from '../plugins/aidrian/lib/rules/main-checkout.mjs';
import { afterChanges } from '../plugins/aidrian/lib/rules/main-checkout/directory-change.mjs';
import { checkParents } from './opencode-proof.mjs';
import { scriptedModel } from './opencode-mcp-proof.mjs';

const code = 'return await tools.opencode.session.move({directory:"../target"})';
const back = 'return await tools.opencode.session.move({directory:"../start"})';

export function verify(rows, results, start, target) {
  const sessionID = rows[0]?.sessionID;
  assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
  const at = directory => ({ version: '2.6.4', sessionID, root: sessionID, agent: null,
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
  assert.equal(afterChanges([rows[1].translation.change]), null);
  assert.deepEqual(afterChanges([rows[4].translation.change]), { at: [target, start], cd: 'session move', last: null });
  const [, move, shell] = rows;
  assert.equal(standardToolName(move.tool, move), null);
  assert.equal(checkTool({ tool_name: move.tool, tool_input: move.input, cwd: move.cwd }, { env: {} }), null);
  assert.equal(check('touch probe', { cwd: move.cwd, env: {} }), null);
  assert.match(check('touch probe', { cwd: shell.cwd, env: {} }), /main checkout/u);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();

async function run() {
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
  ]);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mkdirSync(file('start'));
    mkdirSync(file('target/.aidrian'), { recursive: true });
    writeFileSync(file('target/.aidrian/config.json'), JSON.stringify({ version: 1, git: { mainCheckout: { guard: true } } }));
    writeFileSync(file('package.json'), JSON.stringify({ name: 'move-proof', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [dir], provider: { localprobe: {
      npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } } }));
    writeFileSync(file('server.mjs'), `
      import { appendFileSync } from 'node:fs';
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
      } };
    `);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: file('state'),
      XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config') };
    await promisify(execFile)('git', ['init', '-q', file('target')], { cwd: dir, env });
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: file('start'), env, timeout: 45000 });
    verify(readFileSync(file('rows'), 'utf8').trim().split('\n').map(JSON.parse), results, file('start'), file('target'));
    console.log('OpenCode 2.6.4: same session, unknown move, next shell in guarded main checkout.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}
