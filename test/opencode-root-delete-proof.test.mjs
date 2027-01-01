import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dropIssueReads, READS_FOLDER } from '../plugins/aidrian/lib/project-issue-text.mjs';
import { markFolder } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { archiveKept, deleteCascade, seedReads, STREAM_NOTICE, streamLostNoticed } from '../scripts/opencode-root-delete-proof.mjs';

const root = 'ses_disposable';
const control = 'ses_control';
const stop = { script: 'hook-stop.mjs', step: 'run', status: 0 };
const end = { ...stop, script: 'hook-session-end.mjs' };

function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), 'delete-proof-'));
  const env = { HOME: home, XDG_STATE_HOME: home };
  return { home, env };
}

test('only a successful SessionEnd after Stop with selective cleanup passes', () => {
  const options = fixture();
  const verify = seedReads(options.env, root, control);
  assert.throws(() => verify([stop, end]));
  dropIssueReads(root, options);
  verify([stop, end]);
  for (const rows of [[stop], [end], [end, stop], [stop, end, end],
    [stop, { ...end, status: 1 }], [stop, { ...end, step: 'skip' }]]) {
    assert.throws(() => verify(rows));
  }
  const folder = path.join(markFolder(options.env), READS_FOLDER, control);
  writeFileSync(path.join(folder, readdirSync(folder)[0]), '{}');
  assert.throws(() => verify([stop, end]));
  dropIssueReads(control, options);
  assert.throws(() => verify([stop, end]));
});

const archived = { id: root, time: { created: 1, archived: 2 } };

test('an archive passes only with the records kept, no SessionEnd, and a read that says archived', () => {
  const { env } = fixture();
  seedReads(env, root, control);
  const kept = archiveKept(env, root);
  kept([stop], archived);
  kept([stop, { script: 'hook-session-start.mjs', step: 'run', status: 0 }], archived);
  // A trace the stage could not read, or one that proves no hook ran, cannot say that SessionEnd stayed away.
  for (const rows of [null, undefined, 'stop', [], [{ ...stop, status: 1 }], [{ ...stop, step: 'skip' }], [end]]) {
    assert.throws(() => kept(rows, archived), `trace ${JSON.stringify(rows)}`);
  }
  for (const row of [end, { ...end, step: 'skip' }, { ...end, status: 1 }]) {
    assert.throws(() => kept([stop, row], archived), 'an archive must run no SessionEnd at all');
  }
  // A read that failed or does not carry the archive is no proof of a session a person can still open.
  for (const session of [null, undefined, {}, [archived], 'ses', { id: control, time: { archived: 2 } },
    { id: root }, { id: root, time: {} }, { id: root, time: { archived: 0 } }, { id: root, time: { archived: '2' } }]) {
    assert.throws(() => kept([stop], session), `read ${JSON.stringify(session)}`);
  }
});

test('an archive fails once the records it must keep are gone or changed', () => {
  const options = fixture();
  seedReads(options.env, root, control);
  const kept = archiveKept(options.env, root);
  const folder = path.join(markFolder(options.env), READS_FOLDER, root);
  writeFileSync(path.join(folder, readdirSync(folder)[0]), '{}');
  assert.throws(() => kept([stop], archived));
  dropIssueReads(root, options);
  assert.throws(() => kept([stop], archived), 'a listing that cannot be read is not an equal one');
});

test('a root`s delete passes only with its own end first, its child`s after, and nothing of the child left', () => {
  const child = 'ses_child';
  const gone = { page: { data: [], cursor: { next: null, previous: null } }, child: null };
  const deleted = type => [[type ?? 'session.deleted', root], ['session.deleted', child]];
  const check = deleteCascade(root, child);
  check(deleted(), gone);
  check([['session.updated', root], ...deleted()], gone);
  for (const events of [null, undefined, [], [['session.deleted', root]], [['session.deleted', child]],
    [['session.deleted', child], ['session.deleted', root]], deleted('session.archived'),
    [...deleted(), ['session.deleted', root]], [['session.deleted', null], ['session.deleted', child]]]) {
    assert.throws(() => check(events, gone), `events ${JSON.stringify(events)}`);
  }
  // A listing that could not answer, or one naming a child, never counts as no children; nor does a child that reads back.
  for (const page of [null, undefined, {}, { data: [] }, { data: [], cursor: null }, { data: [], cursor: [] },
    { data: [{ id: child }], cursor: {} }, { data: {}, cursor: {} }, { cursor: {} }]) {
    assert.throws(() => check(deleted(), { ...gone, page }), `page ${JSON.stringify(page)}`);
  }
  for (const read of [{ id: child }, {}, undefined]) {
    assert.throws(() => check(deleted(), { ...gone, child: read }), `child ${JSON.stringify(read)}`);
  }
  assert.throws(() => deleteCascade(root, root));
});

test('the control and target must be distinct session IDs', () => {
  const { env } = fixture();
  assert.throws(() => seedReads(env, root, root));
  assert.throws(() => seedReads(env, '../other', control));
});

// The notice a setup whose deletion stream failed must give, read off the trace and the scripted model's requests: the
// session's requests carry it once in system text, the title request the host adds need not, and the Human's text never.
test('a lost deletion stream is traced and reaches each model request of the session once, as system text', () => {
  const trace = [{ step: 'unregistered', status: 'session.deleted' }, { step: 'receipt', status: 'unregistered' }];
  const title = { system: ['Title rules'], user: ['Here is the first message:\n<message>\nReply done.\n</message>'] };
  const step = { system: [`Start lines.\n${STREAM_NOTICE}`], user: ['Reply done.'] };
  streamLostNoticed(trace, [title, step]);
  assert.throws(() => streamLostNoticed(trace.slice(1), [title, step]), /trace its lost deletion stream/u);
  assert.throws(() => streamLostNoticed(trace, [title]), /no model request of the session/u);
  // Missing, in two system messages, or twice in one.
  for (const lost of [{ ...step, system: ['Start lines.'] }, { ...step, system: [STREAM_NOTICE, STREAM_NOTICE] },
    { ...step, system: [`Start lines.\n${STREAM_NOTICE}\n${STREAM_NOTICE}`] }]) {
    assert.throws(() => streamLostNoticed(trace, [title, lost]), /carry the notice once/u);
  }
  assert.throws(() => streamLostNoticed(trace, [title, step, { ...step, user: ['Reply done.', STREAM_NOTICE] }]), /Human`s text/u);
});
