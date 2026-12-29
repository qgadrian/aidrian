// The delivery write at a child's idle, on a default OpenCode install: a root dispatches one child with a
// `Handoff file:` marker in its prompt, the child answers with its machine handoff and nothing else, and the file the
// marker named has to hold that handoff when the run ends. The child gets no file tool and no shell in the probe's
// answers, so the only thing that can write that file is `scripts/hook-subagent-stop.mjs` on the host's vouch
// (docs/providers/opencode.md#hooks). `--capture` prints the payload the child stop received.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { cliVersion } from './opencode-proof-version.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const prompt = 'CHILD_PROBE';
const report = '{"status":"done","decision":"The handoff reached its file."}';
const agent = 'general';
// The marker's file name ends in the child's own role, which is what makes it this agent's to write.
export const handoffName = `delivery-proof-${agent}.json`;

// What the run must show: the child stop got the dispatch's markers with the host's vouch, wrote that one file, and
// recorded it. A payload with markers and no `settled` is the reporting-only request, which writes nothing, so the
// vouch is asserted rather than inferred from the file.
export function verifyDelivery({ payloads, rows, written, handoff }) {
  const stops = payloads.filter((one) => one.hook_event_name === 'SubagentStop');
  assert.equal(stops.length, 1, `child stops: ${stops.length}`);
  const [stop] = stops;
  assert.equal(stop.stop_hook_active, false, 'the first idle of the turn');
  assert.equal(stop.last_assistant_message, report);
  assert.equal(Object.hasOwn(stop, 'agent_transcript_path'), false, 'no transcript field is declared here');
  assert.equal(Object.hasOwn(stop, 'transcript_path'), false);
  assert.ok(stop.handoff_request, 'the child stop got no handoff request');
  assert.deepEqual(stop.handoff_request.markers, [handoff]);
  assert.equal(stop.handoff_request.settled, true, 'the host vouched for this idle');
  assert.ok(Number.isSafeInteger(stop.handoff_request.started_at) && stop.handoff_request.started_at > 0);
  assert.deepEqual(written, [handoffName], `the dispatch folder holds ${written.join(', ')}`);
  const stopRows = rows.filter((row) => row.event === 'stop');
  assert.deepEqual(stopRows.map((row) => [row.agent_type, row.handoffs_written, row.sent_back, row.sent_back_for]),
    [[agent, 1, false, []]]);
}

function configure(dir, port, handoff) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
  mkdirSync(path.join(dir, '.aidrian'));
  write('.aidrian/config.json', { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } });
  write('package.json', { name: 'delivery-proof', type: 'module', exports: { '.': './observer.mjs' } });
  const modulePath = (name) => JSON.stringify(path.join(plugin, 'opencode', name));
  writeFileSync(path.join(dir, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { spawn } from 'node:child_process';
    import * as bridge from ${modulePath('bridge.mjs')};
    import { GUARDS } from ${modulePath('routes.mjs')};
    function record(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'payloads'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'delivery-proof', async setup(ctx) {
      await bridge.setup(ctx, { spawn: record, guards: GUARDS });
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-proof-kind', event.kind);
      });
    } };
  `);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'delivery-proof-'));
  const dispatchFolder = path.join(dir, 'records/dispatch');
  const handoff = path.join(dispatchFolder, handoffName);
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content));
      const child = users.some((one) => one.includes(prompt));
      const dispatch = !child && !messages.some((m) => m.role === 'tool') &&
        tools?.some((t) => t.function?.name === 'subagent');
      stream(res, dispatch ? { role: 'assistant', tool_calls: [{ index: 0, id: 'dispatch', type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify({ agent, description: 'Deliver a handoff',
          prompt: `${prompt}\nHandoff file: ${handoff}\nReturn the machine handoff as your last message.` }) } }] }
        : { role: 'assistant', content: child ? report : 'PARENT_DONE' }, dispatch);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const options = { cwd: dir, env, timeout: 45000 };
    const exec = promisify(execFile);
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, handoff);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    const lines = (name) => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    const written = readdirSync(dispatchFolder).sort();
    verifyDelivery({ payloads: lines('payloads'), rows: lines('records/dispatch-log.jsonl'), written, handoff });
    assert.deepEqual(JSON.parse(readFileSync(handoff, 'utf8')), JSON.parse(report));
    if (process.argv.includes('--capture')) {
      console.log(JSON.stringify(lines('payloads').find((one) => one.hook_event_name === 'SubagentStop'), null, 2));
    }
    console.log(`OpenCode ${version}: the child's handoff reached ${handoffName} with no transcript and no file tool.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
