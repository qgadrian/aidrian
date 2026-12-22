// Opt-in macOS proof using only inert skills and the scripted loopback provider.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runSkillProof } from './opencode-health-proof.mjs';

export function nextCall(body, step) {
  const results = body.messages.filter(message => message.role === 'tool');
  assert.equal(results.length, step);
  if (step === 0) {
    const request = JSON.stringify(body);
    assert.ok(request.includes('Project probe description'));
    assert.ok(request.includes('Fallback probe description'));
    assert.ok(!/Shadow probe description|PROJECT_BODY|SHADOW_BODY|FALLBACK_BODY/u.test(request));
    return ['skill', { id: 'probe-shared' }];
  }
  assert.match(results[0].content, /PROJECT_BODY/u);
  assert.doesNotMatch(results[0].content, /SHADOW_BODY|FALLBACK_BODY/u);
  if (step === 1) return ['skill', { id: 'probe-fallback' }];
  assert.equal(step, 2);
  assert.match(results[1].content, /FALLBACK_BODY/u);
  assert.doesNotMatch(results[1].content, /SHADOW_BODY|PROJECT_BODY/u);
  return null;
}

function prepare({ dir, file }) {
  const folder = '.opencode/skills/probe-shared';
  mkdirSync(file(folder), { recursive: true });
  writeFileSync(file(`${folder}/SKILL.md`),
    '---\nname: probe-shared\ndescription: Project probe description\n---\n\nPROJECT_BODY\n');
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  writeFileSync(file('opencode.json'), JSON.stringify({ ...config, plugins: [dir] }));
  writeFileSync(file('package.json'), JSON.stringify({
    name: 'precedence-proof', type: 'module', exports: { '.': './server.mjs' },
  }));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'precedence-proof', async setup(ctx) {
      await ctx.skill.transform(editor => {
        const shared = editor.get('probe-shared');
        if (!shared) editor.add({ id: 'probe-shared', name: 'probe-shared',
          description: 'Shadow probe description', path: ${JSON.stringify(file('shadow.md'))}, content: 'SHADOW_BODY' });
        appendFileSync(${JSON.stringify(file('seen'))}, JSON.stringify(
          [ctx.app.version, Boolean(shared), editor.get('probe-shared')?.description]) + '\\n');
        editor.add({ id: 'probe-fallback', name: 'probe-fallback',
          description: 'Fallback probe description', path: ${JSON.stringify(file('fallback.md'))}, content: 'FALLBACK_BODY' });
      });
    } };
  `);
  return {
    call: nextCall,
    verify() {
      const rows = readFileSync(file('seen'), 'utf8').trim().split('\n').map(JSON.parse);
      const version = proofVersion(rows[0][0]);
      for (const row of rows) {
        assert.deepEqual(row, [version, false, 'Shadow probe description']);
      }
      console.log(`OpenCode ${version}: editor.get missed the project skill; the project won after plugin registration. Both skills loaded by ID.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare);
