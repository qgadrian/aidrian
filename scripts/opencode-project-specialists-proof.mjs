// Opt-in: disposable standalone hosts and a loopback model. No editor tools run.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { emptyRoles, nativeRoles } from '../plugins/aidrian/opencode/orchestration.mjs';
import { compareProject } from './opencode-specialist-comparison.mjs';
import { dispatch, run } from './opencode-identity-proof.mjs';

const editor = 'synthetic-editor';
const reviewer = 'synthetic-reviewer';
const reference = 'synthetic-reference';
const missing = 'synthetic-missing';
const roles = {
  [editor]: 'Read, Glob, Grep, Edit, Write, Bash, Skill, AskUserQuestion',
  [reviewer]: 'Read, Glob, Grep, Bash, LSP',
  [reference]: 'Read, Glob, Grep',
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
  const { agents } = JSON.parse(json);
  // The comparison reads the root file. One prompt names its own source, the other a file that is not there.
  const root = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  root.agents = Object.fromEntries([reference, missing].map(id => [id, { ...agents[reviewer],
    description: `Synthetic ${id}`, system: `{file:./.claude/agents/${id}.md}` }]));
  write('opencode.json', root);
  write('.opencode/opencode.json', { agents });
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

export function verifyOffer(version, agent, offered, result) {
  proofVersion(version);
  assert.ok(offered.text.includes(`Role-${agent}`));
  assert.ok(offered.text.includes('Synthetic-knowledge-marker'));
  assert.equal(offered.text.includes('Synthetic-local-guide-marker'), agent === editor);
  if (agent === reviewer) {
    assert.deepEqual(offered.tools.toSorted(), ['glob', 'grep', 'read', 'skill']);
    assert.match(result, /permission\.rejected/);
    assert.match(result, /non-interactive run cannot ask/);
    assert.doesNotMatch(result, /Body-knowledge-marker/);
    return;
  }
  assert.equal(agent, editor);
  for (const tool of ['skill', 'edit', 'write', 'read', 'shell', 'question', 'glob', 'grep', 'opencode_worktree_remove']) {
    assert.ok(offered.tools.includes(tool), `Missing ${tool}`);
  }
  assert.ok(!offered.tools.includes('subagent'));
}

async function trial(agent) {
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
    verify(dir, [{ version, agents }], read) {
      const catalog = readCatalog();
      assert.deepEqual(emptyRoles(agents, catalog), [missing]);
      assert.deepEqual(nativeRoles(agents, catalog).map(role => role.id).toSorted(), [editor, reference, reviewer]);
      if (agent === reference) {
        proofVersion(version);
        const { status, stdout, stderr } = compareProject(dir, reference);
        assert.equal(status, 0, stderr);
        assert.equal(JSON.parse(stdout).reports[0].prompt, 'source file');
        assert.equal(agents.find(a => a.id === reference).system.trim(), read(`.claude/agents/${reference}.md`).trim());
        assert.ok(offered.text.includes(`Role-${reference}`));
        console.log(version, agent, 'referenced prompt reached the model whole; the role with a missing prompt file is empty and not offered');
        return;
      }
      verifyOffer(version, agent, offered, result);
      const expected = JSON.parse(read('.opencode/opencode.json')).agents[agent];
      const actual = agents.find(a => a.id === agent);
      assert.equal(actual.mode, 'subagent');
      assert.equal(actual.system, expected.system);
      for (const id of ['knowledge', 'local-guide']) {
        const rule = actual.permissions.findLast(p => ['skill', '*'].includes(p.action) && [id, '*'].includes(p.resource));
        assert.equal(rule.effect, agent === reviewer && id === 'local-guide' ? 'deny' : 'ask');
      }
      if (agent === reviewer) {
        console.log(version, agent, 'only knowledge discovered; unattended load rejected');
      } else {
        console.log(version, agent, 'both skills discovered; editor tools retained');
      }
    },
  });
}

if (isProofEntry(import.meta)) {
  for (const agent of [editor, reviewer, reference]) await trial(agent);
}
