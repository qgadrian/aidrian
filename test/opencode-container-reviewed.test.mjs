import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { unpack } from '../scripts/opencode-container-extract.mjs';
import { checkReviewedCount, paxDigest, readFrames, reviewed } from '../scripts/opencode-container-reader.mjs';

test('only the reviewed lock requires exactly 29,926 emitted files', () => {
  const digest = 'd45f3c9d9142e371a93bebde5fea627a893428ba9a511e087284a575d22cd56c';
  assert.throws(() => checkReviewedCount(digest, 29925));
  checkReviewedCount(digest, 29926);
  assert.throws(() => checkReviewedCount(digest, 29927));
  checkReviewedCount('0'.repeat(64), 29925);
});

const agent = 'sha512-MnA+YT8fwfJPgBx3m60MNqakm30XOkyIoH1y6huTQvC0PwZG7ki8NacLBcrPbNoo8vEZy7Jpuk7+jMO+CUovTQ==';
const drizzle = 'sha512-xf5TudQhFplMMzjwgmMY5f64Sqbv4iwXxdTHBHqvLMt+SHyY8rAYhzNLQchEkDxiqMclTS/txPEOg5pdQy0Tcw==';
const buffer = 'sha512-zRpUiDwd/xk6ADqPMATG8vc9VPrkck7T07OIx0gnjmJAnHnTVXNQG3vfvWNuiZIkwu9KrKdA1iJKfsfTVxE6NA==';

// Synthetic records at the post-integrity boundary. Never load a package.
function fixture(name, integrity, records, options = {}) {
  const blocks = [], events = [], files = [];
  let offset = 0;
  for (const { path, data = 'a', type = '0', mode = 0o644, delta = 0, event } of records) {
    const body = Buffer.from(data);
    const h = Buffer.alloc(512);
    h.write(path);
    h.write(mode.toString(8).padStart(7, '0') + '\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.fill(32, 148, 156);
    h.write(type, 156);
    h.write(options.gnu ? 'ustar  \0' : 'ustar\0' + '00', 257);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    const pad = Buffer.alloc((512 - body.length % 512) % 512);
    blocks.push(h, body, pad);
    if (type !== 'x') {
      events.push({ type: 'entry', offset: offset + 512 + delta,
        entry: { path, size: body.length, type: type === '5' ? 'Directory' : 'File', ...event } });
      if (body.length) events.push({ type: 'body', length: body.length });
      events.push({ type: 'entryEnd' });
    }
    offset += 512 + body.length + pad.length;
  }
  events.push({ type: 'end' });
  const raw = Buffer.concat([...blocks, Buffer.alloc(1024)]);
  let index = 0;
  const read = () => readFrames(raw, () => events[index++], (path, data) => files.push([path, data.toString()]),
    `node_modules/${name}`, undefined, options.state, integrity);
  return { raw, files, read, consumed: () => index };
}

function reject(...args) {
  const { files, read } = fixture(...args);
  assert.throws(read);
  assert.deepEqual(files, []);
}

function manifest(name, version, extra) {
  return { path: 'package/package.json', data: JSON.stringify({ name, version, ...extra }) };
}

test('only the exact locked alias pair may collapse, in either order and only in its own archive', () => {
  const pkg = manifest('agent-base', '7.1.4');
  const plain = { path: 'package/lib/a' }, dot = { path: 'package/lib/./a' };
  for (const pair of [[plain, dot], [dot, plain]]) {
    const state = { seen: new Set(), dirs: new Set(), explicit: new Set() };
    const { files, read } = fixture('agent-base', agent, [...pair, pkg], { state });
    read();
    assert.deepEqual(files, [['node_modules/agent-base/lib/a', 'a'], ['node_modules/agent-base/package.json', pkg.data]]);
    reject('agent-base', agent, [...pair, pkg], { state });
  }
  for (const rows of [[plain], [dot], [plain, plain], [plain, dot, plain], [plain, dot, { ...dot, path: 'package/./lib/a' }],
    [plain, dot, { path: 'package/b' }, { path: 'package/./b' }], [plain, { ...dot, data: 'b' }],
    [{ ...plain, mode: 0o755 }, dot], [plain, { ...dot, mode: 0o701 }],
    [{ path: 'package/bin/a' }, { path: 'package/./bin/a' }], [{ path: 'package/./package.json', data: pkg.data }],
    [{ type: 'x', path: 'PaxHeader', data: '22 path=package/lib/a\n' }, plain, dot],
    ...['#!node', '\x7fELF'].map(data => [{ ...plain, data }, { ...dot, data }])])
    reject('agent-base', agent, [pkg, ...rows]);
  for (const bad of [manifest('other', '7.1.4'), manifest('agent-base', '7.1.5'), manifest('agent-base', '7.1.4', { bin: {} })])
    reject('agent-base', agent, [plain, dot, bad]);
  reject('agent-base', agent, [plain, dot]);
  reject('other', agent, [pkg, plain, dot]);
  reject('agent-base', 'wrong', [pkg, plain, dot]);
  assert.throws(() => unpack(fixture('agent-base', agent, [plain, dot]).raw, 'node_modules/foo', () => {}));
});

test('the GNU exception requires every reviewed header, exact magic and an empty extension area', () => {
  const pkg = manifest('drizzle-orm', '1.0.0-rc.5-169397b');
  const rows = [pkg, { path: 'package/d/', type: '5', data: '' },
    ...Array.from({ length: 4713 }, (_, i) => ({ path: `package/d/${i}`, data: '' }))];
  const args = ['drizzle-orm', drizzle];
  const { raw, files, read } = fixture(...args, rows, { gnu: true });
  read();
  assert.equal(files.length, 4714);
  assert.throws(() => unpack(raw, 'node_modules/foo', () => {}), /unsupported ustar/);
  reject(...args, [pkg], { gnu: true });
  for (const change of [h => { h[345] = 1; }, h => { h[499] = 1; }, h => { h[263] = 0; },
    h => { h[156] = 120; }, h => { h[156] = 83; }]) {
    const altered = Buffer.from(raw);
    change(altered);
    altered.fill(32, 148, 156);
    const sum = altered.subarray(0, 512).reduce((a, b) => a + b, 0);
    altered.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    assert.throws(() => unpack(altered, null, null, undefined, () => {}, true), /unsupported ustar/);
  }
  assert.throws(() => reviewed('node_modules/drizzle-orm', agent));
  assert.throws(() => reviewed('node_modules/other', drizzle));
});

test('opaque PAX bytes bind order, lengths and integrity; no synthetic metadata passes the production digest', () => {
  const name = 'buffer-equal-constant-time';
  const bodies = Array.from({ length: 7 }, (_, i) => Buffer.from(`19 path=package/a${i}\n`));
  const expected = createHash('sha256').update(Buffer.concat([Buffer.from(`aidrian:pax:v1\0${buffer}\0`),
    ...bodies.flatMap(body => [Buffer.from([0, 0, 0, body.length]), body])])).digest('hex');
  assert.equal(paxDigest(buffer, bodies), expected);
  assert.notEqual(paxDigest(agent, bodies), expected);
  const records = bodies.flatMap((data, i) => [{ path: 'PaxHeader', type: 'x', data }, { path: `package/a${i}` }]);
  const pkg = manifest(name, '1.0.1');
  for (const drift of [bodies.slice(1), [...bodies].reverse(), [...bodies, bodies[0]], [Buffer.from('x'), ...bodies.slice(1)]]) {
    assert.notEqual(paxDigest(buffer, drift), expected);
    reject(name, buffer, [pkg, ...drift.flatMap((data, i) =>
      [{ path: 'PaxHeader', type: 'x', data }, { path: `package/a${i}` }])]);
  }
  const complete = fixture(name, buffer, [pkg, ...records]);
  assert.throws(complete.read);
  assert.equal(complete.consumed(), 25); // eight complete files and end, then the pinned digest
  assert.deepEqual(complete.files, []);
  for (const change of [{ delta: 1 }, { event: { path: 'package/./a0' } }, { event: { size: 2 } },
    { event: { type: 'Directory' } }, { event: { linkpath: 'x' } }]) {
    const mismatch = fixture(name, buffer, [pkg, records[0], { ...records[1], ...change }, ...records.slice(2)]);
    assert.throws(mismatch.read);
    assert.equal(mismatch.consumed(), 4); // the bad entry itself, not the later digest check
    assert.deepEqual(mismatch.files, []);
  }
  assert.throws(() => unpack(fixture(name, buffer, records).raw, 'node_modules/foo', () => {}), /unsupported ustar/);
});
