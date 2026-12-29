// Opt in with node scripts/opencode-foreign-root-proof.mjs. Where a session the HTTP creation API is asked to put in
// another directory actually lives: a parentless root takes the named directory, and a create with a parent drops it.
// The server's own `process.cwd()` is only the fallback for a parentless create that names no directory, so a caller
// may name a directory it is not running in; this probe asks the host whether it honours one, because every other
// proof here creates its root at the probe's own directory and so never reads that case.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { startHost, stopHost } from './opencode-inflight-proof.mjs';
import { checkParents } from './opencode-proof.mjs';
import { cliVersion } from './opencode-proof-version.mjs';
import { failedStage, stage } from './opencode-proof-stage.mjs';

// `alpha` is where the host serves, `beta` the foreign directory, and the probe runs in neither.
export function prepare(base) {
  const env = { PATH: process.env.PATH, HOME: base, TMPDIR: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    XDG_CONFIG_HOME: path.join(base, 'config'), XDG_CACHE_HOME: path.join(base, 'cache'),
    XDG_DATA_HOME: path.join(base, 'data'), XDG_STATE_HOME: path.join(base, 'state'),
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  const alpha = path.join(base, 'alpha');
  const beta = path.join(base, 'beta');
  for (const dir of [alpha, beta]) {
    mkdirSync(dir);
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { cwd: base, env, timeout: 45000 });
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json' }));
  }
  return { alpha, beta, absent: path.join(beta, 'absent'), env };
}

// Each row is one create and what three independent reads said about it afterwards, so no answer rests on the create
// response alone: `get` re-reads the session by id with the caller's own directory in the header, `foreign` re-reads
// the same id with the other directory in the header, and `listed` names the directories whose own session list
// `GET /api/session?directory=<absolute path>` returns it under, which the host documents as an exact-path filter.
export function observations(rows) {
  const seen = {};
  for (const row of rows) {
    seen[row.name] = row.error
      ? { outcome: 'refused', message: row.error }
      : { outcome: 'created', created: row.at, get: row.get, foreign: row.foreign, listed: row.listed,
        parentID: row.parentID, ...(row.onDisk === undefined ? {} : { onDisk: row.onDisk }) };
  }
  return seen;
}

export function report(version, seen) {
  const where = row => (row.outcome === 'refused'
    ? `refused: ${row.message}`
    : `${row.created}, re-read as ${row.get} and as ${row.foreign} from the other directory, listed under ${row.listed.join(' and ') || 'no directory'}`);
  return [`OpenCode ${version}: a parentless root naming the serving directory lands in ${where(seen['root-alpha'])}`,
    `a parentless root naming a directory neither the server nor the caller runs in lands in ${where(seen['root-beta'])}`,
    `a create with a parent that names that directory lands in ${where(seen['child-beta'])}`,
    `a parentless root naming a path that does not exist is ${where(seen['root-absent'])}`,
    `the named path ${seen['root-absent'].onDisk ? 'now exists' : 'still does not exist'} afterwards`].join('; ');
}

// The answers the guide states. A host that changes one fails the probe, naming the behaviour that moved.
export function check(seen) {
  assert.equal(seen['root-alpha'].outcome, 'created', `a parentless root naming the serving directory was refused: ${seen['root-alpha'].message}`);
  assert.deepEqual([seen['root-alpha'].created, seen['root-alpha'].get, seen['root-alpha'].listed], ['alpha', 'alpha', ['alpha']],
    'a parentless root no longer starts in the directory it names');
  assert.equal(seen['root-beta'].outcome, 'created',
    `a parentless root naming a directory the caller is not running in was refused: ${seen['root-beta'].message}`);
  // The whole reading: a caller running elsewhere names a directory, and the host puts the root there, by its own
  // later account and in that directory's own session list, not only in the answer to the create.
  assert.deepEqual([seen['root-beta'].created, seen['root-beta'].get, seen['root-beta'].listed], ['beta', 'beta', ['beta']],
    'a parentless root no longer starts in a directory the caller is not running in');
  assert.equal(seen['root-beta'].foreign, 'beta', 'the root reads back differently depending on the asking directory');
  assert.equal(seen['child-beta'].outcome, 'created', `a create with a parent was refused: ${seen['child-beta'].message}`);
  // The handler drops `location` whenever `parentID` is present, so the child must inherit the parent's directory.
  assert.deepEqual([seen['child-beta'].created, seen['child-beta'].get, seen['child-beta'].listed], ['alpha', 'alpha', ['alpha']],
    'a create with a parent no longer drops the directory it names');
  // 2.6.7 keeps a Session.FolderNotFoundError but does not raise it here: a parentless create takes a path that does
  // not exist, files the session under it, and creates nothing. A caller that names a directory must check it itself.
  assert.equal(seen['root-absent'].outcome, 'created', 'a parentless root naming a path that does not exist is now refused');
  assert.deepEqual([seen['root-absent'].created, seen['root-absent'].get], ['absent', 'absent'],
    'a parentless root naming a path that does not exist no longer lands on that path');
  assert.equal(seen['root-absent'].onDisk, false, 'the host now creates the directory a parentless create names');
}

async function until(fn, tries = 600) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const value = fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error('probe timeout');
}

async function trial(base) {
  const project = stage('fixture', () => prepare(base));
  const host = await stage('host', () => startHost(project.alpha, project.env));
  try {
    let out = '';
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => (out += chunk));
    const url = await stage('host', () => until(() => out.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0]));
    const password = await stage('host', () => until(() => out.match(/server password (\S+)\n/u)?.[1]));
    const call = async (directory, route, method, body) => {
      const response = await fetch(`${url}${route}`, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'content-type': 'application/json', 'x-opencode-directory': directory,
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      const payload = text ? JSON.parse(text) : null;
      if (!response.ok) throw new Error(`${response.status}: ${JSON.stringify(payload?.data ?? payload)}`);
      return payload?.data ?? payload;
    };
    const version = stage('host', () => cliVersion(execFileSync('opencode', ['--version'], { env: project.env, timeout: 45000, encoding: 'utf8' }).trim()));
    // The header names the directory the caller itself is working in, as a plugin's own client sends it; the body names
    // where the session should live. The probe's own cwd is neither, so no create here is at the caller's directory.
    const where = directory => (directory === project.alpha ? 'alpha' : directory === project.beta ? 'beta'
      : directory === project.absent ? 'absent' : directory ?? 'none');
    const listing = async directory => {
      const page = await call(project.alpha, `/api/session?directory=${encodeURIComponent(directory)}`, 'GET');
      return (Array.isArray(page) ? page : page?.sessions ?? []).map(each => each.id);
    };
    const rows = [];
    const create = async (name, body) => {
      const made = await call(project.alpha, '/api/session', 'POST', body).then(
        value => ({ value }), error => ({ error: String(error?.message ?? error) }));
      if (made.error) {
        rows.push({ name, error: made.error });
        return null;
      }
      const session = await call(project.alpha, `/api/session/${made.value.id}`, 'GET');
      // The same id asked for from the other directory: a location that came from the request header rather than the
      // session itself would answer differently here.
      const other = await call(project.beta, `/api/session/${made.value.id}`, 'GET');
      // Each directory's own session list, filtered by exact absolute path, so the answer rests on the host's index
      // of where sessions live and not on either response for this one session.
      const lists = await Promise.all([project.alpha, project.beta, project.absent].map(listing));
      const listed = ['alpha', 'beta', 'absent'].filter((label, index) => lists[index].includes(made.value.id));
      rows.push({ name, at: where(made.value.location?.directory), get: where(session.location?.directory),
        foreign: where(other.location?.directory), listed, parentID: session.parentID ?? null,
        ...(name === 'root-absent' ? { onDisk: existsSync(project.absent) } : {}) });
      return made.value;
    };
    const root = await stage('root-alpha', () => create('root-alpha', { title: 'Alpha root', location: { directory: project.alpha } }));
    await stage('root-beta', () => create('root-beta', { title: 'Beta root', location: { directory: project.beta } }));
    await stage('child-beta', () => create('child-beta', { title: 'Beta child', parentID: root.id, location: { directory: project.beta } }));
    await stage('root-absent', () => create('root-absent', { title: 'Absent root', location: { directory: project.absent } }));
    return { version, rows };
  } finally {
    await stopHost(host).catch(() => undefined);
  }
}

async function run() {
  const parent = realpathSync(tmpdir());
  checkParents(parent);
  const base = mkdtempSync(path.join(parent, 'aidrian-foreign-root-'));
  try {
    const { version, rows } = await trial(base);
    const seen = observations(rows);
    console.log(JSON.stringify(seen, null, 2));
    console.log(report(version, seen));
    check(seen);
  } catch (error) {
    console.error(`foreign root proof failed at ${failedStage(error) ?? 'an unnamed stage'}.`);
    process.exitCode = 1;
    throw error;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

if (isProofEntry(import.meta)) await run();
