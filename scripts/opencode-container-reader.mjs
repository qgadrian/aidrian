import { acquire, checkFrame } from './opencode-container-stage.mjs';
import { unpack } from './opencode-container-extract.mjs';

const pin = {
  resolved: 'https://registry.npmjs.org/tar/-/tar-8.1.12.tgz',
  integrity: 'sha512-4XjYPYgLAbjmPxcXv/3CNUO3aNJ17yVhYGbGLlI7ZUnT9BU8Jy24Vs1+6IhLzx3DGPdTom1SNkuvvXblX4CH2w==',
  sha256: '29f8868bf88207d1e9209dc1840fb4df831559547151d55aa807d5911094a954',
};

function ok(value) {
  if (!value) throw Error('reader check failed');
}

// Match every event to an independently checked physical record. Only the
// maintained parser interprets PAX; require its result to reproduce all bytes.
export function readFrames(raw, next, emit) {
  const seen = new Set(), dirs = new Set(), explicit = new Set();
  let pax, count = 0;
  const frames = [];
  function name(path, directory) {
    const clean = directory ? path.replace(/\/$/, '') : path;
    ok((clean === 'package' && directory) || (clean.startsWith('package/') && !clean.endsWith('/')));
    ok(!clean.split('/').includes('node_modules'));
    return `node_modules/fixture${clean.slice(7)}`;
  }
  ok(raw.length <= 256 * 2 ** 20);
  unpack(raw, null, null, { entry: 0 }, (type, path, body, offset) => {
    ok(++count <= 60000);
    if (type === 120) {
      ok(!pax && body.length && body.length <= 4096);
      pax = body;
      return;
    }
    const directory = type === 53;
    const event = next();
    ok(event.type === 'entry' && event.offset === offset);
    const entry = event.entry;
    ok(!entry.ignore && !entry.invalid && !entry.linkpath && entry.size === body.length);
    ok(directory ? entry.type === 'Directory' && !body.length : entry.type === 'File' && !path.endsWith('/'));
    if (pax) {
      ok(pax.equals(Buffer.from(`${pax.length} path=${entry.path}\n`)));
      pax = undefined;
    } else ok(entry.path === path);
    const target = name(entry.path, directory);
    checkFrame(target, body.length, seen, raw.length, dirs, directory);
    if (directory) {
      ok(!explicit.has(target));
      explicit.add(target);
    } else frames.push([target, body]);
    let remaining = body.length;
    while (remaining) {
      const chunk = next();
      ok(chunk.type === 'body' && Number.isSafeInteger(chunk.length) && chunk.length > 0 && chunk.length <= remaining);
      remaining -= chunk.length;
    }
    ok(next().type === 'entryEnd');
  });
  ok(!pax && next().type === 'end');
  for (const [target, body] of frames) emit(target, body);
}

// Fixed synthetic corpus only. No input from a project or dependency lock.
export function exercise(parse) {
  function member(path, type, data = '') {
    const body = Buffer.from(data);
    const block = Buffer.alloc(512 + Math.ceil(body.length / 512) * 512);
    block.write(path);
    for (const start of [100, 108, 116]) block.write('0000644\0', start);
    block.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    block.write('00000000000\0', 136);
    block.fill(32, 148, 156);
    block.write(type, 156);
    block.write('ustar\0' + '00', 257);
    const sum = block.subarray(0, 512).reduce((a, b) => a + b, 0);
    block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    body.copy(block, 512);
    return block;
  }
  const dir = member('package/d/', '5');
  const file = member('package/d/a', '0', 'a');
  const meta = data => member('PaxHeader', 'x', data);
  const end = Buffer.alloc(1024);
  const path = `package/d/${'b'.repeat(120)}`;
  const pax = meta(`140 path=${path}\n`);
  const good = Buffer.concat([dir, file, pax, file, end]);
  const frames = [];
  readFrames(good, parse(good), (name, data) => frames.push(`${name}:${data}`));
  ok(frames.join(',') === `node_modules/fixture/d/a:a,node_modules/fixture/${path.slice(8)}:a`);
  const bad = Buffer.from(file);
  bad[0] ^= 1;
  for (const blocks of [[bad], [file, file], [file, dir, member('package/d', '0')],
    [member('package/a/', '0')], [member('package/d', '5', 'x')], [member('package/../a', '0')],
    [meta('21 path=package/../a\n'), file], [meta('9 size=1\n'), file], [pax], [pax, pax, file],
    [meta('a'.repeat(4097)), file], [file, end, file], [file.subarray(0, 512)],
    ...Array.from('123467SgLK', type => [member('package/a', type)])]) {
    const raw = Buffer.concat([...blocks, end]);
    let rejected = false;
    try { readFrames(raw, parse(raw), () => {}); } catch { rejected = true; }
    ok(rejected);
  }
}

// Serialized for the offline container only. No host-realm objects or
// callbacks enter the context. The container, not node:vm, is the boundary.
function bootstrap(pin) {
  const { createHash } = require('node:crypto');
  const vm = require('node:vm');
  ok(process.arch === 'arm64' && process.getuid() === 65534);
  const input = require('node:fs').readFileSync(0);
  ok(input.length < 2 ** 20 && 'sha512-' + createHash('sha512').update(input).digest('base64') === pin.integrity);
  const raw = require('node:zlib').gunzipSync(input, { maxOutputLength: 4 * 2 ** 20 });
  const seen = new Set(), dirs = new Set();
  let manifest, reader;
  unpack(raw, 'node_modules/tar', (name, bytes) => {
    checkFrame(name, bytes.length, seen, raw.length, dirs);
    if (name === 'node_modules/tar/package.json') manifest = JSON.parse(bytes);
    if (name === 'node_modules/tar/dist/commonjs/core.min.js') reader = bytes;
  });
  ok(seen.size === 382 && manifest.name === 'tar' && manifest.version === '8.1.12');
  ok(reader.length === 77874 && createHash('sha256').update(reader).digest('hex') === pin.sha256);
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const run = code => vm.runInContext(code, context, { timeout: 2000 });
  run(`const module = { exports: {} }, exports = module.exports;
    class TextEncoder {}
    class TextDecoder {
      decode(bytes) { return decodeURIComponent(Array.from(bytes, b => '%' + b.toString(16).padStart(2,'0')).join('')) }
    }`);
  run(new TextDecoder('utf-8', { fatal: true }).decode(reader));
  run(`let parser;
    function pull() {
      const event = parser.next();
      if (!event) throw Error();
      const { type, entry, data } = event;
      return JSON.stringify({ type, offset: parser.offset, length: data?.length, entry: entry && {
        type: entry.type, path: entry.path, size: entry.size, linkpath: entry.linkpath,
        ignore: entry.ignore, invalid: entry.invalid } });
    }`);
  exercise(raw => {
    run(`parser = new module.exports.Parser({strict:true, maxMetaEntrySize:4096});
      parser.push(Uint8Array.of(${raw.join(',')})); parser.end()`);
    return () => {
      const event = run('pull()');
      ok(typeof event === 'string');
      return JSON.parse(event);
    };
  });
  process.stdout.write(pin.sha256);
}

export async function readerCheck(scan, fetchBytes) {
  const framed = await acquire([{ ...pin, applicable: true, path: 'node_modules/tar' }], fetchBytes, 2 ** 20 - 1);
  const input = framed.subarray(framed.indexOf(10) + 1);
  const program = [ok, checkFrame, unpack, readFrames, exercise, bootstrap,
    `try { bootstrap(${JSON.stringify(pin)}) } catch { process.exitCode = 1 }`].join('\n');
  const output = scan(input, program);
  ok(Buffer.isBuffer(output) && output.equals(Buffer.from(pin.sha256)));
  return { reader: 'tar@8.1.12', integrity: pin.integrity, sha256: pin.sha256 };
}
