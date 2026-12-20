// Opt-in macOS proof. The user prompt names neither skill; only the loopback model requests them.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

export function nextCall(body, step) {
  const results = body.messages.filter(message => message.role === 'tool');
  assert.equal(results.length, step);
  if (step === 0) {
    const request = JSON.stringify(body);
    assert.ok(request.includes('probe-visible') && request.includes('Visible control description'));
    assert.ok(!/probe-manual|Manual control description|MANUAL_BODY|VISIBLE_BODY/u.test(request));
    return ['skill', { id: 'probe-visible' }];
  }
  assert.ok(results[0].content.includes('VISIBLE_BODY'));
  if (step === 1) {
    assert.ok(!JSON.stringify(body).includes('MANUAL_BODY'));
    return ['skill', { id: 'probe-manual' }];
  }
  assert.equal(step, 2);
  assert.ok(results[1].content.includes('MANUAL_BODY'));
  return null;
}

function prepare({ dir, file }) {
  // Replace the transport fixture's plugin before starting OpenCode.
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [dir] }));
  writeFileSync(file('package.json'), JSON.stringify({
    name: 'manual-proof', type: 'module', exports: { '.': './server.mjs' },
  }));
  writeFileSync(file('server.mjs'), `
    import { writeFileSync } from 'node:fs';
    export default { id: 'manual-proof', async setup(ctx) {
      writeFileSync(${JSON.stringify(file('version'))}, ctx.app.version);
      await ctx.skill.transform(editor => {
        editor.add({ id: 'probe-visible', name: 'probe-visible', description: 'Visible control description',
          path: ${JSON.stringify(file('visible.md'))}, content: 'VISIBLE_BODY' });
        editor.add({ id: 'probe-manual', name: 'probe-manual', description: 'Manual control description',
          path: ${JSON.stringify(file('manual.md'))}, content: 'MANUAL_BODY', autoinvoke: false });
      });
    } };
  `);
  return {
    call: nextCall,
    verify() {
      const version = proofVersion(readFileSync(file('version'), 'utf8'));
      console.log(`OpenCode ${version}: autoinvoke=false hid the skill from initial guidance; the model loaded it by ID.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare);
