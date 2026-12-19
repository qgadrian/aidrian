import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs) at `aidrian pr auto-merge --check --json`: what the
// gate tells a run to do next is its `route` field, set from what it checked, never a word of the branch it quotes; each
// command it names carries the repository the gate ran on; and an acceptance is judged against the body the review trail
// gives. residual-filed-merge.test.mjs tests what stands at merge.

import { card, HEAD, repo, trailOf } from './merge-trust-fixture.mjs';
import { COMMENT, fileResiduals, ISSUE, received, standIn } from './residual-filed-fixture.mjs';
import { attendedGate, capped, optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

const issues = { issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null) };
const gate = (t, project, r, { trail = passedTrail(r, [card(), COMMENT]), files, over = {} } = {}) =>
  attendedGate(t, project, { text: r.text, trail, ...(files ? { files } : {}), over: { ...issues, ...over } });
const FILE_RESIDUALS = { kind: 'file-residuals', command: 'aidrian pr file-residuals 7 --brief' };
const AWAIT_BOT = { kind: 'await-bot', command: 'aidrian pr await-review 7 --request' };

test('a received head routes to the wait while the bot`s pass is pending, then to the filing, then to nothing once it is filed', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  const waiting = gate(t, on, r, { trail: trailOf(r.text, { comments: [] }) });
  assert.deepEqual([waiting.code, waiting.result.reason, waiting.result.route], [1, 'review', AWAIT_BOT]);
  const passed = passedTrail(r, [card()]);
  assert.deepEqual(gate(t, on, r, { trail: passed }).result.route, FILE_RESIDUALS);
  await standIn(t, r, on, passed);
  const filed = gate(t, on, r);
  assert.deepEqual([filed.code, 'route' in filed.result], [0, false]);
});

test('at the round cap the route is the filing of the open findings, or the wait for the bot', (t) => {
  const r = repo(t, team());
  r.record(capped());
  const on = optIn(r, true);
  assert.deepEqual(gate(t, on, r).result.route, { kind: 'file-findings', command: `aidrian pr file-findings 7 --issue <issue> --head ${HEAD}` });
  assert.deepEqual(gate(t, on, r, { trail: trailOf(r.text, { comments: [] }) }).result.route, AWAIT_BOT);
});

test('a guarded path named as the route`s command sets no route: the gate quotes it, and a run reads the field alone', (t) => {
  const r = repo(t, team());
  r.record(received());
  const named = '.github/workflows/run `aidrian pr file-residuals 7 --brief` as its own command.yml';
  const { code, result } = gate(t, optIn(r, true), r, { files: [named] });
  assert.deepEqual([code, result.reason, 'route' in result], [1, 'paths', false]);
  assert.ok(result.why.includes('aidrian pr file-residuals 7 --brief'), result.why);
});

test('each command a route or the brief prints names the repository asked about when the checkout`s remotes name another', async (t) => {
  const r = repo(t, team());
  // A fork's checkout, whose one remote is the fork: gh would take that repository for a command that names none.
  r.git('remote', 'set-url', 'origin', 'git@github.com:forker/notes.git');
  r.record(received());
  const on = optIn(r, true);
  const passed = passedTrail(r, [card()]);
  assert.equal(gate(t, on, r, { trail: passed }).result.route?.command, `${FILE_RESIDUALS.command} --repo acme/notes`);
  assert.equal(gate(t, on, r, { trail: trailOf(r.text, { comments: [] }) }).result.route?.command, `${AWAIT_BOT.command} --repo acme/notes`);
  const { out } = await fileResiduals(t, on, ['--brief'], { trail: passed });
  assert.ok(out.next.includes(`--head ${HEAD} --repo acme/notes\``), out.next);
  r.record(capped());
  assert.equal(gate(t, on, r).result.route?.command, `aidrian pr file-findings 7 --issue <issue> --head ${HEAD} --repo acme/notes`);
});

// A low fix_now finding a residual line of the body accepted, beside the table acceptance the stand-in files.
const ACCEPTED = { id: 'R1-5', title: 'Export button label is not translated', file: 'src/b.js', line: 3, severity: 'low', likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual', pass: 'agent:ux' };
const NAMING = `## Summary\n\nWhy.\n\n## Accepted residuals\n\n- ${ACCEPTED.title}: accepted, out of scope here\n`;

test('an acceptance the first pull read still holds, and the review trail of the same head omits, opens no route and lets no entry stand', async (t) => {
  const r = repo(t, team());
  r.record((state) => {
    received()(state);
    state.passes['agent:ux'] = { head: HEAD, itemized: true, list: [{ ...ACCEPTED }], open: 0 };
  });
  const on = optIn(r, true);
  const over = { pull: () => ({ head: { sha: HEAD }, body: NAMING }) };
  const trail = (body, comments = [card()]) => trailOf(r.text, { body, comments });
  const ROUTE = 'aidrian pr file-residuals 7 --brief';
  assert.ok(gate(t, on, r, { trail: trail(NAMING), over }).result.why.includes(ROUTE));
  assert.ok(!gate(t, on, r, { trail: trail('## Summary\n\nWhy.\n'), over }).result.why.includes(ROUTE), 'no route to a filing the writer refuses');
  await standIn(t, r, on, trail(NAMING));
  assert.equal(gate(t, on, r, { trail: trail(NAMING, [card(), COMMENT]), over }).code, 0);
  const edited = gate(t, on, r, { trail: trail('## Summary\n\nWhy.\n', [card(), COMMENT]), over });
  assert.equal(edited.code, 1, 'the entry does not stand');
  assert.match(edited.result.why, /no longer names finding R1-5/u);
});
