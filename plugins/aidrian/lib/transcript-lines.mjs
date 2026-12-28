// One captured regular-file extent. Readers share its descriptor; appends after open are not part of this stop.
// Memory follows complete lines, not the session's size. An unclosed final row is still a line.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

const CHUNK = 64 * 1024;
export function openTranscript(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('transcript is not a regular file');
    return {
      size: stat.size,
      forward: (start = 0) => fileLines(fd, stat.size, start, false),
      reverse: () => fileLines(fd, stat.size, 0, true),
      close: () => closeSync(fd),
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readChunk(fd, start, size) {
  const buffer = Buffer.allocUnsafe(size);
  let at = 0;
  while (at < size) {
    const read = readSync(fd, buffer, at, size - at, start + at);
    if (!read) throw new Error('transcript shortened during read');
    at += read;
  }
  return buffer;
}

function textOf(parts, reverse) {
  if (reverse) parts.reverse();
  return Buffer.concat(parts).toString('utf8');
}

function* fileLines(fd, end, start, reverse) {
  let at = reverse ? end : start;
  let lineStart = start;
  let parts = [];
  while (reverse ? at > start : at < end) {
    const low = reverse ? Math.max(start, at - CHUNK) : at;
    const high = reverse ? at : Math.min(end, at + CHUNK);
    const buffer = readChunk(fd, low, high - low);
    let edge = reverse ? buffer.length : 0;
    for (let i = reverse ? buffer.length - 1 : 0; reverse ? i >= 0 : i < buffer.length; i += reverse ? -1 : 1) {
      if (buffer[i] !== 10) continue;
      parts.push(reverse ? buffer.subarray(i + 1, edge) : buffer.subarray(edge, i));
      yield { line: textOf(parts, reverse), start: reverse ? low + i + 1 : lineStart };
      parts = [];
      edge = reverse ? i : i + 1;
      lineStart = low + i + 1;
    }
    parts.push(reverse ? buffer.subarray(0, edge) : buffer.subarray(edge));
    at = reverse ? low : high;
  }
  yield { line: textOf(parts, reverse), start: reverse ? start : lineStart };
}

export function* textLines(text, { reverse = false, start = 0 } = {}) {
  if (reverse) {
    let end = text.length;
    for (let i = text.length - 1; i >= start; i -= 1) {
      if (text[i] !== '\n') continue;
      yield { line: text.slice(i + 1, end), start: i + 1 };
      end = i;
    }
    yield { line: text.slice(start, end), start };
    return;
  }
  let at = start;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] !== '\n') continue;
    yield { line: text.slice(at, i), start: at };
    at = i + 1;
  }
  yield { line: text.slice(at), start: at };
}

export function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
