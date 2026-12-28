// Opt-in macOS proof. Records what the cockpit panel's scrollbox paints while keys are pressed on it, and reads the
// result from the cells OpenCode painted rather than from the bytes written to them, in a disposable home with a
// loopback provider no prompt ever reaches.
//
// The panel is OpenCode's own `scrollbox`, so its scroll is the host's paint, not this plugin's. This reads it with
// `scripts/terminal-screen.mjs` unchanged: a paint using a sequence the reader does not model fails the read by name,
// which is a finding of the run rather than a reason to extend the reader.
//
// It is read one grid per step, for the reason the sibling resize reading is read one grid per width
// (`scripts/opencode-sidebar-resize-proof.mjs`): the grid is fixed-size by contract, and a renderer repaints only the
// cells that changed, so rows painted before a key are still in a grid that was never cut and would read as though the
// key had brought them there. Each step is read on its own fresh grid, so what is read in a step's segment was painted
// after that step's own key, and what is absent from it was not.
//
// Two of the steps press a key the host does answer, `ctrl+p` for the command palette, before and after the scroll
// keys. Without them a step that paints nothing says only that nothing was painted; with them it says the run's keys
// were reaching a live program on either side of it.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { driver, runTerminal, ShutdownUnconfirmed, withHome } from './opencode-attended-proof.mjs';
import { framesShow, readFrames } from './terminal-screen.mjs';
import { scriptedModel } from './opencode-mcp-proof.mjs';
import { checkParents } from './opencode-proof.mjs';
import { pyBytes } from './opencode-skill-description-proof.mjs';

const mod = fileURLToPath(new URL('../plugins/aidrian-opencode-mod', import.meta.url));

export const rows = 42;
export const columns = 140;

// The panel lists every idle descendant, so a family of empty child sessions is what makes it longer than the window.
// Each row is three lines of cells, its title, its context and cache line, and the blank between rows, so this many is
// about three windows of content in a window that holds the first thirteen rows.
export const children = 24;
export const title = index => `ScrollRow${String(index).padStart(2, '0')}`;
export const first = title(1);
export const last = title(children);
// The section's own heading, which the cells hold and the byte stream never does: the count rises as each child
// arrives and the renderer repaints the digits alone, so `Agents · 24` is never written in one piece. It is read here
// for that reason, and it is why no step waits on it.
export const heading = `Agents · ${children}`;
// What the run waits on for the panel instead. Only the panel lists idle descendants, so no other surface paints this
// title, and the line carrying it is new when the panel opens, so one paint writes it whole.
export const opened = first;
// The palette's own search line, which is what the control key paints.
export const palette = 'Search commands';

// Written into the recording itself at each key, rather than kept as a byte offset beside it, so the recording says
// which step each of its own segments was painted for. NUL never reaches a terminal from a renderer, and a stray one
// would fail `readFrames` by name as an unmodelled control byte rather than silently cutting a segment in the wrong
// place.
export const mark = step => `\0SCROLL:${step}\0`;
const MARK = /\0SCROLL:([a-z]+)\0/u;

// The keys each step sends, in the order the run presses them, each step's keys written one at a time so a leader
// sequence arrives as two presses rather than one burst. `focus` is the host's own `pane.focus.right`, the leader
// `ctrl+x` then `right`, because OpenCode gives key events to the focused renderable alone and the panel is not the
// focused renderable when it opens. `pagedown`, `jkey` and `end` are what a focused `scrollbox` binds to half a
// viewport down, one fifth of a viewport down, and the end of its content.
export const keys = {
  palette: ['\x10'],
  dismiss: ['\x1b'],
  focus: ['\x18', '\x1b[C'],
  pagedown: ['\x1b[6~'],
  jkey: ['j'],
  end: ['\x1b[F'],
  again: ['\x10'],
};

// Cuts a recording into one segment per step. The first segment is whatever was painted before any key, which is the
// panel as it opened.
export function segments(bytes) {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8');
  const parts = text.split(new RegExp(MARK.source, 'gu'));
  const cut = [{ step: 'open', bytes: parts[0] }];
  for (let index = 1; index < parts.length; index += 2) {
    cut.push({ step: parts[index], bytes: parts[index + 1] ?? '' });
  }
  return cut;
}

// What each segment of the run must read as, which is what OpenCode 2.6.7 painted. `paints` is whether the step put
// anything on screen at all, `holds` is read as a presence and `omits` as an absence, both on a grid that holds only
// the cells painted after this step's own key.
//
// The scroll keys paint nothing: no frame, no byte. The panel is longer than the window, as its own heading counts
// more rows than any frame of the run ever shows, and the palette steps on either side show the keys were reaching the
// program. So this is not a scroll the reader could not read; it is a scroll that does not happen.
export const expected = [
  { step: 'open', paints: true, holds: [first, heading], omits: [last],
    label: 'the panel opens on its first rows, with more rows than the window holds' },
  { step: 'palette', paints: true, holds: [palette], omits: [],
    label: 'the palette answers a key before the scroll keys' },
  { step: 'dismiss', paints: true, holds: [], omits: [], label: 'the palette closes again' },
  { step: 'focus', paints: false, holds: [], omits: [], label: 'nothing is painted for `pane.focus.right`' },
  { step: 'pagedown', paints: false, holds: [], omits: [], label: 'nothing is painted for pagedown' },
  { step: 'jkey', paints: false, holds: [], omits: [], label: 'nothing is painted for j' },
  { step: 'end', paints: false, holds: [], omits: [], label: 'nothing is painted for end' },
  { step: 'again', paints: true, holds: [palette], omits: [],
    label: 'the palette answers a key after the scroll keys' },
];

// Reads each segment on its own grid. A row read in a segment was painted after that segment's key, and a row absent
// from one was not painted after it, which is the claim each case makes.
export function verifyScroll(bytes, cases = expected) {
  const cut = segments(bytes);
  assert.equal(cut.length, cases.length,
    `the recording holds ${cut.length} step segments, not the ${cases.length} the run keys through`);
  return cut.map((segment, index) => {
    const { step, paints, holds, omits, label } = cases[index];
    assert.equal(segment.step, step, `segment ${index} was painted for ${segment.step}, not ${step}`);
    const frames = readFrames(segment.bytes, { rows, columns });
    assert.equal(frames.length > 0, paints, paints
      ? `${label}: the ${step} segment painted no frame`
      : `${label}: the ${step} segment painted ${frames.length} ${frames.length === 1 ? 'frame' : 'frames'}`);
    for (const text of holds) {
      assert.ok(framesShow(frames, text), `${label}: no frame of the ${step} segment held \`${text}\``);
    }
    for (const text of omits) {
      assert.ok(!framesShow(frames, text), `${label}: a frame of the ${step} segment held \`${text}\``);
    }
    return { step, frames: frames.length, read: Object.fromEntries([...holds, ...omits]
      .map(text => [text, framesShow(frames, text)])) };
  });
}

// One step's callable, which is all a key step needs to be: the driver already accepts a callable in place of keys. It
// settles first, so the bytes the program wrote for the previous step are read and recorded before the mark, and
// settles again afterwards to let it repaint. A step that only sent its key would leave the repaint to the next step's
// reads, which would attribute its first bytes to the wrong step.
export const keyStep = (step, { before = 1.5, after = 3.0, between = 0.15 } = {}) =>
  `(b"", lambda: (settle(${before}), record.write(${pyBytes(mark(step))}), ` +
  `${keys[step].map(press => `os.write(fd, ${pyBytes(press)})`).join(`, time.sleep(${between}), `)}` +
  `, settle(${after})))`;

// How the run reaches each reading: the session, the panel's first whole paint, then one key per step. Only the
// opening steps wait on a label; the key steps wait on nothing and settle instead, because a step that is read for
// painting nothing has nothing to wait for, and a scroll repaints rows whose text is already in accumulated output,
// which no marker in that output could pace either.
export function scrollSteps(settle) {
  return [
    ['the session', '(b"ScrollTrial", b"")'],
    ['the open panel', `(${pyBytes(opened)}, b"")`],
    ...Object.keys(keys).map(step => [`the ${step} key`, keyStep(step, settle)]),
  ];
}

// One code per step, so a timeout names the stage it never reached.
export const waitCodes = () => scrollSteps().map((step, index) => 80 + index);
export const failedStep = code => scrollSteps()[code - 80]?.[0] ?? null;

export const program = dump => driver(`[${scrollSteps().map(([, source]) => source).join(',\n  ')}]`, waitCodes(),
  { dump });

// Runs inside the disposable CLI. It creates one root, a family of empty children for the panel to list, and opens the
// panel through its own palette command. No prompt is sent, so the loopback provider is never reached. The release is
// recorded before the session work, so a reading always knows which release painted it even when what follows fails.
async function probe(ctx, directory, count) {
  writeFileSync(join(directory, 'version'), JSON.stringify({ version: ctx.app.version }));
  const location = ctx.location ?? ctx.data.location.default();
  const root = await ctx.client.session.create({ location, title: 'ScrollTrial' });
  if (root.parentID != null) throw new Error('Unexpected root');
  for (let index = 1; index <= count; index++) {
    const child = await ctx.client.session.create({
      parentID: root.id, title: `ScrollRow${String(index).padStart(2, '0')}`,
    });
    if (child.parentID !== root.id) throw new Error('Unexpected child');
  }
  ctx.ui.router.navigate({ type: 'session', sessionID: root.id });
  await ctx.data.session.sync(root.id);
  ctx.keymap.dispatch('aidrian.cockpit');
}

export class ScrollFailure extends Error {}

export function prepare(dir, port) {
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ model: 'localprobe/probe',
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } } }));
  mkdirSync(join(dir, 'config/opencode/plugins/trial'), { recursive: true });
  writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({ plugins: [
    { package: mod, options: { providerUsage: { enabled: false } } },
  ] }));
  writeFileSync(join(dir, 'config/opencode/plugins/trial/tui.ts'), `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    ${probe.toString()}
    export default { id: 'cockpit-scroll', setup(ctx) {
      setTimeout(() => probe(ctx, ${JSON.stringify(dir)}, ${children}).catch(() => {}), 1000);
    } };
  `);
}

async function launch(dir, port, requests) {
  prepare(dir, port);
  const dump = join(dir, 'screen');
  await runTerminal(dir, program(dump)).catch(cause => {
    const failed = failedStep(cause?.code);
    throw failed ? new ScrollFailure(`the run never reached ${failed}`, { cause }) : cause;
  });
  const read = verifyScroll(readFileSync(dump));
  assert.deepEqual(requests, [], 'the scroll run reached the model');
  return { read, version: JSON.parse(readFileSync(join(dir, 'version'), 'utf8')).version };
}

export async function runScroll(base = realpathSync(tmpdir())) {
  checkParents(base);
  const requests = [];
  const model = scriptedModel([], []);
  model.on('request', req => requests.push(req.url));
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    return await withHome(base, dir => launch(dir, model.address().port, requests));
  } finally {
    model.close();
    model.closeAllConnections();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { read, version } = await runScroll();
    const where = read.map(({ step, frames }) =>
      `${step}: ${frames} ${frames === 1 ? 'frame' : 'frames'}`).join('; ');
    console.log(`OpenCode ${version}: the cockpit panel opens on \`${first}\` with \`${heading}\` rows behind it, and ` +
      `no key scrolls it. \`pane.focus.right\`, pagedown, j and end each painted nothing at all, \`${last}\` never ` +
      `reached a cell, and ctrl+p painted \`${palette}\` before and after them, so the keys were reaching the ` +
      `program (${where}). Every byte of the paint was read: no sequence of it is one the reader refuses.`);
  } catch (error) {
    console.error(error instanceof ShutdownUnconfirmed ? 'Shutdown unconfirmed; retained disposable home.'
      : error instanceof ScrollFailure ? `OpenCode cockpit scroll proof failed: ${error.message}.`
      : 'OpenCode cockpit scroll proof failed.');
    console.error(error);
    process.exitCode = 1;
  }
}
