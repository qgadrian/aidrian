import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { manualHandoff } from '../plugins/aidrian-opencode-mod/manual-handoff.mjs';
import { prepareCopy, withHome } from '../scripts/opencode-attended-proof.mjs';

function fixture(dir, { sha, brief } = prepareCopy(dir)) {
  const state = join(dir, 'probe-state');
  const directory = join(dir, 'writer');
  const copy = join(state, `continued-${sha}.md`);
  const file = join(state, 'handoffs', '2026-12-19-roundtrip.md');
  const session = { id: 'ses_source', location: { directory } };
  const alerts = [];
  const dialog = { alert: value => alerts.push(value), confirm: () => false };
  const context = {
    options: { manualHandoff: { directory, state } }, location: { directory },
    data: { session: { get: () => session } },
    ui: { dialog, router: { current: () => ({ type: 'session', sessionID: session.id }) } },
  };
  let time = 0;
  const command = manualHandoff(context, () => directory, () => time);
  return { copy, session, dialog, alerts, command, file, brief, directory, sha, expire: () => { time = 60001; } };
}

test('explicit confirmation prepares only a local verified copy; no client or subprocess required', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const root = join(dir, "writer's folder");
    mkdirSync(root, { mode: 0o700 });
    const { copy, dialog, alerts, command, file, brief, directory, sha } = fixture(root);
    const verify = `aidrian handoff verify '${copy.replaceAll("'", "'\\''")}' ${sha}`;
    await command.run();
    assert.equal(existsSync(copy), false);
    const confirmations = [];
    dialog.confirm = async value => {
      confirmations.push(value.message);
      if (confirmations.length === 1) await command.run();
      return true;
    };
    await command.run();
    assert.equal(confirmations.length, 1);
    for (const value of [`Newest project brief: ${file}`, sha, copy, directory, 'Active session: ses_source']) {
      assert.ok(confirmations[0].includes(value));
      assert.ok(alerts[0].message.includes(value));
    }
    assert.equal(alerts[0].title, 'Local copy verified');
    const guidance = `Run locally:\n${verify}\nStop on failure or incomplete output. Review its printed output before sharing.`;
    assert.ok(alerts[0].message.includes(guidance));
    assert.match(alerts[0].message, /Stop on failure.*Review its printed output before sharing.*\nRun session-continue/u);
    assert.ok(alerts[0].message.includes(`Run session-continue --checked ${sha}\nNo prompt was sent.`));
    assert.equal(readFileSync(copy, 'utf8'), brief);
    assert.equal(statSync(copy).mode & 0o777, 0o600);
    await command.run();
    assert.equal(alerts.at(-1).title, 'Manual handoff stopped');
    assert.ok(alerts.at(-1).message.split('\n').includes(verify));
    assert.ok(alerts.at(-1).message.includes(guidance));
    assert.doesNotMatch(alerts.at(-1).message, /session-continue/u);
    chmodSync(copy, 0o644);
    await command.run();
    assert.doesNotMatch(alerts.at(-1).message, /handoff verify|session-continue/u);
    chmodSync(copy, 0o600);
    writeFileSync(copy, 'existing');
    await command.run();
    assert.equal(alerts.at(-1).title, 'Manual handoff stopped');
    assert.ok(!alerts.at(-1).message.includes('--checked'));
    assert.doesNotMatch(alerts.at(-1).message, /handoff verify/u);
    assert.equal(confirmations.length, 1);
    assert.equal(readFileSync(copy, 'utf8'), 'existing');
    assert.equal(readFileSync(file, 'utf8'), brief);
    assert.ok(!JSON.stringify([alerts, confirmations]).includes('disposable-delivery'));
  });
});

test('two active roots sharing state cannot both save the same confirmed copy', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const first = fixture(dir);
    const second = fixture(dir, first);
    second.session.id = 'ses_second';
    second.dialog.confirm = () => true;
    first.dialog.confirm = async () => { await second.command.run(); return true; };
    await first.command.run();
    assert.equal(second.alerts.at(-1).title, 'Local copy verified');
    assert.equal(first.alerts.at(-1).title, 'Manual handoff stopped');
    assert.match(first.alerts.at(-1).message, /aidrian handoff verify/u);
    assert.doesNotMatch(first.alerts.at(-1).message, /session-continue/u);
    assert.equal(readFileSync(first.copy, 'utf8'), second.brief);
  });
});

test('a concurrent partial copy during confirmation stops the cockpit without replacement', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const { copy, dialog, alerts, command } = fixture(dir);
    dialog.confirm = () => { writeFileSync(copy, 'partial'); return true; };
    await command.run();
    assert.equal(alerts.at(-1).title, 'Manual handoff stopped');
    assert.ok(!alerts.at(-1).message.includes('--checked'));
    assert.equal(readFileSync(copy, 'utf8'), 'partial');
  });
});

test('fresh confirmation cannot outlive its root, directory, brief, or deadline', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const { copy, session, dialog, alerts, command, file, directory, expire } = fixture(dir);
    for (const change of [
      () => { session.parentID = 'ses_parent'; },
      () => { session.id = 'ses_other'; },
      () => { session.location.directory = dir; },
      expire,
      () => writeFileSync(file, 'changed'),
    ]) {
      Object.assign(session, { parentID: null, id: 'ses_source', location: { directory } });
      dialog.confirm = () => { change(); return true; };
      await command.run();
      assert.equal(alerts.pop()?.title, 'Manual handoff stopped');
      assert.equal(existsSync(copy), false);
    }
    let confirmed = false;
    dialog.confirm = () => { confirmed = true; return true; };
    await command.run();
    assert.equal(confirmed, false);
    assert.equal(alerts.pop()?.title, 'Manual handoff stopped');
  });
});

test('a newer unchecked project brief during confirmation stops the copy', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const { copy, dialog, alerts, command, file, brief } = fixture(dir);
    const newer = join(dir, 'probe-state', 'handoffs', '2026-12-20-another-session.md');
    const now = Math.floor(Date.now() / 1000);
    utimesSync(file, now - 60, now - 60);
    dialog.confirm = () => {
      writeFileSync(newer, brief);
      utimesSync(newer, now, now);
      return true;
    };
    await command.run();
    assert.ok(statSync(newer).mtimeMs > statSync(file).mtimeMs);
    assert.equal(alerts.at(-1).title, 'Manual handoff stopped');
    assert.equal(existsSync(copy), false);
  });
});

test('a concurrent copy wins without being overwritten or treated as a successful handoff', async () => {
  await withHome(realpathSync(tmpdir()), async dir => {
    const { copy, dialog, alerts, command } = fixture(dir);
    dialog.confirm = () => {
      writeFileSync(copy, 'concurrent', { flag: 'wx' });
      return true;
    };
    await command.run();
    assert.equal(alerts.at(-1).title, 'Manual handoff stopped');
    assert.equal(readFileSync(copy, 'utf8'), 'concurrent');
  });
});
