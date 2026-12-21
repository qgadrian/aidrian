import { acquire, approved, checkFrame, stage } from './opencode-container-stage.mjs';
import { extractionProgram, unpack } from './opencode-container-extract.mjs';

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
export function readFrames(raw, next, emit, prefix = 'node_modules/fixture', progress = { entry: 0 }, state = {}, integrity) {
  const { seen = new Set(), dirs = new Set(), explicit = new Set() } = state;
  let root = 'package';
  // Only @types/node 26.6.12 and @types/ws 8.18.2 use alternate roots.
  for (const [folder, digest] of [
    ['node', 'sha512-h66s0eBOU3ft10iH445vz5xkINr7pxStqYUwrKDsTPlSFX8cpr95NvPL7//EXRZSWHAS5lhQMp+sRWO5a3teXg=='],
    ['ws', 'sha512-67MQl+fpWKVTT1NYdnmo3U4sc/xPo/zQBncVnI74qmQa0z/b+1g6iYqNmGCPbxO+zz2aklb08a0oHfegiVd0/w=='],
  ]) {
    const destination = `node_modules/@types/${folder}`;
    if (prefix === destination || integrity === digest) {
      ok(prefix === destination && integrity === digest);
      root = folder;
    }
  }
  let pax, count = 0;
  const frames = [];
  function name(path, directory) {
    const parts = (directory ? path.replace(/\/$/, '') : path).split('/');
    ok(parts[0] === root && (directory || parts.length > 1));
    if (parts.some(part => !part || part === '..' || part === 'node_modules' || /[\\\x00-\x1f\x7f-\x9f]/.test(part)))
      throw Error('invalid dependency frame');
    const dot = parts.indexOf('.');
    if (dot !== -1) {
      ok(!directory && dot > 0 && dot < parts.length - 1 && dot === parts.lastIndexOf('.'));
      parts.splice(dot, 1);
    }
    parts[0] = prefix;
    return parts.join('/');
  }
  ok(raw.length <= 256 * 2 ** 20);
  unpack(raw, null, null, progress, (type, path, body, offset) => {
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
    const physical = name(path, directory);
    const target = name(entry.path, directory);
    if (pax) {
      ok(pax.equals(Buffer.from(`${pax.length} path=${entry.path}\n`)));
      checkFrame(physical, body.length, new Set(), raw.length, new Set(), directory);
      pax = undefined;
    } else ok(target === physical);
    checkFrame(target, body.length, seen, raw.length, dirs, directory);
    if (directory) {
      ok(!explicit.has(target) && explicit.size < 100000);
      explicit.add(target);
    } else frames.push([target, body]);
    let remaining = body.length, chunks = 0;
    while (remaining) {
      const chunk = next();
      ok(++chunks <= 2048 && chunk.type === 'body' && Number.isSafeInteger(chunk.length) &&
        chunk.length > 0 && chunk.length <= remaining && chunk.length <= 256 * 1024);
      remaining -= chunk.length;
    }
    ok(next().type === 'entryEnd');
  });
  ok(!pax && next().type === 'end');
  for (const [target, body] of frames) emit(target, body);
}

// Fixed synthetic corpus only. No input from a project or dependency lock.
export function exercise(parse) {
  function member(path, type, data = '', metadata) {
    const body = Buffer.from(data);
    const block = Buffer.alloc(512 + Math.ceil(body.length / 512) * 512);
    block.write(path);
    for (const start of [100, 108, 116]) block.write('0000644\0', start);
    block.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    block.write('00000000000\0', 136);
    block.fill(32, 148, 156);
    block.write(type, 156);
    block.write('ustar\0' + '00', 257);
    metadata?.(block);
    const sum = block.subarray(0, 512).reduce((a, b) => a + b, 0);
    block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    body.copy(block, 512);
    return block;
  }
  const dir = member('package/d/', '5');
  const file = member('package/d/a', '0', 'a');
  const meta = data => member('PaxHeader', 'x', data);
  const end = Buffer.alloc(1024);
  function accept(raw, expected, prefix = 'node_modules/fixture', integrity) {
    let index = 0;
    parse(raw, next => readFrames(raw, next, (name, data) => {
      const [target, payload] = expected[index++];
      ok(name === `${prefix}/${target}` && data.equals(Buffer.from(payload)));
    }, prefix, undefined, {}, integrity));
    ok(index === expected.length);
  }
  const path = `package/d/${'b'.repeat(120)}`;
  const pax = meta(`140 path=${path}\n`);
  const good = Buffer.concat([dir, file, pax, file, end]);
  accept(good, [['d/a', 'a'], [path.slice(8), 'a']]);
  const historical = member('dated', '0', 'time', h => {
    h.write('package/d', 345);
    h.write('12345670123\0', 476);
    h.write('12345670124\0', 488);
  });
  const owned = member('package/owner', '0', 'binary', h => {
    h.writeBigUInt64BE(0x8000000000000001n, 108);
    h.writeBigUInt64BE(0x8000000000200000n, 116);
  });
  const dotted = member('package/./literal', '0', 'dot');
  const legacy = Buffer.concat([historical, owned, dotted, end]);
  accept(legacy, [['d/dated', 'time'], ['owner', 'binary'], ['literal', 'dot']]);
  // Exercise the post-verification root policy only, not a substitute archive pin.
  const alternate = Buffer.concat([member('ws/index.d.ts', '0', 'types'), end]);
  const ws = 'sha512-67MQl+fpWKVTT1NYdnmo3U4sc/xPo/zQBncVnI74qmQa0z/b+1g6iYqNmGCPbxO+zz2aklb08a0oHfegiVd0/w==';
  accept(alternate, [['index.d.ts', 'types']], 'node_modules/@types/ws', ws);
  // With 262143-byte chunks the first cut splits the second header, the
  // next splits its body. Check both names and every byte, in order.
  const first = Buffer.alloc(261120, 0x61);
  const second = Buffer.alloc(263168, 0xff);
  second.writeUInt32BE(0x0080fe01, 262140);
  const split = Buffer.concat([member('package/a', '0', first), member('package/b', '0', second), end]);
  accept(split, [['a', first], ['b', second]]);
  const bad = Buffer.from(file);
  bad[0] ^= 1;
  for (const blocks of [[bad], [file, file], [file, dir, member('package/d', '0')],
    [dotted, member('package/literal', '0')], [member('package/././a', '0')],
    [member('package/a/', '0')], [member('package/d', '5', 'x')], [member('package/../a', '0')],
    [meta('21 path=package/../a\n'), file], [meta('9 size=1\n'), file], [pax], [pax, pax, file],
    [meta('a'.repeat(4097)), file], [file, end, file], [file.subarray(0, 512)],
    ...Array.from('123467SgLK', type => [member('package/a', type)])]) {
    const raw = Buffer.concat([...blocks, end]);
    let rejected = false;
    try { parse(raw, next => readFrames(raw, next, () => {})); } catch { rejected = true; }
    ok(rejected);
  }
}

// Runs wholly inside the restricted context. Only primitive slots and a
// bounded JSON string cross realms; bodies stay in the original archive.
export function channel(Parser) {
  let parser, received = 0, expected, ended = false;
  return {
    push(offset, length, chunk) {
      if (ended || offset !== received || !Number.isSafeInteger(length) || length > 256 * 2 ** 20 ||
          typeof chunk !== 'string' || !chunk.length || chunk.length > 256 * 1024 ||
          received + chunk.length > length || (parser && expected !== length)) throw Error();
      expected = length;
      parser ??= new Parser({ strict: true, maxMetaEntrySize: 4096 });
      const bytes = new Uint8Array(chunk.length);
      for (let i = 0; i < bytes.length; i++) {
        const byte = chunk.charCodeAt(i);
        if (byte > 255) throw Error();
        bytes[i] = byte;
      }
      parser.push(bytes);
      return received += bytes.length;
    },
    pull() {
      if (!parser || received !== expected) throw Error();
      if (!ended) parser.end();
      ended = true;
      const batch = [];
      let chars = 0;
      // Even at three UTF-8 bytes per code unit, including a final 8192
      // character item and separators, this stays under 128 KiB.
      while (batch.length < 128 && chars < 32768) {
        const { type, entry, data } = parser.next();
        const item = JSON.stringify({ type, offset: parser.offset, length: data?.length, entry: entry && {
          type: entry.type, path: entry.path, size: entry.size, linkpath: entry.linkpath,
          ignore: entry.ignore, invalid: entry.invalid } });
        if (item.length > 8192) throw Error();
        batch.push(item);
        chars += item.length;
        if (type === 'end') {
          if (parser.next() !== undefined) throw Error();
          parser = undefined;
          break;
        }
      }
      return '[' + batch.join(',') + ']';
    },
  };
}

export function events(pull) {
  let batch = [], done = false;
  return () => {
    ok(!done);
    if (!batch.length) {
      const text = pull();
      ok(typeof text === 'string' && Buffer.byteLength(text) <= 128 * 1024);
      batch = JSON.parse(text);
      ok(Array.isArray(batch) && batch.length && batch.length <= 128);
    }
    const event = batch.shift();
    done = event.type === 'end';
    ok(!done || !batch.length);
    return event;
  };
}

export function sandbox(vm) {
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });
  for (const key of ['latin1', 'chunkOffset', 'archiveLength'])
    Object.defineProperty(context, key, { value: key === 'latin1' ? '' : 0, writable: true, configurable: false });
  return context;
}

// Fixed scripts compiled once. No archive bytes enter JavaScript source.
export function bridge(vm, context) {
  const compile = source => {
    const script = new vm.Script(source);
    return () => {
      try { return script.runInContext(context); } catch { throw Error('reader failed'); }
    };
  };
  const start = compile(`let stream; const makeChannel = ${channel}`);
  start();
  const reset = compile('stream = undefined');
  const begin = compile('stream = makeChannel(module.exports.Parser); void 0');
  const push = compile('stream.push(chunkOffset, archiveLength, latin1)');
  const pull = compile('stream.pull()');
  return (raw, consume) => {
    try {
      begin();
      context.archiveLength = raw.length;
      for (let offset = 0; offset < raw.length;) {
        const end = Math.min(offset + 256 * 1024 - 1, raw.length);
        context.chunkOffset = offset;
        context.latin1 = raw.toString('latin1', offset, end);
        ok(push() === end);
        context.latin1 = '';
        offset = end;
      }
      consume(events(pull));
    } finally {
      context.latin1 = '';
      context.chunkOffset = context.archiveLength = 0;
      reset();
    }
  };
}

// Serialized for the offline container only. The container, not node:vm,
// is the isolation boundary.
function bootstrap(pin, input) {
  const { createHash } = require('node:crypto');
  const vm = require('node:vm');
  ok(process.arch === 'arm64' && process.getuid() === 65534);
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
  const context = sandbox(vm);
  const run = code => new vm.Script(code).runInContext(context, { timeout: 2000 });
  run(`const module = { exports: {} }, exports = module.exports;
    class TextEncoder {}
    class TextDecoder {
      decode(bytes) { return decodeURIComponent(Array.from(bytes, b => '%' + b.toString(16).padStart(2,'0')).join('')) }
    }`);
  run(new TextDecoder('utf-8', { fatal: true }).decode(reader));
  const parse = bridge(vm, context);
  exercise(parse);
  const state = { seen: new Set(), dirs: new Set(), explicit: new Set() };
  return (raw, prefix, emit, progress, integrity) =>
    parse(raw, next => readFrames(raw, next, emit, prefix, progress, state, integrity));
}

async function readerBytes(fetchBytes) {
  const framed = await acquire([{ ...pin, applicable: true, path: 'node_modules/tar' }], fetchBytes, 2 ** 20 - 1);
  return framed.subarray(framed.indexOf(10) + 1);
}

const source = [ok, readFrames, exercise, channel, events, sandbox, bridge, bootstrap,
  `const pin = ${JSON.stringify(pin)};`].join('\n');
export const stagingProgram = extractionProgram(source);
const receipt = { reader: 'tar@8.1.12', integrity: pin.integrity, sha256: pin.sha256 };

export async function readerCheck(scan, fetchBytes) {
  const input = await readerBytes(fetchBytes);
  const program = [checkFrame, unpack, source,
    `try { bootstrap(pin, require('node:fs').readFileSync(0)); process.stdout.write(pin.sha256) }
     catch { process.exitCode = 1 }`].join('\n');
  const output = scan(input, program);
  ok(Buffer.isBuffer(output) && output.equals(Buffer.from(pin.sha256)));
  return { ...receipt };
}

export async function stageWithReader(scan, path, digest, fetchBytes) {
  approved(path, digest);
  const reader = await readerBytes(fetchBytes);
  return stageVerifiedReader(reader, scan, path, digest, fetchBytes);
}

// The offline bootstrap independently verifies the same immutable pins.
export async function stageVerifiedReader(reader, scan, path, digest, fetchBytes) {
  ok(Buffer.isBuffer(reader) && reader.length > 0 && reader.length < 2 ** 20);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(reader.length);
  const bundle = await stage(archives => scan(Buffer.concat([size, reader, archives]), stagingProgram),
    path, digest, fetchBytes);
  bundle.record.reader = { ...receipt };
  return bundle;
}
