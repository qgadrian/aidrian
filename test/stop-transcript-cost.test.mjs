import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOOK = path.join(ROOT, 'plugins/aidrian/scripts/hook-stop.mjs');
const row = value => `${JSON.stringify(value)}\n`;
const human = text => row({ type: 'user', message: { content: text } });
const request = (id, tokens, content = []) => row({
  type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: tokens }, content },
});

test('a settled 300 MB Stop includes uncached reminder and resume work within CPU and peak RSS bounds', t => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'stop-cost-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'project');
  const state = path.join(base, 'state');
  const transcript = path.join(base, 'session.jsonl');
  const metrics = path.join(base, 'metrics.json');
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  mkdirSync(state);
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({
    version: 1, state: { dir: state }, github: { reviewLoop: 'auto' }, session: { handoff: { mode: 'ask', costRatio: 100 } },
  }));
  const at = new Date(Date.now() - 1000).toISOString();
  writeFileSync(transcript, human('Handoff continuation: resume the work') + request('first', 10_000) +
    request('work', 20_000, [{ type: 'tool_use', id: 'edit', name: 'Edit', input: {} }]) +
    row({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'done' }] } }));
  // Fixture construction belongs to the parent, outside both the isolated hook's memory and measured interval.
  const noise = row({ type: 'progress', text: '界'.repeat(2700) });
  const batch = noise.repeat(128);
  for (let size = statSync(transcript).size; size < 300 * 1024 * 1024; size += Buffer.byteLength(batch)) appendFileSync(transcript, batch);
  appendFileSync(transcript, human('report') + request('last', 20_000, [{ type: 'text', text: 'Done.' }]));
  assert.ok(statSync(transcript).size >= 300 * 1024 * 1024);
  const bootstrap = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const baseline = process.resourceUsage().maxRSS;
    const started = process.hrtime.bigint();
    let reminder = false;
    let displayCacheReads = 0;
    const open = fs.openSync;
    fs.openSync = function(file, ...args) {
      if (String(file).endsWith('aidrian-session-length-cost-stop')) reminder = true;
      if (String(file).endsWith('/usage.json')) displayCacheReads += 1;
      return open.call(this, file, ...args);
    };
    syncBuiltinESMExports();
    process.env.CLAUDECODE = '1';
    process.argv[1] = ${JSON.stringify(HOOK)};
    process.on('exit', () => fs.writeFileSync(${JSON.stringify(metrics)}, JSON.stringify({
      ...process.cpuUsage(), rssGrowth: (process.resourceUsage().maxRSS - baseline) * 1024,
      wallMs: Number(process.hrtime.bigint() - started) / 1e6, reminder, displayCacheReads
    })));
    await import(${JSON.stringify(pathToFileURL(HOOK).href)});
  `;
  // process-proof: only an isolated real hook process gives peak RSS and CPU without counting fixture construction.
  const result = spawnSync(process.execPath, ['--import', path.join(ROOT, 'scripts/test-state.mjs'), '--input-type=module', '-e', bootstrap], {
    cwd, env: { ...process.env, TMPDIR: base }, encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'cost-stop', cwd, transcript_path: transcript,
      stop_hook_active: false, last_assistant_message: 'Done.' }),
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  const measured = JSON.parse(readFileSync(metrics, 'utf8'));
  t.diagnostic(JSON.stringify(measured));
  assert.equal(measured.reminder, true, 'the actual reminder read its marker');
  assert.equal(measured.displayCacheReads, 0, 'display usage cache is not Stop authority');
  assert.deepEqual(JSON.parse(readFileSync(path.join(state, 'resume-tokens.json'), 'utf8')).samples,
    [{ session: 'cost-stop', tokens: 10_000, at: Date.parse(at) }], 'the actual resume path persisted its sample');
  assert.ok(measured.user + measured.system <= 5_000_000, 'Stop CPU exceeds five seconds');
  assert.ok(measured.rssGrowth < 300 * 1024 * 1024, 'isolated peak RSS growth reaches 300 MB');
});
