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
import { install as installPlugin } from './opencode-proof-install.mjs';

const editor = 'synthetic-editor';
const reviewer = 'synthetic-reviewer';
const reference = 'synthetic-reference';
const missing = 'synthetic-missing';
const resumePrompt = 'Check the resumed project specialist';
const markers = ['first.txt', 'second.txt'];
// The rival answers the same task as a packaged role and requires a real packaged skill, not a fixture.
export const rival = 'synthetic-rival';
export const packagedRival = 'aidrian-code-reviewer';
export const requiredSkill = 'knowledge';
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

// Clause 1 is a selection, so every field below comes from the dispatch the host ran, never from what a prompt
// offered: the child session the dispatch opened, its parent, and the role whose exact prompt reached that child.
// Clause 2 reads the same run: whether the real packaged skill the role requires is reachable at all here, and
// whether requiring it changes what the role may load unattended.
// Clause 3 is the resume of clause 1's project role while the packaged rival stays installed and dispatchable:
// the second turn must reopen that role's own first child and carry its own prompt, never the rival's.
export function verifySelection(version, { dispatches, resume, skill }) {
  proofVersion(version);
  assert.deepEqual(dispatches.map(record => record.requested), [rival, packagedRival],
    'Expected one record per dispatch, the project role first');
  const sessions = new Set();
  for (const { requested, sessionID, parent, reached, foreign } of dispatches) {
    assert.match(sessionID ?? '', /^ses_[a-zA-Z0-9]+$/u, `${requested}: expected a child session id`);
    assert.equal(parent, 'root', `${requested}: expected a child of the root session`);
    assert.equal(reached, requested, `${requested}: the dispatch reached ${reached ?? 'no exported role'}`);
    assert.equal(foreign, false, `${requested}: the rival role's prompt also reached this child`);
    sessions.add(sessionID);
  }
  assert.equal(sessions.size, dispatches.length, 'Expected a separate child session per dispatch');
  assert.equal(resume.requested, rival, 'Expected the resume to name the project role, not a packaged one');
  assert.equal(resume.sessionID, dispatches[0].sessionID,
    `${rival}: the resume reached ${resume.sessionID ?? 'no session'}, not the child its first dispatch opened`);
  assert.equal(resume.parent, 'root', `${rival}: expected the resumed child still under the root session`);
  assert.deepEqual(resume.deliveries, ['dispatch', 'resume'],
    `${rival}: expected its first child to receive its dispatch and then the resume, not ${resume.deliveries?.join(', ')}`);
  assert.equal(resume.reached, rival, `${rival}: the resume reached ${resume.reached ?? 'no exported role'}`);
  assert.equal(resume.foreign, false, `${rival}: the packaged role's prompt reached the resumed turn`);
  assert.equal(skill.id, requiredSkill);
  assert.equal(skill.root, 'loaded', `${skill.id}: unreachable on this host, so the requirement cannot be met`);
  assert.equal(skill.child, 'rejected', `${skill.id}: the unattended project role must not load a required skill`);
}

const rivalPrompt = agent => `${dispatch.prompt} for ${agent}`;
// Deliberately not a superstring of rivalPrompt(rival): the verifier locates the first dispatch and the resume
// as separate prompt events on the host, so neither may match the other's text.
const rivalResumePrompt = `Resumed probe for ${rival}`;
const requested = [rival, packagedRival];

function configureSelection(dir, write) {
  mkdirSync(join(dir, '.claude/agents'), { recursive: true });
  // The same task coverage: the project role copies the packaged role's own description word for word.
  const catalog = readCatalog();
  writeFileSync(join(dir, `.claude/agents/${rival}.md`), `---
name: ${rival}
description: ${JSON.stringify(catalog[packagedRival].description)}
skills: [aidrian:${requiredSkill}]
tools: [Read, Glob, Grep]
---
Role-${rival}: inspect notes.`);
  const script = join(import.meta.dirname, 'opencode-project-specialists.mjs');
  const env = { HOME: dir, TMPDIR: dir, PATH: process.env.PATH, XDG_CONFIG_HOME: join(dir, 'config') };
  const { agents } = JSON.parse(execFileSync(process.execPath, [script, dir, rival], { encoding: 'utf8', env }));
  mkdirSync(join(dir, '.opencode'), { recursive: true });
  write('.opencode/opencode.json', { agents });
  // The packaged rival is installed the documented way, as a managed global Markdown role.
  const setup = join(import.meta.dirname, '../plugins/aidrian/scripts/opencode-agent-setup.mjs');
  mkdirSync(join(env.XDG_CONFIG_HOME, 'opencode'), { recursive: true });
  execFileSync(process.execPath, [setup, '--apply', 'install', packagedRival], { encoding: 'utf8', env });
  const spec = installPlugin(join(dir, 'source'), env);
  const root = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  write('opencode.json', { ...root, plugins: [spec, dir] });
  writeFileSync(join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'selection-proof', async setup(ctx) {
      await ctx.session.hook('prompt', async ({ sessionID, prompt }) => {
        const session = await ctx.session.get({ sessionID });
        appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify({ version: ctx.app.version,
          sessionID, parentID: session.parentID, text: prompt.text }) + '\\n');
      });
    } };
  `);
  return { agents };
}

const skillOutcome = (results, id) => {
  const text = results.map(message => String(message.content ?? '')).join('\n');
  if (text.includes('Knowledge buckets index Markdown in')) return 'loaded';
  if (/permission\.rejected/u.test(text)) return 'rejected';
  return text.includes(id) ? 'missing' : 'none';
};

export async function selectionTrial() {
  const turns = [];
  await run({
    configure: configureSelection,
    // A returning dispatch arrives as a later user message, and the summarizer quotes the first one, so the session
    // is identified by its own opening prompt and its step by the calls this probe already placed in that session.
    turn(body, rootPrompt) {
      const users = body.messages.filter(message => message.role === 'user').map(message => String(message.content ?? ''));
      const first = (users[0] ?? '').trim();
      const agent = requested.find(id => first.includes(rivalPrompt(id)));
      const root = !agent && first === rootPrompt;
      if (!agent && !root) return;
      const label = `call_${agent ?? 'root'}_`;
      const index = body.messages.flatMap(message => message.tool_calls ?? [])
        .filter(call => String(call.id).startsWith(label)).length;
      const results = body.messages.filter(message => message.role === 'tool');
      turns.push({ agent, index, text: first, results,
        system: body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n') });
      // The resume is placed between the two dispatches, so exactly one background result is in scope and the
      // child session id it carries can only be the project role's own. Its landing is checked against the
      // host's prompt events, so resuming the wrong session fails rather than passing unnoticed.
      let call;
      if (agent === rival) {
        call = [['skill', { id: requiredSkill }]][index];
      } else if (!agent) {
        if (index === 2) {
          const returned = users.at(-1) ?? '';
          const sessionID = returned.includes('<background-result') ? returned.match(/ses_[a-zA-Z0-9]+/u)?.[0] : null;
          if (!sessionID) return;
          call = ['subagent', { ...dispatch, agent: rival, sessionID, prompt: rivalResumePrompt }];
        } else {
          call = [['skill', { id: requiredSkill }],
            ['subagent', { ...dispatch, agent: rival, prompt: rivalPrompt(rival) }],
            undefined,
            ['subagent', { ...dispatch, agent: packagedRival, prompt: rivalPrompt(packagedRival) }]][index];
        }
      }
      const [name, input] = call ?? [];
      if (name && body.tools?.some(tool => tool.function?.name === name)) return [name, input, `${label}${index}`];
    },
    verify(dir, events, read) {
      const version = proofVersion(events[0].version);
      const root = events.find(row => !row.parentID);
      const exported = JSON.parse(read('.opencode/opencode.json')).agents[rival].system;
      const packaged = readCatalog()[packagedRival].system;
      const dispatches = requested.map(id => {
        const row = events.find(event => event.text.includes(rivalPrompt(id)));
        const seen = turns.filter(turn => turn.agent === id).map(turn => turn.system);
        const carried = role => seen.some(system => system.includes(role));
        return { requested: id, sessionID: row?.sessionID ?? null,
          parent: row?.parentID === root.sessionID ? 'root' : null,
          reached: carried(exported) ? rival : carried(packaged) ? packagedRival : null,
          foreign: carried(id === rival ? packaged : exported) };
      });
      // The resumed turn is read on its own, not with the first one: a resume that arrived without the role's
      // prompt, or with the packaged rival's, must not be covered by what the first dispatch already carried.
      const rivalTurns = turns.filter(turn => turn.agent === rival);
      const resumed = rivalTurns.at(-1)?.system ?? '';
      const resumeRow = events.find(event => event.text.includes(rivalResumePrompt));
      // What the host delivered into the project role's own child, in order. A resume that opened a fresh child
      // leaves only the dispatch here; one the packaged role answered never appears at all.
      const deliveries = events.filter(event => event.sessionID === dispatches[0].sessionID)
        .map(event => event.text.includes(rivalResumePrompt) ? 'resume'
          : event.text.includes(rivalPrompt(rival)) ? 'dispatch' : 'other');
      const resume = { requested: rival, sessionID: resumeRow?.sessionID ?? null,
        parent: resumeRow?.parentID === root.sessionID ? 'root' : null, deliveries,
        reached: resumed.includes(exported) ? rival : resumed.includes(packaged) ? packagedRival : null,
        foreign: resumed.includes(packaged) };
      const turnsOf = agent => turns.filter(turn => turn.agent === agent).flatMap(turn => turn.results);
      const skill = { id: requiredSkill, root: skillOutcome(turnsOf(undefined), requiredSkill),
        child: skillOutcome(turnsOf(rival), requiredSkill) };
      verifySelection(version, { dispatches, resume, skill });
      console.log(version, 'each dispatch reached the role it named:',
        dispatches.map(record => `${record.requested} -> ${record.reached}`).join(', '));
      console.log(version, `${rival} resumed by its own name into ${resume.sessionID}, its first child,`,
        `while ${packagedRival} stayed installed; the resumed turn carried only the project prompt`);
      console.log(version, `required skill ${requiredSkill}: root ${skill.root}, unattended project role ${skill.child}`);
    },
  });
}

if (isProofEntry(import.meta)) {
  for (const agent of [editor, reviewer, reference]) await trial(agent);
  await run(resumeProbe(editor));
  await selectionTrial();
}
