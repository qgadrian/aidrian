// Opt-in macOS proof. Records what the cockpit panel's scrollbox paints while keys are pressed on it, and reads the
// result from the cells OpenCode painted rather than from the bytes written to them, in a disposable home with a
// loopback provider no prompt ever reaches.
//
// The panel is OpenCode's own `scrollbox`, so its scroll is the host's paint, not this plugin's. This reads it with
// `scripts/terminal-screen.mjs` unchanged: a paint using a sequence the reader does not model fails the read by name,
// which is a finding of the run rather than a reason to extend the reader.
//
// It is read one grid per step, for the reason the sibling resize reading is read one grid per width
// (`scripts/opencode-sidebar-resize-proof.mjs`). An uncut recording is read as one list of frames, and `framesShow`
// answers from any frame in it, so a row an earlier step painted answers for a later step as though that step's key had
// brought it there; the grid is fixed-size by contract besides. Each step is read on its own fresh grid, so what is
// read in a step's segment was painted after that step's own key, and what is absent from it was not.
//
// Two of the steps press a key the host answers whatever the panel is doing, `ctrl+p` for the command palette, before
// and after the scroll keys, so a step that reads wrongly is a step of a run whose keys were reaching a live program on
// either side of it. That palette is a global binding, so it says nothing about the panel itself: the closing step
// dismisses the last palette and reads the panel underneath it, where the keys left it.
//
// The run presses its keys against a closed panel before it asks for one, because that is the state these bindings
// could do damage in: they live in a layer that is live in every ordinary session, held off only by each command's
// `enabled`. It types a word there and then presses a key the panel binds, so the prompt reads the word with that key
// appended where the panel left it alone and without it where the panel swallowed it. Typing there is also the run's
// control for the prompt — without it, a later step reading no key at the prompt could not tell a deaf host from a
// harness that never delivers one.
//
// It then types the same word with the panel open, beside one key the panel binds and one it declines, so that what
// the panel's keys moved is read against what they left alone. On 2.6.7 the word and the declined key each write no
// byte at all there, because the host gives the prompt no key while a session panel is open; the same run against the
// plugin without these commands records the same silence, which is what says this change did not cause it.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
// Each row is four lines of cells — the glyph and title, the state word with its duration, the context and cache line,
// and the blank between rows — so a 42-row window holds about ten of them. This many is therefore about two and a half
// windows of content, which leaves the last row well below the fold whatever the chrome around the panel takes.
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

// What the typing steps type. A single character cannot be read from a grid of cells, so a step types a word. `typed`
// is what the prompt holds once `j` has reached it too, which is how a `j` the panel did not take is told from one it
// did.
export const echo = 'PromptKeys';
export const typed = `${echo}j`;

// The keys each step sends, in the order the run presses them, each step's keys written one at a time so a word arrives
// as its own presses rather than one burst a parser could read as a paste.
//
// No step transfers focus. `pane.focus.right` is deliberately not pressed: the panel answers these keys as commands of
// the plugin's own layer rather than as the focused renderable, so a run that moved focus first would read them in a
// state no reader is in, and would say nothing about what the panel's own keys do.
//
// **The first two press keys with the panel closed**, which is where a binding that stopped being suppressed would do
// its damage: these eight keys sit in a layer that is live in every ordinary session, held off only by each command's
// `enabled`. `closed` types ten keys the panel binds nothing to and then, as its eleventh press, one it binds, so the
// segment reads `PromptKeysj` where the panel left the key alone and `PromptKeys` where it swallowed it. The word and
// the key go in one step because they have to: the renderer repaints only the cell that changed, and each step is read
// on a fresh grid, so a `j` pressed in a step of its own reads as a lone `j` and says nothing about where it landed.
// That step is also the run's positive control for the prompt: without it, a later step reading no key at the prompt
// could not tell a deaf host from a harness that never delivers one. `clear` takes the word back out, so the steps
// after it read the word's absence rather than a row the renderer simply did not repaint.
//
// With the panel open, `letter` and `hkey` are read for silence and `jkey` for a paint, which is what says this change
// moved the keys it bound and no others. `pagedown` and `end` are half a viewport down and the end of the content, the
// amounts the host's own handler scrolls them by.
export const keys = {
  closed: [...typed],
  // One more than the word it takes out, so the prompt is empty rather than one character short however it counts.
  clear: Array.from({ length: typed.length + 1 }, () => '\x7f'),
  palette: ['\x10'],
  dismiss: ['\x1b'],
  letter: [...echo],
  hkey: ['h'],
  jkey: ['j'],
  pagedown: ['\x1b[6~'],
  end: ['\x1b[F'],
  again: ['\x10'],
  closing: ['\x1b'],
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

// What each segment of the run must read as. `paints` is whether the step put anything on screen at all, `holds` is
// read as a presence and `omits` as an absence, both on a grid that holds only the cells painted after this step's own
// key.
//
// The two palette steps are the control: `command.palette.show` is a global binding that fires whatever the panel is
// doing, so they say a key reached the program and nothing about the panel. The steps between them read the panel
// itself, and the closing step reads it once more after the keys, where it must be where the keys left it rather than
// back on its first rows.
//
// A step read for painting nothing is also read for writing nothing, because a frame is not a byte: the reader starts
// a frame only for a painted or erased cell, so a synchronized block of cursor moves or colour changes alone would read
// as no frame while the program was plainly answering the key.
//
// **The silent steps are also this reading's quiescence control**, which is what lets the painting steps claim their
// paint. A frame alone says a cell changed, not that this key changed it, and a periodic repaint — the cockpit's own
// clock ticks every five seconds — could in principle supply one. But `letter` and `hkey` sit among those steps under
// the same clock and are read for `bytes === ''`, so a surface that ticked would fail there first, before any step
// could borrow a tick for its own.
//
// Two steps are read for silence with the panel open, and both are silent on this release with the panel's keys bound
// and without them: no key the run pressed with a session panel open reached the prompt, on this plugin or on the one
// before it. What that is evidence of is bounded by the control: `closed` establishes that this harness does deliver a
// key to the prompt when no panel is open, so the silence is not the harness failing to type. It does not establish
// that no route exists to a prompt under an open panel — this run tried one state, not every one.
//
// `jkey` makes the weakest of the three scroll claims, and deliberately so: one fifth of a viewport shifts each row
// title by two rows, and the renderer repaints only the digits that differ, so the grid holds no row title whole. The
// two after it carry their rows in full, and both name one: `pagedown` reads `ScrollRow11`, which sat mid-range in the
// `ScrollRow08`-`ScrollRow13` the recorded frame carried, so a row of drift either way still holds.
export const expected = [
  { step: 'open', paints: true, holds: [], omits: [first, heading],
    label: 'the session opens with no panel, so no agent row is on screen' },
  { step: 'closed', paints: true, holds: [typed], omits: [first],
    label: 'the closed panel leaves the prompt a word and the key it binds, so the suppression holds' },
  { step: 'clear', paints: true, holds: [], omits: [echo, typed, first],
    label: 'the word is taken back out of the prompt' },
  { step: 'panel', paints: true, holds: [first, heading], omits: [last],
    label: 'the panel opens on its first rows, with more rows than the window holds' },
  { step: 'palette', paints: true, holds: [palette], omits: [],
    label: 'the palette answers a key before the scroll keys' },
  { step: 'dismiss', paints: true, holds: [first], omits: [last],
    label: 'the panel is behind the palette, on its first rows' },
  { step: 'letter', paints: false, holds: [], omits: [],
    label: 'a word typed with the panel open reaches nothing, as it did before these keys' },
  { step: 'hkey', paints: false, holds: [], omits: [],
    label: 'the key the panel declines paints nothing' },
  { step: 'jkey', paints: true, holds: [], omits: [first, echo],
    label: 'j paints and leaves the first row off the cells it painted' },
  { step: 'pagedown', paints: true, holds: [title(11)], omits: [first, echo],
    label: 'pagedown carries the panel past its first rows' },
  { step: 'end', paints: true, holds: [last], omits: [first, echo],
    label: 'end brings the last row on screen and takes the first one off' },
  { step: 'again', paints: true, holds: [palette], omits: [],
    label: 'the palette answers a key after the scroll keys' },
  { step: 'closing', paints: true, holds: [last], omits: [first, echo],
    label: 'the panel is still open where the keys left it, on its last rows' },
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
    // No frame is not no byte: the reader starts a frame only for a painted or erased cell, so cursor moves and
    // colour changes alone leave none behind. A step read for answering nothing must have written nothing.
    if (!paints) {
      assert.equal(segment.bytes, '',
        `${label}: the ${step} segment wrote ${segment.bytes.length} bytes that painted no frame: ${
          JSON.stringify(segment.bytes.slice(0, 200))}`);
    }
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

// The step that asks for the panel, which is the only one that sends no key. Nothing on the keyboard closes this panel
// — the plugin's command opens it and the host's toggle belongs to its own diff panel — so the run reads the closed
// state by pressing its keys *before* the panel exists, and the panel then opens on this file, which the disposable
// plugin is waiting for beside the recording. `after` is longer than a key step's: this is the panel's first whole
// paint, not a repaint of rows already on screen.
export const ask = 'open-panel';
export const askStep = ({ before = 1.5, after = 8.0 } = {}) =>
  `(b"", lambda: (settle(${before}), record.write(${pyBytes(mark('panel'))}), ` +
  `open(${JSON.stringify(ask)}, "x").close(), settle(${after})))`;

// How the run reaches each reading: the session with no panel, three keys pressed against it, the panel asked for and
// painted, then one key per step. Only the two waiting steps wait on a label; the key steps wait on nothing and settle
// instead, because a scroll repaints rows whose text is already in the accumulated output, so no marker in that output
// could pace one.
export const closedKeys = ['closed', 'clear'];
export const openKeys = ['palette', 'dismiss', 'letter', 'hkey', 'jkey', 'pagedown', 'end', 'again', 'closing'];

export function scrollSteps(settle) {
  const key = step => [`the ${step} key`, keyStep(step, settle)];
  return [
    ['the session', '(b"ScrollTrial", b"")'],
    ...closedKeys.map(key),
    ['the asked panel', askStep(settle)],
    ['the open panel', `(${pyBytes(opened)}, b"")`],
    ...openKeys.map(key),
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
//
// A setup that stops half way is written out by the stage it stopped in, for the same reason: a family of ten children
// leaves the heading at `Agents · 10`, and without this the run would fail on a missing string rather than on the
// setup that never finished.
async function probe(ctx, directory, count) {
  let stage = 'the release';
  try {
    writeFileSync(join(directory, 'version'), JSON.stringify({ version: ctx.app.version }));
    stage = 'the root session';
    const location = ctx.location ?? ctx.data.location.default();
    const root = await ctx.client.session.create({ location, title: 'ScrollTrial' });
    if (root.parentID != null) throw new Error('Unexpected root');
    for (let index = 1; index <= count; index++) {
      stage = `child ${index} of ${count}`;
      const child = await ctx.client.session.create({
        parentID: root.id, title: `ScrollRow${String(index).padStart(2, '0')}`,
      });
      if (child.parentID !== root.id) throw new Error('Unexpected child');
    }
    stage = 'the selected root';
    ctx.ui.router.navigate({ type: 'session', sessionID: root.id });
    await ctx.data.session.sync(root.id);
    // The run reads the panel's keys against a closed panel first, so the panel opens when it asks and not at setup.
    stage = 'the asked panel';
    const asked = join(directory, 'open-panel');
    for (let tick = 0; tick < 900 && !existsSync(asked); tick++) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!existsSync(asked)) throw new Error('the run never asked for it');
    stage = 'the open panel';
    ctx.keymap.dispatch('aidrian.cockpit');
  } catch (error) {
    writeFileSync(join(directory, 'setup-error'), `${stage}: ${error?.message ?? error}`);
  }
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
    import { existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    ${probe.toString()}
    export default { id: 'cockpit-scroll', setup(ctx) {
      setTimeout(() => probe(ctx, ${JSON.stringify(dir)}, ${children}).catch(() => {}), 1000);
    } };
  `);
}

// What the probe wrote out if its setup stopped, so a run says that rather than failing on what the setup never
// painted. It is read on both paths, because a setup that stopped is also why a step would time out.
export const setupFailure = dir => {
  const file = join(dir, 'setup-error');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

// The panel cannot paint its first row until the family behind it exists, and this trial creates two dozen sessions
// before that: on a cold disposable home, where the release boots its database and its watchers first, the step that
// waits for that row has been read taking over a minute. Only the two opening steps wait on a marker at all, so this is
// the budget of those two and the ceiling on a run that never reaches them, not time any passing run spends.
export const waitSeconds = 120;

async function launch(dir, port, requests) {
  prepare(dir, port);
  const dump = join(dir, 'screen');
  await runTerminal(dir, program(dump), { seconds: waitSeconds }).catch(cause => {
    const setup = setupFailure(dir);
    if (setup) throw new ScrollFailure(`the setup stopped at ${setup}`, { cause });
    const failed = failedStep(cause?.code);
    throw failed ? new ScrollFailure(`the run never reached ${failed}`, { cause }) : cause;
  });
  const setup = setupFailure(dir);
  if (setup) throw new ScrollFailure(`the setup stopped at ${setup}`);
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
    console.log(`OpenCode ${version}: with the panel closed, the prompt took \`${echo}\` and then the \`j\` this ` +
      `panel binds, reading \`${typed}\`, so an ordinary session keeps every one of these keys. Asked for, it opened on ` +
      `\`${first}\` with \`${heading}\` rows behind it, and its own keys scrolled it with no focus transfer at all: ` +
      `j painted and left \`${first}\` behind, pagedown carried the view to \`${title(11)}\`, and end brought ` +
      `\`${last}\` into the cells. Nothing else moved there: \`${echo}\` again, and \`h\`, which the panel's own ` +
      'command declines on a box that scrolls vertically alone, each wrote no byte at all. ctrl+p painted ' +
      `\`${palette}\` before and after the keys, and dismissing that last palette read the panel still open where ` +
      `they left it, on \`${last}\` (${where}). Every byte of the paint was read: no sequence of it is one the ` +
      'reader refuses.');
  } catch (error) {
    console.error(error instanceof ShutdownUnconfirmed ? 'Shutdown unconfirmed; retained disposable home.'
      : error instanceof ScrollFailure ? `OpenCode cockpit scroll proof failed: ${error.message}.`
      : 'OpenCode cockpit scroll proof failed.');
    console.error(error);
    process.exitCode = 1;
  }
}
