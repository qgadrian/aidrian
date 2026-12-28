import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { driver } from '../scripts/opencode-attended-proof.mjs';
import { expected, failedStep, heading, mark, program, resizeStep, resizeSteps, rows, segments, verifyResize,
  waitCodes, widths } from '../scripts/opencode-sidebar-resize-proof.mjs';
import { framesShow, readFrames } from '../scripts/terminal-screen.mjs';

// One frame of the session, as a renderer paints it: the title on the first row, and the cockpit's section in the
// right-hand column when the window is wide enough to carry a sidebar at all. A narrow frame repaints only the rows it
// changed, which is what leaves the heading behind in a grid that was never resized.
const frame = section => `\x1b[?2026h\x1b[2J\x1b[1;2HSidebarTrial${
  section ? `\x1b[3;101H${heading}\x1b[4;101HLocal snapshot unavailable` : ''}\x1b[?2026l`;

// A recording of the run: wide frames holding the section, then the narrowing, then the widening. `returns` says
// whether the section is painted again on the way out. The narrow frames repaint the first row alone, so a reader that
// never resized its grid still holds the heading in the cells the shrink left untouched.
const recording = ({ returns }) => frame(true) + frame(true)
  + mark(100) + `\x1b[?2026h\x1b[1;1H\x1b[K\x1b[1;2HSidebarTrial\x1b[?2026l`
  + mark(140) + frame(returns);

test('a recording is cut into one segment per width, each carrying the width it was painted for', () => {
  const cut = segments(recording({ returns: true }));
  assert.deepEqual(cut.map(segment => segment.columns), widths);
  assert.ok(cut[0].bytes.includes(heading));
  assert.ok(!cut[1].bytes.includes(heading), 'the narrow segment must not carry bytes written before its own mark');
  assert.ok(cut[2].bytes.includes(heading));
  // No mark at all is the one segment the terminal was forked for, not an error: a run that never resized is still a
  // recording of one width.
  assert.deepEqual(segments(frame(true)), [{ columns: 140, bytes: frame(true) }]);
  assert.deepEqual(segments('', 100), [{ columns: 100, bytes: '' }]);
});

test('the section leaves the narrow window and is painted again on the way out', () => {
  const read = verifyResize(recording({ returns: true }));
  assert.deepEqual(read.map(({ columns, held }) => [columns, held]), [[140, true], [100, false], [140, true]]);
  for (const segment of read) assert.ok(segment.frames > 0, 'every width must have painted at least one frame');
});

// The whole risk of this reading, and the reason it is taken one grid at a time. The same recording, read on a single
// 140-column grid, reports the heading present although the section never returned: the frames of the three widths
// land in one list, and the cells the narrow repaint left untouched still hold it. Only the per-width read refuses it.
test('a recording in which the section never returns fails the read, though one grid reports it present', () => {
  const never = recording({ returns: false });
  const oneGrid = readFrames(segments(never).map(segment => segment.bytes).join(''), { rows, columns: 140 });
  assert.ok(framesShow(oneGrid, heading),
    'the fixture must reproduce the false positive it exists to refuse; one grid has stopped reporting the heading');
  assert.throws(() => verifyResize(never),
    /after the widening to 140, the section is on screen again: no frame of the 140-column segment held `Aidrian`/u);
});

test('a reading fails when a width is missing, doubled, or not the one the segment was painted for', () => {
  // A run whose second resize never fired leaves two segments where the reading expects three.
  const short = recording({ returns: true }).replace(mark(140), '');
  assert.throws(() => verifyResize(short), /holds 2 width segments, not the 3 the run resizes through/u);
  // A segment painted for a width the reading does not expect is named rather than read on the wrong grid.
  const wrong = recording({ returns: true }).replace(mark(100), mark(120));
  assert.throws(() => verifyResize(wrong), /segment 1 was painted for 120, not 100/u);
  // The narrow window must be read as empty: a section still on screen there is a failure of its own. A narrow frame
  // paints it inside the narrow window, since a 100-column renderer cannot address the column the wide one used.
  const narrow = `\x1b[?2026h\x1b[2J\x1b[1;2HSidebarTrial\x1b[3;60H${heading}\x1b[?2026l`;
  const stayed = frame(true) + mark(100) + narrow + mark(140) + frame(true);
  assert.throws(() => verifyResize(stayed),
    /at 100 columns, no frame holds the section: a frame of the 100-column segment held `Aidrian`/u);
});

test('a segment read at a width it was not painted for answers differently, so each width must be read at its own', () => {
  const wide = frame(true);
  // The wide frame puts the heading in a column a 100-column window does not have. Read on the grid it was painted
  // for, the heading is there; read on a narrower one, the reader clamps it into the last column that window does
  // have and wraps the rest, so the heading is no longer a run of cells anyone could read. The width a segment is
  // read at is therefore part of the answer, not a detail of it.
  assert.ok(framesShow(readFrames(wide, { rows, columns: 140 }), heading));
  assert.ok(!framesShow(readFrames(wide, { rows, columns: 100 }), heading));
  assert.deepEqual(expected.map(({ columns }) => columns), widths);
  assert.deepEqual(expected.map(({ show }) => show), [true, false, true]);
});

test('the steps reach the section, then resize through each width, and a timeout names the stage', () => {
  assert.deepEqual(resizeSteps().map(([label]) => label), ['the session', 'the section at 140 columns',
    'the resize to 100 columns', 'the resize to 140 columns']);
  assert.deepEqual(waitCodes(), [70, 71, 72, 73]);
  assert.equal(failedStep(72), 'the resize to 100 columns');
  assert.equal(failedStep(74), null);
  // The resize is a callable step and a mark in the same recording: no new driver, and nothing for the reader to learn.
  const step = resizeStep(100, { before: 0.1, after: 0.2 });
  assert.match(step, /^\(b"", lambda: \(settle\(0\.1\), record\.write\(b"\\x00RESIZE:100\\x00"\), /u);
  assert.match(step, /termios\.tcsetwinsize\(fd, \(42, 100\)\), settle\(0\.2\)\)\)$/u);
  assert.ok(program('/private/dump').includes('dump = "/private/dump"'));
});

// The reader is unchanged by this reading, and must stay so: a scroll region, scrolling and character width are still
// refused or unmodelled, and nothing here is a reason to change that.
test('the sequences the reader refuses are still refused, and a resize needs none of them', () => {
  for (const sequence of ['\x1b[1;20r', '\x1b[2S', '\x1b[2T', '\x1b[2L', '\x1b[2M']) {
    assert.throws(() => readFrames(`\x1b[?2026h${sequence}\x1b[?2026l`), /Unmodelled/u);
  }
  assert.throws(() => readFrames('\x1b[?2026h\x1bM\x1b[?2026l'), /Unmodelled/u);
  // The mark's own bytes would fail the read if one ever reached it from a renderer rather than from the resize step,
  // so a stray NUL cuts nothing silently.
  assert.throws(() => readFrames(`\x1b[?2026h${mark(100)}\x1b[?2026l`), /Unmodelled control byte 0/u);
});

test('the resize step sizes the terminal the program sees, and marks the recording at that boundary',
  { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  // process-proof: only this machine's own python3 says whether it can size a terminal, which the resize step needs.
  const probe = spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
  const dir = mkdtempSync(join(tmpdir(), 'sidebar-resize-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dump = join(dir, 'screen');
  // A program that reports the window it is given, at the start and on every resize. What it prints is the size the
  // child read for itself, so a mark followed by the new size is the resize having reached it.
  const stub = 'import os, signal, sys, time\n'
    + 'def show(*a): print("SIZE", os.get_terminal_size(0).columns, flush=True)\n'
    + 'signal.signal(signal.SIGWINCH, show)\nshow()\ntime.sleep(30)\n';
  const settle = { before: 0.3, after: 0.8 };
  const steps = [`(b"SIZE ${widths[0]}", b"")`, resizeStep(widths[1], settle), resizeStep(widths[2], settle)];
  // process-proof: a window size and the signal that changes it exist only in a real terminal session.
  const result = spawnSync('python3', ['-c', driver(`[${steps.join(',')}]`, [], { dump }), '20', 'python3', '-c', stub],
    { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8', timeout: 60000 });
  assert.ok(existsSync(join(dir, 'stopped')), result.stderr);
  const cut = segments(readFileSync(dump, 'utf8'));
  assert.deepEqual(cut.map(segment => segment.columns), widths, result.stderr);
  // Each segment reports the width its own mark announced, so the mark is at the boundary and not beside it.
  for (const [index, segment] of cut.entries()) {
    assert.ok(segment.bytes.includes(`SIZE ${segment.columns}`),
      `segment ${index} never saw the ${segment.columns}-column window it was marked for: ${JSON.stringify(segment.bytes)}`);
  }
  // A resize is not a scroll: nothing the reader refuses reached the recording, which is why it needs no extension.
  const recorded = readFileSync(dump, 'utf8');
  assert.deepEqual([...recorded.matchAll(/\x1b\[[0-9;?]*([rSTLM])/gu)].map(found => found[1]), [], result.stderr);
  assert.ok(!recorded.includes('\x1bM'), result.stderr);
});
