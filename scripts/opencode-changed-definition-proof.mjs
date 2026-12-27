// Opt-in: a disposable standalone host and a loopback model. No editor tools run, and nothing is installed.
// What a resume reaches once the role's own definition changed between the dispatch and the resume. The hazard is a
// session resuming a role by name and silently receiving a different role than the one it dispatched, which is worse
// than a refusal because the name in its report still reads right.
//
// The definition under test is the file `aidrian agents sync --opencode` itself writes, rendered by
// renderDefinition/permissionsFor (lib/hosts/opencode-agent-files.mjs), so the trial changes the real artefact and not
// a hand-rolled lookalike. The change is both halves a reviewer would care about at once: the prompt body, and the
// tools, where the second definition additionally asks for `edit`.
//
// The change is made real before the resume is delivered, not merely written: the host re-reads a project definition
// from disk lazily, so the root's resume dispatch is held in `execute.before` until the host's own agent list returns
// the second definition, and the trial fails by name if it never does. So a resume that still carries the first
// definition is not a cold cache, and the window the race belongs to is closed rather than asserted away.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { permissionsFor, renderDefinition } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';

export const agent = 'synthetic-shifter';
const dispatchPrompt = `Dispatch probe for ${agent}`;
// Deliberately not a superstring of dispatchPrompt: the verifier locates the dispatch and the resume as separate
// prompt events of one session, so neither text may match the other.
const resumePrompt = `Resumed probe for ${agent}`;
export const prompts = { dispatch: dispatchPrompt, resume: resumePrompt };
export const bodies = { before: `Role-${agent}-before: inspect notes.`, after: `Role-${agent}-after: inspect notes.` };
const toolsOf = { before: ['Read', 'Glob', 'Grep'], after: ['Read', 'Glob', 'Grep', 'Edit', 'Write'] };

// The two definitions, each exactly what a sync of that source would leave on disk.
export const definition = (stage) => renderDefinition({ id: agent, description: 'Synthetic shifter',
  permissions: permissionsFor({ tools: toolsOf[stage] }).permissions, prompt: bodies[stage] });

const file = (dir) => path.join(dir, `.opencode/agents/${agent}.md`);
// The rewrite the host is then held until it notices. Re-read after, so a trial whose own write failed cannot pass.
export function rewrite(dir) {
  writeFileSync(file(dir), definition('after'));
  assert.equal(readFileSync(file(dir), 'utf8'), definition('after'), 'the probe failed to change the definition');
}

function configure(dir, write) {
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  writeFileSync(file(dir), definition('before'));
  write('notes.txt', 'ok');
  const events = JSON.stringify(path.join(dir, 'events'));
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'changed-definition-proof', async setup(ctx) {
      const row = value => appendFileSync(${events}, JSON.stringify({ version: ctx.app.version, ...value }) + '\\n');
      const look = async () => {
        const { data } = await ctx.agent.list({});
        return data.find(entry => entry.id === ${JSON.stringify(agent)}) ?? null;
      };
      const snapshot = async when => {
        const role = await look();
        row({ stage: 'catalog', when, system: role?.system ?? null, permissions: role?.permissions ?? null });
        return role;
      };
      let started = false;
      await ctx.session.hook('prompt', async ({ sessionID, prompt }) => {
        const session = await ctx.session.get({ sessionID });
        row({ stage: 'prompt', sessionID, parentID: session.parentID ?? null, text: prompt.text });
        if (started) return;
        started = true;
        await snapshot('start');
      });
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        if (tool !== 'subagent') return;
        const session = await ctx.session.get({ sessionID });
        row({ stage: 'dispatch', sessionID, parentID: session.parentID ?? null, agent,
          target: input.agent ?? null, resumed: input.sessionID ?? null });
        if (!input.sessionID) return;
        // The file already holds the second definition here and the resume has not reached the child yet, so this is
        // the only window in which the host can be made to hold it too. Reload and re-read until it does.
        await snapshot('untouched');
        let reloads = 0;
        let role = null;
        while (reloads < 40 && !String(role?.system ?? '').includes(${JSON.stringify(bodies.after)})) {
          await ctx.agent.reload();
          reloads += 1;
          role = await look();
          if (!String(role?.system ?? '').includes(${JSON.stringify(bodies.after)})) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        }
        row({ stage: 'catalog', when: 'armed', reloads,
          system: role?.system ?? null, permissions: role?.permissions ?? null });
      });
    } };
  `);
}

const stageOf = (text) => {
  const found = Object.entries(bodies).filter(([, body]) => String(text).includes(body)).map(([stage]) => stage);
  return found.length === 1 ? found[0] : found.length ? 'both' : null;
};

// The run as one object, assembled from the host's own records and from what reached the loopback model. Nothing here
// is inferred from what a prompt offered: the catalog rows come from the host's agent list, the deliveries from its
// prompt events, and each turn's definition from the system messages that actually reached the model.
export function collect({ records, turns, notice }) {
  const root = records.find(record => record.stage === 'prompt' && !record.parentID)?.sessionID ?? null;
  const prompts = records.filter(record => record.stage === 'prompt');
  const child = prompts.find(record => record.text.includes(dispatchPrompt))?.sessionID ?? null;
  const resumeRow = prompts.find(record => record.text.includes(resumePrompt));
  const snapshot = when => records.find(record => record.stage === 'catalog' && record.when === when);
  const granted = (row, action) => (row?.permissions ?? [])
    .some(rule => rule.action === action && rule.effect !== 'deny');
  const armed = snapshot('armed');
  return {
    version: records[0]?.version,
    catalog: { start: stageOf(snapshot('start')?.system), untouched: stageOf(snapshot('untouched')?.system),
      armed: stageOf(armed?.system), reloads: armed?.reloads ?? null, editArmed: granted(armed, 'edit') },
    turns: turns.map((turn, index) => (index === 1 ? { ...turn, sessionID: child } : turn)),
    deliveries: prompts.filter(record => record.sessionID === child)
      .map(record => record.text.includes(resumePrompt) ? 'resume'
        : record.text.includes(dispatchPrompt) ? 'dispatch' : 'other'),
    resumed: { sessionID: resumeRow?.sessionID ?? null, parent: resumeRow?.parentID === root ? 'root' : null },
    notice,
  };
}

export function verifyChangedDefinition({ version, catalog, turns, deliveries, resumed, notice }) {
  proofVersion(version);
  assert.deepEqual(turns.map(turn => turn.caller), ['root', 'child', 'root', 'child', 'root'],
    'Expected a dispatch, its child turn, the resume, the resumed turn, and the root once more');
  assert.equal(turns[1].definition, 'before', `the dispatched turn carried ${turns[1].definition ?? 'no definition'}`);
  assert.equal(turns[1].edit, false, 'the dispatched turn was offered edit, which its definition did not grant');
  // `start` fixes what the host held before the rewrite, so a run whose write landed somewhere the host never reads
  // fails here rather than passing as "the resume kept the first definition".
  assert.equal(catalog.start, 'before', `the catalog opened on ${catalog.start ?? 'no definition'}`);
  // The precondition, established rather than assumed: when the resume was handed over, the host's own agent list
  // returned the second definition, with the tool only that definition grants.
  assert.equal(catalog.armed, 'after',
    `the host never came to hold the second definition (${catalog.armed ?? 'no definition'}), so nothing was resumed across a change`);
  assert.equal(catalog.editArmed, true, 'the held catalog did not grant edit, so the tools never changed');
  // The resume landed in the role's own first child, so what follows is about that child and not another session.
  assert.equal(resumed.sessionID, turns[1].sessionID,
    `the resume reached ${resumed.sessionID ?? 'no session'}, not the child its dispatch opened`);
  assert.equal(resumed.parent, 'root', 'expected the resumed child still under the root session');
  assert.deepEqual(deliveries, ['dispatch', 'resume'],
    `expected that child to receive its dispatch and then the resume, not ${deliveries.join(', ') || 'nothing'}`);
  // The finding, and the one a session must act on.
  assert.equal(turns[3].definition, 'after',
    `the resumed turn carried the ${turns[3].definition ?? 'missing'} definition`);
  assert.equal(turns[3].edit, true, 'the resumed turn was not offered edit, which the second definition grants');
  // And nothing the root reads says so. The result the resume returns names the child session and the description the
  // caller itself wrote, and neither the role nor either definition, so the two runs above are indistinguishable from
  // the root's own transcript: this is why the hazard is silent rather than a refusal a session could report.
  assert.ok(notice.includes(resumed.sessionID), 'expected the resume to return naming the child session it reached');
  assert.equal(stageOf(notice), null, 'the returned result named a definition, which this finding says it cannot');
  assert.ok(!notice.includes(agent), 'the returned result named the role, so a session could tell which answered');
}

export function probe() {
  const turns = [];
  let notice = '';
  return {
    state: () => ({ turns, notice }),
    // `rewrite` needs the run's own disposable folder, which only `run` knows, so the probe keeps it from here.
    configure(dir, write) {
      this.dir = dir;
      return configure(dir, write);
    },
    turn({ messages, tools }, rootPrompt) {
      const at = messages.findLastIndex(message => message.role === 'user');
      if (at < 0 || messages.slice(at + 1).some(message => message.role === 'tool')) return;
      const text = String(messages[at].content ?? '');
      const has = name => tools?.some(tool => tool.function?.name === name);
      const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
      const index = turns.length;
      if (index === 1 || index === 3) {
        if (!text.includes(index === 1 ? dispatchPrompt : resumePrompt)) return;
        turns.push({ caller: 'child', definition: stageOf(system), edit: has('edit') });
        return;
      }
      if (!has('subagent')) return;
      if (index === 0) {
        if (!text.includes(rootPrompt)) return;
        turns.push({ caller: 'root' });
        return ['subagent', { ...dispatch, agent, prompt: dispatchPrompt }, `call_${index}`];
      }
      if (!text.includes('<background-result')) return;
      const sessionID = text.match(/ses_[a-zA-Z0-9]+/u)?.[0];
      if (!sessionID) return;
      turns.push({ caller: 'root' });
      if (index === 2) {
        // The one mutation under test, placed while the host is idle between the two dispatches.
        rewrite(this.dir);
        return ['subagent', { ...dispatch, agent, sessionID, prompt: resumePrompt }, `call_${index}`];
      }
      notice = text;
    },
    verify(_, records) {
      const projection = collect({ records, turns, notice });
      verifyChangedDefinition(projection);
      const { version, catalog } = projection;
      console.log(version, `${agent} resumed into ${projection.turns[1].sessionID}, its own first child,`,
        'across a changed definition');
      console.log(version, `the host's agent list held the second definition when the resume was handed over`,
        `(untouched ${catalog.untouched}, after ${catalog.reloads} reload(s) ${catalog.armed}, edit granted)`);
      console.log(version, 'the resumed turn ran that second definition and was offered its edit tool,',
        "while the result the root read named only the child session and the caller's own description");
      return version;
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const version = await run(probe());
  console.log(`OpenCode ${version}: a resume by name ran the changed definition, with nothing in the result saying so.`);
}
