import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withHome } from '../scripts/opencode-attended-proof.mjs';
import test from 'node:test';
import { attended, limited, offeredSkills, opening, unavailableSkills } from './opencode-skill-catalog-fixture.mjs';
import { limits } from '../plugins/aidrian/opencode/install.mjs';
import { absentRole, askRequest, cancelledAsk, catalog, guidance, hostRoles, licence, loaded, runCatalog, skillRoles,
  verifyAsk, verifyReference, verifyRoles } from '../scripts/opencode-installed-catalog-proof.mjs';
import { deliveredBody, offeredRoles, requiredRoles } from '../scripts/opencode-required-roles.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

const PLUGIN = join(import.meta.dirname, '../plugins/aidrian');
const entries = catalog('/copy');
const offered = entries.filter(entry => entry.base && !attended.includes(entry.id));
const missing = entries.find(entry => !entry.base);

test('only the limited loads need attended limits before the complete shared body', () => {
  assert.deepEqual([offered.length, attended.length, limited.length, unavailableSkills.length], [29, 10, 6, 1]);
  for (const id of limited) {
    const entry = entries.find(item => item.id === id);
    const { content, base } = entry;
    const load = text => loaded(`<skill_content name="${id}">\n# Skill: ${id}\n\n${text}\n\nBase directory for this skill: ${base}\n`, entry);
    assert.throws(() => load(content));
    assert.throws(() => load(`${opening}\n\n${content}`));
    assert.throws(() => load(`${content}\n\n${opening}`));
  }
});
const item = ({ id, description }) =>
  `<skill><id>${id}</id><name>${id}</name><description>${description}</description></skill>`;

test('version command diagnostics stay private on success and nonzero exit', async t => {
  const output = [];
  for (const stream of [process.stdout, process.stderr]) {
    t.mock.method(stream, 'write', chunk => { output.push(String(chunk)); return true; });
  }
  for (const status of [0, 1]) {
    const env = { STATUS: String(status) };
    let checkout;
    const launches = [];
    const command = 'echo private-error >&2; if [ "$STATUS" = 0 ]; then echo "opencode v2.12.34"; else echo private-output; exit 1; fi';
    const execute = (binary, args, options) => {
      launches.push({ binary, args, options, checkout });
      // process-proof: Node echoes a real child’s stderr unless the version command sets its streams explicitly.
      return execFileSync('/bin/sh', ['-c', command], options);
    };
    const trial = runCatalog(prepare => withHome(tmpdir(), async root => {
      checkout = join(root, 'checkout');
      mkdirSync(checkout);
      writeFileSync(join(checkout, 'opencode.json'), '{}');
      prepare({ dir: checkout, file: name => join(checkout, name), run: () => '', env });
    }), () => 'fixture', execute);
    if (status) await assert.rejects(trial, { message: 'OpenCode catalog version check failed.' });
    else assert.equal(await trial, '2.12.34');
    assert.equal(launches.length, status ? 1 : 2);
    for (const { binary, args, options, checkout: cwd } of launches) {
      assert.equal(binary, '/usr/bin/sandbox-exec');
      assert.equal(args[0], '-p');
      assert.match(args[1], /\(deny network-outbound\)/u);
      assert.deepEqual(args.slice(2), ['fixture', '--version']);
      assert.equal(options.env, env);
      assert.equal(options.cwd, cwd);
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    }
  }
  assert.deepEqual(output, []);
});

// A stand-in for the host's own tool list: one subagent tool naming the agents a session may dispatch. The proof reads
// the roles it offers out of this, so each row below changes only what the list names.
const subagent = list => [{ function: { name: 'subagent', description: `Dispatch an agent: ${list.join(', ')}.` } }];
const installedRoles = Object.keys(readCatalog()).filter(id => id !== absentRole);
const offeredList = [...hostRoles, ...installedRoles];

function fakeCatalog(lines, started) {
  return runCatalog((prepare, options) => withHome(tmpdir(), async root => {
    assert.equal(options.separateCheckout, true);
    const dir = join(root, 'checkout');
    const file = name => join(dir, name);
    mkdirSync(dir);
    writeFileSync(file('opencode.json'), '{}');
    const project = prepare({ dir, file, run: () => '' });
    const override = started.length > 0;
    started.push(override);
    const copy = join(root, 'plugin');
    const expected = catalog(copy);
    const overridden = ['knowledge', ...limited];
    if (override) {
      for (const id of overridden) {
        Object.assign(expected.find(entry => entry.id === id), { override: true, base: file(`.opencode/skills/${id}`),
          description: `Project catalog control ${id}`, content: `PROJECT_CONTROL ${id}` });
      }
    }
    const messages = expected.filter(entry => entry.base && (entry.override || !attended.includes(entry.id))).map(item);
    const ids = override ? [...overridden, ...unavailableSkills] : offeredSkills;
    // Each load of a restricted skill carries the installer's notice; a project override replaces it.
    // The override run reads the reference inside the project's own base, which the packaged copy also carries at that
    // path, so the read answers what the override wins at: the directory a body's references come from, not just a count.
    const refs = override ? [['knowledge', 'references/code-style.md']]
      : [['knowledge', 'references/code-style.md'], ['skill-writer', 'references/checklist.md']];
    assert.equal(project.expectedSteps, ids.length + refs.length + (override ? 1 : 2));
    // 39 loads, two reference reads, one cancelled must-ask step and the initial guidance;
    // seven overrides, one missing ID and the project's own reference.
    assert.equal(project.expectedSteps, override ? 10 : 43);
    const tools = subagent(offeredList);
    const { named } = override ? { named: new Map() } : skillRoles(expected);
    // Installed before the first request, into this home's own config directory, and one role deliberately not.
    const roleFile = id => join(dir, 'config/opencode/agents', `${id}.md`);
    assert.equal(existsSync(roleFile(absentRole)), false);
    for (const id of override ? [] : installedRoles) assert.ok(existsSync(roleFile(id)), id);
    let red = false;
    for (const [step, id] of ids.entries()) {
      // A step checks the skill whose body the previous one asked for, so this is where that skill's roles are read.
      const loading = step ? ids[step - 1] : null;
      const roles = named.get(loading);
      if (roles && !red) {
        // The same call path, with only the offered list changed: a required role missing from it, the role this run
        // never installed present in it, the host's own agents unreadable, and no subagent tool at all.
        const required = roles.find(role => role !== absentRole);
        for (const bad of [subagent(offeredList.filter(role => role !== required)),
          subagent([...offeredList, absentRole]), subagent(installedRoles), []]) {
          assert.throws(() => project.call({ messages, tools: bad }, step), error => {
            assert.match(error.message, new RegExp(`^${loading}: `, 'u'));
            return true;
          });
        }
        red = true;
      }
      assert.deepEqual(project.call({ messages, tools }, step), ['skill', { id }]);
      const { content, base, override: local } = expected.find(entry => entry.id === id);
      const notice = !local && limited.includes(id) ? `${limits[id]}\n\n` : '';
      const result = base ? `<skill_content name="${id}">\n# Skill: ${id}\n\n${notice}${content}\n\nBase directory for this skill: ${base}\n` :
        JSON.stringify({ error: { type: 'tool.execution', message: `Unable to load skill ${id}` }, content: [] });
      messages.push({ role: 'tool', content: result });
    }
    const numbered = text => text.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
    for (const [step, [id, ref]] of refs.entries()) {
      const path = join(expected.find(entry => entry.id === id).base, ref);
      assert.deepEqual(project.call({ messages, tools }, ids.length + step), ['read', { path }]);
      if (override) {
        // The packaged file sits at the same relative path. If the base the host reported resolved to the installed
        // copy, this is the text that would come back, so the read has to reject it for the override to mean anything.
        const packaged = readFileSync(join(PLUGIN, 'skills', id, ref), 'utf8');
        assert.notEqual(readFileSync(path, 'utf8'), packaged);
        assert.throws(() => project.call({ messages: [...messages, { role: 'tool', content: numbered(packaged) }], tools },
          ids.length + step + 1));
      }
      messages.push({ role: 'tool', content: numbered(readFileSync(path, 'utf8')) });
    }
    if (!override) {
      // A step that must ask reaches a person through no path here: the host cancels the question and returns a
      // message telling the session to carry on without an answer. The run records that rather than assuming it.
      assert.deepEqual(project.call({ messages, tools }, ids.length + refs.length), ['question', askRequest]);
      messages.push({ role: 'tool', content: JSON.stringify(cancelledAsk) });
    }
    assert.equal(project.call({ messages, tools }, project.expectedSteps - 1), null);
    project.verify();
  }), () => 'fixture', () => lines.shift());
}

test('installed and override catalogs run only on the same canonical CLI release', async t => {
  const line = 'opencode v2.12.34\n';
  const output = [];
  t.mock.method(console, 'log', text => output.push(text));
  const started = [];
  assert.equal(await fakeCatalog([line, line], started), '2.12.34');
  assert.deepEqual(started, [false, true]);
  for (const bad of ['opencode v2.12.35', 'opencode v2.01.0', 'opencode v2.1.0-beta', 'opencode v3.0.0', 'private/path']) {
    const calls = [];
    const override = bad === 'opencode v2.12.35' || bad === 'private/path';
    const lines = override ? [line, bad] : [bad, line];
    await assert.rejects(fakeCatalog(lines, calls), error => !String(error).includes(bad));
    assert.deepEqual(calls, override ? [false] : []);
    assert.ok(output.every(text => !text.includes(bad)));
  }
});

test('installed guidance rejects each missing offered skill and each extra manual or excluded registration', () => {
  assert.deepEqual(entries.filter(entry => entry.base).map(entry => entry.id), offeredSkills);
  assert.deepEqual(entries.filter(entry => !entry.base).map(entry => entry.id), unavailableSkills);
  const list = offered.map(item);
  for (const { id } of offered) {
    assert.throws(() => guidance(offered.filter(entry => entry.id !== id).map(item), entries), id);
  }
  for (const id of [...attended, ...unavailableSkills]) {
    assert.throws(() => guidance([...list, item({ id, description: 'Unexpected registration' })], entries), id);
  }
});

test('initial guidance rejects a leaked manual description or body outside the skill list', () => {
  const list = offered.map(item);
  assert.throws(() => guidance([...list, opening], entries));
  for (const { id, description, content } of entries.filter(entry => attended.includes(entry.id))) {
    for (const leak of [description, content, `<id>${id}</id>`]) {
      // A leaked body can carry another attended ID: pr-merge-when-green's steps name pr-auto-merge. The check then
      // names whichever it reaches first, so every leak is still rejected, and the ID it names is one the leak carries.
      assert.throws(() => guidance([...list, `extra: ${leak}`], entries), error => {
        assert.ok(attended.includes(error.message), `${id}: ${error.message}`);
        assert.ok(error.message === id || leak.includes(error.message), `${id}: ${error.message}`);
        return true;
      });
    }
  }
});

for (const id of limited) {
  test(`initial guidance rejects standalone ${id} even outside the catalog unless overridden`, () => {
    const list = offered.map(item);
    for (const text of [`Load ${id} by ID`, `\t${id}\n`, `aidrian:${id}.`, id]) {
      assert.throws(() => guidance({ list, tools: [{ description: text }] }, entries), { message: id });
    }
    guidance([...list, `other-${id} ${id}-helper`], entries);
    const project = { id, description: `Local ${id}`, base: '/project', override: true };
    guidance([...list, item(project), `Load ${id} by ID`], entries.map(entry => entry.id === id ? project : entry));
  });
}

test('installed guidance distinguishes host skills and rejects duplicates and stale descriptions', () => {
  const list = offered.map(item);
  guidance([...list, item({ id: 'host-only', description: 'Builtin' })], entries);
  for (const bad of [[...list, list[0]],
    [item({ ...offered[0], description: 'stale' }), ...list.slice(1)]]) {
    assert.throws(() => guidance(bad, entries));
  }
});

test('a load needs the exact body and base of the winning definition', () => {
  const skill = offered[0];
  const { id, content, base } = skill;
  const result = `<skill_content name="${id}">\n# Skill: ${id}\n\n${content}\n\nBase directory for this skill: ${base}\n`;
  loaded(result, skill);
  for (const bad of [result.replace(content, 'truncated'), result.replace(base, `${base}-other`),
    result.replace(id, 'other'), result.replace(content, `${content}\nshadow`)]) {
    assert.throws(() => loaded(bad, skill));
  }
  assert.throws(() => loaded(result, missing));
});

test('hidden guidance alone or an unrelated tool failure cannot prove an unavailable ID', () => {
  const error = { type: 'tool.execution', message: `Unable to load skill ${missing.id}` };
  const result = JSON.stringify({ error, content: [] });
  loaded(result, missing);
  assert.throws(() => loaded(result, offered[0]));
  assert.throws(() => loaded(result.replace(missing.id, 'different'), missing));
  assert.throws(() => loaded(result.replace(error.message, 'permission denied'), missing));
});

test('the must-ask outcome is what the plugin replaced the cancellation with, never the host\'s licence to proceed', () => {
  verifyAsk(JSON.stringify(cancelledAsk));
  const { message } = cancelledAsk.error;
  // The half that matters to a skill step: the step is not held, and what the model reads of it must not be OpenCode's
  // own instruction to carry on. The replacement says nothing was decided; the cancellation said to assume.
  assert.doesNotMatch(message, licence);
  for (const said of ['nobody attending', 'not an answer', 'the Human']) assert.ok(message.includes(said), said);
  const host = 'This non-interactive run cannot ask the user questions, so the question was cancelled. ' +
    'Continue without an answer; make reasonable assumptions and state them.';
  for (const bad of [
    JSON.stringify({ error: { type: 'permission.rejected', message }, content: [] }),
    // OpenCode's own cancellation, whole and shortened: the delivered bytes still carrying it means the plugin's
    // replacement never reached the model, which is exactly what this run failed on before the expectation was fixed.
    JSON.stringify({ error: { type: 'tool.execution', message: host }, content: [] }),
    JSON.stringify({ error: { type: 'tool.execution', message: 'This non-interactive run cannot ask the user questions.' },
      content: [] }),
    JSON.stringify({ error: { type: 'tool.execution', message: `${message} ${host}` }, content: [] }),
    JSON.stringify({ error: { type: 'tool.execution', message: 'Unable to load skill knowledge' }, content: [] }),
    JSON.stringify({ ...cancelledAsk, content: ['answered'] }),
    JSON.stringify('Approve'),
  ]) {
    assert.throws(() => verifyAsk(bad), `a non-answer must not pass: ${bad}`);
  }
  assert.throws(() => verifyAsk('Approve'));
  // The request has to be a real question with options, or the host would reject it before the behaviour shows.
  assert.equal(askRequest.questions.length, 1);
  assert.ok(askRequest.questions[0].question && askRequest.questions[0].header.length <= 30);
  assert.ok(askRequest.questions[0].options.every(option => option.label && option.description));
});

test('a required role is read from the delivered body, by the catalog that decides which names are roles', () => {
  const agents = readCatalog();
  // The body the host receives is the expectation the run compares against, so the required roles come from that same
  // text; a reader of SKILL.md where a replacement ships would name roles the host never delivered.
  for (const entry of entries.filter(item => item.content)) assert.equal(deliveredBody(entry.id), entry.content);
  const { named, install } = skillRoles(entries);
  assert.deepEqual(install, Object.keys(agents).filter(id => id !== absentRole).sort());
  // One workflow, named roles against the body it is read from.
  assert.deepEqual(named.get('pr-review-loop'), ['aidrian-orchestrator']);
  assert.ok(named.get('issue-verify-ac').includes(absentRole));
  // Only a catalog name counts, however the body spells it, and only in the backticked form the plugin writes roles in.
  assert.deepEqual(requiredRoles('reach for `explorer` and `aidrian:code-reviewer` and `aidrian-integrator`', agents),
    ['aidrian-code-reviewer', 'aidrian-explorer', 'aidrian-integrator']);
  for (const body of ['the explorer reads', '`explorers`', '`aidrian-explorer-two`', '`project-explorer`', '']) {
    assert.deepEqual(requiredRoles(body, agents), []);
  }
  assert.deepEqual(requiredRoles('`reviewer` and `designer`', { 'aidrian-designer': {} }), ['aidrian-designer']);
});

test('an offered role is read from the subagent tool, and its absence is not an unread list', () => {
  const tools = subagent(offeredList);
  const roles = ['aidrian-explorer', absentRole];
  assert.deepEqual(offeredRoles(tools, [...roles, ...hostRoles]), ['aidrian-explorer', ...hostRoles]);
  assert.deepEqual(verifyRoles(tools, 'probe', roles), ['aidrian-explorer']);
  // No subagent tool is unreadable, never an answer about a role: a tool list without one must not read as absence.
  assert.equal(offeredRoles([{ function: { name: 'skill' } }], roles), null);
  assert.equal(offeredRoles(undefined, roles), null);
  for (const bad of [[], [{ function: { name: 'skill', description: offeredList.join(' ') } }],
    subagent(installedRoles), subagent([...offeredList, absentRole]),
    subagent(offeredList.filter(role => role !== 'aidrian-explorer'))]) {
    assert.throws(() => verifyRoles(bad, 'probe', roles), error => {
      assert.match(error.message, /^probe: /u);
      return true;
    });
  }
  // A name that only contains a role's name is not that role.
  assert.deepEqual(offeredRoles(subagent(['aidrian-explorer-two', 'generalist']), ['aidrian-explorer', 'general']), []);
});

test('a reference path or partial read is not the reference content', () => {
  const source = 'heading\n\nbody\n';
  verifyReference('1: heading\n2: \n3: body', source);
  for (const bad of ['references/code-style.md', '1: heading', '1: heading\n2: \n3: stale']) {
    assert.throws(() => verifyReference(bad, source));
  }
});
