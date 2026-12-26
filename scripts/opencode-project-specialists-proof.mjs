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
const resumePrompt = 'Check the resumed project specialist';
const markers = ['first.txt', 'second.txt'];
const roles = {
  [editor]: 'Read, Glob, Grep, Edit, Write, Bash, Skill, AskUserQuestion',
  [reviewer]: 'Read, Glob, Grep, Bash, LSP',
  [reference]: 'Read, Glob, Grep',
};

function configure(dir, write, resume = false) {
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
  const events = JSON.stringify(join(dir, 'events'));
  if (resume) {
    for (const name of markers) writeFileSync(join(dir, name), 'ok');
    writeFileSync(join(dir, 'server.mjs'), `
      import { appendFileSync } from 'node:fs';
      export default { id: 'identity-proof', async setup(ctx) {
        await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
          const session = await ctx.session.get({ sessionID });
          const row = { version: ctx.app.version, sessionID, parentID: session.parentID ?? null,
            tool, agent, target: input.agent ?? null, resumed: input.sessionID ?? null };
          appendFileSync(${events}, JSON.stringify(row) + '\\n');
        });
      } };
    `);
    return;
  }
  writeFileSync(join(dir, 'server.mjs'), `
    import { writeFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.session.hook('prompt', async () => {
        const { data } = await ctx.agent.list({});
        const agents = data.filter(a => a.id.startsWith('synthetic-'));
        writeFileSync(${events}, JSON.stringify({ version: ctx.app.version, agents }));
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

// A resume must land in the child the first dispatch created, so the records carry the session the host
// reopened, not the names the export produced. `carried` says which requests arrived with the role's own prompt.
export function verifyResume(version, agent, records, carried) {
  proofVersion(version);
  const root = records[0]?.sessionID;
  const child = records[1]?.sessionID;
  for (const id of [root, child]) assert.match(String(id), /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const dispatched = resumed => ({ version, sessionID: root, parentID: null, tool: 'subagent', agent: 'build', target: agent, resumed });
  const inspected = { version, sessionID: child, parentID: root, tool: 'read', agent, target: null, resumed: null };
  assert.deepEqual(records, [dispatched(null), inspected, dispatched(child), inspected]);
  assert.deepEqual(carried, [false, true, false, true]);
}

function resumeProbe(agent) {
  const carried = [];
  return {
    configure: (dir, write) => configure(dir, write, true),
    turn({ messages, tools }, rootPrompt) {
      const at = messages.findLastIndex(m => m.role === 'user');
      if (at < 0 || messages.slice(at + 1).some(m => m.role === 'tool')) return;
      const text = messages[at].content;
      const notice = JSON.stringify(text);
      const has = name => tools?.some(t => t.function?.name === name);
      const own = messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes(`Role-${agent}`));
      const index = carried.length;
      if (index === 0 || index === 2) {
        if (!has('subagent') || !notice.includes(index ? '<background-result' : rootPrompt)) return;
        const sessionID = notice.match(/ses_[a-zA-Z0-9]+/u)?.[0];
        if (index && !sessionID) return;
        carried.push(own);
        return ['subagent', index ? { ...dispatch, agent, sessionID, prompt: resumePrompt } : { ...dispatch, agent }, `call_${index}`];
      }
      if (index > 3 || !has('read') || typeof text !== 'string') return;
      carried.push(own);
      return ['read', { path: markers[index === 1 ? 0 : 1] }, `call_${index}`];
    },
    verify(_, records) {
      const { version } = records[0];
      verifyResume(version, agent, records, carried);
      console.log(version, agent, 'resumed under its own project name; its prompt reached the same child on both turns');
      return version;
    },
  };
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
  await run(resumeProbe(editor));
}
