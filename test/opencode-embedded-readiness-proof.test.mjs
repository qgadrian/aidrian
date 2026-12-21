import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

// SDK 2.6.6 did not enter either setup before the live deadline. Exercise the
// otherwise unreachable registration paths with an eager host, not as SDK evidence.
for (const mode of ['positive', 'omit', 'reject']) {
  test(`eager fixture: ${mode}`, async () => {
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
        create: () => ({ id }),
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
    const sdk = { async create({ plugins }) {
      for (const plugin of plugins) await plugin.setup({ session });
      return host;
    }};
    const plugin = list => ({ id: 'bridge', async setup(ctx) {
      let first = true;
      const registration = ctx.session.hook('experimental.idle', () => {
        if (first) list({ sessionID: id });
        first = false;
      });
      if (mode === 'reject') await assert.rejects(registration, /refused bridge idle/);
      else assert.equal(registration, token);
    }});
    const result = await trial(sdk, plugin, mode, 20);
    assert.equal(verify(mode, result, requests), mode === 'positive' ? 'ready' : 'blocked');
    assert.throws(() => verify(mode, result, [...requests, { kind: 'primary' }]));
  });
}

test('no setup is inconclusive, never evidence of readiness or successful rejection', () => {
  const result = { ready: false, events: ['created', 'deadline', 'closed'] };
  for (const mode of ['positive', 'omit', 'reject']) {
    assert.match(verify(mode, result, []), /untested/);
    assert.throws(() => verify(mode, result, [{ kind: 'primary' }]));
    assert.throws(() => verify(mode, { ...result, events: ['created', 'prompt', 'deadline', 'closed'] }, []));
  }
});
