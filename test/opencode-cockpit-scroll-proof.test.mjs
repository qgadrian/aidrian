import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { driver } from '../scripts/opencode-attended-proof.mjs';
import { children, columns, expected, failedStep, first, heading, keys, keyStep, last, mark, opened, palette, prepare,
  program, rows, scrollSteps, segments, setupFailure, title, verifyScroll,
  waitCodes } from '../scripts/opencode-cockpit-scroll-proof.mjs';
import { framesShow, readFrames } from '../scripts/terminal-screen.mjs';

// One frame of the open panel, as a renderer paints it: the session title on the first row, the section heading, and
// ten agent rows in the panel's own column, which is about as many as a 42-row window holds now that a row takes the
// glyph and title on its own line, the state word on the next and the context line after it. `from` is the first row
// the window shows, so a scrolled view is the same frame painted from a later row.
const perFrame = 10;
const panel = from => `\x1b[?2026h\x1b[2J\x1b[1;4HScrollTrial\x1b[2;71H${heading}${
  Array.from({ length: perFrame }, (unused, index) => from + index).filter(index => index <= children)
    .map((index, line) => `\x1b[${4 + line * 4};71H○ ${title(index)}` +
      `\x1b[${5 + line * 4};71Hidle\x1b[${6 + line * 4};71HContext unknown`)
    .join('')}\x1b[?2026l`;

// The command palette over the open panel. It repaints the rows it covers, which is what a key the host answers looks
// like beside one it does not.
const overlay = () => `\x1b[?2026h\x1b[13;45H${palette}\x1b[15;45HSwitch session\x1b[16;45HNew session\x1b[?2026l`;

// A recording of the run. `scrolls` says whether the pagedown moved the view, which no release has yet painted, and
// `quiet` what a scroll key wrote: with both left alone, this is the recording OpenCode 2.6.7 gave, in which every
// scroll key writes nothing at all between palette steps that paint, and the last palette's dismissal reads the panel
// still open behind it.
const recording = ({ scrolls = false, quiet = '' } = {}) => panel(1) + panel(1)
  + mark('palette') + overlay()
  + mark('dismiss') + panel(1)
  + mark('focus') + quiet
  + mark('pagedown') + (scrolls ? panel(children - perFrame + 1) : '')
  + mark('jkey')
  + mark('end')
  + mark('again') + overlay()
  + mark('closing') + panel(1);

test('a recording is cut into one segment per step, each carrying the step it was painted for', () => {
  const cut = segments(recording());
  assert.deepEqual(cut.map(segment => segment.step), expected.map(segment => segment.step));
  assert.ok(cut[0].bytes.includes(first));
  assert.ok(cut[1].bytes.includes(palette));
  assert.ok(cut.at(-1).bytes.includes(first));
  // The four scroll keys wrote nothing at all, which is the recording this reading was taken for.
  assert.deepEqual(cut.slice(3, 7).map(segment => [segment.step, segment.bytes]),
    [['focus', ''], ['pagedown', ''], ['jkey', ''], ['end', '']]);
  // No mark at all is the one segment the panel opened in, not an error: a run that pressed nothing is still a
  // recording of the panel.
  assert.deepEqual(segments(panel(1)), [{ step: 'open', bytes: panel(1) }]);
  assert.deepEqual(segments(''), [{ step: 'open', bytes: '' }]);
});

test('the panel opens longer than the window and no key scrolls it, and it is read again after the keys', () => {
  const read = verifyScroll(recording());
  assert.deepEqual(read.map(({ step, frames }) => [step, frames > 0]), [['open', true], ['palette', true],
    ['dismiss', true], ['focus', false], ['pagedown', false], ['jkey', false], ['end', false], ['again', true],
    ['closing', true]]);
  // The heading counts more rows than any frame of the open panel shows, which is what says the panel is longer than
  // the window: a key that scrolled it would have had somewhere to scroll to.
  assert.deepEqual(read[0].read, { [first]: true, [heading]: true, [last]: false });
  assert.deepEqual(read[1].read, { [palette]: true });
  assert.deepEqual(read[7].read, { [palette]: true });
  // The palette is a global binding, so the two steps that open it say the keys reached the program and nothing about
  // the panel. These two read the panel itself, before the scroll keys and after them: open, on its first rows, with
  // the last row still off screen.
  assert.deepEqual(read[2].read, { [first]: true, [last]: false });
  assert.deepEqual(read[8].read, { [first]: true, [last]: false });
});

// A frame is not a byte. The reader starts a frame only for a painted or erased cell, so a synchronized block of
// cursor moves and colour changes alone reads as no frame although the program answered the key. A step read for
// answering nothing is therefore read for both.
test('a scroll key that wrote bytes which paint no frame still fails the reading', () => {
  const parked = '\x1b[?2026h\x1b[5;5H\x1b[0m\x1b[12;80H\x1b[38;5;8m\x1b[?2026l';
  assert.deepEqual(readFrames(parked, { rows, columns }), [],
    'the fixture must paint no frame, or it tests the frame assertion instead of the byte one');
  assert.throws(() => verifyScroll(recording({ quiet: parked })),
    /nothing is painted for `pane\.focus\.right`: the focus segment wrote \d+ bytes that painted no frame/u);
});

// The whole risk of this reading, and the reason the recording is cut. An uncut recording is read as one list of
// frames, and `framesShow` answers from any frame in it, so the frames of the steps before a key answer for that key
// too. Read whole, a recording whose pagedown does scroll still reports the row that left the screen as on screen,
// because the frames painted before the scroll are in the same list. Only the per-step read, which starts each step's
// list at that step's own key, can say which step painted what.
test('an uncut recording answers for a key from the frames painted before it', () => {
  const scrolled = recording({ scrolls: true });
  const whole = readFrames(segments(scrolled).map(segment => segment.bytes).join(''), { rows, columns });
  assert.ok(framesShow(whole, first) && framesShow(whole, last),
    'the fixture must reproduce the false pass it exists to refuse; the uncut recording has stopped reporting both rows');
  // It is the list that answers wrongly, not any one screen in it: the frame the scroll painted does not hold the
  // departed row, and a frame painted before the key, in the same list, does.
  const scroll = whole.findIndex(lines => framesShow([lines], last));
  assert.ok(scroll > 0, 'the fixture must paint the scrolled view in a frame of its own');
  assert.ok(!framesShow([whole[scroll]], first), 'the frame the scroll painted must not hold the departed row');
  assert.ok(framesShow(whole.slice(0, scroll), first), 'a frame painted before the key must hold the departed row');
  const perStep = readFrames(segments(scrolled)[4].bytes, { rows, columns });
  assert.ok(framesShow(perStep, last), 'the scrolled segment must hold the row the scroll brought on screen');
  assert.ok(!framesShow(perStep, first), 'the scrolled segment must not hold the row the scroll took off screen');
});

test('a release whose keys do paint fails the reading instead of passing as this one', () => {
  assert.throws(() => verifyScroll(recording({ scrolls: true })),
    /nothing is painted for pagedown: the pagedown segment painted 1 frame/u);
  // The palette steps are the control, so a run whose keys stopped reaching the program fails too.
  const deaf = recording().replace(`${mark('again')}${overlay()}`, mark('again'));
  assert.throws(() => verifyScroll(deaf),
    /the palette answers a key after the scroll keys: the again segment painted no frame/u);
});

test('a reading fails when a step is missing, or a segment is not the step it was painted for', () => {
  const short = recording().replace(mark('end'), '');
  assert.throws(() => verifyScroll(short), /holds 8 step segments, not the 9 the run keys through/u);
  const wrong = recording().replace(mark('jkey'), mark('kkey'));
  assert.throws(() => verifyScroll(wrong), /segment 5 was painted for kkey, not jkey/u);
});

test('the steps open the panel, then press one key each, and a timeout names the stage', () => {
  assert.deepEqual(scrollSteps().map(([label]) => label), ['the session', 'the open panel', 'the palette key',
    'the dismiss key', 'the focus key', 'the pagedown key', 'the jkey key', 'the end key', 'the again key',
    'the closing key']);
  assert.deepEqual(waitCodes(), [80, 81, 82, 83, 84, 85, 86, 87, 88, 89]);
  assert.equal(failedStep(81), 'the open panel');
  assert.equal(failedStep(89), 'the closing key');
  assert.equal(failedStep(90), null);
  // The panel is waited on by a row title, never by the heading: the count rises as each child arrives and the
  // renderer repaints the digits alone, so the heading the cells hold is never in the stream in one piece.
  assert.equal(opened, first);
  assert.ok(scrollSteps().some(([, source]) => source.includes(first)));
  assert.ok(!scrollSteps().some(([, source]) => source.includes('Agents')));
  // The key is a callable step and a mark in the same recording: no new driver, and nothing for the reader to learn.
  const step = keyStep('focus', { before: 0.1, after: 0.2, between: 0.05 });
  assert.match(step, /^\(b"", lambda: \(settle\(0\.1\), record\.write\(b"\\x00SCROLL:focus\\x00"\), /u);
  assert.match(step, /os\.write\(fd, b"\\x18"\), time\.sleep\(0\.05\), os\.write\(fd, b"\\x1b\[C"\), settle\(0\.2\)\)\)$/u);
  assert.ok(program('/private/dump').includes('dump = "/private/dump"'));
});

// The reader is unchanged by this reading, and must stay so: a scroll region, scrolling and character width are still
// refused or unmodelled. The recorded paint needed none of them, and nothing here is a reason to change that.
test('the sequences the reader refuses are still refused, and this recording holds none of them', () => {
  for (const sequence of ['\x1b[1;20r', '\x1b[2S', '\x1b[2T', '\x1b[2L', '\x1b[2M']) {
    assert.throws(() => readFrames(`\x1b[?2026h${sequence}\x1b[?2026l`), /Unmodelled/u);
  }
  assert.throws(() => readFrames('\x1b[?2026h\x1bM\x1b[?2026l'), /Unmodelled/u);
  // The mark's own bytes would fail the read if one ever reached it from a renderer rather than from the key step, so
  // a stray NUL cuts nothing silently.
  assert.throws(() => readFrames(`\x1b[?2026h${mark('pagedown')}\x1b[?2026l`), /Unmodelled control byte 0/u);
});

// A setup that stops half way would otherwise be read as a panel missing rows: a family of ten children leaves the
// heading at `Agents · 10`, and the run would fail on a missing string rather than on the setup. The probe writes the
// stage it stopped in beside the release it recorded, and the run reads that first.
test('the disposable plugin writes out the stage a stopped setup reached, and the run reads it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-scroll-setup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  prepare(dir, 1234);
  const source = readFileSync(join(dir, 'config/opencode/plugins/trial/tui.ts'), 'utf8');
  assert.match(source, /writeFileSync\(join\(directory, 'setup-error'\), `\$\{stage\}/u);
  for (const stage of ['the release', 'the root session', 'the selected root', 'the open panel']) {
    assert.ok(source.includes(`stage = '${stage}'`), `the probe must name ${stage} as a stage it can stop in`);
  }
  // Nothing written is nothing to report, and a stage written is reported by its own words.
  assert.equal(setupFailure(dir), null);
  writeFileSync(join(dir, 'setup-error'), 'child 10 of 24: Unexpected child');
  assert.equal(setupFailure(dir), 'child 10 of 24: Unexpected child');
});

test('the key step sends its own keys to the program it drives, after its own mark',
  { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  // process-proof: only this machine's own python3 says whether it can open a terminal for a child and type into it.
  const probe = spawnSync('python3', ['-I', '-c', 'import tty, pty'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with tty and pty`);
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-scroll-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dump = join(dir, 'screen');
  // A program that reports every byte it is sent, so a mark followed by a key's own bytes is that key having reached
  // the program rather than having been written beside it.
  const stub = 'import os, sys, tty, time\ntty.setraw(0)\nsys.stdout.write("READY\\r\\n")\nsys.stdout.flush()\n'
    + 'while True:\n    data = os.read(0, 64)\n    if not data: break\n'
    + '    sys.stdout.write("KEY " + data.hex() + "\\r\\n")\n    sys.stdout.flush()\n';
  const settle = { before: 0.2, after: 0.6, between: 0.05 };
  const pressed = ['focus', 'pagedown', 'jkey'];
  const steps = [`(b"READY", b"")`, ...pressed.map(step => keyStep(step, settle))];
  // process-proof: typing into a program and reading what it saw needs a real terminal session.
  const result = spawnSync('python3', ['-c', driver(`[${steps.join(',')}]`, [], { dump }), '20', 'python3', '-c', stub],
    { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8', timeout: 60000 });
  assert.ok(existsSync(join(dir, 'stopped')), result.stderr);
  const cut = segments(readFileSync(dump, 'utf8'));
  assert.deepEqual(cut.map(segment => segment.step), ['open', ...pressed], result.stderr);
  for (const segment of cut.slice(1)) {
    for (const press of keys[segment.step]) {
      const hex = Buffer.from(press, 'utf8').toString('hex');
      assert.ok(segment.bytes.includes(`KEY ${hex}`),
        `the ${segment.step} segment never saw ${hex}: ${JSON.stringify(segment.bytes)}`);
    }
  }
  // Each key belongs to its own segment, so the mark is at the boundary and not beside it.
  assert.ok(!cut[0].bytes.includes('KEY '), result.stderr);
  assert.ok(!cut[2].bytes.includes(Buffer.from(keys.focus[0], 'utf8').toString('hex')), result.stderr);
});
