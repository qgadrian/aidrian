import { checkFrame } from './opencode-container-stage.mjs';

// Only POSIX ustar regular files reach emit. The pinned reader can instead
// inspect physical records, including directories and local extended headers.
export function unpack(raw, prefix, emit, progress = { entry: 0 }, physical, gnu = false) {
  const zero = bytes => bytes.every(b => b === 0);
  const text = bytes => {
    const end = bytes.indexOf(0);
    if (end < 0) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!zero(bytes.subarray(end))) throw Error('invalid field padding');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, end));
  };
  const octal = (bytes, name) => {
    const field = bytes.toString('latin1');
    if (!/^ *[0-7]+(?:\0 ?| \0| +)$/.test(field)) {
      let category = 'OTHER';
      if (/^\0+$/.test(field)) category = 'NUL';
      else if (/^ +$/.test(field)) category = 'SPACE';
      else if (/[\x80-\xff]/.test(field)) category = 'BINARY';
      else if (/^[ \0]+[0-7]+[ \0]*$/.test(field)) category = 'LEADING';
      else if (/^[0-7 \0]+$/.test(field) && /[ \0]/.test(field)) category = 'PADDED';
      else if (/[^0-7 \0]/.test(field)) category = 'NONOCTAL';
      progress.code = `OCTAL_${name}_${category}`;
      throw Error('invalid octal');
    }
    return parseInt(field, 8);
  };
  if (raw.length % 512 !== 0) throw Error('unaligned archive');
  let offset = 0;
  while (offset + 512 <= raw.length) {
    const h = raw.subarray(offset, offset + 512);
    if (zero(h)) {
      if (!offset || raw.length - offset < 1024 || !zero(raw.subarray(offset))) throw Error('invalid terminator');
      return;
    }
    progress.entry++;
    progress.type = h[156];
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    const magic = h.toString('latin1', 257, 265);
    const format = gnu ? physical && magic === 'ustar  \0' && zero(h.subarray(345)) : magic === 'ustar\0' + '00';
    if (octal(h.subarray(148, 156), 'CHECKSUM') !== sum || !format ||
        (![0, 48].includes(h[156]) && !(physical && (h[156] === 53 || (!gnu && h[156] === 120)))) ||
        !zero(h.subarray(157, 257)) || !zero(h.subarray(500)))
      throw Error('unsupported ustar header');
    const mode = octal(h.subarray(100, 108), 'MODE');
    for (const [start, label] of [[108, 'UID'], [116, 'GID']]) {
      const owner = h.subarray(start, start + 8);
      // Only the maintained parser interprets binary owners. Admit the
      // positive marker with at most 53 significant bits, never a sign bit.
      if (physical && owner[0] === 0x80 && owner[1] < 0x20 && !zero(owner.subarray(1))) continue;
      if (!zero(owner)) octal(owner, label);
    }
    octal(h.subarray(136, 148), 'MTIME');
    text(h.subarray(265, 297));
    text(h.subarray(297, 329));
    for (const field of [h.subarray(329, 337), h.subarray(337, 345)])
      if (!zero(field) && octal(field, 'DEVICE') !== 0) throw Error('unexpected device');
    // A standard prefix cannot contain data after its first NUL. The old
    // split layout instead puts two complete time fields after byte 475.
    const split = physical && h[475] === 0 && !zero(h.subarray(476, 500));
    const parent = text(h.subarray(345, split ? 475 : 500));
    if (split) {
      octal(h.subarray(476, 488), 'ATIME');
      octal(h.subarray(488, 500), 'CTIME');
    }
    const name = text(h.subarray(0, 100));
    const path = parent ? `${parent}/${name}` : name;
    const size = octal(h.subarray(124, 136), 'SIZE');
    const start = offset + 512;
    offset = start + Math.ceil(size / 512) * 512;
    if (offset > raw.length || !zero(raw.subarray(start + size, offset))) throw Error('invalid member size');
    if (physical) {
      physical(h[156], path, raw.subarray(start, start + size), start, mode);
      continue;
    }
    const [root, ...parts] = path.split('/');
    if (root !== 'package' || !parts.length || parts.some(s => !s || s === '..' || s === '.' ||
        s === 'node_modules' || /[\\\x00-\x1f]/.test(s))) throw Error('unsafe archive member');
    emit(`${prefix}/${parts.join('/')}`, raw.subarray(start, start + size));
  }
  throw Error('missing archive terminator');
}

function extract(progress) {
  const fs = require('node:fs');
  const assert = require('node:assert/strict');
  const { createHash } = require('node:crypto');
  const { gunzipSync } = require('node:zlib');
  const length = Number(process.argv[1]);
  assert.ok(Number.isSafeInteger(length) && length > 0 && length <= 260 * 2 ** 20);
  progress.remaining = length;
  assert.equal(process.getuid(), 65534);
  assert.equal(process.arch, 'arm64');
  const hash = createHash('sha256');
  let bytes = 0;
  function write(data) {
    progress.code = 'OUTPUT';
    for (let n = 0; n < data.length;) n += fs.writeSync(1, data, n, data.length - n);
  }
  function emit(path, data) {
    progress.code = 'FRAME';
    const header = Buffer.from(JSON.stringify([path, data.length]) + '\n');
    bytes += header.length + data.length;
    assert.ok(bytes <= 512 * 2 ** 20);
    hash.update(header).update(data);
    write(header);
    write(data);
    progress.code = 'USTAR';
  }
  function read(size) {
    assert.ok(size <= progress.remaining);
    const data = Buffer.allocUnsafe(size);
    for (let n = 0; n < size;) {
      const got = fs.readSync(0, data, n, size - n);
      assert.ok(got > 0);
      progress.remaining -= got;
      n += got;
    }
    return data;
  }
  const readerSize = read(4).readUInt32BE();
  assert.ok(readerSize > 0 && readerSize < 2 ** 20);
  const decode = bootstrap(pin, read(readerSize));
  assert.ok(progress.remaining > 0);
  let remaining = 640 * 2 ** 20;
  while (progress.remaining) {
    progress.code = 'INPUT';
    progress.entry = 0;
    progress.type = -1;
    assert.ok(++progress.archive <= 512 && remaining > 0);
    const header = [];
    do {
      assert.ok(header.length < 8192);
      header.push(read(1)[0]);
    } while (header.at(-1) !== 10);
    const [prefix, size, integrity] = JSON.parse(Buffer.from(header));
    assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 96 * 2 ** 20);
    const archive = read(size);
    progress.code = 'SHA512';
    assert.equal('sha512-' + createHash('sha512').update(archive).digest('base64'), integrity);
    progress.code = 'INFLATE';
    const raw = gunzipSync(archive, { maxOutputLength: Math.min(remaining, 256 * 2 ** 20) });
    remaining -= raw.length;
    progress.code = 'USTAR';
    decode(raw, prefix, emit, progress, integrity);
  }
  progress.code = 'INPUT';
  assert.equal(fs.readSync(0, Buffer.alloc(1)), 0);
  write(hash.digest());
}

function main() {
  const fs = require('node:fs');
  const progress = { code: 'INIT', remaining: 0, archive: 0, entry: 0, type: -1 };
  try {
    extract(progress);
  } catch (error) {
    process.exitCode = 1;
    const codes = new Map([
      ['invalid field padding', 'PADDING'], ['invalid terminator', 'END'],
      ['missing archive terminator', 'END'], ['unsupported ustar header', 'HEADER'],
      ['unsafe archive member', 'PATH'], ['invalid member size', 'SIZE'], ['unexpected device', 'DEVICE'],
    ]);
    const code = codes.get(error?.message) ?? progress.code;
    // Keep Docker's stdin open until the bounded sender finishes, even after rejection.
    try {
      const discard = Buffer.alloc(65536);
      while (progress.remaining > 0) {
        const n = fs.readSync(0, discard, 0, Math.min(progress.remaining, discard.length));
        if (!n) break;
        progress.remaining -= n;
      }
    } catch { /* Broken input cannot be drained further. */ }
    try {
      fs.writeSync(2, `${code} ${progress.archive} ${progress.entry} ${progress.type}\n`);
    } catch { /* Never print a stack or raw archive error. */ }
  }
}

export function diagnostic(error) {
  const bytes = error.stderr;
  if (Buffer.isBuffer(bytes) && bytes.length <= 40) {
    const match = /^(INIT|INPUT|SHA512|INFLATE|USTAR|FRAME|OUTPUT|OCTAL_(?:MODE|UID|GID|[MAC]TIME|CHECKSUM|SIZE|DEVICE)_(?:NUL|SPACE|BINARY|LEADING|PADDED|NONOCTAL|OTHER)|PADDING|END|HEADER|PATH|SIZE|DEVICE) (0|[1-9]\d{0,2}) (0|[1-9]\d{0,4}) (-1|0|[1-9]\d{0,2})\n$/.exec(bytes.toString('latin1'));
    if (match && +match[2] <= 513 && +match[3] <= 60001 && +match[4] <= 255)
      return `${match[1]} archive=${match[2]} entry=${match[3]} type=${match[4]}`;
  }
  return ['EPIPE', 'ETIMEDOUT', 'ENOBUFS'].includes(error.code) ? error.code : 'FAILED';
}

export function extractionProgram(reader) {
  return [checkFrame, unpack, reader, extract, main, 'main()'].join('\n');
}
