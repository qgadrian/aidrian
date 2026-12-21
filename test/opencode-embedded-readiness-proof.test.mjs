import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { legacyEntry, trial, verify } from '../scripts/opencode-embedded-readiness-proof.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';

test('before Node 22.18, resolve both entry paths but exclude eval imports', t => {
  const dir = mkdtempSync(join(tmpdir(), 'readiness-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, 'alias');
  symlinkSync(import.meta.filename, link);
  assert.equal(legacyEntry(link, import.meta.filename, []), true);
  assert.equal(legacyEntry(import.meta.filename, link, ['--preserve-symlinks-main']), true);
  assert.equal(legacyEntry(link, link, ['-e']), false);
  assert.equal(legacyEntry(join(dir, 'missing'), link, []), false);
});

for (const mode of ['positive', 'omit', 'reject']) {
  test(`registration after inventory returns: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const id = 'ses_root';
    const handlers = [];
    const token = Promise.resolve('registered');
    const session = {
      hook(name, handler) {
        assert.equal(this, session);
        handlers.push([name, handler]);
        return token;
      },
    };
    const requests = [];
    const reminder = sampleReminder({ tokens: 10000, boundary: null }, { mode: 'auto', maxTokens: 10000 }, null).reason;
    const host = {
      sessions: {
        create: ({ location }) => ({ id, location }),
        async prompt() {
          assert.equal(mode, 'positive');
          const messages = [];
          for (const content of ['Run the probe', reminder]) {
            messages.push({ role: 'user', content });
            requests.push({ kind: 'primary', messages: [...messages] });
            for (const [, handler] of handlers) {
              await handler({ sessionID: id, kind: 'primary', request: { headers: new Headers() } });
            }
          }
        },
      },
      message: { list: () => ({ data: [{ type: 'assistant' }, { type: 'assistant' }, { type: 'idle', outcome: 'succeeded' }] }) },
      close() {},
    };
    let register;
    const sdk = { async create({ plugins }) {
      host.plugin = { list({ location }) {
        register = async () => {
          for (const plugin of plugins) await plugin.setup({ session, location });
        };
        return { location };
      }};
      return host;
    }};
    const plugin = list => ({ id: 'bridge', async setup(ctx) {
      let first = true;
      const registration = ctx.session.hook('experimental.idle', () => {
        if (first) list({ sessionID: id });
        first = false;
      });
      if (mode === 'reject') await assert.rejects(registration, /refused bridge idle/);
      else {
        assert.equal(registration, token);
        await registration;
      }
    }});
    const pending = trial(sdk, plugin, mode);
    // Let inventory settle with the deadline frozen, then finish setup before expiring controls.
    await setImmediate();
    await register();
    if (mode !== 'positive') t.mock.timers.tick(5000);
    const result = await pending;
    assert.deepEqual(result.events.slice(0, 3), ['created', 'inventory', 'listed']);
    assert.equal(verify(mode, result, requests), mode === 'positive' ? 'ready' : 'blocked');
    assert.throws(() => verify(mode, result, [...requests, { kind: 'primary' }]));
    if (mode !== 'positive') {
      assert.throws(() => verify(mode, result, [{ kind: 'title' }]));
      assert.throws(() => verify(mode === 'omit' ? 'reject' : 'omit', result, []));
    }
  });
}

test('no setup is inconclusive, never evidence of readiness or successful rejection', () => {
  const result = { id: 'ses_root', ready: false, events: ['created', 'deadline', 'closed'] };
  assert.match(verify('no-read', result, []), /untested/);
  for (const mode of ['positive', 'omit', 'reject']) {
    assert.throws(() => verify(mode, result, []));
    assert.throws(() => verify(mode, result, [{ kind: 'primary' }]));
    assert.throws(() => verify(mode, { ...result, events: ['created', 'prompt', 'deadline', 'closed'] }, []));
  }
});

for (const fault of ['inventory', 'bridge', 'observer', 'timeout', 'rejection', 'registration']) {
  test(`no prompt and host closes on ${fault} failure`, async () => {
    let closed = false;
    const sdk = { create: ({ plugins }) => ({
      sessions: {
        create: ({ location }) => ({ id: 'ses_root', location }),
        prompt: () => assert.fail('unexpected prompt'),
      },
      plugin: { async list({ location }) {
        if (fault === 'timeout') return new Promise(() => {});
        if (fault === 'rejection') throw Error('inventory refused');
        const session = { hook() {} };
        for (const plugin of plugins) {
          const role = plugin.id === 'bridge' ? 'bridge' : 'observer';
          await plugin.setup({ session, location: fault === role ? {} : location });
        }
        return { location: fault === 'inventory' ? {} : location };
      }},
      close() { closed = true; },
    }) };
    const plugin = () => ({ id: 'bridge', async setup(ctx) {
      if (fault !== 'registration') await ctx.session.hook('experimental.idle', () => {});
    }});
    const run = trial(sdk, plugin, 'positive', 20);
    if (['inventory', 'timeout', 'rejection'].includes(fault)) {
      await assert.rejects(run, /inventory directory|Inventory timeout|inventory refused/);
    } else {
      const result = await run;
      assert.equal(result.ready, false);
      assert.throws(() => verify('positive', result, []));
    }
    assert.equal(closed, true);
  });
}
