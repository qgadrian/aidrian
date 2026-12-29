import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { driver } from '../scripts/opencode-attended-proof.mjs';
import { children, closedKeys, columns, echo, expected, failedStep, first, heading, keys, keyStep, last, mark, openKeys,
  opened, palette, prepare, program, rows, scrollSteps, segments, setupFailure, title, typed, verifyScroll, waitCodes,
  waitSeconds } from '../scripts/opencode-cockpit-scroll-proof.mjs';
import { framesShow, readFrames } from '../scripts/terminal-screen.mjs';

// One frame of the open panel, as a renderer paints it: the session title on the first row, the section heading, and
// ten agent rows in the panel's own column, which is about as many as a 42-row window holds now that a row takes the
// glyph and title on its own line, the state word on the next and the context line after it. `from` is the first row
// the window shows, so a scrolled view is the same frame painted from a later row. `prompt`, when given, is the word
// the prompt holds at the foot of the window.
const perFrame = 10;
const panel = (from, prompt = '') => `\x1b[?2026h\x1b[2J\x1b[1;4HScrollTrial${
  from === 1 ? `\x1b[2;71H${heading}` : ''}${
  Array.from({ length: perFrame }, (unused, index) => from + index).filter(index => index <= children)
    .map((index, line) => `\x1b[${4 + line * 4};71H○ ${title(index)}` +
      `\x1b[${5 + line * 4};71Hidle\x1b[${6 + line * 4};71HContext unknown`)
    .join('')}${prompt ? `\x1b[40;3H${prompt}` : ''}\x1b[?2026l`;

// The session with no panel, which is what the closed-panel steps are pressed against: the sidebar leaves every idle
// child out unless it is the panel, so no agent row is on screen at all. `prompt` is the word the prompt holds.
const closed = (prompt = '') => `\x1b[?2026h\x1b[2J\x1b[1;4HScrollTrial${
  prompt ? `\x1b[40;3H${prompt}` : ''}\x1b[?2026l`;

// The command palette over the open panel. It repaints the rows it covers, which is what a key the host answers looks
// like beside one it does not.
const overlay = () => `\x1b[?2026h\x1b[13;45H${palette}\x1b[15;45HSwitch session\x1b[16;45HNew session\x1b[?2026l`;

// A recording of the run, as a release whose panel answers its own keys paints it: with the panel closed the prompt
// takes the word and then the `j`, the word is taken back out, the panel opens when asked, the word and the declined
// `h` reach nothing under it, `j` carries the view off its first row, pagedown carries it further, end brings the last
// row on screen, and dismissing the last palette reads the panel still there.
//
// `scrolls` turns the three scroll keys back into the silent ones OpenCode 2.6.7 painted before the panel bound them,
// which is the failure this reading is here to catch. `caught` makes `j` reach the prompt instead of the panel under an
// open panel, and `swallowed` makes the closed panel eat the `j` a session should have had, which are the two
// regressions these keys could cause.
// Where each scroll key left the view in the recorded run, as the first row the window shows: a fifth of a viewport,
// then a half, then the end of the content. The real `j` repaints only the digits that changed and this fixture paints
// the frame whole, which costs the fixture nothing — no case claims a row for that step.
const scrolled = { jkey: 3, pagedown: 8, end: children - perFrame + 1 };
const recording = ({ scrolls = true, caught = false, swallowed = false } = {}) => closed() + closed()
  + mark('closed') + closed(swallowed ? echo : typed)
  + mark('clear') + closed()
  + mark('panel') + panel(1)
  + mark('palette') + overlay()
  + mark('dismiss') + panel(1)
  + mark('letter')
  + mark('hkey')
  + mark('jkey') + (caught ? panel(1, echo) : scrolls ? panel(scrolled.jkey) : '')
  + mark('pagedown') + (scrolls ? panel(scrolled.pagedown) : '')
  + mark('end') + (scrolls ? panel(scrolled.end) : '')
  + mark('again') + overlay()
  + mark('closing') + panel(scrolled.end);

test('a recording is cut into one segment per step, each carrying the step it was painted for', () => {
  const cut = segments(recording());
  assert.deepEqual(cut.map(segment => segment.step), expected.map(segment => segment.step));
  assert.ok(cut[1].bytes.includes(typed));
  assert.ok(cut[3].bytes.includes(first));
  assert.ok(cut[4].bytes.includes(palette));
  assert.ok(cut.at(-1).bytes.includes(last));
  // The two keys read for silence wrote nothing at all, which is the recording this reading was taken against.
  assert.deepEqual(cut.slice(6, 8).map(segment => [segment.step, segment.bytes]), [['letter', ''], ['hkey', '']]);
  // No mark at all is the one segment the run opened in, not an error: a run that pressed nothing is still a
  // recording of the session.
  assert.deepEqual(segments(closed()), [{ step: 'open', bytes: closed() }]);
  assert.deepEqual(segments(''), [{ step: 'open', bytes: '' }]);
});

test('the panel opens longer than the window, and its own keys carry it to its last rows', () => {
  const read = verifyScroll(recording());
  assert.deepEqual(read.map(({ step, frames }) => [step, frames > 0]),
    expected.map(({ step, paints }) => [step, paints]));
  // With the panel closed the prompt takes the word with the key the panel binds appended, so an ordinary session
  // keeps every one of these keys; the clear step takes the word back out again.
  assert.deepEqual(read[0].read, { [first]: false, [heading]: false });
  assert.deepEqual(read[1].read, { [typed]: true, [first]: false });
  assert.deepEqual(read[2].read, { [echo]: false, [typed]: false, [first]: false });
  // The heading counts more rows than any frame of the open panel shows, which is what says the panel is longer than
  // the window: a key that scrolled it had somewhere to scroll to.
  assert.deepEqual(read[3].read, { [first]: true, [heading]: true, [last]: false });
  assert.deepEqual(read[4].read, { [palette]: true });
  assert.deepEqual(read[11].read, { [palette]: true });
  // The panel itself, before the keys and after them: on its first rows behind the palette, then on its last rows,
  // where the keys left it rather than back where it opened.
  assert.deepEqual(read[5].read, { [first]: true, [last]: false });
  assert.deepEqual(read[12].read, { [first]: false, [last]: true, [echo]: false });
  // Nothing pressed under the open panel put the word back on screen, and the three scroll steps left the first row
  // behind. The two after `j` each name a row of their own.
  assert.deepEqual(read[8].read, { [first]: false, [echo]: false });
  assert.deepEqual(read[9].read, { [title(11)]: true, [first]: false, [echo]: false });
  assert.deepEqual(read[10].read, { [last]: true, [first]: false, [echo]: false });
});

// The failure this reading exists to catch, which is the state the surface was in before these keys: a key that writes
// nothing at all. Both halves are read, because a frame is not a byte: a synchronized block of cursor moves and colour
// changes alone reads as no frame although the program answered the key.
test('a release whose scroll keys paint nothing fails the reading instead of passing as a scroll', () => {
  assert.throws(() => verifyScroll(recording({ scrolls: false })),
    /j paints and leaves the first row off the cells it painted: the jkey segment painted no frame/u);
  const parked = '\x1b[?2026h\x1b[5;5H\x1b[0m\x1b[12;80H\x1b[38;5;8m\x1b[?2026l';
  assert.deepEqual(readFrames(parked, { rows, columns }), [],
    'the fixture must paint no frame, or it tests the frame assertion instead of the byte one');
  assert.throws(() => verifyScroll(recording().replace(mark('hkey'), `${mark('hkey')}${parked}`)),
    /the key the panel declines paints nothing: the hkey segment wrote \d+ bytes that painted no frame/u);
});

// The regression the keys themselves could cause: a panel key that reaches the prompt is a letter a person cannot type
// while the panel is open. On 2.6.7 the prompt answers no key at all with a session panel open, so the reading is the
// other way round — the typed word reaches nothing — and a release that gave `j` to the prompt would hold it instead.
test('a key that reaches the prompt instead of scrolling the panel fails the reading', () => {
  // A `j` the prompt took is a `j` the panel did not use, so it leaves the view where it was and the scroll claim
  // catches it.
  assert.throws(() => verifyScroll(recording({ caught: true })),
    new RegExp(`j paints[^:]*: a frame of the jkey segment held \`${first}\``, 'u'));
  // The word is read for its own sake beside that, so a frame that both scrolled and typed fails on the word alone.
  const both = recording().replace(panel(scrolled.jkey), panel(scrolled.jkey, echo));
  assert.throws(() => verifyScroll(both), new RegExp(`a frame of the jkey segment held \`${echo}\``, 'u'));
  // And a release that gave the prompt its keys at all fails at the word's own step, before any of them.
  assert.throws(() => verifyScroll(recording().replace(mark('letter'), `${mark('letter')}${panel(1, echo)}`)),
    /a word typed with the panel open reaches nothing[^:]*: the letter segment painted 1 frame/u);
});

// The regression that would reach every ordinary session, and the reason the run presses these keys with the panel
// closed: an `enabled` that stopped suppressing takes `j`, `k`, `h`, `l`, `home`, `end` and both page keys away from a
// session that has no panel open at all. The closed panel must leave the key to the prompt, and the prompt must be
// shown taking it, which is also the control for every step read for silence later.
test('a panel key the closed panel swallowed fails the reading, and so does a prompt that never answered', () => {
  assert.throws(() => verifyScroll(recording({ swallowed: true })),
    new RegExp(`the suppression holds: no frame of the closed segment held \`${typed}\``, 'u'));
  // Without the control the run cannot tell a deaf host from a harness that never delivered a key, so a prompt that
  // took nothing at all fails at that step rather than passing as silence.
  assert.throws(() => verifyScroll(recording().replace(`${mark('closed')}${closed(typed)}`, mark('closed'))),
    /the suppression holds: the closed segment painted no frame/u);
});

// The whole risk of this reading, and the reason the recording is cut. An uncut recording is read as one list of
// frames, and `framesShow` answers from any frame in it, so the frames of the steps before a key answer for that key
// too. Read whole, a recording whose pagedown does scroll still reports the row that left the screen as on screen,
// because the frames painted before the scroll are in the same list. Only the per-step read, which starts each step's
// list at that step's own key, can say which step painted what.
test('an uncut recording answers for a key from the frames painted before it', () => {
  const whole = readFrames(segments(recording()).map(segment => segment.bytes).join(''), { rows, columns });
  assert.ok(framesShow(whole, first) && framesShow(whole, last),
    'the fixture must reproduce the false pass it exists to refuse; the uncut recording has stopped reporting both rows');
  // It is the list that answers wrongly, not any one screen in it: the frame the scroll painted does not hold the
  // departed row, and a frame painted before the key, in the same list, does.
  const scroll = whole.findIndex(lines => framesShow([lines], last));
  assert.ok(scroll > 0, 'the fixture must paint the scrolled view in a frame of its own');
  assert.ok(!framesShow([whole[scroll]], first), 'the frame the scroll painted must not hold the departed row');
  assert.ok(framesShow(whole.slice(0, scroll), first), 'a frame painted before the key must hold the departed row');
  const perStep = readFrames(segments(recording())[10].bytes, { rows, columns });
  assert.ok(framesShow(perStep, last), 'the scrolled segment must hold the row the scroll brought on screen');
  assert.ok(!framesShow(perStep, first), 'the scrolled segment must not hold the row the scroll took off screen');
});

test('a reading fails when the control stops answering, a step is missing, or a segment is the wrong step', () => {
  // The palette steps are the control, so a run whose keys stopped reaching the program fails too.
  const deaf = recording().replace(`${mark('again')}${overlay()}`, mark('again'));
  assert.throws(() => verifyScroll(deaf),
    /the palette answers a key after the scroll keys: the again segment painted no frame/u);
  const short = recording().replace(mark('end'), '');
  assert.throws(() => verifyScroll(short), /holds 12 step segments, not the 13 the run keys through/u);
  const wrong = recording().replace(mark('jkey'), mark('kkey'));
  assert.throws(() => verifyScroll(wrong), /segment 8 was painted for kkey, not jkey/u);
});

test('the steps press keys at a closed panel, ask for it, then press one key each, naming every stage', () => {
  assert.deepEqual(scrollSteps().map(([label]) => label), ['the session', 'the closed key', 'the clear key',
    'the asked panel', 'the open panel', 'the palette key', 'the dismiss key', 'the letter key', 'the hkey key',
    'the jkey key', 'the pagedown key', 'the end key', 'the again key', 'the closing key']);
  assert.deepEqual(waitCodes(), [80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93]);
  assert.equal(failedStep(84), 'the open panel');
  assert.equal(failedStep(93), 'the closing key');
  assert.equal(failedStep(94), null);
  // The keys pressed before the panel exists are the closed-panel reading, and every one of them is a key an ordinary
  // session must keep: nothing may be asked of the panel until the step that asks for it.
  assert.deepEqual(closedKeys, ['closed', 'clear']);
  assert.deepEqual(Object.keys(keys), [...closedKeys, ...openKeys]);
  assert.ok(scrollSteps().findIndex(([label]) => label === 'the asked panel')
    > scrollSteps().findIndex(([label]) => label === 'the closed key'));
  // The word and the key it is read with go in one step, because each step is read on its own grid and the renderer
  // repaints only the cell that changed: a `j` of its own would read as a lone `j`, wherever it landed.
  assert.equal(keys.closed.join(''), typed);
  // The panel opens on a file rather than a key, because nothing on the keyboard closes it: the step that asks writes
  // the file the disposable plugin is waiting for.
  assert.match(scrollSteps()[3][1], /record\.write\(b"\\x00SCROLL:panel\\x00"\), open\("open-panel", "x"\)\.close\(\)/u);
  // No step transfers focus: the panel answers these keys as commands of the plugin's own layer, so a run that moved
  // focus first would read them in a state no reader is in and would say nothing about the prompt underneath.
  assert.ok(!Object.keys(keys).includes('focus'));
  assert.ok(!scrollSteps().some(([, source]) => source.includes('x18')));
  // The panel is waited on by a row title, never by the heading: the count rises as each child arrives and the
  // renderer repaints the digits alone, so the heading the cells hold is never in the stream in one piece.
  assert.equal(opened, first);
  assert.ok(scrollSteps().some(([, source]) => source.includes(first)));
  assert.ok(!scrollSteps().some(([, source]) => source.includes('Agents')));
  // The key is a callable step and a mark in the same recording: no new driver, and nothing for the reader to learn.
  const step = keyStep('jkey', { before: 0.1, after: 0.2, between: 0.05 });
  assert.match(step, /^\(b"", lambda: \(settle\(0\.1\), record\.write\(b"\\x00SCROLL:jkey\\x00"\), /u);
  assert.match(step, /os\.write\(fd, b"j"\), settle\(0\.2\)\)\)$/u);
  // The typed word arrives as its own presses, so a parser never reads it as one paste.
  const word = keyStep('closed', { before: 0.1, after: 0.2, between: 0.05 });
  assert.equal(word.match(/os\.write\(fd, b"[A-Za-z]"\)/gu).length, typed.length);
  assert.ok(program('/private/dump').includes('dump = "/private/dump"'));
  // The panel's first row cannot be painted until the family behind it exists, so the two steps that wait on a marker
  // wait longer here than a trial that opens one session does.
  assert.ok(waitSeconds > 12, 'the family this trial builds needs more than the default step budget');
});

// The reader is unchanged by this reading: a scroll region, scrolling and character width are still refused or
// unmodelled. A panel that scrolls is the first paint of this surface that could have used one, and the recorded paint
// uses none — OpenCode repaints the viewport's cells rather than asking the terminal to move them — so a run that
// recorded one would fail the read by name, which is a finding of the run rather than a silent pass.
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
  for (const stage of ['the release', 'the root session', 'the selected root', 'the asked panel', 'the open panel']) {
    assert.ok(source.includes(`stage = '${stage}'`), `the probe must name ${stage} as a stage it can stop in`);
  }
  // The panel waits for the run to ask for it, so the keys before that are pressed at a closed panel. A setup that
  // opened it at once would read those three steps against the panel instead of against an ordinary session.
  assert.match(source, /const asked = join\(directory, 'open-panel'\);[\s\S]*?!existsSync\(asked\)/u);
  assert.ok(source.indexOf('existsSync(asked)') < source.indexOf("dispatch('aidrian.cockpit')"),
    'the probe must wait for the run before it opens the panel');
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
  const pressed = ['letter', 'jkey', 'pagedown'];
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
  // Each key belongs to its own segment, so the mark is at the boundary and not beside it: the segment after the word
  // saw one key and it was that step's own, not a letter of the word before it.
  assert.ok(!cut[0].bytes.includes('KEY '), result.stderr);
  assert.deepEqual([...cut[2].bytes.matchAll(/KEY ([0-9a-f]+)/gu)].map(([, hex]) => hex),
    [Buffer.from(keys.jkey[0], 'utf8').toString('hex')], result.stderr);
});
