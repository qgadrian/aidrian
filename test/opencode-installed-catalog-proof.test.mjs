import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withHome } from '../scripts/opencode-attended-proof.mjs';
import test from 'node:test';
import { attended, limited, offeredSkills, opening, unavailableSkills } from './opencode-skill-catalog-fixture.mjs';
import { limits } from '../plugins/aidrian/opencode/install.mjs';
import { catalog, guidance, loaded, runCatalog, verifyReference } from '../scripts/opencode-installed-catalog-proof.mjs';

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
    const refs = override ? [] : [['knowledge', 'references/code-style.md'], ['skill-writer', 'references/checklist.md']];
    assert.equal(project.expectedSteps, ids.length + refs.length + 1);
    // 37 loads, two reference reads and the initial guidance; five overrides and three missing IDs.
    assert.equal(project.expectedSteps, override ? 9 : 42);
    for (const [step, id] of ids.entries()) {
      assert.deepEqual(project.call({ messages }, step), ['skill', { id }]);
      const { content, base, override: local } = expected.find(entry => entry.id === id);
      const notice = !local && limited.includes(id) ? `${limits[id]}\n\n` : '';
      const result = base ? `<skill_content name="${id}">\n# Skill: ${id}\n\n${notice}${content}\n\nBase directory for this skill: ${base}\n` :
        JSON.stringify({ error: { type: 'tool.execution', message: `Unable to load skill ${id}` }, content: [] });
      messages.push({ role: 'tool', content: result });
    }
    for (const [step, [id, ref]] of refs.entries()) {
      const path = join(expected.find(entry => entry.id === id).base, ref);
      assert.deepEqual(project.call({ messages }, ids.length + step), ['read', { path }]);
      const content = readFileSync(path, 'utf8').trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
      messages.push({ role: 'tool', content });
    }
    assert.equal(project.call({ messages }, project.expectedSteps - 1), null);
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

test('a reference path or partial read is not the reference content', () => {
  const source = 'heading\n\nbody\n';
  verifyReference('1: heading\n2: \n3: body', source);
  for (const bad of ['references/code-style.md', '1: heading', '1: heading\n2: \n3: stale']) {
    assert.throws(() => verifyReference(bad, source));
  }
});
