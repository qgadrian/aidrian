// One exclusive checkout. The operator trusts its scripts; reinspection is not a sandbox.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const maxBytes = 16 << 20;

export function checkoutEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT'].includes(key)) {
      delete env[key];
    }
  }
  return env;
}

function segments(values) {
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(value) || seen.has(value.toLowerCase())) {
      throw new Error('Expected distinct literal path segments');
    }
    seen.add(value.toLowerCase());
  }
}

export function localePaths({ source, targets, namespaces, generated }) {
  if (!Array.isArray(targets) || !targets.length || !Array.isArray(namespaces) || !namespaces.length) {
    throw new Error('Expected targets and namespaces');
  }
  const locales = [source, ...targets];
  segments(locales);
  segments(namespaces);
  if (typeof generated !== 'string' || !/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.d\.ts$/.test(generated)) {
    throw new Error('Expected a relative generated declaration path');
  }
  return [...locales.flatMap(locale => namespaces.map(ns => `locales/${locale}/${ns}.json`)), generated];
}

function verifyCheckout({ cwd, branch, base }, paths) {
  if (!isAbsolute(cwd) || realpathSync(cwd) !== cwd || typeof branch !== 'string' ||
      !branch || branch.startsWith('refs/') || /^(main|master|HEAD|\(detached\))$/i.test(branch) || typeof base !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw new Error('Invalid checkout identity');
  const env = checkoutEnv();
  const git = (...args) => execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd, env, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 8 << 20, stdio: 'pipe',
  });
  if (git('rev-parse', '--show-toplevel') !== `${cwd}\n`) throw new Error('Expected worktree root');
  const remote = git('for-each-ref', '--format=%(symref)', 'refs/remotes/origin/HEAD');
  if (remote === `refs/remotes/origin/${branch}\n`) throw new Error('Default branch');

  const status = git('status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=none');
  const [oid, head, ...entries] = status.split('\0');
  if (oid !== `# branch.oid ${base}` || head !== `# branch.head ${branch}`) throw new Error('Branch or HEAD mismatch');
  const allowed = new Set(paths);
  for (const entry of entries) {
    if (!entry || entry.startsWith('# ')) continue;
    const fields = entry.split(' ');
    if (!entry.startsWith('1 .M ') || fields[4] !== fields[5] || !allowed.has(fields.slice(8).join(' '))) {
      throw new Error('Staged or unrelated workspace change');
    }
  }
  const tracked = git('ls-files', '-vz', '--stage', '--', ...paths);
  for (const record of tracked.split('\0')) {
    const match = /^H 100(?:644|755) [a-f0-9]+ 0\t(.+)$/.exec(record);
    if (match) allowed.delete(match[1]);
  }
  if (allowed.size) throw new Error('Expected tracked regular files');
}

function snapshot(spec) {
  const paths = localePaths(spec);
  verifyCheckout(spec, paths);
  const files = new Map();
  const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  for (const path of paths) {
    const file = join(spec.cwd, path);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file || stat.size > maxBytes) {
      throw new Error(`Unsafe file: ${path}`);
    }
    files.set(path, decoder.decode(readFileSync(file)));
  }
  return files;
}

export function inspectWorkspace(spec) {
  const files = snapshot(spec);
  files.delete(spec.generated);
  return files;
}

function unchanged(before, after) {
  if (!(before instanceof Map) || before.size !== after.size) throw new Error('Workspace scope changed');
  for (const [path, text] of after) {
    if (before.get(path) !== text) throw new Error(`Workspace changed: ${path}`);
  }
}

export function applyMessages(spec, before, changes) {
  const current = inspectWorkspace(spec);
  unchanged(before, current);
  if (!(changes instanceof Map)) throw new Error('Expected message map');
  for (const [path, text] of changes) {
    if (!current.has(path) || typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text) > maxBytes) {
      throw new Error('Invalid message change');
    }
  }
  for (const [path, text] of changes) writeFileSync(join(spec.cwd, path), text);
}

const audit = [process.execPath, 'scripts/i18n-audit.mjs', '--json'];
const generate = ['npm', 'run', 'i18n:gen-keys'];
const final = [generate, audit, ...['i18n:audit', 'check:i18n-keys', 'typecheck', 'lint'].map(name => ['npm', 'run', name])];

export function runChecks(spec, stage) {
  if (stage !== 'baseline' && stage !== 'final') throw new Error('Unknown check stage');
  const commands = stage === 'baseline' ? [audit] : final;
  const expected = snapshot(spec);
  let report;
  for (const command of commands) {
    const [program, ...args] = command;
    try {
      const output = execFileSync(program, args, {
        cwd: spec.cwd, env: checkoutEnv(), encoding: 'utf8', timeout: 300000, killSignal: 'SIGKILL',
        maxBuffer: maxBytes, stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (command === audit) report = output;
    } finally {
      const actual = snapshot(spec);
      if (command === generate) expected.set(spec.generated, actual.get(spec.generated));
      unchanged(expected, actual);
    }
  }
  return report;
}
