// Opt-in: disposable standalone hosts and a loopback model. No editor tools run.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';

const editor = 'synthetic-editor';
const reviewer = 'synthetic-reviewer';
const roles = {
  [editor]: 'Read, Glob, Grep, Edit, Write, Bash, Skill, AskUserQuestion',
  [reviewer]: 'Read, Glob, Grep, Bash, LSP',
};

function configure(dir, write) {
  mkdirSync(join(dir, '.claude/agents'), { recursive: true });
  for (const [id, tools] of Object.entries(roles)) {
    writeFileSync(join(dir, `.claude/agents/${id}.md`), `---
name: ${id}
description: Synthetic ${id}
skills: [aidrian:knowledge]
tools: [${tools}]
${id === reviewer ? 'disallowedTools: [Edit, Write]' : ''}
---
Role-${id}: inspect notes.`);
  }
  for (const id of ['knowledge', 'local-guide']) {
    const folder = join(dir, '.opencode/skills', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), `---
name: ${id}
description: Synthetic-${id}-marker
---
Body-${id}-marker`);
  }
  const script = join(import.meta.dirname, 'opencode-project-specialists.mjs');
  const json = execFileSync(process.execPath, [script, dir, editor, reviewer], {
    encoding: 'utf8', env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH },
  });
  write('.opencode/opencode.json', JSON.parse(json));
  writeFileSync(join(dir, 'server.mjs'), `
    import { writeFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.session.hook('prompt', async () => {
        const { data } = await ctx.agent.list({});
        const agents = data.filter(a => a.id.startsWith('synthetic-'));
        writeFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify({ version: ctx.app.version, agents }));
      });
    } };
  `);
}

for (const agent of [editor, reviewer]) {
  let offered;
  let result;
  await run({
    configure,
    calls(child) {
      if (!child) return [['subagent', { ...dispatch, agent }]];
      return agent === reviewer ? [['skill', { id: 'knowledge' }]] : [];
    },
    observe(body, { child, index }) {
      if (!child || !body.tools?.length) return;
      if (index) {
        result = JSON.stringify(body.messages.filter(m => m.role === 'tool'));
        return;
      }
      offered = { tools: body.tools.map(t => t.function.name), text: JSON.stringify(body) };
    },
    verify(_, [{ version, agents }], read) {
      proofVersion(version);
      const expected = JSON.parse(read('.opencode/opencode.json')).agents[agent];
      const actual = agents.find(a => a.id === agent);
      assert.equal(actual.mode, 'subagent');
      assert.equal(actual.system, expected.system);
      for (const id of ['knowledge', 'local-guide']) {
        const rule = actual.permissions.findLast(p => ['skill', '*'].includes(p.action) && [id, '*'].includes(p.resource));
        assert.equal(rule.effect, agent === reviewer && id === 'local-guide' ? 'deny' : 'ask');
      }
      assert.ok(offered.text.includes(`Role-${agent}`));
      assert.ok(offered.text.includes('Synthetic-knowledge-marker'));
      assert.equal(offered.text.includes('Synthetic-local-guide-marker'), agent === editor);
      assert.ok(offered.tools.includes('skill'));
      if (agent === reviewer) {
        assert.deepEqual(offered.tools.sort(), ['glob', 'grep', 'read', 'skill']);
        assert.match(result, /permission\.rejected/);
        assert.match(result, /non-interactive run cannot ask/);
        assert.doesNotMatch(result, /Body-knowledge-marker/);
        console.log(version, agent, 'only knowledge discovered; unattended load rejected');
      } else {
        for (const tool of ['edit', 'write', 'read', 'shell', 'question', 'glob', 'grep']) {
          assert.ok(offered.tools.includes(tool));
        }
        assert.ok(!offered.tools.includes('subagent'));
        console.log(version, agent, 'both skills discovered; editor tools retained');
      }
    },
  });
}
