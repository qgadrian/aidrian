import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

const composed = 'caf\u00e9.txt';
const decomposed = composed.normalize('NFD');
const content = 'spring\r\nsummer\nfall\r\nwinter\n';
const calls = [
  ['write', { path: decomposed, content }],
  ['read', { path: decomposed }],
  ['read', { path: composed }],
  ['edit', { path: decomposed, oldString: 'fall', newString: 'autumn' }],
];

export function verify(before, after, replies, alias, names) {
  assert.deepEqual(names, [decomposed]);
  assert.equal(replies.length, calls.length);
  assert.equal(before, content);
  assert.match(replies[1], /summer/);
  const read = replies[2] === replies[1] || /1: spring\s+2: summer\s+3: fall\s+4: winter/u.test(replies[2]);
  if (!read) {
    assert.equal(alias, false);
    assert.match(replies[2], /not found|no such file/i);
  }
  assert.equal(after, content.replace('fall', 'autumn'));
  return { alias, read, fallback: alias ? null : read };
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-compat-'));
  const file = path.join(dir, decomposed);
  let before, replies;
  const server = createServer(async (req, res) => {
    try {
      req.setEncoding('utf8');
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const i = results.length;
      if (i === 1) before = readFileSync(file, 'utf8');
      if (i === calls.length) replies = results;
      const [name, input] = calls[i] ?? [];
      const offered = name && tools?.some(t => t.function?.name === name);
      stream(res, offered ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${i}`, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' }, offered);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ provider: { localprobe: {
      npm: '@ai-sdk/openai-compatible', options: { baseURL, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } },
    } } }));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const cli = (...args) => promisify(execFile)('opencode', args, { cwd: dir, env, timeout: 45000 });
    const version = (await cli('--version')).stdout.trim();
    cliVersion(version);
    await cli('run', '--standalone', '-m', 'localprobe/probe', 'Run the probe');
    const alias = existsSync(path.join(dir, composed));
    const after = readFileSync(file, 'utf8');
    const names = readdirSync(dir).filter(name => name.normalize() === composed);
    const lookup = verify(before, after, replies, alias, names);
    console.log({ version, ...lookup, spelling: 'NFD', before, after });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
