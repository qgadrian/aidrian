// Reads the frames a full-screen program painted, from the bytes it wrote to a terminal.
//
// A check on what a person *reads* cannot search the byte stream. A terminal shows cells, and a renderer repaints only
// the cells that changed, so a line whose previous content was similar arrives with letters missing: one observed
// OpenCode frame carried `reads the inbox, records adpicate ora ier, a` for a line reading `OpenCode: reads the inbox,
// records a duplicate or a tier, and`. Searching that stream for the line fails although the screen was right, and -
// the worse way round - a line such a search does report may be two paints meeting. So this keeps a grid of cells and
// gives one snapshot per synchronized frame, which is what the screen held.
//
// It models what paints or moves: absolute and relative cursor moves, erases, the saved cursor, and text. Everything
// else that would reach a cell is refused by name rather than skipped, so a sequence this does not model fails the read
// instead of quietly displacing the text that followed it.
//
// What it does not model, because no frame of the surface it was written for uses them: a scroll region and scrolling,
// which it refuses, and character width, which it cannot see - every character takes one cell, so a double-width glyph
// shifts the rest of its own run, as far as the next cursor move.

// Sequences that end in a string terminator and paint nothing: the operating system, device control and application
// program commands. Each is skipped whole, never by its final byte.
const STRINGS = new Set([']', 'P', '_', '^']);
// A control sequence with no effect on the cells or the cursor: colour and attributes, mode changes, device queries
// and replies, window operations, and the cursor's own shape.
const INERT = new Set(['m', 'h', 'l', 'n', 'c', 't', 'p', 'q', 'y', 'x']);
// A control sequence: its parameter bytes, then any intermediates, then the final byte that says what it does.
const CONTROL = /^\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/u;
// One the recording stopped inside: the program was still writing when it was stopped.
const CUT = /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*$/u;

function grid(rows, columns) {
  const cells = Array.from({ length: rows }, () => Array.from({ length: columns }, () => ' '));
  const state = { row: 0, column: 0, saved: [0, 0], painted: false };
  const hold = (row, column) => {
    state.row = Math.min(Math.max(row, 0), rows - 1);
    state.column = Math.min(Math.max(column, 0), columns - 1);
  };
  return {
    state, rows, columns, hold,
    lines: () => cells.map(line => line.join('').replace(/\s+$/u, '')),
    erase(from, to) {
      for (let line = from[0]; line <= to[0]; line++) {
        for (let cell = line === from[0] ? from[1] : 0; cell <= (line === to[0] ? to[1] : columns - 1); cell++) {
          cells[line][cell] = ' ';
        }
      }
      state.painted = true;
    },
    put(character) {
      cells[state.row][state.column] = character;
      state.painted = true;
      if (state.column + 1 < columns) state.column += 1;
      else if (state.row + 1 < rows) hold(state.row + 1, 0);
    },
  };
}

const numbers = (parameters, fallback) =>
  parameters.split(';').map(part => (part === '' ? fallback : Number.parseInt(part, 10)));

// Applies one control sequence, or says it is not modelled. `true` when the frame may have changed.
function control(screen, parameters, intermediates, final) {
  const { state } = screen;
  if (intermediates || INERT.has(final)) {
    if (INERT.has(final)) return false;
    throw new Error(`Unmodelled sequence CSI ${intermediates}${final}`);
  }
  if (final === 'H' || final === 'f') {
    const [line, cell] = numbers(parameters || '1;1', 1);
    screen.hold((line ?? 1) - 1, (cell ?? 1) - 1);
    return false;
  }
  if ('ABCD'.includes(final)) {
    const [count] = numbers(parameters || '1', 1);
    const step = { A: [-count, 0], B: [count, 0], C: [0, count], D: [0, -count] }[final];
    screen.hold(state.row + step[0], state.column + step[1]);
    return false;
  }
  if (final === 'G') return screen.hold(state.row, numbers(parameters || '1', 1)[0] - 1) ?? false;
  if (final === 'J' || final === 'K') {
    const [mode] = numbers(parameters || '0', 0);
    const last = final === 'J' ? [screen.rows - 1, screen.columns - 1] : [state.row, screen.columns - 1];
    if (mode === 0) screen.erase([state.row, state.column], last);
    else if (mode === 1) screen.erase(final === 'J' ? [0, 0] : [state.row, 0], [state.row, state.column]);
    else if (mode === 2 || mode === 3) screen.erase([0, 0], [screen.rows - 1, screen.columns - 1]);
    else throw new Error(`Unmodelled erase CSI ${mode}${final}`);
    return true;
  }
  if (final === 's') state.saved = [state.row, state.column];
  else if (final === 'u') screen.hold(...state.saved);
  else throw new Error(`Unmodelled sequence CSI ${final}`);
  return false;
}

// `bytes` is everything the program wrote. `rows` and `columns` must be the window it wrote for; a grid of another size
// is a different screen. Gives every frame the program completed, each as its lines, and the grid's last state as a
// final entry when the program was stopped inside a frame.
export function readFrames(bytes, { rows = 42, columns = 140 } = {}) {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8');
  const screen = grid(rows, columns);
  const frames = [];
  const snapshot = () => {
    frames.push(screen.lines());
    screen.state.painted = false;
  };
  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (character !== '\x1b') {
      index += 1;
      if (character === '\r') screen.hold(screen.state.row, 0);
      else if (character === '\n') screen.hold(screen.state.row + 1, screen.state.column);
      else if (character === '\b') screen.hold(screen.state.row, screen.state.column - 1);
      else if (character === '\t') screen.hold(screen.state.row, screen.state.column + 8 - (screen.state.column % 8));
      else if (character === '\x07') continue;
      else if (character < ' ' || character === '\x7f') {
        throw new Error(`Unmodelled control byte ${character.charCodeAt(0)}`);
      } else screen.put(character);
      continue;
    }
    const next = text[index + 1];
    if (STRINGS.has(next)) {
      const bell = text.indexOf('\x07', index);
      const terminator = text.indexOf('\x1b\\', index + 2);
      if (terminator < 0 && bell < 0) break;
      index = bell >= 0 && (terminator < 0 || bell < terminator) ? bell + 1 : terminator + 2;
      continue;
    }
    if (next === '\\') { index += 2; continue; }
    const match = CONTROL.exec(text.slice(index));
    if (!match) {
      if (CUT.test(text.slice(index))) break;
      throw new Error(`Unmodelled escape ${[...text.slice(index, index + 8)]
        .map(byte => byte.charCodeAt(0).toString(16)).join(' ')}`);
    }
    const [whole, parameters, intermediates, final] = match;
    index += whole.length;
    // The synchronized update is the renderer's own frame boundary, and the only point at which every cell it painted
    // is in place. `h` opens a frame, `l` closes one.
    if (parameters === '?2026') {
      if (final === 'l' && screen.state.painted) snapshot();
      continue;
    }
    control(screen, parameters, intermediates, final);
  }
  if (screen.state.painted) snapshot();
  return frames;
}

// What one frame reads as: its lines joined by a single space, with runs of blanks collapsed. A box narrower than the
// window wraps its own text, so a line of prose is often two or three lines of cells, and joining them reads the box
// rather than one of its lines. The cost is that text found this way may span two unrelated lines, so it answers "this
// frame could be read as holding this" - the strict side for an absence, and sound for a presence whose text is a
// sentence of its own.
export const frameText = lines => lines.join(' ').replace(/\s+/gu, ' ').trim();

// Whether any frame reads as holding `text`, with the same collapsing applied to it.
export const framesShow = (frames, text) =>
  frames.some(lines => frameText(lines).includes(text.replace(/\s+/gu, ' ').trim()));
