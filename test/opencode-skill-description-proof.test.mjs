import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { driver } from '../scripts/opencode-attended-proof.mjs';
import { caseSteps, failedStep, program, projectDescription, pyBytes, renderedCases, replacedDescriptions,
  verifyRendered, waitCodes } from '../scripts/opencode-skill-description-proof.mjs';

const entries = [
  { id: 'first-skill', rendered: 'OpenCode: the first replacement, which the shared line does not say.',
    shared: 'Shared capability of the first skill, which this host does not have.' },
  { id: 'second-skill', rendered: 'OpenCode: the second replacement, which the shared line does not say.',
    shared: 'Shared capability of the second skill, which this host does not have.' },
];

// One frame of a dialog: the row, clipped as the box would clip it, and the full description beneath it.
function frame(id, description) {
  const clipped = description.slice(0, 40);
  return `\x1b[?2026h\x1b[6;10H${id}\x1b[6;30H${clipped}\x1b[20;10H${description}\x1b[?2026l`;
}
const recording = cases => `\x1b[?2026h\x1b[2;2HSkills\x1b[?2026l${
  cases.map(entry => frame(entry.id, entry.expect)).join('')}`;

function fixture(t, replacements) {
  const dir = mkdtempSync(join(tmpdir(), 'description-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skills = join(dir, 'skills');
  for (const { id, rendered, shared } of replacements) {
    mkdirSync(join(skills, id), { recursive: true });
    writeFileSync(join(skills, id, 'SKILL.md'), `---\nname: ${id}\ndescription: ${shared}\n---\n\nBody.\n`);
    writeFileSync(join(dir, `${id}.description`), `${rendered}\n`);
  }
  writeFileSync(join(dir, 'ignored.md'), 'not a description sidecar');
  return { dir, skills };
}

test('each replaced description is read from its own file, and one repeating the shared line is refused', t => {
  const { dir, skills } = fixture(t, entries);
  assert.deepEqual(replacedDescriptions(dir, skills), entries);
  writeFileSync(join(dir, 'second-skill.description'), `${entries[1].shared}\n`);
  assert.throws(() => replacedDescriptions(dir, skills), /second-skill: the replacement repeats the shared/u);
  rmSync(join(dir, 'first-skill.description'));
  rmSync(join(dir, 'second-skill.description'));
  assert.throws(() => replacedDescriptions(dir, skills), /no replaced description to read back/u);
});

test('the plugin ships a replacement for every skill whose description this host replaces', () => {
  const shipped = replacedDescriptions();
  assert.ok(shipped.length > 0);
  for (const { id, rendered, shared } of shipped) {
    assert.notEqual(rendered, shared, id);
    assert.ok(rendered.startsWith('OpenCode: ') && rendered.length <= 160, id);
  }
});

test('an installed run expects the replacement, and an override run the project line with both others refused', () => {
  assert.deepEqual(renderedCases(entries, false), entries.map(({ id, rendered, shared }) =>
    ({ id, expect: rendered, absent: [shared] })));
  assert.deepEqual(renderedCases(entries, true), entries.map(({ id, rendered, shared }) =>
    ({ id, expect: projectDescription(id), absent: [rendered, shared] })));
  for (const { id } of entries) {
    assert.ok(!projectDescription(id).startsWith('OpenCode: '));
    assert.ok(projectDescription(id).includes(id));
  }
});

test('the steps open the dialog once and replace each filter by backspacing the last', () => {
  const cases = renderedCases(entries, false);
  assert.deepEqual(caseSteps(cases).map(([label]) => label), ['the prompt', 'the slash command',
    'the dialog before first-skill', 'the frame for first-skill', 'typing second-skill', 'the frame for second-skill']);
  assert.deepEqual(caseSteps(cases).map(([, source]) => source), [
    '(b"Ask anything", b"/skills")', '(b"Skills", b"\\r")', '(b"Search", b"first-skill")',
    '(b"", lambda: settle(2.0))', `(b"", b"${'\\x7f'.repeat('first-skill'.length)}second-skill")`,
    '(b"", lambda: settle(2.0))',
  ]);
  assert.deepEqual(waitCodes(cases), [60, 61, 62, 63, 64, 65]);
  assert.equal(failedStep(62, cases), 'the dialog before first-skill');
  assert.equal(failedStep(66, cases), null);
  assert.ok(program(cases, '/private/dump').includes('dump = "/private/dump"'));
});

test('typed bytes are a literal Python reads, control bytes and quotes included', () => {
  assert.equal(pyBytes('plain'), 'b"plain"');
  assert.equal(pyBytes('\x7f\r\x1b'), 'b"\\x7f\\x0d\\x1b"');
  assert.equal(pyBytes('a "quoted" \\ one'), 'b"a \\"quoted\\" \\\\ one"');
});

test('the frames must render the delivered description and never one it replaced', () => {
  for (const override of [false, true]) {
    const cases = renderedCases(entries, override);
    assert.equal(verifyRendered(recording(cases), cases), cases.length + 1);
    // Each degradation of the same recording fails by name: a skill whose frame never came, and a frame that rendered
    // a description this host replaced.
    const missing = recording(cases).replace(frame(cases[1].id, cases[1].expect), '');
    assert.throws(() => verifyRendered(missing, cases),
      /second-skill: no frame rendered the description it was delivered/u);
    for (const text of cases[0].absent) {
      assert.throws(() => verifyRendered(recording(cases) + frame(cases[0].id, text), cases),
        /first-skill: a frame rendered a description this host replaced/u);
    }
  }
});

test('a settle step keeps recording what the program writes after it', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  // process-proof: only this machine's own python3 says whether it can size a terminal, which the driver needs.
  const probe = spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
  const dir = mkdtempSync(join(tmpdir(), 'settle-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dump = join(dir, 'screen');
  // A program that says it is up, then writes again a moment later. Only a step that keeps reading records the second
  // line: a step whose marker is already on screen reads nothing at all.
  const stub = 'import time\nprint("Ready", flush=True)\ntime.sleep(0.5)\nprint("Later", flush=True)\n'
    + 'time.sleep(30)\n';
  for (const [steps, expected] of [[['(b"Ready", lambda: settle(2.0))'], true], [['(b"Ready", b"")'], false]]) {
    // process-proof: whether a step recorded what arrived during it is only visible from a real terminal session.
    const result = spawnSync('python3', ['-c', driver(`[${steps.join(',')}]`, [], { dump }), '10', 'python3', '-c', stub],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8', timeout: 30000 });
    assert.ok(existsSync(join(dir, 'stopped')), result.stderr);
    rmSync(join(dir, 'launching'));
    rmSync(join(dir, 'stopped'));
    const recorded = readFileSync(dump, 'utf8');
    assert.ok(recorded.includes('Ready'), result.stderr);
    assert.equal(recorded.includes('Later'), expected, result.stderr);
  }
});
