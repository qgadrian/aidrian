import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { cliCall } from './cli-call.mjs';

const cli = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
const overlay = '.opencode/opencode.jsonc';
const servers = {
  ads: { command: ['node', 'server.js'] },
  analytics: { command: ['node', 'analytics.js', '--token={env:ANALYTICS_TOKEN}'] },
  database: { url: 'https://example.test/mcp' },
  staging: { url: 'https://staging.example.test/mcp' },
};

function fixture(t) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'aidrian-mcp-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  execFileSync('git', ['init', '-q', cwd]);
  mkdirSync(path.join(cwd, '.aidrian'));
  const put = (file, value) => writeFileSync(path.join(cwd, file), `${JSON.stringify(value, null, 2)}\n`);
  const get = (file) => readFileSync(path.join(cwd, file), 'utf8');
  const run = (...args) => cliCall(['mcp', ...args], { cwd });
  put('.aidrian/mcp.json', { servers });
  return { cwd, put, get, run };
}

test('generates native files, preserves legacy project config, and removes stale generated entries', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  put('opencode.json', { mcp: { sentry: { type: 'remote', url: 'https://sentry.example.test', enabled: true } } });
  const original = get('opencode.json');
  const targets = ['--claude', '--opencode'];
  assert.match((await cliCall(['--help'], { cwd })).stdout, /aidrian mcp preview/);
  assert.equal((await run('sync', ...targets, '--check')).status, 1);
  assert.match((await run('sync', ...targets, '--dry-run')).stdout, /would update/);
  assert.throws(() => get('.mcp.json'), { code: 'ENOENT' });
  execFileSync(cli, ['mcp', 'sync', ...targets], { cwd: path.join(cwd, '.aidrian') });
  const claude = JSON.parse(get('.mcp.json')).mcpServers;
  const opencode = JSON.parse(get(overlay).split('\n').slice(1).join('\n')).mcp.servers;
  assert.deepEqual(claude.analytics, {
    type: 'stdio', command: 'node', args: ['analytics.js', '--token=${ANALYTICS_TOKEN}'],
  });
  assert.deepEqual(opencode.analytics, {
    type: 'local', command: ['node', 'analytics.js', '--token={env:ANALYTICS_TOKEN}'],
  });
  assert.equal(claude.database.type, 'http');
  assert.equal(opencode.database.type, 'remote');
  assert.equal(get('opencode.json'), original);
  assert.match((await run('sync', ...targets)).stdout, /up to date/);
  put('.aidrian/mcp.json', { servers: { ads: servers.ads } });
  assert.equal((await run('sync', ...targets, '--check')).status, 1);
  assert.equal((await run('sync', ...targets)).status, 0);
  assert.deepEqual(Object.keys(JSON.parse(get('.mcp.json')).mcpServers), ['ads']);
  assert.doesNotMatch(get(overlay), /analytics/);
});

test('omits disabled servers in Claude Code and keeps them disabled in OpenCode', async (t) => {
  const { put, get, run } = fixture(t);
  const targets = ['--claude', '--opencode'];
  const manifest = { servers: {
    ads: { ...servers.ads, disabled: true },
    database: { ...servers.database, disabled: true },
    staging: { ...servers.staging, disabled: false },
  } };
  put('.aidrian/mcp.json', manifest);
  const result = await run('sync', ...targets);
  assert.equal(result.status, 0, result.stderr);
  const claude = JSON.parse(get('.mcp.json')).mcpServers;
  assert.deepEqual(claude, { staging: { type: 'http', url: servers.staging.url } });
  const opencode = JSON.parse(get(overlay).split('\n').slice(1).join('\n')).mcp.servers;
  assert.deepEqual(opencode, {
    ads: { type: 'local', command: servers.ads.command, disabled: true },
    database: { type: 'remote', url: servers.database.url, disabled: true },
    staging: { type: 'remote', url: servers.staging.url },
  });
  assert.equal((await run('sync', ...targets, '--check')).status, 0);
  const preview = await run('preview');
  assert.match(preview.stdout, /ads: .*disabled as set in the manifest/);
  assert.match(preview.stdout, /database: .*disabled as set in the manifest/);
  manifest.servers.ads.disabled = false;
  put('.aidrian/mcp.json', manifest);
  assert.equal((await run('sync', ...targets)).status, 0);
  assert.deepEqual(JSON.parse(get('.mcp.json')).mcpServers.ads, { type: 'stdio', command: 'node', args: ['server.js'] });
  assert.doesNotMatch(get(overlay), /"ads": \{[^}]*"disabled"/s);
  manifest.servers.ads.disabled = 'true';
  put('.aidrian/mcp.json', manifest);
  const invalid = await run('sync', ...targets);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /ads requires a boolean disabled/);
});

test('emits pre-registered OAuth settings and respects OpenCode-only servers', async (t) => {
  const { put, get, run } = fixture(t);
  const targets = ['--claude', '--opencode'];
  const opencodeOAuth = {
    client_id: '{env:MCP_CLIENT_ID}',
    client_secret: '{env:MCP_CLIENT_SECRET}',
    callback_port: 19876,
    redirect_uri: 'http://127.0.0.1:19876/callback',
  };
  const database = { ...servers.database, opencodeOAuth };
  const serversWithOAuth = { database, staging: { ...servers.staging, opencodeOAuth, opencodeOnly: true } };
  put('.aidrian/mcp.json', { servers: serversWithOAuth });
  const result = await run('sync', ...targets);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(get('.mcp.json')).mcpServers, { database: { type: 'http', url: database.url } });
  const opencode = JSON.parse(get(overlay).split('\n').slice(1).join('\n')).mcp.servers;
  assert.deepEqual(opencode.database, { type: 'remote', url: database.url, oauth: opencodeOAuth });
  assert.deepEqual(opencode.staging, { type: 'remote', url: servers.staging.url, oauth: opencodeOAuth });
  const preview = await run('preview');
  assert.match(preview.stdout, /database: equivalent definitions; OpenCode-specific settings match the manifest/);
  assert.match(preview.stdout, /staging: .*OpenCode-only as set in the manifest/);
  for (const redirect of ['http://example.test:19876/callback', 'http://127.0.0.1:19876/callback#', ' http://127.0.0.1:19876/callback']) {
    database.opencodeOAuth.redirect_uri = redirect;
    put('.aidrian/mcp.json', { servers: serversWithOAuth });
    assert.match((await run('sync', ...targets)).stderr, /matching HTTP loopback redirect URI/);
  }
  database.opencodeOAuth.redirect_uri = 'http://127.0.0.1:19876/callback';
  database.opencodeOAuth.client_secret = 'literal-test-secret';
  put('.aidrian/mcp.json', { servers: serversWithOAuth });
  const invalid = await run('sync', ...targets);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /environment-backed client credentials/);
  assert.doesNotMatch(invalid.stderr, /literal-test-secret/);
});

test('previews equivalents, conflicts and possible aliases without disclosing definitions', async (t) => {
  const { cwd, put, run } = fixture(t);
  put('.mcp.json', { mcpServers: {
    ads: { command: 'node', args: ['server.js'] },
    database: { type: 'http', url: 'https://example.test/mcp' },
  } });
  put('opencode.json', { mcp: {
    ads: { type: 'local', command: ['node', 'server.js'], enabled: true },
    database: { type: 'remote', url: 'https://different.example.test' },
    alias: { type: 'remote', url: 'https://example.test/mcp' },
  } });
  const result = await run('preview');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /ads: equivalent/);
  assert.match(result.stdout, /database: review conflicting/);
  assert.match(result.stdout, /database and alias: possible duplicate/);
  assert.doesNotMatch(result.stdout, /example\.test|server\.js/);
  writeFileSync(path.join(cwd, '.aidrian/mcp.json'), '{"servers":');
  const invalid = await run('preview');
  assert.equal(invalid.status, 0);
  assert.match(invalid.stderr, /Cannot validate the MCP manifest/);
  assert.equal(invalid.stdout, result.stdout);
});

test('adopts Claude only when definitions match and preflights both targets before writing', async (t) => {
  const { put, get, run } = fixture(t);
  put('.aidrian/mcp.json', { servers: { ads: servers.ads } });
  put('.mcp.json', { mcpServers: { ads: { command: 'node', args: ['server.js'] } } });
  const original = get('.mcp.json');
  assert.match((await run('sync', '--claude')).stderr, /hand-written/);
  put('opencode.json', { mcp: { ads: { type: 'local', command: ['node', 'server.js'] } } });
  const targets = ['--claude', '--opencode', '--adopt-claude'];
  assert.match((await run('sync', ...targets)).stderr, /opencode.json.*ads/);
  assert.equal(get('.mcp.json'), original);
  put('opencode.json', {});
  assert.equal((await run('sync', ...targets, '--dry-run')).status, 0);
  assert.equal(get('.mcp.json'), original);
  assert.equal((await run('sync', ...targets)).status, 0);
  assert.match(get('.mcp.json'), /Generated by aidrian/);
  put('.mcp.json', { mcpServers: { ads: { command: 'other' } } });
  assert.match((await run('sync', ...targets)).stderr, /cannot adopt.*ads/);
});

test('sync writes only within the linked worktree', async (t) => {
  const { cwd, get } = fixture(t);
  const worktree = path.join(cwd, 'linked');
  execFileSync('git', ['add', '.aidrian/mcp.json'], { cwd });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture'], { cwd });
  execFileSync('git', ['worktree', 'add', '-q', '--detach', worktree, 'HEAD'], { cwd });
  const result = await cliCall(['mcp', 'sync', '--claude', '--opencode'], { cwd: worktree });
  assert.equal(result.status, 0, result.stderr);
  assert.match(get('linked/.mcp.json'), /Generated by aidrian/);
  assert.match(get(`linked/${overlay}`), /Generated by aidrian/);
  assert.throws(() => get('.mcp.json'), { code: 'ENOENT' });
  assert.throws(() => get(overlay), { code: 'ENOENT' });
});

test('rejects hand-written overlays and reports invalid manifest values without echoing them', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  mkdirSync(path.join(cwd, '.opencode'));
  put(overlay, { model: 'existing/model' });
  const original = get(overlay);
  assert.match((await run('sync', '--opencode')).stderr, /hand-written/);
  assert.equal(get(overlay), original);
  put('.aidrian/mcp.json', { servers: { ads: { url: 'https://literal-secret@example.test/mcp' } } });
  const result = await run('sync', '--claude');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ads requires/);
  assert.doesNotMatch(result.stderr, /literal-secret/);
});

test('reads the manifest from a relocated project folder', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  mkdirSync(path.join(cwd, 'config', 'harness'), { recursive: true });
  put('.aidrian.json', { dir: 'config/harness' });
  put('config/harness/mcp.json', { servers: { onlyRelocated: servers.ads } });
  assert.equal((await run('sync', '--claude')).status, 0);
  assert.deepEqual(Object.keys(JSON.parse(get('.mcp.json')).mcpServers), ['onlyRelocated']);
});

test('preserves static headers and only disables OAuth for explicit header authentication', async (t) => {
  const { put, get, run } = fixture(t);
  const protocol = { url: 'https://example.test/mcp', headers: { 'X-Version': 'stable' } };
  put('.aidrian/mcp.json', { servers: {
    protocol,
    token: { ...protocol, auth: 'headers', headers: { ...protocol.headers, Authorization: 'Bearer {env:API_TOKEN}' } },
    cookie: { ...protocol, auth: 'headers', headers: { Cookie: 'session={env:SESSION_ID}; other={env:OTHER_ID}' } },
  } });
  assert.equal((await run('sync', '--claude', '--opencode')).status, 0);
  const claude = JSON.parse(get('.mcp.json')).mcpServers;
  const opencode = JSON.parse(get(overlay).split('\n').slice(1).join('\n')).mcp.servers;
  assert.equal(claude.token.headers.Authorization, 'Bearer ${API_TOKEN}');
  assert.equal(opencode.token.headers.Authorization, 'Bearer {env:API_TOKEN}');
  assert.equal(opencode.token.headers['X-Version'], 'stable');
  assert.equal(opencode.token.oauth, false);
  assert.equal(Object.hasOwn(opencode.protocol, 'oauth'), false);
  assert.equal(claude.cookie.headers.Cookie, 'session=${SESSION_ID}; other=${OTHER_ID}');
  assert.equal(opencode.cookie.headers.Cookie, 'session={env:SESSION_ID}; other={env:OTHER_ID}');
  const preview = (await run('preview')).stdout;
  assert.match(preview, /token: equivalent definitions; OpenCode uses header authentication/);
  assert.match(preview, /cookie: equivalent definitions; OpenCode uses header authentication/);

  put('.aidrian/mcp.json', { servers: { token: {
    ...protocol,
    headers: { AUTHORIZATION: 'Bearer literal-secret' },
  } } });
  const rejected = await run('sync', '--claude', '--opencode');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /credential headers must use/);
  assert.doesNotMatch(rejected.stderr, /literal-secret/);
  assert.deepEqual(JSON.parse(get('.mcp.json')).mcpServers, claude);
  put('.aidrian/mcp.json', { servers: { cookie: {
    ...protocol,
    headers: { Cookie: 'session={env:SESSION_ID}; other=literal-secret' },
  } } });
  assert.match((await run('sync', '--claude')).stderr, /credential headers must use/);
});

test('preview distinguishes valid host-specific environment syntax from literal lookalikes', async (t) => {
  const { put, run } = fixture(t);
  const claudeEntry = (arg) => ({ command: 'node', args: [arg] });
  const opencodeEntry = { type: 'local', command: ['node', 'prefix-{env:VAR}'] };
  put('.mcp.json', { mcpServers: {
    portable: claudeEntry('prefix-${VAR}'),
    ambiguous: claudeEntry('prefix-{env:VAR}'),
    fallback: claudeEntry('prefix-${VAR:-default}'),
  } });
  put('opencode.json', { mcp: { portable: opencodeEntry, ambiguous: opencodeEntry, fallback: opencodeEntry } });
  const result = await run('preview');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /portable: equivalent/);
  assert.match(result.stdout, /ambiguous: review unsupported/);
  assert.match(result.stdout, /fallback: review unsupported/);
});

test('imports Claude project servers without changing either client, then sync adopts the original definitions', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  mkdirSync(path.join(cwd, 'config', 'harness'), { recursive: true });
  put('.aidrian.json', { dir: 'config/harness' });
  const destination = 'config/harness/mcp.json';
  put('.mcp.json', { mcpServers: {
    'google-ads': { command: 'npx', args: ['google-ads-example'] },
    posthog: { type: 'stdio', command: 'node', args: ['posthog.mjs', '--token=${ANALYTICS_TOKEN}'], env: { REGION: '${ANALYTICS_REGION}' } },
    supabase: { type: 'http', url: 'https://example.test/mcp' },
    'supabase-staging': { type: 'streamable-http', url: 'https://example.test/mcp?ref=${PROJECT_REF}', headers: {
      Authorization: 'Bearer ${STAGING_TOKEN}', 'X-Version': 'stable',
    } },
  } });
  put('opencode.json', { mcp: { sentry: { type: 'remote', url: 'https://sentry.example.test' } } });
  const claude = get('.mcp.json');
  const opencode = get('opencode.json');

  const preview = await run('init', '--from', 'claude', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /would create.*google-ads, posthog, supabase, supabase-staging/);
  assert.match(preview.stdout, /review HTTP authentication for supabase-staging/);
  assert.doesNotMatch(preview.stdout, /sentry|example\.test|ANALYTICS_TOKEN/);
  assert.throws(() => get(destination), { code: 'ENOENT' });

  const init = await run('init', '--from', 'claude');
  assert.equal(init.status, 0, init.stderr);
  const manifest = get(destination);
  const imported = JSON.parse(manifest).servers;
  assert.deepEqual(imported.posthog, {
    command: ['node', 'posthog.mjs', '--token={env:ANALYTICS_TOKEN}'], env: { REGION: '{env:ANALYTICS_REGION}' },
  });
  assert.deepEqual(imported['supabase-staging'], {
    url: 'https://example.test/mcp?ref={env:PROJECT_REF}',
    headers: { Authorization: 'Bearer {env:STAGING_TOKEN}', 'X-Version': 'stable' },
  });
  assert.equal(get('.mcp.json'), claude);
  assert.equal(get('opencode.json'), opencode);
  assert.throws(() => get(overlay), { code: 'ENOENT' });
  assert.match((await run('init', '--from', 'claude')).stderr, /already exists/);
  assert.equal(get(destination), manifest);

  imported['supabase-staging'].auth = 'headers';
  put(destination, { servers: imported });
  const synced = await run('sync', '--claude', '--opencode', '--adopt-claude');
  assert.equal(synced.status, 0, synced.stderr);
  assert.equal((await run('sync', '--claude', '--opencode', '--check')).status, 0);
  const { mcp: { servers: generated } } = JSON.parse(get(overlay).split('\n').slice(1).join('\n'));
  assert.equal(generated['supabase-staging'].oauth, false);
  assert.equal(Object.hasOwn(generated.supabase, 'oauth'), false);
  assert.equal(get('opencode.json'), opencode);
});

// The shared checkout write (lib/checkout-writes.mjs writeText) re-reads the file it is about to replace and refuses
// when its text changed since the command read it, so a sync never overwrites another writer's file.
test('sync refuses a generated file that changed between the read and the rename', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  put('.aidrian/mcp.json', { servers: { ads: servers.ads } });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const before = get(overlay);
  const saved = fs.readFileSync;
  t.after(() => {
    fs.readFileSync = saved;
    syncBuiltinESMExports();
  });
  let reads = 0;
  // The first read of the overlay is the one that gives `current`; another writer lands right after it.
  fs.readFileSync = function readFileSync(file, ...rest) {
    const text = saved.call(this, file, ...rest);
    if (typeof file === 'string' && file.endsWith(path.join(cwd, overlay)) && (reads += 1) === 1) {
      writeFileSync(file, `${text}// another writer\n`);
    }
    return text;
  };
  syncBuiltinESMExports();
  put('.aidrian/mcp.json', { servers: { ads: servers.ads, database: servers.database } });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /update failed \(file changed or could not be read\)/);
  assert.equal(get(overlay), `${before}// another writer\n`);
  assert.doesNotMatch(get(overlay), /database/);
});

test('init refuses unsupported sources, missing files, literal credentials, and existing manifest links', async (t) => {
  const { cwd, put, get, run } = fixture(t);
  mkdirSync(path.join(cwd, 'mcp'));
  put('.aidrian.json', { dir: 'mcp' });
  assert.equal((await run('init', '--from', 'opencode')).status, 1);
  assert.match((await run('init', '--from', 'claude')).stderr, /\.mcp\.json: not found/);
  put('.mcp.json', { mcpServers: {
    good: { command: 'node' },
    sse: { type: 'sse', url: 'https://example.test/sse' },
    fallback: { command: 'node', args: ['${VAR:-hidden-default}'] },
  } });
  const unsupported = await run('init', '--from', 'claude');
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /unsupported definitions \(fallback, sse\)/);
  assert.doesNotMatch(unsupported.stderr, /hidden-default|example\.test/);
  assert.throws(() => get('mcp/mcp.json'), { code: 'ENOENT' });

  put('.mcp.json', { mcpServers: {
    literal: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer literal-secret' } },
  } });
  const credentials = await run('init', '--from', 'claude', '--dry-run');
  assert.equal(credentials.status, 1);
  assert.match(credentials.stderr, /credential headers must use/);
  assert.doesNotMatch(credentials.stderr, /literal-secret/);
  assert.throws(() => get('mcp/mcp.json'), { code: 'ENOENT' });

  symlinkSync('missing.json', path.join(cwd, 'mcp/mcp.json'));
  assert.match((await run('init', '--from', 'claude')).stderr, /already exists/);
  assert.throws(() => get('mcp/missing.json'), { code: 'ENOENT' });
});
