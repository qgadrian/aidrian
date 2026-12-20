import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { installWithAgents } from './opencode-design-import-proof.mjs';

export function installForReadOnlyProof(project, agent) {
  // HOME is the checkout. Keep npm's cache in the disposable parent.
  project.env.npm_config_cache = project.file('../npm-cache');
  return installWithAgents(project, [agent]);
}

export function fixtureVerifier({ file, run }) {
  const paths = ['--', '.', ':!cache/', ':!data/', ':!state/', ':(exclude,glob).bun-*.node', ':(exclude,glob).bun-*.dylib'];
  const status = () => run('git', 'status', '--porcelain', '-uall', '--ignored', ...paths);
  const before = status();
  const history = run('git', 'rev-list', '--all', '--reflog');
  // Status cannot distinguish edits to files that were already untracked.
  const names = run('git', 'ls-files', '-z', '--cached', '--others', ...paths).split('\0').filter(Boolean);
  const entries = names.map(name => {
    const path = file(name);
    const stat = lstatSync(path);
    assert.ok(stat.isSymbolicLink() || stat.isFile(), name);
    return { name, path, mode: stat.mode, bytes: stat.isSymbolicLink() ? null : readFileSync(path),
      target: stat.isSymbolicLink() ? readlinkSync(path) : null };
  });
  return () => {
    assert.equal(status(), before, 'Project status changed');
    assert.equal(run('git', 'rev-list', '--all', '--reflog'), history);
    assert.equal(run('git', 'remote'), '');
    assert.equal(readlinkSync(file('bin/node')), process.execPath);
    for (const { name, path, mode, bytes, target } of entries) {
      assert.equal(lstatSync(path).mode, mode, name);
      if (target !== null) assert.equal(readlinkSync(path), target, name);
      else assert.ok(readFileSync(path).equals(bytes), `Fixture changed: ${name}`);
    }
  };
}
