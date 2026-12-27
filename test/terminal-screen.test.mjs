import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { frameText, framesShow, readFrames } from '../scripts/terminal-screen.mjs';

const at = (row, column, text) => `\x1b[${row};${column}H${text}`;
const frame = body => `\x1b[?2026h${body}\x1b[?2026l`;
const small = { rows: 4, columns: 24 };
// Every row the window has, so an expectation says what the whole screen held and not only its first lines.
const screen = (...lines) => [...lines, ...Array.from({ length: small.rows - lines.length }, () => '')];

test('text lands where the cursor was put, and a frame ends at the synchronized update', () => {
  const frames = readFrames(frame(`${at(2, 3, 'alpha')}${at(4, 1, 'beta')}`), small);
  assert.deepEqual(frames, [screen('', '  alpha', '', 'beta')]);
});

test('a line repainted in part reads whole, where the stream it arrived in does not', () => {
  // The defect this reader exists for, in the shape one OpenCode frame had it: the second frame repaints two words of a
  // line the first frame wrote, so the line is only ever complete on the screen, never in the bytes.
  const whole = 'records a duplicate or a tier';
  const bytes = frame(at(1, 1, whole)) + frame(at(1, 11, 'ANOTHER  ') + at(1, 24, 'kind'));
  const frames = readFrames(bytes, { rows: 2, columns: 40 });
  assert.deepEqual(frames.map(lines => lines[0]), [whole, 'records a ANOTHER   or kinder']);
  // The same claim read from the stream instead: the second line is not there to find, and a search of the bytes with
  // the escapes stripped reports a line no frame ever held.
  const stream = bytes.replaceAll(/\x1b\[[0-9;?]*[a-zA-Z]/gu, '');
  assert.ok(!stream.includes('records a ANOTHER   or kinder'));
  assert.ok(stream.includes('ANOTHER  kind'));
});

test('a frame that painted nothing is not a frame, and an unfinished one is still read', () => {
  assert.deepEqual(readFrames(`${frame('')}${frame(at(1, 1, 'one'))}${frame('')}`, small), [screen('one')]);
  assert.deepEqual(readFrames(`\x1b[?2026h${at(1, 1, 'cut')}`, small), [screen('cut')]);
  assert.deepEqual(readFrames('', small), []);
});

test('the cursor moves as the sequences say, and an erase clears the cells it names', () => {
  // Back two, up one, write; to the start of the line, right two, write; down one, save there, write at the top left,
  // and come back to the saved cell for the last letter.
  const moves = frame(`${at(1, 1, 'abcdef')}\x1b[2D\x1b[1AX\r\x1b[2CY\x1b[B\x1b[s\x1b[1;1Hq\x1b[uZ`);
  assert.deepEqual(readFrames(moves, small), [screen('qbYdXf', '   Z')]);
  assert.deepEqual(readFrames(frame(`${at(1, 1, 'keep')}${at(1, 3, '')}\x1b[K`), small), [screen('ke')]);
  assert.deepEqual(readFrames(frame(`${at(1, 1, 'keep')}${at(1, 3, '')}\x1b[1K`), small), [screen('   p')]);
  assert.deepEqual(readFrames(frame(`${at(2, 2, 'gone')}\x1b[2J${at(1, 1, 'new')}`), small), [screen('new')]);
});

test('a carriage return, newline, backspace and tab move rather than print', () => {
  assert.deepEqual(readFrames(frame('ab\r\nc\td\be'), { rows: 3, columns: 16 }), [['ab', 'c       e', '']]);
});

test('a sequence the reader does not model fails the read, named', () => {
  for (const [bytes, message] of [
    [frame('\x1b[2S'), /Unmodelled sequence CSI S/u],
    [frame('\x1b[1;4r'), /Unmodelled sequence CSI r/u],
    [frame('\x1b[9K'), /Unmodelled erase CSI 9K/u],
    [frame('\x1b[1 r'), /Unmodelled sequence CSI {2}r/u],
    [frame('\x1b(B'), /Unmodelled escape 1b 28 42/u],
    [frame('\x01'), /Unmodelled control byte 1/u],
  ]) assert.throws(() => readFrames(bytes, small), message, bytes);
});

test('colour, modes, queries and the cursor shape reach no cell', () => {
  const dressed = frame(`\x1b[38:2::255:0:0m\x1b[?25l\x1b[>4;1m\x1b[6n${at(1, 1, 'plain')}\x1b[0m\x1b[1 q\x1b[?1004$p`);
  assert.deepEqual(readFrames(dressed, small), [screen('plain')]);
});

test('a string sequence is skipped whole, by its terminator and not by a byte inside it', () => {
  const titled = frame(`\x1b]0;window[1;1H\x07${at(1, 1, 'body')}\x1bP+q4d73\x1b\\\x1b_Gi=1\x1b\\`);
  assert.deepEqual(readFrames(titled, small), [screen('body')]);
  // Stopped inside one: the read ends there rather than failing, since the program was still writing.
  assert.deepEqual(readFrames(`${frame(at(1, 1, 'body'))}\x1b]0;unfinished`, small), [screen('body')]);
});

test('a frame reads as its lines joined, so a box that wrapped its own text is read as the text', () => {
  const wrapped = frame(`${at(1, 10, 'a sentence the box')}${at(2, 10, 'broke in two')}`);
  const frames = readFrames(wrapped, { rows: 3, columns: 40 });
  assert.equal(frameText(frames[0]), 'a sentence the box broke in two');
  assert.ok(framesShow(frames, 'a sentence the  box broke in two'));
  assert.ok(!framesShow(frames, 'a sentence the box broke in three'));
  // Across frames is not across lines: halves in two frames are not shown by either.
  const split = readFrames(frame(at(1, 1, 'first half')) + frame(at(1, 1, 'second half')), small);
  assert.ok(!framesShow(split, 'first half second half'));
});
