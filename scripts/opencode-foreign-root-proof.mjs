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

// `alpha` is the main checkout the host serves, and `beta` a linked Git worktree of it, which is the directory class
// the host is documented to collapse into the main checkout for a create that names a parent. Two unrelated
// repositories would leave that one case unread, so the foreign directory here is the harder one on purpose.
// `absent` is a path inside `beta` that does not exist, `outside` a real directory in no repository at all, and
// `deep` a path under `outside` whose own parent is missing too. The probe runs in none of them.
export function prepare(base) {
  const env = { PATH: process.env.PATH, HOME: base, TMPDIR: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    XDG_CONFIG_HOME: path.join(base, 'config'), XDG_CACHE_HOME: path.join(base, 'cache'),
    XDG_DATA_HOME: path.join(base, 'data'), XDG_STATE_HOME: path.join(base, 'state'),
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  const alpha = path.join(base, 'alpha');
  const beta = path.join(base, 'beta');
  const outside = path.join(base, 'outside');
  mkdirSync(alpha);
  mkdirSync(outside);
  const git = (...args) => execFileSync('git', args, { cwd: alpha, env, timeout: 45000 });
  git('init', '-q', '-b', 'main', alpha);
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  git('worktree', 'add', '-q', '-b', 'task', beta);
  for (const dir of [alpha, beta]) {
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json' }));
  }
  return { alpha, beta, outside, absent: path.join(beta, 'absent'), deep: path.join(outside, 'absent', 'deeper'), env };
}

// Each row is one create and what three independent reads said about it afterwards, so no answer rests on the create
// response alone. `get` is the discriminating one: it re-reads the session by id with the *caller's own* directory in
// the header, so a location the host took from the request header rather than from the session would answer with the
// caller's directory here. `foreign` repeats that read with another directory in the header, and `listed` names the
// directories whose own session list returns it, which the probe measures by asking each of them in turn: a session
// appearing under exactly one of three disjoint paths is the filter behaving as an exact-path match, whatever the
// route's description says.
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

// Every row the probe records, and the directory each is expected to land in: `root-alpha` the main checkout the
// server serves, `root-beta` the linked worktree the caller does not run in, `child-beta` the same worktree named on
// a create that also names a parent, and the last three paths that do not exist, inside the worktree, in no
// repository at all, and under a parent that is missing too.
// `onDisk` is whether the path that create *named* exists once every read above it has been made, which for
// `child-beta` is the worktree it named and not the checkout it landed in.
export const ROWS = [['root-alpha', 'alpha', true], ['root-beta', 'beta', true], ['child-beta', 'alpha', true],
  ['root-absent', 'absent', false], ['root-outside', 'outside', true], ['root-deep', 'deep', false]];

export function report(version, seen) {
  const where = name => {
    const row = seen[name];
    if (row === undefined) return 'not reached';
    if (row.outcome === 'refused') return `refused: ${row.message}`;
    return `${row.created}, re-read as ${row.get} with the caller's own directory in the header and as ${row.foreign}`
      + ` with another, listed under ${row.listed.join(' and ') || 'no directory'}`;
  };
  const gone = (name, what) => `${what} ${seen[name]?.onDisk === false ? 'still does not exist'
    : seen[name]?.onDisk === true ? 'now exists' : 'was not measured'}`;
  return [`OpenCode ${version}: a parentless root naming the serving directory lands in ${where('root-alpha')}`,
    `a parentless root naming a linked worktree neither the server nor the caller runs in lands in ${where('root-beta')}`,
    `a create naming that worktree with a parent lands in ${where('child-beta')}`,
    `a parentless root naming a path inside it that does not exist is ${where('root-absent')}`,
    `one naming a real directory in no repository is ${where('root-outside')}`,
    `one naming a path whose parent is missing too is ${where('root-deep')}`,
    `afterwards ${gone('root-absent', 'the path inside the worktree')}, ${gone('root-deep', 'the one whose parent is missing')}`
      + ` and ${gone('root-outside', 'the real directory the fixture made')}`].join('; ');
}

// The answers the guide states. A host that changes one fails the probe, naming the behaviour that moved. Every
// recorded answer is held here: a value the probe prints but never asserts is a host change nobody would notice.
export function check(seen) {
  for (const [name, directory, exists] of ROWS) {
    const row = seen[name];
    assert.notEqual(row, undefined, `${name}: the probe never reached this create`);
    assert.equal(row.outcome, 'created', `${name}: the create was refused: ${row.message}`);
    assert.equal(row.created, directory, `${name}: the create answered ${row.created} rather than ${directory}`);
    // The discriminating read: the caller's own directory is in the header, so a location taken from the request
    // rather than from the session would answer with the caller's directory instead.
    assert.equal(row.get, directory, `${name}: re-reading the session by id answered ${row.get} rather than ${directory}`);
    // The same id from another directory must answer the same, or the location is the asker's and not the session's.
    assert.equal(row.foreign, row.get, `${name}: the session reads back as ${row.foreign} from another directory and ${row.get} from the caller's`);
    // Exactly one directory's own list, which is both "filed where it says" and "filed somewhere at all": a host
    // that echoed the location and indexed the session nowhere would otherwise pass.
    assert.deepEqual(row.listed, [directory], `${name}: the session is listed under ${row.listed.join(' and ') || 'no directory'} rather than ${directory}`);
    // 2.6.7 keeps a Session.FolderNotFoundError but raises it on none of these: a parentless create takes a path that
    // does not exist, files the session under it, and creates nothing, inside a checkout or outside every one. An
    // unmeasured value fails here rather than reading as an absence.
    assert.equal(row.onDisk, exists, `${name}: the path the create named ${row.onDisk === undefined ? 'was not measured' : row.onDisk ? 'exists' : 'does not exist'} afterwards`);
  }
  // A root has no parent and a child has one. Without this, "a parented create drops the named location" cannot be
  // told apart from "this create lost its parent too and fell back to the server's own directory": both land in alpha.
  for (const name of ['root-alpha', 'root-beta', 'root-absent', 'root-outside', 'root-deep']) {
    assert.equal(seen[name].parentID, null, `${name}: a parentless create came back with parent ${seen[name].parentID}`);
  }
  assert.equal(typeof seen['child-beta'].parentID, 'string', 'child-beta: the create with a parent came back without one');
  assert.ok(seen['child-beta'].parentID.length > 0, 'child-beta: the create with a parent came back with an empty parent');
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
    const labels = { alpha: 'alpha', beta: 'beta', outside: 'outside', absent: 'absent', deep: 'deep' };
    const where = directory => Object.keys(labels).find(key => project[key] === directory) ?? directory ?? 'none';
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
      // The caller's own directory is in the header here, which is what makes this the discriminating read: a
      // location the host took from the request rather than from the session would answer `alpha`.
      const session = await call(project.alpha, `/api/session/${made.value.id}`, 'GET');
      // The same id asked for with another directory in the header, which must answer the same.
      const other = await call(project.beta, `/api/session/${made.value.id}`, 'GET');
      // Every directory this run names, each asked for its own sessions, so the answer rests on the host's index of
      // where sessions live and not on either response for this one session. A session that comes back under exactly
      // one of these disjoint paths is both filed where it says and filed somewhere at all.
      const places = Object.keys(labels);
      const lists = await Promise.all(places.map(key => listing(project[key])));
      const listed = places.filter((key, index) => lists[index].includes(made.value.id));
      // Whether the path this create named exists now, read after the create and every round-trip above it.
      const named = body.location?.directory;
      rows.push({ name, at: where(made.value.location?.directory), get: where(session.location?.directory),
        foreign: where(other.location?.directory), listed, parentID: session.parentID ?? null,
        ...(named === undefined ? {} : { onDisk: existsSync(named) }) });
      return made.value;
    };
    const root = await stage('root-alpha', () => create('root-alpha', { title: 'Alpha root', location: { directory: project.alpha } }));
    await stage('root-beta', () => create('root-beta', { title: 'Beta root', location: { directory: project.beta } }));
    // Only a create the host accepted has an id to parent to. A refused `root-alpha` would otherwise throw here, under
    // this stage's name, and the run would never reach report or check; the row says so instead.
    if (root === null) rows.push({ name: 'child-beta', error: 'not attempted: the host refused root-alpha' });
    else await stage('child-beta', () => create('child-beta', { title: 'Beta child', parentID: root.id, location: { directory: project.beta } }));
    await stage('root-absent', () => create('root-absent', { title: 'Absent root', location: { directory: project.absent } }));
    await stage('root-outside', () => create('root-outside', { title: 'Outside root', location: { directory: project.outside } }));
    await stage('root-deep', () => create('root-deep', { title: 'Deep root', location: { directory: project.deep } }));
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
