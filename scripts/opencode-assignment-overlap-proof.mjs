import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { observer, trial } from './opencode-assignment-proof.mjs';
import { isProofEntry, runEmbedded } from './opencode-embedded-history-proof.mjs';
import { overlapGate } from './opencode-root-correlation-proof.mjs';

async function run(OpenCode, modes, prompt, git) {
  const location = { directory: process.cwd() };
  const roots = [], events = [];
  const ready = Promise.withResolvers();
  const host = await OpenCode.create({ plugins: [{ id: 'assignment-overlap', async setup(ctx) {
    await observer(ctx, event => events.push(event));
    await ctx.session.hook('http.request', async ({ request, sessionID }) => {
      const { parentID } = await ctx.session.get({ sessionID });
      const root = roots.find(r => r.id === (parentID ?? sessionID));
      request.headers.set('x-root-mode', root.mode);
      request.headers.set('x-correlation', root.correlation);
    });
    ready.resolve();
  }}] });
  try {
    // Each root gets its own checkout on its own branch. The marker file a root must read exists
    // only in that checkout, so a root that resolved the other one never reaches its read.
    for (const [mode, directory] of modes) {
      const session = await host.sessions.create({ location: { directory }, agent: mode });
      assert.equal(session.location.directory, directory);
      assert.ok(session.parentID == null);
      roots.push({ id: session.id, mode, correlation: crypto.randomUUID(), directory, ...git(directory) });
    }
    await host.plugin.list({ location });
    const timer = setTimeout(() => ready.reject(Error('Observer timeout')), 5000);
    await ready.promise.finally(() => clearTimeout(timer));
    await Promise.all(roots.map(async ({ id: sessionID, mode: agent }) => {
      await host.sessions.prompt({ sessionID, agent, text: prompt });
      for (let i = 0; i < 200; i++) {
        if (events.some(e => e.sessionID === sessionID && e.path)) {
          const { data } = await host.message.list({ sessionID, order: 'asc', limit: 100 });
          if (data.at(-1)?.type === 'idle') {
            assert.equal(data.at(-1).outcome, 'succeeded');
            return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error(`Missing final idle for ${agent}: ${JSON.stringify(events)}`);
    }));
    // Reread after every root idled: the checkout and head each brief was verified against must still be there.
    const recheck = Object.fromEntries(roots.map(({ directory }) => [directory, git(directory)]));
    return { roots, events, recheck };
  } finally {
    await host.close();
  }
}

// The key for a root's own work is its checkout and the head its brief was verified against, not which
// brief is newer: the later root never stands in for the earlier one, and neither checkout may have moved.
export function verifyCheckouts(roots, recheck) {
  for (const field of ['directory', 'branch', 'head']) {
    assert.equal(new Set(roots.map(r => r[field])).size, roots.length, `Roots share one ${field}`);
  }
  assert.deepEqual(Object.keys(recheck).toSorted(), roots.map(r => r.directory).toSorted());
  for (const { directory, branch, head } of roots) {
    assert.match(head, /^[a-f0-9]{40}$/u);
    assert.match(branch, /^[\w-]+$/u);
    assert.deepEqual(recheck[directory], { branch, head }, `Checkout ${directory} moved`);
  }
}

export function verifyOverlap({ roots, events, recheck }, pair, probes) {
  assert.deepEqual(roots.map(r => r.mode), ['build', coordinator]);
  assert.deepEqual(roots.map(r => r.correlation).sort(), pair.toSorted());
  verifyCheckouts(roots, recheck);
  const ids = [...roots.map(r => r.id), ...events.filter(e => e.child).map(e => e.child)];
  assert.equal(new Set(ids).size, 6);
  assert.equal(events.length, 6);
  for (const { id, mode } of roots) probes.get(mode).check(events.filter(e => e.sessionID === id));
}

if (isProofEntry(import.meta)) {
  const gate = overlapGate();
  const probes = new Map([
    ['build', trial('build', ['AMBER17', 'BLUE42'], gate)],
    [coordinator, trial(coordinator, ['JADE23', 'RED81'], gate)],
  ]);
  const provider = () => createServer((req, res) => {
    const probe = probes.get(req.headers['x-root-mode']);
    if (!probe) return res.writeHead(400).end();
    return probe.handle(req, res);
  });
  await runEmbedded((dir, cwd) => {
    // One checkout per root, each its own repository on its own branch, under the shared project config.
    const checkouts = [...probes.keys()].map((mode, index) => {
      const directory = join(cwd, `slice-${index}`);
      mkdirSync(directory);
      probes.get(mode).prepare(directory);
      const git = (...args) => execFileSync('git', ['-C', directory, ...args],
        { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
          GIT_AUTHOR_NAME: 'probe', GIT_AUTHOR_EMAIL: 'probe@example.invalid',
          GIT_COMMITTER_NAME: 'probe', GIT_COMMITTER_EMAIL: 'probe@example.invalid' } }).trim();
      git('init', '--quiet', `--initial-branch=slice-${index}`);
      git('add', '--all');
      git('commit', '--quiet', '--message', `slice ${index}`);
      return [mode, directory];
    });
    const { config, prompt } = probes.get(coordinator);
    const program = `
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      import { readFileSync } from 'node:fs';
      import { OpenCode } from '@opencode/sdk';
      assert.equal(JSON.parse(readFileSync('../node_modules/@opencode/sdk/package.json', 'utf8')).version, '2.6.6');
      const git = directory => {
        const read = (...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
        return { branch: read('rev-parse', '--abbrev-ref', 'HEAD'), head: read('rev-parse', 'HEAD') };
      };
      ${observer}
      ${run}
      console.log(JSON.stringify(await run(OpenCode, ${JSON.stringify(checkouts)}, ${JSON.stringify(prompt)}, git)));
    `;
    return { program, agents: config.agents, limit: { context: 64000, output: 4096 },
      check(result) {
        verifyOverlap(result, gate.evidence(), probes);
        console.log('SDK 2.6.6: overlapping root requests from two checkouts on two branches, four distinct children, each root reading only its own checkout and verifying only the bytes its own brief asked for, both heads unmoved at the reread, two successful final idles.');
      } };
  }, { provider }).finally(() => gate.close());
}
