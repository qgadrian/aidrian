// Opt-in macOS proof. Reads back the description OpenCode *renders* for a skill whose description this host replaces,
// and for a project copy that replaces it again, in a disposable home with a loopback provider no prompt ever reaches.
// Only the host's own Skills dialog is opened; no skill is loaded and no model request is made.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { driver, runTerminal, ShutdownUnconfirmed, withHome } from './opencode-attended-proof.mjs';
import { framesShow, readFrames } from './terminal-screen.mjs';
import { scriptedModel } from './opencode-mcp-proof.mjs';
import { checkParents } from './opencode-proof.mjs';
import { catalogVersion, findBinary } from './opencode-installed-catalog-proof.mjs';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const bodies = path.join(plugin, 'opencode/skill-bodies');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
// What a project writes over a packaged skill. Unlike anything either packaged file carries, so a row that renders it
// can only have come from the project's own copy.
export const projectDescription = id => `Project control description for ${id}, which no packaged file carries.`;

// Every skill whose description this host receives in place of the shared one, found by its own file name rather than
// through the installer's map, so the expectation stays independent of the code that delivers it. A sidecar added
// later joins this run with no edit here.
export function replacedDescriptions(dir = bodies, skills = path.join(plugin, 'skills')) {
  const ids = readdirSync(dir).filter(name => name.endsWith('.description'))
    .map(name => name.slice(0, -'.description'.length)).sort();
  assert.ok(ids.length > 0, 'no replaced description to read back');
  return ids.map(id => {
    const rendered = read(path.join(dir, `${id}.description`)).trim();
    const [, shared] = read(path.join(skills, id, 'SKILL.md')).match(/^description: (.+)$/mu);
    // Were the two alike, a rendered line could not tell them apart and this run would establish nothing.
    assert.notEqual(rendered, shared, `${id}: the replacement repeats the shared description`);
    return { id, rendered, shared };
  });
}

// What each case expects on screen, and the descriptions that must not reach it. The installed run expects the
// replacement and refuses the shared text; the override run expects the project's and refuses both of the others.
export function renderedCases(entries, override) {
  return entries.map(({ id, rendered, shared }) => override
    ? { id, expect: projectDescription(id), absent: [rendered, shared] }
    : { id, expect: rendered, absent: [shared] });
}

// A Python bytes literal for text the run types or waits for. Written here rather than through JSON, whose escape for
// a control byte is not one Python reads in a bytes literal.
export const pyBytes = text => `b"${[...text].map(character => character === '"' || character === '\\'
  ? `\\${character}`
  : character >= ' ' && character <= '~' ? character
  : `\\x${character.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')}"`;

// How the run reaches each skill's row, and nothing more: the prompt, the slash command, the dialog, then one skill at
// a time. The three opening steps wait on short labels the renderer paints whole when the surface they belong to is
// new. Past them the steps wait on nothing, because a filter sharing a prefix with the last is repainted a character
// at a time and the stream a marker is matched against cannot be read for that. Each settle step lets the dialog paint
// its answer instead, and `verifyRendered` reads what it painted.
export function caseSteps(cases) {
  const steps = [['the prompt', '(b"Ask anything", b"/skills")'], ['the slash command', '(b"Skills", b"\\r")'],
    [`the dialog before ${cases[0].id}`, `(b"Search", ${pyBytes(cases[0].id)})`]];
  cases.forEach(({ id }, index) => {
    steps.push([`the frame for ${id}`, '(b"", lambda: settle(2.0))']);
    const next = cases[index + 1];
    // Backspace over this filter and type the next, so the dialog stays open: closing it leaves the filter behind on
    // the release this was written for, and a reopened dialog then holds both.
    if (next) steps.push([`typing ${next.id}`, `(b"", ${pyBytes('\x7f'.repeat(id.length) + next.id)})`]);
  });
  return steps;
}

// One code per step, so a timeout names the stage and the skill whose row it was reaching.
export const waitCodes = cases => caseSteps(cases).map((step, index) => 60 + index);

export const failedStep = (code, cases) => caseSteps(cases)[code - 60]?.[0] ?? null;

export function program(cases, dump) {
  return driver(`[${caseSteps(cases).map(([, source]) => source).join(',\n  ')}]`, waitCodes(cases), { dump });
}

// What the frames must show, and what no frame may: the description this host replaced, and in the override run the
// replacement as well. Read from the cells, so a row the renderer repainted in part is read as the screen held it and
// not as the bytes arrived.
export function verifyRendered(bytes, cases) {
  const frames = readFrames(bytes, { rows: 42, columns: 140 });
  for (const { id, expect, absent } of cases) {
    assert.ok(framesShow(frames, expect), `${id}: no frame rendered the description it was delivered`);
    for (const text of absent) {
      assert.ok(!framesShow(frames, text), `${id}: a frame rendered a description this host replaced`);
    }
  }
  return frames.length;
}

function prepare(dir, port, cases, override) {
  const copy = path.join(dir, 'plugin');
  cpSync(plugin, copy, { recursive: true });
  writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ model: 'localprobe/probe', plugins: [copy],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } } }));
  if (!override) return;
  for (const { id } of cases) {
    const base = path.join(dir, '.opencode/skills', id);
    mkdirSync(base, { recursive: true });
    writeFileSync(path.join(base, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${projectDescription(id)}\n---\n\nPROJECT_CONTROL ${id}\n`);
  }
}

export class RenderFailure extends Error {}

async function launch(dir, port, requests, override) {
  const entries = replacedDescriptions();
  const cases = renderedCases(entries, override);
  prepare(dir, port, cases, override);
  const dump = path.join(dir, 'screen');
  await runTerminal(dir, program(cases, dump)).catch(cause => {
    const failed = failedStep(cause?.code, cases);
    throw failed ? new RenderFailure(`the dialog never reached ${failed}`, { cause }) : cause;
  });
  verifyRendered(readFileSync(dump), cases);
  assert.deepEqual(requests, [], 'the dialog run reached the model');
  return cases.length;
}

export async function runRendered(base = realpathSync(tmpdir()), locate = findBinary) {
  checkParents(base);
  const requests = [];
  const model = scriptedModel([], []);
  model.on('request', req => requests.push(req.url));
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  let release;
  try {
    const counts = [];
    for (const override of [false, true]) {
      counts.push(await withHome(base, dir => {
        const observed = catalogVersion({ dir, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } }, locate);
        if (release && observed !== release) throw new Error('OpenCode release changed between runs');
        release = observed;
        return launch(dir, model.address().port, requests, override);
      }));
    }
    return { version: release, counts };
  } finally {
    model.close();
    model.closeAllConnections();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { version, counts } = await runRendered();
    console.log(`${counts[0]} replaced descriptions and ${counts[1]} project overrides read back as rendered.`);
    console.log(`OpenCode ${version}: the Skills dialog renders the description this host delivered.`);
  } catch (error) {
    console.error(error instanceof ShutdownUnconfirmed ? 'Shutdown unconfirmed; retained disposable home.'
      : error instanceof RenderFailure ? `OpenCode rendered skill description proof failed: ${error.message}.`
      : 'OpenCode rendered skill description proof failed.');
    process.exitCode = 1;
  }
}
