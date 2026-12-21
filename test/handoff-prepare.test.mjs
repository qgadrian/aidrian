import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { prepareCopy, withHome } from '../scripts/opencode-attended-proof.mjs';

function fixture(dir) {
  const { cli, env, file, sha, brief } = prepareCopy(dir);
  const options = { cwd: join(dir, 'writer'), env, encoding: 'utf8' };
  const copy = join(dir, 'probe-state', `continued-${sha}.md`);
  const args = [cli, 'handoff', 'prepare'];
  const run = (...files) => spawnSync(process.execPath, [...args, ...files], options);
  const start = () => promisify(execFile)(process.execPath, [...args, file], options);
  return { file, copy, sha, brief, run, start };
}

test('prepare-command prints only a quoted command for a checked brief and saves nothing', async () => {
  await withHome(realpathSync(tmpdir()), root => {
    const dir = join(root, "writer's state");
    const { cli, env, file, sha } = prepareCopy(dir);
    const show = () => spawnSync(process.execPath, [cli, 'handoff', 'prepare-command', file],
      { cwd: join(dir, 'writer'), env, encoding: 'utf8' });
    const result = show();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `aidrian handoff prepare '${file.replaceAll("'", "'\\''")}'\n`);
    assert.equal(existsSync(join(dir, 'probe-state', `continued-${sha}.md`)), false);
    writeFileSync(file, 'changed');
    const stale = show();
    assert.equal(stale.status, 2);
    assert.equal(stale.stdout, '');
  });
});

test('prepare selects the explicit older checked brief and prints only attended instructions', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const { file, copy, sha, brief, run } = fixture(join(dir, "writer's state"));
    utimesSync(file, 1, 1);
    writeFileSync(join(dirname(file), '2026-12-20-newer.md'), 'unchecked');
    const result = run(file);
    assert.equal(result.status, 0, result.stderr);
    const guidance = 'Stop on failure or incomplete output. Review its printed output before sharing.';
    assert.ok(result.stdout.includes(` ${sha}\n${guidance}\n`));
    assert.ok(result.stdout.includes(`aidrian handoff verify '${copy.replaceAll("'", "'\\''")}' ${sha}\n`));
    assert.ok(result.stdout.endsWith(`Run session-continue --checked ${sha}\n`));
    assert.ok(!result.stdout.includes('disposable-delivery'));
    assert.equal(readFileSync(copy, 'utf8'), brief);
    assert.equal(statSync(copy).mode & 0o777, 0o600);
    const retry = run(file);
    assert.equal(retry.status, 2);
    assert.equal(retry.stdout, '');
    assert.ok(retry.stderr.includes(` ${sha}\n${guidance}\n`));
    assert.ok(retry.stderr.includes(`\naidrian handoff verify '${copy.replaceAll("'", "'\\''")}' ${sha}\n`));
    assert.doesNotMatch(retry.stderr, /session-continue|--checked|disposable-delivery/u);
    assert.equal(readFileSync(copy, 'utf8'), brief);
  });
});

test('prepare refuses recovery for identical bytes accessible to group or others', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const { file, copy, brief, run } = fixture(dir);
    writeFileSync(copy, brief);
    for (const mode of [0o666, 0o640, 0o604]) {
      chmodSync(copy, mode);
      const result = run(file);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.doesNotMatch(result.stderr, /handoff verify|session-continue|--checked|disposable-delivery/u);
      assert.equal(statSync(copy).mode & 0o777, mode);
      assert.equal(readFileSync(copy, 'utf8'), brief);
    }
  });
});

test('no recovery command for a partial copy, a symlink or a changed source', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const { file, copy, brief, run } = fixture(dir);
    function refuses() {
      const result = run(file);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.doesNotMatch(result.stderr, /handoff verify|session-continue|--checked|disposable-delivery/u);
    }
    writeFileSync(copy, 'partial');
    refuses();
    assert.equal(readFileSync(copy, 'utf8'), 'partial');
    renameSync(copy, `${copy}.partial`);
    symlinkSync(file, copy);
    refuses();
    assert.equal(realpathSync(copy), file);
    renameSync(copy, `${copy}.link`);
    writeFileSync(copy, brief);
    writeFileSync(file, 'changed');
    refuses();
    assert.equal(readFileSync(copy, 'utf8'), brief);
  });
});

test('prepare refuses wrong arguments, another root, aliases, changed bytes and stale checks without fallback', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const { file, copy, run, brief } = fixture(join(dir, 'first'));
    const other = fixture(join(dir, 'second'));
    const alias = join(dir, 'alias');
    symlinkSync(dirname(file), alias);
    const outside = join(dir, basename(file));
    writeFileSync(outside, brief);
    function refuses(...args) {
      const result = run(...args);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(existsSync(copy), false);
      assert.equal(existsSync(other.copy), false);
    }
    for (const args of [[], [file, file], [file, '--route', 'clear'], [file, '--prior', file],
      [dirname(file)], [outside], [other.file], [join(alias, basename(file))]]) refuses(...args);
    writeFileSync(file, 'changed');
    refuses(file);
    writeFileSync(file, brief);
    const stamp = join(dirname(file), '.continue', `checked-${basename(file)}.json`);
    const original = readFileSync(stamp);
    writeFileSync(stamp, JSON.stringify({ sha256: other.sha, at: 1 }));
    refuses(file);
    writeFileSync(stamp, original);
    renameSync(file, `${file}.saved`);
    symlinkSync(outside, file);
    refuses(file);
  });
});

function assertTrustRefusal({ run, file, copy }) {
  const result = run(file);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /session-continue|--checked/u);
  assert.equal(existsSync(copy), false);
}

test('prepare refuses a checked brief in world-writable project state', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const checked = fixture(dir);
    const state = dirname(checked.copy);
    const mode = statSync(state).mode & 0o7777;
    try {
      chmodSync(state, mode | 0o002);
      assertTrustRefusal(checked);
    } finally {
      chmodSync(state, mode);
    }
  });
});

test('prepare refuses a symlinked .continue directory even with the original check stamp', async () => {
  await withHome(realpathSync(tmpdir()), dir => {
    const checked = fixture(dir);
    const markers = join(dirname(checked.file), '.continue');
    const target = join(dir, 'original-markers');
    renameSync(markers, target);
    symlinkSync(target, markers, 'dir');
    assertTrustRefusal(checked);
  });
});

test('concurrent preparations have one winner and leave the verified bytes intact', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const { start, copy, brief } = fixture(dir);
    const results = await Promise.allSettled([start(), start()]);
    assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    const loser = results.find(result => result.status === 'rejected').reason;
    assert.equal(loser.code, 2);
    assert.equal(loser.stdout, '');
    assert.doesNotMatch(loser.stderr, /session-continue|--checked|disposable-delivery/u);
    assert.equal(readFileSync(copy, 'utf8'), brief);
  });
});
