// Opt-in macOS proof. Reads whether the cockpit's sidebar section comes back on the way out of a narrow terminal, from
// the cells OpenCode painted rather than from the bytes written to them, in a disposable home with a loopback provider
// no prompt ever reaches.
//
// A resize is not a scroll: a SIGWINCH repaint is cursor moves, erases and text, all of which
// `scripts/terminal-screen.mjs` already models, so this needs no reader change. What it needs is one `readFrames` per
// width, because that grid is fixed-size by contract: read a 140 -> 100 -> 140 run on one 140-wide grid and the
// pre-shrink cells that held the heading are still in the grid when the post-resize frames are snapshotted, so the
// heading reads as present whether or not the section returned. Each width is therefore read on its own fresh grid,
// which is also required for plain correctness, since `put()` wraps at `columns`.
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

// The cockpit section's own heading. One word, so the frame that first paints it carries it whole, and it is the line
// the 100-column reading on docs/providers/opencode.md reports gone along with the rest of the section.
export const heading = 'Aidrian';

// The widths the run is read at, in order: the window it starts in, the narrow window the section is expected to leave,
// and the widening it is expected to return in. 100 is below the host's sidebar threshold on the release this was
// written for; 140 is the width every other reading on that page was taken at.
export const widths = [140, 100, 140];
export const rows = 42;

// Written into the recording itself at each resize, rather than kept as a byte offset beside it, so the recording says
// which width each of its own segments was painted for. NUL never reaches a terminal from a renderer, and a stray one
// would fail `readFrames` by name as an unmodelled control byte rather than silently cutting a segment in the wrong
// place.
export const mark = width => `\0RESIZE:${width}\0`;
const MARK = /\0RESIZE:(\d+)\0/u;

// Cuts a recording into one segment per width. The first segment is whatever was painted before any resize, at the
// width the terminal was forked with; each later one is the bytes painted after its own mark.
export function segments(bytes, first = widths[0]) {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8');
  const parts = text.split(new RegExp(MARK.source, 'gu'));
  const cut = [{ columns: first, bytes: parts[0] }];
  for (let index = 1; index < parts.length; index += 2) {
    cut.push({ columns: Number.parseInt(parts[index], 10), bytes: parts[index + 1] ?? '' });
  }
  return cut;
}

// What each segment of the run must read as. A fresh grid starts blank, so only cells painted after its own resize can
// be read, which is sound in both directions here: at the narrow width the section is wholly off screen, so any wide
// frame holding its heading must have had those cells painted after the widening.
export const expected = [
  { columns: widths[0], show: true, label: `at ${widths[0]} columns, the section is on screen` },
  { columns: widths[1], show: false, label: `at ${widths[1]} columns, no frame holds the section` },
  { columns: widths[2], show: true, label: `after the widening to ${widths[2]}, the section is on screen again` },
];

// Reads each segment on its own grid at its own width. An absence read this way is scoped twice, and both scopes belong
// in anything written from it: to the settle window after the resize, and to a terminal that blanks revealed columns
// rather than reflowing them.
export function verifyResize(bytes, cases = expected) {
  const cut = segments(bytes);
  assert.equal(cut.length, cases.length,
    `the recording holds ${cut.length} width segments, not the ${cases.length} the run resizes through`);
  return cut.map((segment, index) => {
    const { columns, show, label } = cases[index];
    assert.equal(segment.columns, columns, `segment ${index} was painted for ${segment.columns}, not ${columns}`);
    const frames = readFrames(segment.bytes, { rows, columns });
    const held = framesShow(frames, heading);
    assert.equal(held, show, show
      ? `${label}: no frame of the ${columns}-column segment held \`${heading}\``
      : `${label}: a frame of the ${columns}-column segment held \`${heading}\``);
    return { columns, frames: frames.length, held };
  });
}

// The resize itself, as one step's callable, which is all it needs to be: the driver already accepts a callable in
// place of keys. It settles first, so the bytes the program wrote for the old width are read and recorded before the
// mark, and settles again afterwards to let it repaint. A step that only resized would leave the repaint to the next
// step's own reads, which would attribute its first bytes to the wrong width.
export const resizeStep = (width, { before = 1.5, after = 4.0 } = {}) =>
  `(b"", lambda: (settle(${before}), record.write(${pyBytes(mark(width))}), ` +
  `termios.tcsetwinsize(fd, (${rows}, ${width})), settle(${after})))`;

// How the run reaches each reading: the session, the section's first whole paint at 140, then one resize per width.
// Only the opening steps wait on a label; the resize steps wait on nothing and settle instead, because what the second
// of them reads for is a section *leaving* the screen, which no marker in accumulated output can pace.
export function resizeSteps(settle) {
  return [
    ['the session', '(b"SidebarTrial", b"")'],
    [`the section at ${widths[0]} columns`, `(b"${heading}", b"")`],
    ...widths.slice(1).map(width => [`the resize to ${width} columns`, resizeStep(width, settle)]),
  ];
}

// One code per step, so a timeout names the stage it never reached.
export const waitCodes = () => resizeSteps().map((step, index) => 70 + index);
export const failedStep = code => resizeSteps()[code - 70]?.[0] ?? null;

export const program = dump => driver(`[${resizeSteps().map(([, source]) => source).join(',\n  ')}]`, waitCodes(),
  { dump });

// Runs inside the disposable CLI. It creates one root and selects it, which is all the sidebar section needs; no
// prompt is sent, so the loopback provider is never reached. The release is recorded before the session work, so a
// reading always knows which release painted it even when the navigation that follows fails.
async function probe(ctx, directory) {
  writeFileSync(join(directory, 'version'), JSON.stringify({ version: ctx.app.version }));
  const location = ctx.location ?? ctx.data.location.default();
  const root = await ctx.client.session.create({ location, title: 'SidebarTrial' });
  if (root.parentID != null) throw new Error('Unexpected root');
  ctx.ui.router.navigate({ type: 'session', sessionID: root.id });
  await ctx.data.session.sync(root.id);
}

export class ResizeFailure extends Error {}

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
    export default { id: 'sidebar-resize', setup(ctx) {
      setTimeout(() => probe(ctx, ${JSON.stringify(dir)}).catch(() => {}), 1000);
    } };
  `);
}

async function launch(dir, port, requests) {
  prepare(dir, port);
  const dump = join(dir, 'screen');
  await runTerminal(dir, program(dump)).catch(cause => {
    const failed = failedStep(cause?.code);
    throw failed ? new ResizeFailure(`the run never reached ${failed}`, { cause }) : cause;
  });
  const read = verifyResize(readFileSync(dump));
  assert.deepEqual(requests, [], 'the resize run reached the model');
  return { read, version: JSON.parse(readFileSync(join(dir, 'version'), 'utf8')).version };
}

export async function runResize(base = realpathSync(tmpdir())) {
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
    const { read, version } = await runResize();
    const where = read.map(({ columns, frames, held }) =>
      `${columns} columns: ${frames} ${frames === 1 ? 'frame' : 'frames'}, section ${held ? 'on screen' : 'gone'}`)
      .join('; ');
    console.log(`OpenCode ${version}: the cockpit's sidebar section leaves a ${widths[1]}-column window and is painted ` +
      `again on the way back to ${widths[2]}, read from the cells of one grid per width (${where}). The absence at ` +
      `${widths[1]} is scoped to the settle window after the resize and to a terminal that blanks revealed columns ` +
      'rather than reflowing them.');
  } catch (error) {
    console.error(error instanceof ShutdownUnconfirmed ? 'Shutdown unconfirmed; retained disposable home.'
      : error instanceof ResizeFailure ? `OpenCode sidebar resize proof failed: ${error.message}.`
      : 'OpenCode sidebar resize proof failed.');
    console.error(error);
    process.exitCode = 1;
  }
}
