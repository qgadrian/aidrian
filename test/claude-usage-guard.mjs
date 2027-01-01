// The guard every test of the Claude usage read installs: no test may read this machine's keychain or send a request
// off this machine, where the login it would send is a real one. Importing this file installs it for the whole file.
//
// - /usr/bin/security, by that absolute path, throws before it starts, through every launcher of node:child_process.
//   The keychain readers take it by that path and never from PATH, so scripts/test-state.mjs's fake on PATH does not
//   stand in for it.
// - node:http and node:https requests throw before they connect unless they go to a loopback address, so
//   http-send.mjs's send can reach a test's own server and nothing else.
//
// Each refused call is recorded, and the file fails after its last test when any was: a reader that catches every
// error, as the keychain reader must, would otherwise turn a refused real read into a passing case.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { after } from 'node:test';
import { promisify } from 'node:util';

const SECURITY = '/usr/bin/security';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export const refused = [];

const programOf = (name, first) => {
  const text = String(first ?? '');
  return name === 'exec' || name === 'execSync' ? text.trim().split(/\s+/u)[0] : text;
};

// A launcher that refuses SECURITY and hands every other call to `real`.
const refusing = (name, real) => function guarded(...args) {
  if (programOf(name, args[0]) === SECURITY) {
    refused.push(`${name} ${SECURITY}`);
    throw new Error(`test guard: ${SECURITY} never runs in a test`);
  }
  return real.apply(this, args);
};

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
  const real = childProcess[name];
  const guarded = refusing(name, real);
  // promisify(execFile) calls this form, not execFile itself.
  if (real[promisify.custom]) guarded[promisify.custom] = refusing(name, real[promisify.custom]);
  childProcess[name] = guarded;
}
syncBuiltinESMExports();

// The host a request names, whichever of node's shapes it was given in.
function hostOf(target, options) {
  if (typeof target === 'string') return new URL(target).hostname;
  if (target instanceof URL) return target.hostname;
  const given = target ?? options ?? {};
  return String(given.hostname ?? given.host ?? 'localhost').replace(/:\d+$/u, '');
}

for (const module of [http, https]) {
  for (const name of ['request', 'get']) {
    const real = module[name];
    module[name] = function guarded(target, options, ...rest) {
      const host = hostOf(target, typeof options === 'object' ? options : undefined);
      if (!LOOPBACK.has(host)) {
        refused.push(`${name} ${host}`);
        throw new Error(`test guard: no request leaves this machine in a test (${host})`);
      }
      return real.call(this, target, options, ...rest);
    };
  }
}

after(() => {
  assert.deepEqual(refused, [], 'a test reached the real keychain or the network, and the guard refused it');
});
